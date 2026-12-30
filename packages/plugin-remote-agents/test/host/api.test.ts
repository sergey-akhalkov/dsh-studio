import { describe, expect, it, vi } from 'vitest'
import { ROUTES, registerRemoteAgentsRoutes } from '../../src/host/api.js'
import { LOCAL_OWNER_UI, membershipProofBinding } from '../../src/host/cluster.js'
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
    nodeId: 'pc-a',
    clusterId: 'cluster-1',
    profileId: 'default',
    instanceId: 'default',
    catalog: vi.fn(async () => ({
      nodeId: 'pc-a',
      profileId: 'default',
      instanceId: 'default',
      workspaces: [],
      sessions: [],
      subagents: [],
      generatedAt: 1,
    })),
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
    action: vi.fn(async (request: { requestId: string; sessionId?: string }) => ({
      requestId: request.requestId,
      sessionId: request.sessionId ?? '',
      outcome: 'accepted' as const,
      result: { sessionId: 'created-1' },
    })),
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
      peerEndpoint: vi.fn((nodeId: string) =>
        nodeId === 'pc-b' ? { host: '10.0.0.2', port: 7000 } : undefined,
      ),
      changeNodeRole: vi.fn(async () => adminStatus),
      denyPairingInvitation: vi.fn(),
    },
    readModel,
    interactions: {
      handleApproval: vi.fn(),
      handleQuestion: vi.fn(),
    },
    requestPeer,
    applyRootSessionOwnerCommand: vi.fn(async (command: unknown) => ({ applied: command })),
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
      15_000,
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
      { sessionId: 's2', nodeId: 'pc-b' },
      15_000,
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
      { sessionId: 's2', text: 'hi', requestId: 'r1', nodeId: 'pc-b' },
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
      { sessionId: 's2', requestId: 'r2', nodeId: 'pc-b' },
      5000,
    )

    h.requestPeer.mockRejectedValueOnce(
      Object.assign(new Error('pc-b offline'), { code: 'node-offline' }),
    )
    const offline = await call(h.routes, `${ROUTES.session}?node=pc-b&sessionId=s2`)
    expect(offline.status).toBe(503)
    await expect(offline.json()).resolves.toMatchObject({
      error: { code: 'node-offline', nodeId: 'pc-b' },
    })
  })

  it('routes general session actions locally or to the owning PC and maps transport failures to unknown', async () => {
    const h = harness()
    const local = await call(h.routes, ROUTES.action, {
      method: 'POST',
      body: JSON.stringify({
        node: 'local',
        action: 'create',
        requestId: 'a1',
        workspaceId: 'ws-1',
      }),
    })
    expect(local.status).toBe(200)
    expect(h.readModel.action).toHaveBeenCalledWith(
      expect.objectContaining({
        node: 'local',
        action: 'create',
        requestId: 'a1',
        workspaceId: 'ws-1',
      }),
    )

    h.requestPeer.mockResolvedValueOnce({
      requestId: 'a2',
      sessionId: 's2',
      outcome: 'accepted',
      result: { title: 'Renamed', seq: 4 },
    })
    const remote = await call(h.routes, ROUTES.action, {
      method: 'POST',
      body: JSON.stringify({
        node: 'pc-b',
        action: 'rename',
        requestId: 'a2',
        sessionId: 's2',
        title: 'Renamed',
      }),
    })
    expect(remote.status).toBe(200)
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteSessionAction,
      expect.objectContaining({
        node: 'pc-b',
        action: 'rename',
        requestId: 'a2',
        sessionId: 's2',
        title: 'Renamed',
      }),
      30_000,
    )

    h.requestPeer.mockRejectedValueOnce(new Error('connection reset'))
    const unknown = await call(h.routes, ROUTES.action, {
      method: 'POST',
      body: JSON.stringify({
        node: 'pc-b',
        action: 'rename',
        requestId: 'a3',
        sessionId: 's2',
        title: 'Again',
      }),
    })
    expect(unknown.status).toBe(200)
    await expect(unknown.json()).resolves.toMatchObject({
      ok: true,
      outcome: { requestId: 'a3', sessionId: 's2', outcome: 'unknown' },
    })

    for (const code of ['node-offline', 'node-revoked', 'address-mismatch']) {
      h.requestPeer.mockRejectedValueOnce(Object.assign(new Error(code), { code }))
      const refused = await call(h.routes, ROUTES.action, {
        method: 'POST',
        body: JSON.stringify({
          node: 'pc-b',
          action: 'rename',
          requestId: `refuse-${code}`,
          sessionId: 's2',
          title: 'No',
          instanceId: 'recreated-instance',
        }),
      })
      expect(refused.status).toBe(200)
      await expect(refused.json()).resolves.toMatchObject({
        ok: true,
        outcome: {
          requestId: `refuse-${code}`,
          sessionId: 's2',
          outcome: 'refused',
          code,
        },
      })
    }
    const mismatch = await call(h.routes, ROUTES.action, {
      method: 'POST',
      body: JSON.stringify({
        node: 'local',
        action: 'rename',
        requestId: 'a4',
        sessionId: 's1',
        title: 'Wrong instance',
        instanceId: 'old-instance',
      }),
    })
    expect(mismatch.status).toBe(409)
    await expect(mismatch.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'address-mismatch' },
    })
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
    expect(h.owner.failRequest).toHaveBeenCalledWith('verify-1', 'cancelled', 'cancelled')
  })

  it('resolves historical lead endpoints by stored node/profile/instance, not by current role', async () => {
    const h = harness()
    const row = (
      nodeId: string,
      sessionId: string,
      title: string,
      extra: Record<string, unknown>,
    ) => ({
      nodeId,
      sessionId,
      title,
      profileId: extra.profileId ?? 'desktop',
      instanceId: extra.instanceId ?? (nodeId === 'pc-a' ? 'instance-a' : 'instance-b'),
      status: 'completed',
      running: false,
      archived: false,
      attention: false,
      attentionCount: 0,
      ...extra,
    })
    const helper = row('pc-a', 'helper-1', 'Helper', {
      role: 'helper',
      leadSessionId: 'lead-old',
      leadNodeId: 'pc-a',
      leadProfileId: 'desktop',
      leadInstanceId: 'instance-a',
    })
    const oldLead = row('pc-a', 'lead-old', 'Old lead', {})
    const newLead = row('pc-a', 'lead-new', 'New lead', { role: 'lead' })
    const peerSameId = row('pc-b', 'lead-old', 'Peer with the same id', {
      instanceId: 'instance-b',
      role: 'lead',
    })
    h.readModel.catalog.mockResolvedValueOnce({
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'instance-a',
      workspaces: [],
      sessions: [helper, oldLead, newLead],
      subagents: [],
      generatedAt: 2,
    } as never)
    h.requestPeer.mockResolvedValueOnce({
      nodeId: 'pc-b',
      profileId: 'desktop',
      instanceId: 'instance-b',
      workspaces: [],
      sessions: [peerSameId],
      subagents: [],
      generatedAt: 2,
    } as never)

    const helperView = await call(h.routes, `${ROUTES.relations}?sessionId=helper-1`)
    expect(helperView.status).toBe(200)
    const helperBody = (await helperView.json()) as {
      kind: string
      rows: { nodeId: string; sessionId: string; title: string }[]
    }
    expect(helperBody.kind).toBe('helper')
    expect(helperBody.rows).toMatchObject([
      { nodeId: 'pc-a', sessionId: 'lead-old', title: 'Old lead' },
    ])

    // The replacement lead has no helpers yet; the historical lead keeps its helper relation.
    h.readModel.catalog.mockResolvedValue({
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'instance-a',
      workspaces: [],
      sessions: [helper, oldLead, newLead],
      subagents: [],
      generatedAt: 3,
    } as never)
    h.requestPeer.mockResolvedValue({
      nodeId: 'pc-b',
      profileId: 'desktop',
      instanceId: 'instance-b',
      workspaces: [],
      sessions: [peerSameId],
      subagents: [],
      generatedAt: 3,
    } as never)
    const newLeadView = await call(h.routes, `${ROUTES.relations}?sessionId=lead-new`)
    await expect(newLeadView.json()).resolves.toMatchObject({ kind: 'lead', rows: [] })
    const oldLeadView = await call(h.routes, `${ROUTES.relations}?sessionId=lead-old`)
    await expect(oldLeadView.json()).resolves.toMatchObject({
      kind: 'lead',
      rows: [expect.objectContaining({ sessionId: 'helper-1' })],
    })
  })

  it('shows decision context with the real session, question/answer and admin target', async () => {
    const h = harness()
    const interaction = {
      id: 'q-1',
      kind: 'question',
      sessionId: 'session-9',
      requestId: 'q-1',
      questions: [
        {
          id: 'q',
          question: 'Which branch?',
          options: [{ label: 'main' }, { label: 'feature' }],
        },
      ],
      createdAt: 100,
      status: 'pending',
    }
    const response = await call(h.routes, ROUTES.ownerBegin, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'assertion',
        credentialId: 'cred-1',
        node: 'pc-b',
        interactionId: 'q-1',
        interaction,
        value: { answers: [{ id: 'q', selected: ['main'] }] },
      }),
    })
    expect(response.status).toBe(200)
    const ownerCall = h.owner.beginAssertion.mock.calls[0] as unknown as [
      {
        context: {
          readonly title: string
          readonly action: string
          readonly targetNode: string
          readonly sessionId?: string
          readonly interactionId?: string
          readonly requestId?: string
          readonly question?: string
          readonly answer?: string
        }
      },
    ]
    expect(ownerCall[0].context).toMatchObject({
      action: 'Answer question',
      targetNode: 'pc-b',
      sessionId: 'session-9',
      interactionId: 'q-1',
      requestId: 'q-1',
    })
    expect(ownerCall[0].context.question).toContain('Which branch?')
    expect(ownerCall[0].context.answer).toContain('q: main')

    const revoked = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      body: JSON.stringify({ action: 'revoke', credentialId: 'cred-1', nodeId: 'pc-b' }),
    })
    expect(revoked.status).toBe(200)
    const adminCall = h.owner.beginAssertion.mock.calls[1] as unknown as [
      { context: { title: string; detail: string; targetNode: string } },
    ]
    expect(adminCall[0].context).toMatchObject({
      detail: 'Target: pc-b',
      targetNode: 'pc-b',
    })
    expect(adminCall[0].context.title).toContain('pc-a')
  })

  it('keeps long/multiple questions and opposite answers distinguishable with interaction ids', async () => {
    const h = harness()
    const longQuestion = `Choose the deployment target carefully: ${'details '.repeat(80)}`
    const ask = async (interactionId: string, answer: string) => {
      const interaction = {
        id: interactionId,
        kind: 'question',
        sessionId: 'session-9',
        requestId: `request-${interactionId}`,
        questions: [
          { id: 'q1', question: longQuestion, options: [{ label: answer }] },
          { id: 'q2', question: 'Confirm the rollout order?', options: [{ label: 'serial' }] },
        ],
        createdAt: 100,
        status: 'pending',
      }
      const response = await call(h.routes, ROUTES.ownerBegin, {
        method: 'POST',
        body: JSON.stringify({
          kind: 'assertion',
          credentialId: 'cred-1',
          node: 'pc-b',
          interactionId,
          interaction,
          value: {
            answers: [
              { id: 'q1', selected: [answer] },
              { id: 'q2', selected: ['serial'] },
            ],
          },
        }),
      })
      expect(response.status).toBe(200)
    }
    await ask('interaction-yes', 'yes')
    await ask('interaction-no', 'no')
    const contexts = h.owner.beginAssertion.mock.calls.map(
      (entry) =>
        (
          entry as unknown as [
            { context: { interactionId: string; question: string; answer: string } },
          ]
        )[0].context,
    )
    expect(contexts).toHaveLength(2)
    expect(contexts[0]).toMatchObject({ interactionId: 'interaction-yes' })
    expect(contexts[1]).toMatchObject({ interactionId: 'interaction-no' })
    expect(contexts[0]?.question).toBe(`- ${longQuestion}\n- Confirm the rollout order?`)
    expect(contexts[0]?.question.length).toBeGreaterThan(500)
    expect(contexts[0]?.answer).toContain('q1: yes')
    expect(contexts[1]?.answer).toContain('q1: no')
    expect(contexts[0]).not.toEqual(contexts[1])
  })

  it('binds role-change proofs to each membership step and known node endpoint', async () => {
    const h = harness()
    const addVoter = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      body: JSON.stringify({ action: 'voter.add', credentialId: 'cred-1', nodeId: 'pc-b' }),
    })
    expect(addVoter.status).toBe(200)
    const removeWorker = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      body: JSON.stringify({ action: 'worker.remove', credentialId: 'cred-1', nodeId: 'pc-b' }),
    })
    expect(removeWorker.status).toBe(200)
    const calls = h.owner.beginAssertion.mock.calls.map(
      (entry) =>
        (
          entry as unknown as [
            {
              binding: ReturnType<typeof membershipProofBinding>
              context: { targetNode: string }
            },
          ]
        )[0],
    )
    expect(calls[0]?.binding).toEqual(
      membershipProofBinding('cluster-1', {
        kind: 'voter.add',
        nodeId: 'pc-b',
        endpoint: { host: '10.0.0.2', port: 7000 },
      }),
    )
    expect(calls[1]?.binding).toEqual(
      membershipProofBinding('cluster-1', { kind: 'worker.remove', nodeId: 'pc-b' }),
    )
    expect(calls[0]?.context.targetNode).toBe('pc-b')
    expect(calls[1]?.context.targetNode).toBe('pc-b')
  })

  it('refuses a voter promotion when the trusted node endpoint is unknown', async () => {
    const h = harness()
    h.runtime.cluster.peerEndpoint.mockReturnValueOnce(undefined)
    const response = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      body: JSON.stringify({ action: 'voter.add', credentialId: 'cred-1', nodeId: 'pc-b' }),
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid-request' },
    })
  })

  it('applies a trusted node role change with the proof map and resolved endpoint', async () => {
    const h = harness()
    const proofs = { 'worker.add': { proofId: 'role-proof' } }
    const response = await call(h.routes, ROUTES.admin, {
      method: 'POST',
      body: JSON.stringify({
        action: 'node.role',
        nodeId: 'pc-b',
        role: 'both',
        proofs,
      }),
    })
    expect(response.status).toBe(200)
    expect(h.runtime.cluster.changeNodeRole).toHaveBeenCalledWith(
      LOCAL_OWNER_UI,
      'pc-b',
      'both',
      proofs,
      { host: '10.0.0.2', port: 7000 },
    )
  })

  it('denies a pending pairing through the admin route without adding trust', async () => {
    const h = harness()
    const response = await call(h.routes, ROUTES.admin, {
      method: 'POST',
      body: JSON.stringify({ action: 'pair.deny', invitationId: 'inv-1' }),
    })
    expect(response.status).toBe(200)
    expect(h.runtime.cluster.denyPairingInvitation).toHaveBeenCalledWith(LOCAL_OWNER_UI, 'inv-1')
  })

  it('resolves relations by full remote session address even when a local session shares the id', async () => {
    const h = harness()
    const row = (nodeId: string, sessionId: string, extra: Record<string, unknown>) => ({
      nodeId,
      clusterId: 'cluster-1',
      profileId: 'default',
      instanceId: 'default',
      sessionId,
      title: sessionId,
      status: 'active',
      running: false,
      archived: false,
      attention: false,
      attentionCount: 0,
      ...extra,
    })
    const sharedId = 'shared-session'
    h.readModel.catalog.mockResolvedValueOnce({
      nodeId: 'pc-a',
      profileId: 'default',
      instanceId: 'default',
      workspaces: [],
      sessions: [
        row('pc-a', sharedId, { role: 'lead' }),
        row('pc-a', 'local-helper', {
          role: 'helper',
          leadSessionId: sharedId,
          leadNodeId: 'pc-a',
          leadProfileId: 'default',
          leadInstanceId: 'default',
        }),
      ],
      subagents: [],
      generatedAt: 1,
    } as never)
    h.requestPeer.mockResolvedValueOnce({
      nodeId: 'pc-b',
      clusterId: 'cluster-1',
      profileId: 'default',
      instanceId: 'default',
      workspaces: [],
      sessions: [
        row('pc-b', sharedId, { role: 'lead' }),
        row('pc-b', 'remote-helper', {
          role: 'helper',
          leadSessionId: sharedId,
          leadNodeId: 'pc-b',
          leadProfileId: 'default',
          leadInstanceId: 'default',
        }),
      ],
      subagents: [],
      generatedAt: 1,
    } as never)
    const response = await call(
      h.routes,
      `${ROUTES.relations}?sessionId=${sharedId}&node=pc-b&profileId=default&instanceId=default`,
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      kind: 'lead',
      rows: [
        expect.objectContaining({
          nodeId: 'pc-b',
          sessionId: 'remote-helper',
          profileId: 'default',
        }),
      ],
    })
  })

  it('rejects a session read when the selected Host profile changed', async () => {
    const h = harness()
    const localMismatch = await call(
      h.routes,
      `${ROUTES.session}?node=local&sessionId=s1&profileId=other`,
    )
    expect(localMismatch.status).toBe(409)
    await expect(localMismatch.json()).resolves.toMatchObject({
      error: { code: 'address-mismatch' },
    })

    h.requestPeer.mockResolvedValueOnce({
      nodeId: 'pc-b',
      clusterId: 'cluster-1',
      profileId: 'new-profile',
      instanceId: 'default',
      sessionId: 's2',
      title: 'Wrong profile',
      history: [],
      cursor: 0,
      truncated: false,
      reset: false,
      capabilities: {},
      pendingInteractions: [],
      subagents: [],
      session: null,
    })
    const remoteMismatch = await call(
      h.routes,
      `${ROUTES.session}?node=pc-b&sessionId=s2&profileId=old-profile`,
    )
    expect(remoteMismatch.status).toBe(409)
    await expect(remoteMismatch.json()).resolves.toMatchObject({
      error: { code: 'address-mismatch' },
    })
    expect(h.requestPeer).toHaveBeenLastCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.remoteSessionOpen,
      { sessionId: 's2', nodeId: 'pc-b', profileId: 'old-profile' },
      15_000,
    )
  })
})

