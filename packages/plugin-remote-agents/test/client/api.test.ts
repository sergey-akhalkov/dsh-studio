import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  adminAction,
  beginAdminAssertion,
  beginOwnerAssertion,
  decideInteraction,
  failOwnerRequest,
  fetchHostState,
  fetchRelations,
  fetchSession,
  promptSession,
  stopSession,
} from '../../src/client/api.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('remote-agents Client Host API', () => {
  it('maps Host state, catalog and session reads over the plugin routes', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init === undefined ? {} : { init }) })
      if (url.endsWith('/state')) {
        return jsonResponse({
          ok: true,
          configured: true,
          activation: 'configured',
          localNodeId: 'pc-a',
          cluster: { nodeId: 'pc-a' },
          owner: { state: 'running', origin: 'http://localhost:47823', rpId: 'localhost' },
        })
      }
      if (url.includes('/session?')) return jsonResponse({ ok: true, result: { sessionId: 's1' } })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchHostState()).resolves.toMatchObject({
      loaded: true,
      configured: true,
      localNodeId: 'pc-a',
    })
    expect(calls[0]?.url).toBe('/api/plugins/dsh-studio-remote-agents/state')
    await expect(fetchSession('pc-b', 's 1', 7)).resolves.toMatchObject({ sessionId: 's1' })
    expect(calls[1]?.url).toBe(
      '/api/plugins/dsh-studio-remote-agents/session?node=pc-b&sessionId=s+1&afterSeq=7',
    )
  })

  it('posts addressed commands and keeps explicit outcomes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/prompt')) {
        return jsonResponse({
          ok: true,
          nodeId: 'pc-b',
          outcome: {
            requestId: 'r1',
            sessionId: 's1',
            outcome: 'unknown',
            code: 'delivery-unknown',
          },
        })
      }
      if (url.endsWith('/stop')) {
        return jsonResponse({
          ok: true,
          nodeId: 'pc-b',
          outcome: { requestId: 'r2', sessionId: 's1', outcome: 'accepted' },
        })
      }
      if (url.endsWith('/decision')) {
        return jsonResponse({ ok: true, nodeId: 'pc-b', outcome: { outcome: 'unknown' } })
      }
      if (url.endsWith('/owner/fail')) return jsonResponse({ ok: true })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(promptSession('pc-b', 's1', 'run tests', 'r1')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    await expect(stopSession('pc-b', 's1', 'r2')).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(
      decideInteraction('pc-b', 'i1', 'allowed-once', { version: 1 }, 'decision-1'),
    ).rejects.toBeInstanceOf(ApiError)
    const decisionCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/decision'))
    const decisionBody = decisionCall
      ? (decisionCall as unknown as [string, RequestInit])[1].body
      : undefined
    expect(JSON.parse(String(decisionBody))).toMatchObject({
      node: 'pc-b',
      interactionId: 'i1',
      value: 'allowed-once',
      requestId: 'decision-1',
    })
    await expect(failOwnerRequest('req-1', 'cancelled', 'owner cancelled')).resolves.toBeUndefined()
  })

  it('reports API errors with code and node and begins owner/admin ceremonies', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/relations')) {
        return jsonResponse(
          {
            ok: false,
            error: { code: 'node-offline', message: 'pc-b timed out', nodeId: 'pc-b' },
          },
          503,
        )
      }
      if (url.endsWith('/owner/begin')) {
        return jsonResponse({
          ok: true,
          handle: {
            requestId: 'verify-1',
            url: 'http://localhost:47823/?request=verify-1',
            expiresAt: 10,
          },
        })
      }
      if (url.endsWith('/admin/begin') || url.endsWith('/admin')) {
        return jsonResponse({
          ok: true,
          handle: { requestId: 'verify-2', url: 'x', expiresAt: 10 },
        })
      }
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const error = await fetchRelations('s1').catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ code: 'node-offline', nodeId: 'pc-b' })

    await expect(
      beginOwnerAssertion({
        credentialId: 'cred-1',
        interactionId: 'i1',
        node: 'pc-b',
        value: 'allowed-once',
        interaction: {
          id: 'i1',
          kind: 'approval',
          sessionId: 's1',
          requestId: 'i1',
          createdAt: 1,
          status: 'pending',
        },
      }),
    ).resolves.toMatchObject({ requestId: 'verify-1' })
    await expect(
      beginAdminAssertion({
        action: 'owner.remove',
        credentialId: 'cred-1',
        targetCredentialId: 'cred-2',
      }),
    ).resolves.toMatchObject({ requestId: 'verify-2' })
    await expect(adminAction({ action: 'disable' })).resolves.toMatchObject({ ok: true })
    const ownerCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/owner/begin'))
    const ownerBody = ownerCall
      ? (ownerCall as unknown as [string, RequestInit])[1].body
      : undefined
    expect(JSON.parse(String(ownerBody))).toMatchObject({
      kind: 'assertion',
      credentialId: 'cred-1',
      node: 'pc-b',
      interactionId: 'i1',
      value: 'allowed-once',
    })
  })

  it('addresses relation queries to the remote node, profile and instance', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      jsonResponse({ ok: true, kind: 'none', rows: [] }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      fetchRelations('s 1', {
        nodeId: 'pc-b',
        profileId: 'desktop',
        instanceId: 'instance-b',
      }),
    ).resolves.toEqual({ kind: 'none', rows: [] })
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/plugins/dsh-studio-remote-agents/relations?sessionId=s+1&node=pc-b&profileId=desktop&instanceId=instance-b',
    )
  })

  it('forwards the composite address with session reads, prompts and stops', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/session?')) return jsonResponse({ ok: true, result: { sessionId: 's1' } })
      if (url.endsWith('/prompt') || url.endsWith('/stop')) {
        const body = JSON.parse(String(init?.body)) as { requestId: string }
        return jsonResponse({
          ok: true,
          outcome: { requestId: body.requestId, outcome: 'accepted' },
        })
      }
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const address = {
      clusterId: 'cluster-1',
      profileId: 'desktop',
      instanceId: 'instance-b',
    }
    await fetchSession('pc-b', 's 1', 4, address)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/plugins/dsh-studio-remote-agents/session?node=pc-b&sessionId=s+1&afterSeq=4&clusterId=cluster-1&profileId=desktop&instanceId=instance-b',
    )
    await promptSession('pc-b', 's1', 'hi', 'request-1', address)
    await stopSession('pc-b', 's1', 'request-2', address)
    const bodyAt = (index: number): Record<string, unknown> =>
      JSON.parse(
        String((fetchMock.mock.calls[index]?.[1] as RequestInit | undefined)?.body),
      ) as Record<string, unknown>
    expect(bodyAt(1)).toMatchObject({
      node: 'pc-b',
      sessionId: 's1',
      requestId: 'request-1',
      ...address,
    })
    expect(bodyAt(2)).toMatchObject({
      node: 'pc-b',
      sessionId: 's1',
      requestId: 'request-2',
      ...address,
    })
  })
})
