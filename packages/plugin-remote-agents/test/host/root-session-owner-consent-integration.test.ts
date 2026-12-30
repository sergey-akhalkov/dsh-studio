import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { OwnerDeviceRegistration } from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSpawnAuthority } from '../../../plugin-session-tools/src/host/grant-authority.js'
import * as SessionToolsPlugin from '../../../plugin-session-tools/src/host/index.js'
import type { ConnectionFetchRouteLike } from '../../../plugin-session-tools/src/host/owner-access.js'
import {
  OWNER_ACCESS_PATH,
  OWNER_ACCESS_REVOKE_PATH,
  type OwnerAccessResponse,
  type OwnerAccessRevokeResponse,
  type OwnerGrantRequest,
  ROOT_SESSION_OPERATIONS,
} from '../../../plugin-session-tools/src/host/types.js'
import { ROUTES } from '../../src/host/api.js'
import * as RemoteAgentsPlugin from '../../src/host/index.js'

const CLUSTER_ID = 'root-session-owner-consent'
const tempDirs: string[] = []
const contexts: Context[] = []

interface Question {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly options?: readonly { readonly label: string }[]
  readonly intent?: {
    readonly kind: string
    readonly approve: string
    readonly reject: string
    readonly display?: {
      readonly question: { readonly en: string; readonly [locale: string]: string }
      readonly detail?: { readonly en: string; readonly [locale: string]: string }
      readonly approve?: { readonly en: string; readonly [locale: string]: string }
    }
  }
}

interface AskRequest {
  readonly agent?: { readonly session?: { readonly id?: string } }
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly questions: readonly Question[]
}

interface AskResult {
  readonly answers: readonly { readonly id: string; readonly selected: readonly string[] }[]
}

type AskMode = 'allow' | 'reject' | 'cancel'

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-session-owner-consent-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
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

interface SessionRecord {
  header: Record<string, unknown>
  events: Record<string, unknown>[]
  workspaceId?: string
}

interface ToolDefinitionLike {
  readonly name: string
  execute(args: unknown, exec: unknown): Promise<unknown>
}