describe('remote agents console-free onboarding routes', () => {
  it('dispatches discovery, join, approval and denial actions to the onboarding coordinator', async () => {
    const h = harness()
    const unavailable = {
      active: false,
      stage: 'idle',
      scanning: false,
    }
    const onboarding = {
      joinStatus: vi.fn(() => ({ active: false, stage: 'idle', scanning: false })),
      joinTargetsView: vi.fn(() => [
        {
          nodeId: 'pc-a',
          label: 'Studio PC',
          host: '127.0.0.1',
          port: 5000,
          joinPort: 5001,
          publicKey: 'pk',
          seenAt: 1,
        },
      ]),
      admissionViews: vi.fn(() => []),
      startScan: vi.fn(async () => ({ ...unavailable, stage: 'scanning', scanning: true })),
      stopScan: vi.fn(async () => unavailable),
      requestJoin: vi.fn(async () => ({
        active: true,
        stage: 'requested',
        scanning: false,
        invitationId: 'inv-1',
        code: 'ABCD-1234',
      })),
      confirmJoin: vi.fn(async () => ({
        active: true,
        stage: 'awaiting-approval',
        scanning: false,
        invitationId: 'inv-1',
      })),
      pollJoin: vi.fn(async () => ({
        active: true,
        stage: 'syncing',
        scanning: false,
        invitationId: 'inv-1',
      })),
      cancelJoin: vi.fn(() => unavailable),
      approveJoin: vi.fn(async () => ({
        active: false,
        stage: 'joined',
        scanning: false,
        invitationId: 'inv-1',
      })),
      denyJoin: vi.fn(async () => undefined),
      approvalTarget: vi.fn((invitationId: string) =>
        invitationId === 'inv-1'
          ? { nodeId: 'pc-b', endpoint: { host: '127.0.0.1', port: 5555 } }
          : undefined,
      ),
    }
    ;(h.runtime as unknown as { onboarding: typeof onboarding }).onboarding = onboarding

    const stateResponse = await call(h.routes, ROUTES.state)
    await expect(stateResponse.json()).resolves.toMatchObject({
      ok: true,
      join: { stage: 'idle', active: false, scanning: false },
      joinTargets: [{ nodeId: 'pc-a', joinPort: 5001 }],
      joinAdmissions: [],
    })

    const post = async (body: Record<string, unknown>) =>
      await call(h.routes, ROUTES.admin, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

    await expect(
      (
        await call(h.routes, ROUTES.admin, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'join.scan' }),
        })
      ).json(),
    ).resolves.toMatchObject({ ok: true, join: { stage: 'scanning' } })
    expect(onboarding.startScan).toHaveBeenCalledTimes(1)

    await expect(
      post({ action: 'join.request', targetNodeId: 'pc-a' }).then((r) => r.json()),
    ).resolves.toMatchObject({ ok: true, join: { code: 'ABCD-1234' } })
    expect(onboarding.requestJoin).toHaveBeenCalledWith('pc-a')

    await expect(
      post({ action: 'join.confirm', code: 'ABCD-1234' }).then((r) => r.json()),
    ).resolves.toMatchObject({ ok: true, join: { stage: 'awaiting-approval' } })
    expect(onboarding.confirmJoin).toHaveBeenCalledWith('ABCD-1234')

    await expect(post({ action: 'join.poll' }).then((r) => r.json())).resolves.toMatchObject({
      ok: true,
      join: { stage: 'syncing' },
    })
    expect(onboarding.pollJoin).toHaveBeenCalledTimes(1)

    await expect(post({ action: 'join.cancel' }).then((r) => r.json())).resolves.toMatchObject({
      ok: true,
      join: { stage: 'idle' },
    })
    expect(onboarding.cancelJoin).toHaveBeenCalledTimes(1)

    await expect(
      post({
        action: 'pair.approve',
        invitationId: 'inv-1',
        code: 'ABCD-1234',
        proof: { proofId: 'p1' },
      }).then((r) => r.json()),
    ).resolves.toMatchObject({ ok: true, join: { stage: 'joined' } })
    expect(onboarding.approveJoin).toHaveBeenCalledWith('inv-1', 'ABCD-1234', { proofId: 'p1' })

    await expect(
      post({ action: 'pair.deny', invitationId: 'inv-1' }).then((r) => r.json()),
    ).resolves.toMatchObject({ ok: true })
    expect(onboarding.denyJoin).toHaveBeenCalledWith('inv-1')

    const begin = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'join.approve',
        credentialId: 'cred-1',
        invitationId: 'inv-1',
      }),
    })
    expect(begin.status).toBe(200)
    expect(onboarding.approvalTarget).toHaveBeenCalledWith('inv-1')
  })

  it('requires owner proof for session-tools grant commands and relays verified commands to the owning Host', async () => {
    const h = harness()
    const command = { kind: 'revoke', sessionId: 's1' }
    const postCommand = (body: Record<string, unknown>): Promise<Response> =>
      call(h.routes, ROUTES.sessionTools, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const missing = await postCommand({ command })
    expect(missing.status).toBe(403)
    await expect(missing.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'owner-proof-required' },
    })
    expect(h.runtime.applyRootSessionOwnerCommand).not.toHaveBeenCalled()

    const local = await postCommand({ command, proof: { proofId: 'proof-1' } })
    expect(local.status).toBe(200)
    await expect(local.json()).resolves.toMatchObject({
      ok: true,
      nodeId: 'pc-a',
      result: { applied: command },
    })
    expect(h.runtime.applyRootSessionOwnerCommand).toHaveBeenCalledWith(command, {
      proofId: 'proof-1',
    })

    h.requestPeer.mockResolvedValueOnce({ applied: command })
    const remote = await postCommand({ node: 'pc-b', command, proof: { proofId: 'proof-2' } })
    expect(remote.status).toBe(200)
    await expect(remote.json()).resolves.toMatchObject({
      ok: true,
      nodeId: 'pc-b',
      result: { applied: command },
    })
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-b',
      REMOTE_AGENTS_RPC_METHODS.rootSessionOwnerCommand,
      { command, proof: { proofId: 'proof-2' } },
      8_000,
    )
    const begin = await call(h.routes, ROUTES.adminBegin, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'sessionTools.command',
        credentialId: 'cred-1',
        node: 'pc-b',
        command,
      }),
    })
    expect(begin.status).toBe(200)
    await expect(begin.json()).resolves.toMatchObject({
      ok: true,
      handle: expect.any(Object),
    })
  })
})
