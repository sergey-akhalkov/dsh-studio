import { describe, expect, it, vi } from 'vitest'
import { ROUTES, registerRemoteAgentsRoutes } from '../../src/host/api.js'
import { REMOTE_AGENTS_RPC_METHODS } from '../../src/host/network.js'

interface RegisteredRoute {
  readonly path: string
  fetch(request: Request): Promise<Response>
}

function harness() {
  const routes = new Map<string, RegisteredRoute>()
  const disposers: (() => void)[] = []
  const ctx = {
    get(name: string) {
      if (name === 'connection') {
        return {
          fetch: {
            register(route: RegisteredRoute) {
              routes.set(route.path, route)
              return () => undefined
            },
          },
        }
      }
      return undefined
    },
    effect(callback: () => () => void) {
      const dispose = callback()
      disposers.push(dispose)
      return () => undefined
    },
  }
  const owner = {
    currentStatus: vi.fn(() => ({
      state: 'running',
      origin: 'http://localhost:47823',
      rpId: 'localhost',
    })),
    getRequest: vi.fn(),
    beginRegistration: vi.fn(() => ({
      requestId: 'reg-1',
      url: 'http://localhost:47823/?request=reg-1',
      expiresAt: 123,
    })),
    beginAssertion: vi.fn(() => ({
      requestId: 'assert-1',
      url: 'http://localhost:47823/?request=assert-1',
      expiresAt: 456,
    })),
    failRequest: vi.fn((requestId: string, code: string, message?: string) => ({
      requestId,
      kind: 'registration',
      state: 'failed',
      expiresAt: 123,
      error: { code, message: message ?? 'failed' },
    })),
  }
  const readModel = {
    openSession: vi.fn(async (sessionId: string) => ({
      nodeId: 'pc-a',
      sessionId,
      title: 'Local lead',
      history: [],
      cursor: 0,
      truncated: false,
      reset: false,
      capabilities: {
        prompt: true,
        stop: true,
        history: true,
        fork: false,
        archive: false,
        attachments: false,
      },
      pendingInteractions: [],
      subagents: [],
      session: null,
    })),
    stream: vi.fn(async () => ({
      nodeId: 'pc-a',
      sessionId: 's1',
      events: [],
      cursor: 0,
      truncated: false,
      reset: false,
    })),
    prompt: vi.fn(async () => ({ requestId: 'r1', sessionId: 's1', outcome: 'accepted' as const })),
    stop: vi.fn(async () => ({ requestId: 'r2', sessionId: 's1', outcome: 'accepted' as const })),
    decide: vi.fn((interactionId: string, value: unknown) => ({
      id: interactionId,
      kind: 'approval',
      sessionId: 's1',
      requestId: interactionId,
      toolName: 'shell',
      createdAt: 1,
      status: 'answered',
      decision: { value, source: 'local-owner-ui', decidedAt: 2 },
    })),
  }
  const status = {
    state: 'configured',
    configured: true,
    running: true,
    nodeId: 'pc-a',
    clusterId: 'cluster-1',
    voters: ['pc-a', 'pc-b'],
    workers: ['pc-b'],
    leaderId: 'pc-a',
    activeLeader: true,
    term: 2,
  }
  const adminStatus = {
    ...status,
    owners: [
      {
        credentialId: 'cred-1',
        publicKey: '{"version":1,"algorithm":-7,"jwk":{"kty":"EC"}}',
        rpId: 'localhost',
        origin: 'http://localhost:47823',
        addedAt: 1,
      },
    ],
    trustedNodes: [
      {
        nodeId: 'pc-b',
        publicKey: 'pk',
        fingerprint: 'fp',
        credentialId: 'node-cred',
        invitationId: 'inv',
        pairedAt: 1,
      },
    ],
    candidates: [],
    pendingPairings: [],
    revokedNodes: [],
  }
  const requestPeer = vi.fn()
  const runtime = {
    cluster: {
      status: vi.fn(() => status),
      adminStatus: vi.fn(() => adminStatus),
      isNodeTrusted: vi.fn(() => true),
      isNodeRevoked: vi.fn(() => false),
    },
    readModel,
    interactions: {
      handleApproval: vi.fn(),
      handleQuestion: vi.fn(),
    },
    requestPeer,
  }
  registerRemoteAgentsRoutes(ctx as never, runtime as never, owner as never)
  return { routes, runtime, owner, readModel, requestPeer, disposers }
}

function call(
  routes: Map<string, RegisteredRoute>,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const route = routes.get(path.split('?')[0] ?? path)
  if (route === undefined) throw new Error(`route not registered: ${path}`)
  return route.fetch(new Request(`http://localhost${path}`, init))
}