function makeNodeServices(
  profileId: string,
  nodeId: string,
  options: { readonly actualIdFor?: (request: Record<string, unknown>) => string } = {},
) {
  const records = new Map<string, SessionRecord>()
  const workspaceBySession = new Map<string, string>()
  let clock = 10_000
  let turnNumber = 0
  const workspaceList = [
    { id: 'ws1', title: 'Work', path: '/work' },
    { id: 'ws2', title: 'Other', path: '/other' },
  ]
  const addSession = (
    sessionId: string,
    sessionOptions: { workspaceId?: string; header?: Record<string, unknown> } = {},
  ): void => {
    const workspaceId = sessionOptions.workspaceId ?? 'ws1'
    clock += 1
    records.set(sessionId, {
      header: {
        id: sessionId,
        createdAt: clock,
        cwd: workspaceId === 'ws1' ? '/work' : '/other',
        ...sessionOptions.header,
      },
      events: [],
      workspaceId,
    })
    workspaceBySession.set(sessionId, workspaceId)
  }
  const workspaces = workspaceList.map((entry) => ({
    ...entry,
    get sessionIds() {
      return [...records.entries()]
        .filter(([, record]) => record.workspaceId === entry.id)
        .map(([sessionId]) => sessionId)
    },
    archivedSessionIds: [] as string[],
  }))
  const workspace = {
    list: () => workspaces,
    get: (id: string) => workspaces.find((candidate) => candidate.id === id),
    resolveBySession: (sessionId: string) => {
      const id = workspaceBySession.get(sessionId)
      return id === undefined ? undefined : workspaces.find((candidate) => candidate.id === id)
    },
    archivedSessionIds: [] as string[],
  }
  const controller = {
    list: vi.fn(async () => ({
      items: [...records.keys()].map((sessionId) => ({ sessionId, running: false })),
    })),
    create: vi.fn(async (request: Record<string, unknown>) => {
      const actual = options.actualIdFor?.(request) ?? String(request.sessionId)
      addSession(actual, {
        workspaceId: String(request.workspaceId),
        header: {
          ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        },
      })
      return {
        sessionId: actual,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      }
    }),
    prompt: vi.fn(
      async (request: { sessionId: string; requestId: string; content: { text?: string }[] }) => {
        const record = records.get(request.sessionId)
        if (record === undefined) throw new Error('missing session')
        const seq = record.events.length + 1
        turnNumber += 1
        const text = request.content.map((part) => part.text ?? '').join('')
        record.events.push(
          { seq, type: 'turn/start', time: 1_000 + seq, data: { turn: turnNumber } },
          {
            seq: seq + 1,
            type: 'user/message',
            time: 1_001 + seq,
            data: {
              id: `user-${request.requestId}`,
              role: 'user',
              content: [{ type: 'text', text }],
              source: { kind: 'user', rpcId: request.requestId },
            },
          },
          {
            seq: seq + 2,
            type: 'assistant/message',
            time: 1_002 + seq,
            data: {
              turn: turnNumber,
              step: 1,
              message: {
                id: `assistant-${request.sessionId}-${seq}`,
                role: 'assistant',
                content: [{ type: 'text', text: `answer from ${nodeId}` }],
              },
            },
          },
          {
            seq: seq + 3,
            type: 'turn/end',
            time: 1_003 + seq,
            data: { turn: turnNumber, reason: { kind: 'stop' } },
          },
        )
        return { accepted: true }
      },
    ),
    wait: vi.fn(async (request: { sessionId: string }) => {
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
        : { id: sessionId, header: record.header, snapshotEvents: () => record.events }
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
  const registeredTools = new Map<string, ToolDefinitionLike>()
  const tools = {
    register(definition: ToolDefinitionLike) {
      const dispose = (): void => {
        registeredTools.delete(definition.name)
      }
      registeredTools.set(definition.name, definition)
      return dispose
    },
  }
  return {
    profileId,
    nodeId,
    records,
    workspace,
    listWorkspaces: () => workspaceList,
    controller,
    sessions,
    sessionQuery,
    tools,
    registeredTools,
    addSession,
  }
}

type NodeServices = ReturnType<typeof makeNodeServices>

interface ConnectionStub {
  readonly routes: Map<string, ConnectionFetchRouteLike>
  readonly connection: {
    readonly fetch: {
      register(route: ConnectionFetchRouteLike): () => void
    }
  }
}

function makeConnectionStub(): ConnectionStub {
  const routes = new Map<string, ConnectionFetchRouteLike>()
  return {
    routes,
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => {
            if (routes.get(route.path) === route) routes.delete(route.path)
          }
        },
      },
    },
  }
}

function remoteAgentsConfig(options: {
  readonly root: string
  readonly nodeId: string
  readonly role: 'voter' | 'worker'
  readonly port: number
  readonly peerId: string
  readonly peerPort: number
  readonly pskPath: string
  readonly profileId: string
  readonly instanceId: string
  readonly hasOwnerUi: boolean
  readonly ownerOrigin: string
}) {
  return {
    stateDir: join(options.root, `remote-${options.nodeId}`),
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
    workspaces: [
      { id: 'ws1', title: 'Work', path: '/work' },
      { id: 'ws2', title: 'Other', path: '/other' },
    ],
    network: {
      host: '127.0.0.1',
      port: options.port,
      psk: { keyPath: options.pskPath },
      peers: [{ id: options.peerId, host: '127.0.0.1', port: options.peerPort }],
      requestTimeoutMs: 2500,
    },
    peerCheckIntervalMs: 50,
  }
}

