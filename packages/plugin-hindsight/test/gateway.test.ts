import { describe, expect, it, vi } from 'vitest'
import {
  type GatewayHttpRequest,
  type GatewayHttpResponse,
  type GatewayOwnership,
  isAllowlistedMemoryRoute,
  LoopbackMemoryGateway,
  MemoryGateway,
} from '../lib/index.js'

const encoder = new TextEncoder()

function jsonResponse(body: unknown, status = 200): GatewayHttpResponse {
  return {
    status,
    headers: {
      'content-type': 'application/json',
      'set-cookie': 'synthetic-cookie',
      etag: 'memory-tag',
    },
    body: encoder.encode(JSON.stringify(body)),
  }
}

async function bodyJson(
  response: GatewayHttpResponse | Response,
): Promise<Record<string, unknown>> {
  const text =
    response instanceof Response ? await response.text() : new TextDecoder().decode(response.body)
  return JSON.parse(text) as Record<string, unknown>
}

describe('Hindsight loopback memory gateway', () => {
  it('serves only allowlisted memory routes from loopback and forwards without credential headers', async () => {
    const ownership: GatewayOwnership = {
      writerNodeId: 'pc-1',
      generation: 4,
      localIsWriter: true,
    }
    const resolveOwnership = vi.fn(() => ({ ...ownership }))
    const forwardLocal = vi.fn(async (request: GatewayHttpRequest) => jsonResponse({ request }))
    const gateway = new LoopbackMemoryGateway({
      port: 0,
      resolveOwnership,
      forwardLocal,
      maxBodyBytes: 1024,
    })
    const url = await gateway.start()
    try {
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u)
      expect(gateway.address?.host).toBe('127.0.0.1')
      const response = await fetch(`${url}/v1/default/banks/demo/memories/recall`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer synthetic-authorization',
          'x-request-id': 'req-1',
        },
        body: JSON.stringify({ query: 'hello' }),
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(response.headers.get('etag')).toBe('memory-tag')
      const forwarded = forwardLocal.mock.calls[0]?.[0]
      expect(forwarded?.path).toBe('/v1/default/banks/demo/memories/recall')
      expect(forwarded?.headers).toEqual({
        accept: '*/*',
        'content-type': 'application/json',
        'x-request-id': 'req-1',
      })
      expect(resolveOwnership).toHaveBeenCalledTimes(2)

      const denied = await fetch(`${url}/v1/default/admin/config`, { method: 'GET' })
      expect(denied.status).toBe(404)
      expect(await bodyJson(denied)).toMatchObject({
        error: { code: 'route-not-allowed' },
      })
      expect(forwardLocal).toHaveBeenCalledTimes(1)
      const tooLarge = await fetch(`${url}/v1/default/banks/demo/memories`, {
        method: 'POST',
        body: 'x'.repeat(2048),
      })
      expect(tooLarge.status).toBe(413)
      expect(forwardLocal).toHaveBeenCalledTimes(1)
    } finally {
      await gateway.stop()
    }
  })

  it('returns unavailable instead of a success body when ownership changes during a local call', async () => {
    let ownership: GatewayOwnership = {
      writerNodeId: 'pc-1',
      generation: 7,
      localIsWriter: true,
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gateway = new MemoryGateway({
      resolveOwnership: () => ownership,
      forwardLocal: async () => {
        await gate
        return jsonResponse({ saved: true })
      },
    })
    const pending = gateway.handleLocalRequest({
      method: 'POST',
      path: '/v1/default/banks/demo/memories',
      headers: { 'content-type': 'application/json' },
      body: encoder.encode('{}'),
    })
    await Promise.resolve()
    ownership = { ...ownership, generation: 8 }
    release()
    const result = await pending
    expect(result.status).toBe(503)
    expect(await bodyJson(result)).toMatchObject({
      ok: false,
      error: { code: 'ownership-changed' },
    })
    expect(new TextDecoder().decode(result.body)).not.toContain('saved')
  })

  it('routes non-writer requests to the current writer and rejects stale generations and untrusted peers', async () => {
    let ownership: GatewayOwnership = {
      writerNodeId: 'pc-1',
      generation: 3,
      localIsWriter: false,
    }
    const forwardLocal = vi.fn(async () => jsonResponse({ local: true }))
    const callCurrentWriter = vi.fn(
      async (_writer: string, _generation: number, request: GatewayHttpRequest) => {
        ownership = { ...ownership, localIsWriter: true, writerNodeId: 'pc-1', generation: 4 }
        return jsonResponse({ via: 'mesh', request })
      },
    )
    const gateway = new MemoryGateway({
      resolveOwnership: () => ownership,
      forwardLocal,
      callCurrentWriter,
    })
    const local = await gateway.handleLocalRequest({
      method: 'POST',
      path: '/v1/default/banks/demo/memories',
      body: encoder.encode('{}'),
    })
    expect(local.status).toBe(503)
    expect(await bodyJson(local)).toMatchObject({ error: { code: 'ownership-changed' } })
    expect(callCurrentWriter).toHaveBeenCalledWith(
      'pc-1',
      3,
      expect.objectContaining({ path: expect.any(String) }),
    )

    // Writer RPC from an unpaired or revoked peer is rejected before any Hindsight call.
    ownership = { writerNodeId: 'pc-1', generation: 4, localIsWriter: true }
    const verifyPeer = vi.fn((peer: string) => {
      if (peer !== 'trusted-pc') throw Object.assign(new Error('revoked'), { code: 'not-trusted' })
    })
    const writer = new MemoryGateway({
      resolveOwnership: () => ownership,
      forwardLocal,
      verifyPeer,
    })
    const untrusted = await writer.handleWriterRpc(
      {
        writerNodeId: 'pc-1',
        generation: 4,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'revoked-pc',
    )
    expect(untrusted.status).toBe(403)
    expect(untrusted.error?.code).toBe('not-trusted')
    expect(forwardLocal).not.toHaveBeenCalled()

    const stale = await writer.handleWriterRpc(
      {
        writerNodeId: 'pc-1',
        generation: 3,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'trusted-pc',
    )
    expect(stale.status).toBe(409)
    expect(stale.error?.code).toBe('stale-generation')
    expect(forwardLocal).not.toHaveBeenCalled()

    const accepted = await writer.handleWriterRpc(
      {
        writerNodeId: 'pc-1',
        generation: 4,
        request: { method: 'GET', path: '/v1/default/banks/demo/config' },
      },
      'trusted-pc',
    )
    expect(accepted.status).toBe(200)
    expect(forwardLocal).toHaveBeenCalledTimes(1)
  })

  it('fences a writer RPC that loses ownership mid-call', async () => {
    let ownership: GatewayOwnership = {
      writerNodeId: 'pc-1',
      generation: 9,
      localIsWriter: true,
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const writer = new MemoryGateway({
      resolveOwnership: () => ownership,
      verifyPeer: () => undefined,
      forwardLocal: async () => {
        await gate
        return jsonResponse({ remembered: true })
      },
    })
    const pending = writer.handleWriterRpc(
      {
        writerNodeId: 'pc-1',
        generation: 9,
        request: { method: 'POST', path: '/v1/default/banks/demo/memories' },
      },
      'trusted-pc',
    )
    await Promise.resolve()
    ownership = { ...ownership, localIsWriter: false }
    release()
    const result = await pending
    expect(result.status).toBe(503)
    expect(result.error?.code).toBe('ownership-changed')
    expect(new TextDecoder().decode(result.body)).not.toContain('remembered')
  })

  it('keeps administrative, transfer and webhook routes out of the memory allowlist', () => {
    expect(isAllowlistedMemoryRoute('GET', '/v1/version')).toBe(true)
    expect(isAllowlistedMemoryRoute('GET', '/health')).toBe(true)
    expect(isAllowlistedMemoryRoute('POST', '/v1/default/banks/demo/memories')).toBe(true)
    expect(isAllowlistedMemoryRoute('POST', '/v1/default/banks/demo/memories/recall')).toBe(true)
    expect(isAllowlistedMemoryRoute('POST', '/v1/default/banks/demo/reflect')).toBe(true)
    expect(isAllowlistedMemoryRoute('GET', '/v1/default/banks/demo/knowledge-base/tree')).toBe(true)
    expect(isAllowlistedMemoryRoute('GET', '/v1/default/banks/demo/config')).toBe(true)
    expect(isAllowlistedMemoryRoute('GET', '/v1/default/banks/demo/operations')).toBe(true)
    expect(isAllowlistedMemoryRoute('GET', '/v1/default/banks/demo/transfer/export')).toBe(false)
    expect(isAllowlistedMemoryRoute('POST', '/v1/default/banks/demo/webhooks')).toBe(false)
    expect(isAllowlistedMemoryRoute('DELETE', '/v1/default/banks/demo')).toBe(false)
    expect(isAllowlistedMemoryRoute('GET', '/v1/default/admin/config')).toBe(false)
    expect(isAllowlistedMemoryRoute('TRACE', '/v1/default/banks/demo/config')).toBe(false)
  })
})