describe('remote agents Host HTTP routes', () => {
  it('serves activation state, cluster status and loopback owner status', async () => {
    const h = harness()
    const response = await call(h.routes, ROUTES.state)
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      configured: true,
      activation: 'configured',
      localNodeId: 'pc-a',
      owner: { state: 'running', origin: 'http://localhost:47823' },
    })
  })

  it('probes paired PCs, caches a last-known catalog and keeps the PC visible offline', async () => {
    const h = harness()
    const catalog = {
      nodeId: 'pc-b',
      workspaces: [{ id: 'ws-b', title: 'project', sessionIds: ['s-b'] }],
      sessions: [],
      subagents: [],
      generatedAt: 5,
    }
    h.requestPeer.mockResolvedValueOnce(catalog)
    const online = await call(h.routes, ROUTES.catalog)
    const onlineBody = (await online.json()) as {
      peers: { nodeId: string; reachable: boolean; catalog: unknown; lastContact: number }[]
    }
    expect(onlineBody.peers[0]).toMatchObject({ nodeId: 'pc-b', reachable: true, catalog })
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteCatalog,
      {},
      1500,
    )

    h.requestPeer.mockRejectedValueOnce(new Error('timeout'))
    const offline = await call(h.routes, ROUTES.catalog)
    const offlineBody = (await offline.json()) as {
      peers: {
        nodeId: string
        reachable: boolean
        catalog: unknown
        stale: boolean
        lastContact: number
      }[]
    }
    expect(offlineBody.peers[0]).toMatchObject({
      nodeId: 'pc-b',
      reachable: false,
      stale: true,
      catalog,
    })
    expect(offlineBody.peers[0]?.lastContact).toBeTypeOf('number')
  })

  it('reads local and remote sessions and addresses prompts and stops to the owning PC', async () => {
    const h = harness()
    const local = await call(h.routes, `${ROUTES.session}?node=local&sessionId=s1`)
    expect(local.status).toBe(200)
    expect(h.readModel.openSession).toHaveBeenCalledWith('s1', {})

    h.requestPeer.mockResolvedValueOnce({
      nodeId: 'pc-b',
      sessionId: 's2',
      title: 'Remote helper',
      history: [],
      cursor: 0,
      truncated: false,
      reset: false,
      capabilities: {},
      pendingInteractions: [],
      subagents: [],
      session: null,
    })
    const remote = await call(h.routes, `${ROUTES.session}?node=pc-b&sessionId=s2`)
    expect(remote.status).toBe(200)
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteSessionOpen,
      { sessionId: 's2' },
      4000,
    )

    h.requestPeer.mockResolvedValueOnce({ requestId: 'r1', sessionId: 's2', outcome: 'accepted' })
    const prompt = await call(h.routes, ROUTES.prompt, {
      method: 'POST',
      body: JSON.stringify({ node: 'pc-b', sessionId: 's2', text: 'hi', requestId: 'r1' }),
    })
    expect(prompt.status).toBe(200)
    expect(h.requestPeer).toHaveBeenLastCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remotePrompt,
      { sessionId: 's2', text: 'hi', requestId: 'r1' },
      10_000,
    )

    h.requestPeer.mockResolvedValueOnce({ requestId: 'r2', sessionId: 's2', outcome: 'accepted' })
    const stop = await call(h.routes, ROUTES.stop, {
      method: 'POST',
      body: JSON.stringify({ node: 'pc-b', sessionId: 's2', requestId: 'r2' }),
    })
    expect(stop.status).toBe(200)
    expect(h.requestPeer).toHaveBeenLastCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteStop,
      { sessionId: 's2', requestId: 'r2' },
      5000,
    )

    const offline = await call(h.routes, `${ROUTES.session}?node=pc-b&sessionId=s2`)
    expect(offline.status).toBe(200)
  })

  it('uses local owner authority for local decisions and requires proof for remote ones', async () => {
    const h = harness()
    const local = await call(h.routes, ROUTES.decision, {
      method: 'POST',
      body: JSON.stringify({ node: 'local', interactionId: 'i1', value: 'allowed-once' }),
    })
    expect(local.status).toBe(200)
    expect(h.readModel.decide).toHaveBeenCalledWith(
      'i1',
      'allowed-once',
      'local-owner-ui',
      expect.any(String),
    )

    const refused = await call(h.routes, ROUTES.decision, {
      method: 'POST',
      body: JSON.stringify({ node: 'pc-b', interactionId: 'i2', value: 'allowed-once' }),
    })
    expect(refused.status).toBe(403)
    await expect(refused.json()).resolves.toMatchObject({ error: { code: 'owner-proof-required' } })

    h.requestPeer.mockResolvedValueOnce({ id: 'i2', status: 'answered' })
    const proof = { version: 1, proofId: 'p1' }
    const remote = await call(h.routes, ROUTES.decision, {
      method: 'POST',
      body: JSON.stringify({
        node: 'pc-b',
        interactionId: 'i2',
        value: 'allowed-once',
        proof,
        requestId: 'decision-1',
      }),
    })
    expect(remote.status).toBe(200)
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteDecision,
      { interactionId: 'i2', value: 'allowed-once', proof, requestId: 'decision-1' },
      8000,
    )
  })

  it('begins a loopback assertion bound to the exact remote decision', async () => {
    const h = harness()
    const interaction = {
      id: 'i2',
      kind: 'approval',
      sessionId: 's2',
      requestId: 'i2',
      toolName: 'shell',
      callId: 'call-1',
      createdAt: 100,
      status: 'pending',
    }
    const response = await call(h.routes, ROUTES.ownerBegin, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'assertion',
        credentialId: 'cred-1',
        node: 'pc-b',
        interactionId: 'i2',
        interaction,
        value: 'allowed-once',
      }),
    })
    expect(response.status).toBe(200)
    const callArgs = h.owner.beginAssertion.mock.calls[0] as unknown as [
      {
        device: { credentialId: string }
        binding: { action: string; targetNode: string; payloadHash: string; requestId: string }
      },
    ]
    expect(callArgs[0].device.credentialId).toBe('cred-1')
    expect(callArgs[0].binding).toMatchObject({
      action: 'approval.answer',
      targetNode: 'pc-b',
      requestId: 'i2',
      sessionId: 's2',
      toolCallId: 'call-1',
    })
    expect(callArgs[0].binding.payloadHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reports malformed requests and missing sessions with explicit errors', async () => {
    const h = harness()
    const missing = await call(h.routes, ROUTES.session)
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'invalid-request' } })

    h.requestPeer.mockRejectedValueOnce(
      Object.assign(new Error('pc-b timed out'), { code: 'node-offline' }),
    )
    const remote = await call(h.routes, `${ROUTES.session}?node=pc-b&sessionId=s2`)
    expect(remote.status).toBe(503)
    await expect(remote.json()).resolves.toMatchObject({
      error: { code: 'node-offline', nodeId: 'pc-b' },
    })
  })

  it('returns addressed unknown/refused outcomes on uncertain delivery instead of false success', async () => {
    const h = harness()
    h.requestPeer.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'timeout' }))
    const prompt = await call(h.routes, ROUTES.prompt, {
      method: 'POST',
      body: JSON.stringify({ node: 'pc-b', sessionId: 's2', text: 'hi', requestId: 'r9' }),
    })
    expect(prompt.status).toBe(200)
    await expect(prompt.json()).resolves.toMatchObject({
      ok: true,
      outcome: {
        requestId: 'r9',
        sessionId: 's2',
        outcome: 'unknown',
        code: 'delivery-unknown',
      },
    })

    h.requestPeer.mockRejectedValueOnce(
      Object.assign(new Error('pc-b offline'), { code: 'node-offline' }),
    )
    const stop = await call(h.routes, ROUTES.stop, {
      method: 'POST',
      body: JSON.stringify({ node: 'pc-b', sessionId: 's1', requestId: 'r10' }),
    })
    expect(stop.status).toBe(200)
    await expect(stop.json()).resolves.toMatchObject({
      outcome: { requestId: 'r10', outcome: 'refused', code: 'node-offline' },
    })

    h.requestPeer.mockRejectedValueOnce(Object.assign(new Error('lost'), { code: 'timeout' }))
    const decision = await call(h.routes, ROUTES.decision, {
      method: 'POST',
      body: JSON.stringify({
        node: 'pc-b',
        interactionId: 'i9',
        value: 'allowed-once',
        proof: { version: 1 },
        requestId: 'd9',
      }),
    })
    expect(decision.status).toBe(200)
    await expect(decision.json()).resolves.toMatchObject({
      outcome: { requestId: 'd9', interactionId: 'i9', outcome: 'unknown' },
    })

    const failed = await call(h.routes, ROUTES.ownerFail, {
      method: 'POST',
      body: JSON.stringify({ requestId: 'verify-1', code: 'cancelled', message: 'cancelled' }),
    })
    expect(failed.status).toBe(200)
    expect(h.owner.failRequest).toHaveBeenCalledWith(
      'verify-1',
      'cancelled',
      'cancelled',
    )
  })
})