async function callConnectionRoute(
  connection: ConnectionStub,
  path: string,
  options: { readonly method?: 'GET' | 'POST'; readonly body?: Record<string, unknown> } = {},
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const route = connection.routes.get(path)
  if (route === undefined) throw new Error(`missing route ${path}`)
  const response = await route.fetch(
    new Request(`http://localhost${path}`, {
      method: options.method ?? 'GET',
      ...(options.body === undefined
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(options.body),
          }),
    }),
  )
  return {
    status: response.status,
    json: (await response.json().catch(() => ({}))) as Record<string, unknown>,
  }
}

function pluginConfig(stateDir: string, services: NodeServices) {
  return {
    stateDir,
    receiptTimeoutMs: 100,
    profileId: services.profileId,
    instanceId: services.nodeId,
  }
}

function ownerGrant(
  sessionId: string,
  overrides: Partial<OwnerGrantRequest> = {},
): OwnerGrantRequest {
  return {
    sessionId,
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 5,
    maxTotalSpawns: 10,
    maxSpawnsPerMinute: 10,
    remainingDepth: 0,
    expiresAt: Date.now() + 60_000,
    campaign: 'existing',
    ...overrides,
  }
}

async function callTool(
  services: NodeServices,
  name: string,
  caller: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const definition = services.registeredTools.get(name)
  if (definition === undefined) throw new Error(`missing tool ${name}`)
  return await definition.execute(args, {
    agent: { session: { id: caller } },
    signal: new AbortController().signal,
  })
}

