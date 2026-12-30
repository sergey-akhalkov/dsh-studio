import type { OwnerConsentService } from './owner-consent.js'
import {
  OWNER_ACCESS_PATH,
  OWNER_ACCESS_REVOKE_PATH,
  type OwnerAccessResponse,
  type OwnerAccessRevokeResponse,
} from './types.js'

export interface ConnectionFetchRouteLike {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

export interface ConnectionFetchRegistryLike {
  register(route: ConnectionFetchRouteLike): unknown
}

export interface ConnectionLike {
  readonly fetch?: ConnectionFetchRegistryLike
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function sessionIdOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 256) return undefined
  return trimmed
}

export function ownerAccessRoutes(
  consent: OwnerConsentService,
): readonly ConnectionFetchRouteLike[] {
  return [
    {
      path: OWNER_ACCESS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (request.method !== 'GET') return json(405, { ok: false, error: 'method-not-allowed' })
        const url = new URL(request.url)
        const values = url.searchParams.getAll('sessionId')
        const keys = [...url.searchParams.keys()]
        const sessionId =
          keys.every((key) => key === 'sessionId') && values.length === 1
            ? sessionIdOf(values[0])
            : undefined
        if (sessionId === undefined) {
          return json(400, { ok: false, error: 'invalid-request' })
        }
        const body: OwnerAccessResponse = { ok: true, grant: consent.view(sessionId) }
        return json(200, body)
      },
    },
    {
      path: OWNER_ACCESS_REVOKE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (request.method !== 'POST') return json(405, { ok: false, error: 'method-not-allowed' })
        let body: unknown
        try {
          body = await request.json()
        } catch {
          return json(400, { ok: false, error: 'invalid-request' })
        }
        if (!isRecord(body) || Object.keys(body).some((key) => key !== 'sessionId')) {
          return json(400, { ok: false, error: 'invalid-request' })
        }
        const sessionId = sessionIdOf(body.sessionId)
        if (sessionId === undefined) {
          return json(400, { ok: false, error: 'invalid-request' })
        }
        const response: OwnerAccessRevokeResponse = { ok: true, revoked: consent.revoke(sessionId) }
        return json(200, response)
      },
    },
  ]
}

export function registerOwnerAccessRoutes(
  connection: ConnectionLike | undefined,
  consent: OwnerConsentService,
): () => void {
  const registry = connection?.fetch
  if (registry === undefined || typeof registry.register !== 'function') return () => undefined
  const disposers = ownerAccessRoutes(consent).map((route) => registry.register(route))
  return () => {
    for (const disposer of disposers) {
      if (typeof disposer === 'function') void disposer()
    }
  }
}