async function startPair() {
  const root = tempDir()
  const pskPath = join(root, 'psk.bin')
  writeFileSync(pskPath, randomBytes(32))
  const [port1, port2, ownerPort] = await Promise.all([freeTcpPort(), freeTcpPort(), freeTcpPort()])
  const ownerOrigin = `http://localhost:${String(ownerPort)}`
  const [ctx1, ctx2] = [new Context(), new Context()]
  contexts.push(ctx1, ctx2)

  let localChild = 0
  let remoteChild = 0
  const services1 = makeNodeServices('profile-1', 'n1', {
    actualIdFor: () => {
      localChild += 1
      return `session-custom-local-${localChild}`
    },
  })
  const services2 = makeNodeServices('profile-2', 'n2', {
    actualIdFor: () => {
      remoteChild += 1
      return `session-custom-remote-${remoteChild}`
    },
  })
  for (const caller of ['caller-1', 'caller-2', 'caller-3', 'caller-4', 'caller-5', 'caller-7']) {
    services1.addSession(caller)
  }
  const stateDir1 = join(root, 'session-tools-n1')
  const stateDir2 = join(root, 'session-tools-n2')
  const connection1 = makeConnectionStub()
  const connection2 = makeConnectionStub()
  let askMode: AskMode = 'allow'
  const askCalls: AskRequest[] = []
  const userQuestions = {
    ask: vi.fn(async (request: AskRequest): Promise<AskResult> => {
      askCalls.push(request)
      const question = request.questions[0]
      if (question === undefined) return { answers: [] }
      if (askMode === 'reject') {
        return {
          answers: [{ id: question.id, selected: [question.intent?.reject ?? 'Deny'] }],
        }
      }
      if (askMode === 'cancel') {
        throw Object.assign(new Error('cancelled'), {
          name: 'UserQuestionError',
          code: 'ASK_ABORTED',
        })
      }
      return {
        answers: [
          {
            id: question.id,
            selected: [question.intent?.approve ?? 'Allow access'],
          },
        ],
      }
    }),
  }
  ctx1.provide('tools', services1.tools)
  ctx1.provide('sessionController', services1.controller)
  ctx1.provide('workspaceRegistry', services1.workspace)
  ctx1.provide('sessions', services1.sessions)
  ctx1.provide('sessionQuery', services1.sessionQuery)
  ctx1.provide('userQuestions', userQuestions)
  ctx1.provide('connection', connection1.connection)
  ctx2.provide('tools', services2.tools)
  ctx2.provide('sessionController', services2.controller)
  ctx2.provide('workspaceRegistry', services2.workspace)
  ctx2.provide('sessions', services2.sessions)
  ctx2.provide('sessionQuery', services2.sessionQuery)
  ctx2.provide('userQuestions', userQuestions)
  ctx2.provide('connection', connection2.connection)
  const config1 = pluginConfig(stateDir1, services1)
  const config2 = pluginConfig(stateDir2, services2)
  const fiber1 = await ctx1.plugin(SessionToolsPlugin, config1)
  const fiber2 = await ctx2.plugin(SessionToolsPlugin, config2)
  await waitUntil(
    () =>
      services1.registeredTools.has('root_sessions_spawn') &&
      services2.registeredTools.has('root_sessions_spawn') &&
      connection1.routes.has(OWNER_ACCESS_PATH) &&
      connection2.routes.has(OWNER_ACCESS_PATH),
  )
  await ctx1.plugin(
    RemoteAgentsPlugin,
    remoteAgentsConfig({
      root,
      nodeId: 'n1',
      role: 'voter',
      port: port1,
      peerId: 'n2',
      peerPort: port2,
      pskPath,
      profileId: 'profile-1',
      instanceId: 'instance-1',
      hasOwnerUi: true,
      ownerOrigin,
    }),
  )
  await ctx2.plugin(
    RemoteAgentsPlugin,
    remoteAgentsConfig({
      root,
      nodeId: 'n2',
      role: 'worker',
      port: port2,
      peerId: 'n1',
      peerPort: port1,
      pskPath,
      profileId: 'profile-2',
      instanceId: 'instance-2',
      hasOwnerUi: false,
      ownerOrigin,
    }),
  )
  await waitUntil(
    () =>
      connection1.routes.has(ROUTES.admin) &&
      connection2.routes.has(ROUTES.admin) &&
      connection1.routes.has(ROUTES.state) &&
      connection2.routes.has(ROUTES.state),
  )
  const owner = storedOwnerRegistration(ownerOrigin, 'localhost')
  const configured1 = await callConnectionRoute(connection1, ROUTES.admin, {
    method: 'POST',
    body: {
      action: 'configure',
      bootstrapOwner: { registration: owner, localConfirmation: true },
    },
  })
  if (configured1.status !== 200) {
    throw new Error(`host1 configure failed: ${JSON.stringify(configured1)}`)
  }
  const configured2 = await callConnectionRoute(connection2, ROUTES.admin, {
    method: 'POST',
    body: { action: 'configure' },
  })
  if (configured2.status !== 200) {
    throw new Error(`host2 configure failed: ${JSON.stringify(configured2)}`)
  }
  await waitUntil(async () => {
    const [state1, state2] = await Promise.all([
      callConnectionRoute(connection1, ROUTES.state),
      callConnectionRoute(connection2, ROUTES.state),
    ])
    const cluster1 = state1.json.cluster as Record<string, unknown> | undefined
    const cluster2 = state2.json.cluster as Record<string, unknown> | undefined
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
  return {
    ctx1,
    ctx2,
    services1,
    services2,
    stateDir1,
    stateDir2,
    connection1,
    connection2,
    config1,
    config2,
    fibers: { host1: fiber1, host2: fiber2 },
    askCalls,
    userQuestions,
    setAskMode: (mode: AskMode) => {
      askMode = mode
    },
    authority1: () => ctx1.get('sessionSpawnAuthority') as SessionSpawnAuthority,
    authority2: () => ctx2.get('sessionSpawnAuthority') as SessionSpawnAuthority,
  }
}

function ownerAccessRoute(connection: ConnectionStub, path: string): ConnectionFetchRouteLike {
  const route = connection.routes.get(path)
  if (route === undefined) throw new Error(`missing route ${path}`)
  return route
}

describe('owner consent with paired Hosts', () => {
  it('runs consent, lifecycle, revocation, changed targets, restart refusal, and provenance fail-closed', async () => {
    const pair = await startPair()
    const { services1, services2, askCalls } = pair

    // Ungranted local spawn asks the owner, then reuses the bounded grant.
    const local1 = (await callTool(services1, 'root_sessions_spawn', 'caller-1', {
      workspaceId: 'ws1',
    })) as Record<string, unknown>
    expect(local1).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-1' })
    expect(askCalls).toHaveLength(1)
    expect(askCalls[0]?.timeoutMs).toBeUndefined()
    expect(askCalls[0]?.questions[0]).toMatchObject({
      id: 'root-session-spawn-consent',
      intent: { kind: 'approval', approve: 'Allow access', reject: 'Deny' },
    })
    expect(askCalls[0]?.questions[0]?.detail).toContain('Work')
    expect(pair.authority1().getGrant('caller-1')).toMatchObject({
      source: 'owner',
      campaign: 'owner-consent',
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxTotalSpawns: 3,
      maxActiveChildren: 2,
      maxSpawnsPerMinute: 3,
      remainingDepth: 0,
    })

    const local2 = (await callTool(services1, 'root_sessions_spawn', 'caller-1', {
      workspaceId: 'ws1',
      requestId: 'second-local',
    })) as Record<string, unknown>
    expect(local2).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-2' })
    expect(askCalls).toHaveLength(1)

    const prompted = (await callTool(services1, 'root_sessions_prompt', 'caller-1', {
      sessionId: 'session-custom-local-1',
      text: 'do the work',
      requestId: 'prompt-child',
    })) as Record<string, unknown>
    expect(prompted).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-1' })
    const waited = (await callTool(services1, 'root_sessions_wait', 'caller-1', {
      sessionId: 'session-custom-local-1',
      promptRequestId: 'prompt-child',
      timeoutMs: 1_000,
    })) as Record<string, unknown>
    expect(waited).toMatchObject({ sessionId: 'session-custom-local-1' })
    const stopped = (await callTool(services1, 'root_sessions_stop', 'caller-1', {
      sessionId: 'session-custom-local-1',
      requestId: 'stop-child',
    })) as Record<string, unknown>
    expect(stopped).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-1' })

    // Ungranted paired-PC spawn asks with the remote target and uses the target Host.
    const remote = (await callTool(services1, 'root_sessions_spawn', 'caller-2', {
      nodeId: 'n2',
      workspaceId: 'ws1',
    })) as Record<string, unknown>
    expect(remote).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-remote-1' })
    expect(askCalls).toHaveLength(2)
    expect(askCalls[1]?.questions[0]?.detail).toContain('Work')
    expect(pair.authority1().getGrant('caller-2')).toMatchObject({
      allowedNodeIds: ['n2'],
      allowedWorkspaceIds: ['ws1'],
      campaign: 'owner-consent',
    })
    expect(services2.records.has('session-custom-remote-1')).toBe(true)

    // Reject and cancel fail closed without a grant or session.
    pair.setAskMode('reject')
    await expect(
      callTool(services1, 'root_sessions_spawn', 'caller-3', { workspaceId: 'ws1' }),
    ).rejects.toMatchObject({ code: 'owner-consent-denied' })
    expect(pair.authority1().getGrant('caller-3')).toBeUndefined()
    pair.setAskMode('cancel')
    await expect(
      callTool(services1, 'root_sessions_spawn', 'caller-3', { workspaceId: 'ws1' }),
    ).rejects.toMatchObject({ code: 'owner-consent-cancelled' })
    expect(pair.authority1().getGrant('caller-3')).toBeUndefined()
    expect(services1.records.has('session-custom-local-3')).toBe(false)
    pair.setAskMode('allow')

    // Owner-access routes are registered through the connection Fetch stub and support owner-wide revoke.
    const getRoute = ownerAccessRoute(pair.connection1, OWNER_ACCESS_PATH)
    const revokeRoute = ownerAccessRoute(pair.connection1, OWNER_ACCESS_REVOKE_PATH)
    const view = (await (
      await getRoute.fetch(
        new Request(`http://dsh.internal${OWNER_ACCESS_PATH}?sessionId=caller-1`),
      )
    ).json()) as OwnerAccessResponse
    expect(view).toMatchObject({
      ok: true,
      grant: {
        sessionId: 'caller-1',
        workspaceTitle: 'Work',
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        maxTotalSpawns: 3,
        maxActiveChildren: 2,
      },
    })
    const revoked = (await (
      await revokeRoute.fetch(
        new Request(`http://dsh.internal${OWNER_ACCESS_REVOKE_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'caller-1' }),
        }),
      )
    ).json()) as OwnerAccessRevokeResponse
    expect(revoked).toEqual({ ok: true, revoked: true })
    expect(pair.authority1().getGrant('caller-1')?.revoked).toBe(true)

    // Changed local target after revoke prompts fresh instead of failing on the stale scope.
    pair.authority1().grant(
      ownerGrant('caller-4', {
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        campaign: 'owner-consent',
      }),
    )
    await revokeRoute.fetch(
      new Request(`http://dsh.internal${OWNER_ACCESS_REVOKE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'caller-4' }),
      }),
    )
    const local3 = (await callTool(services1, 'root_sessions_spawn', 'caller-4', {
      workspaceId: 'ws2',
      requestId: 'after-revoke',
    })) as Record<string, unknown>
    expect(local3).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-3' })
    expect(askCalls).toHaveLength(5)
    expect(askCalls[4]?.questions[0]?.detail).toContain('Other')
    expect(pair.authority1().getGrant('caller-4')).toMatchObject({
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws2'],
      campaign: 'owner-consent',
    })

    // Changed target after revocation from remote to local prompts fresh.
    await revokeRoute.fetch(
      new Request(`http://dsh.internal${OWNER_ACCESS_REVOKE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'caller-2' }),
      }),
    )
    const local4 = (await callTool(services1, 'root_sessions_spawn', 'caller-2', {
      workspaceId: 'ws1',
      requestId: 'remote-to-local',
    })) as Record<string, unknown>
    expect(local4).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-4' })
    expect(askCalls).toHaveLength(6)
    expect(pair.authority1().getGrant('caller-2')).toMatchObject({
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      campaign: 'owner-consent',
    })

    // Changed target after expiry prompts fresh.
    pair.authority1().grant(
      ownerGrant('caller-7', {
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        expiresAt: Date.now() + 5,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    const expired = (await callTool(services1, 'root_sessions_spawn', 'caller-7', {
      workspaceId: 'ws2',
    })) as Record<string, unknown>
    expect(expired).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-5' })
    expect(askCalls).toHaveLength(7)
    expect(pair.authority1().getGrant('caller-7')).toMatchObject({
      allowedWorkspaceIds: ['ws2'],
      campaign: 'owner-consent',
    })

    // A child created under a delegated grant is also recorded durably.
    pair.authority1().grant(
      ownerGrant('caller-5', {
        remainingDepth: 1,
        childPolicy: {
          operations: ['spawn'],
          allowedNodeIds: ['local'],
          allowedWorkspaceIds: ['ws1'],
          maxActiveChildren: 1,
          maxTotalSpawns: 1,
          maxSpawnsPerMinute: 1,
          remainingDepth: 0,
          expiresAt: Date.now() + 60_000,
        },
      }),
    )
    const delegated = (await callTool(services1, 'root_sessions_spawn', 'caller-5', {
      workspaceId: 'ws1',
      requestId: 'delegated-child',
    })) as Record<string, unknown>
    expect(delegated).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-6' })
    expect(pair.authority1().getGrant('session-custom-local-6')?.source).toBe('child')

    // A child created from an Automation grant is also recorded durably.
    pair.authority1().setGuardActive(true)
    pair.authority1().setPolicy({
      taskId: 'task-1',
      targetPin: { kind: 'new', workspaceId: 'ws1' },
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 1,
      maxTotalSpawns: 1,
      maxSpawnsPerMinute: 1,
      remainingDepth: 0,
      expiresAt: Date.now() + 60_000,
      grantTtlMs: 60_000,
    })
    pair.authority1().approvePolicy('task-1')
    pair.authority1().attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'automation-session',
      occurrenceKey: 'msg-1',
    })
    services1.addSession('automation-session')
    const automated = (await callTool(services1, 'root_sessions_spawn', 'automation-session', {
      workspaceId: 'ws1',
      requestId: 'automation-child',
    })) as Record<string, unknown>
    expect(automated).toMatchObject({ outcome: 'accepted', sessionId: 'session-custom-local-7' })

    const legacyId = `session-ts-${'d'.repeat(24)}`
    services1.addSession(legacyId)

    // Unload and reload both Hosts' session-tools plugins: grants vanish, child ids persist.
    await pair.fibers.host1.dispose()
    await pair.fibers.host2.dispose()
    await waitUntil(
      () =>
        !services1.registeredTools.has('root_sessions_spawn') &&
        !services2.registeredTools.has('root_sessions_spawn'),
    )
    const restarted1 = await pair.ctx1.plugin(SessionToolsPlugin, pair.config1)
    const restarted2 = await pair.ctx2.plugin(SessionToolsPlugin, pair.config2)
    await waitUntil(
      () =>
        services1.registeredTools.has('root_sessions_spawn') &&
        services2.registeredTools.has('root_sessions_spawn') &&
        pair.connection1.routes.has(OWNER_ACCESS_PATH) &&
        pair.connection2.routes.has(OWNER_ACCESS_PATH),
    )
    expect(pair.authority1().getGrant('caller-1')).toBeUndefined()
    expect(pair.authority1().getGrant('session-custom-local-6')).toBeUndefined()
    const asksBeforeRefusals = askCalls.length
    for (const [services, child] of [
      [services1, 'session-custom-local-1'],
      [services1, 'session-custom-local-6'],
      [services1, 'session-custom-local-7'],
      [services1, legacyId],
    ] as const) {
      await expect(
        callTool(services, 'root_sessions_spawn', child, { workspaceId: 'ws1' }),
      ).rejects.toMatchObject({ code: 'grant-required' })
    }
    await expect(
      callTool(services2, 'root_sessions_spawn', 'session-custom-remote-1', {
        workspaceId: 'ws1',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(askCalls).toHaveLength(asksBeforeRefusals)
    await restarted1.dispose()
    await restarted2.dispose()

    // An unresolved pending intent after restart fails owner consent closed.
    const storedPath = join(pair.stateDir1, 'managed-children.json')
    const stored = JSON.parse(readFileSync(storedPath, 'utf8')) as {
      version: number
      children: string[]
      pending: unknown[]
    }
    const interrupted = {
      version: stored.version,
      children: stored.children,
      pending: [
        {
          requestId: 'interrupted-spawn',
          callerSessionId: 'caller-interrupted',
          nodeId: 'local',
          workspaceId: 'ws1',
          reservationSessionId: `session-ts-${'f'.repeat(24)}`,
          createdAt: Date.now(),
        },
      ],
    }
    writeFileSync(storedPath, `${JSON.stringify(interrupted)}\n`, 'utf8')
    await pair.ctx1.plugin(SessionToolsPlugin, pair.config1)
    await waitUntil(() => services1.registeredTools.has('root_sessions_spawn'))
    services1.addSession('caller-6')
    const asksBeforePending = askCalls.length
    await expect(
      callTool(services1, 'root_sessions_spawn', 'caller-6', { workspaceId: 'ws1' }),
    ).rejects.toMatchObject({ code: 'owner-consent-unavailable' })
    expect(askCalls).toHaveLength(asksBeforePending)
    // Known legacy child ids are still refused without prompting even in the fail-closed state.
    await expect(
      callTool(services1, 'root_sessions_spawn', legacyId, { workspaceId: 'ws1' }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(askCalls).toHaveLength(asksBeforePending)
  }, 90_000)
})
