import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import * as SessionToolsPlugin from '../../src/host/index.js'
import {
  type ConnectionFetchRouteLike,
  ownerAccessRoutes,
  registerOwnerAccessRoutes,
} from '../../src/host/owner-access.js'
import { OwnerConsentService } from '../../src/host/owner-consent.js'
import type { SessionToolsHost } from '../../src/host/session-tools.js'
import {
  OWNER_ACCESS_PATH,
  OWNER_ACCESS_REVOKE_PATH,
  type OwnerAccessResponse,
  type OwnerAccessRevokeResponse,
  type OwnerGrantRequest,
  ROOT_SESSION_OPERATIONS,
} from '../../src/host/types.js'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function limits(overrides: Partial<OwnerGrantRequest> = {}): OwnerGrantRequest {
  return {
    sessionId: 'session-a',
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 3,
    maxSpawnsPerMinute: 3,
    remainingDepth: 0,
    expiresAt: 1_600_000,
    campaign: 'owner-consent',
    ...overrides,
  }
}

function makeDirectHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'owner-access-'))
  dirs.push(dir)
  const clock = 1_000_000
  const authority = new SessionSpawnAuthority({
    now: () => clock,
    managedChildrenPath: join(dir, 'managed-children.json'),
  })
  const host = {
    sessionBinding: async (sessionId: string) => ({
      sessionId,
      createdAt: clock,
      workspaceId: 'ws1',
    }),
    resolveConsentTarget: async (input: { nodeId?: string; workspaceId: string }) => ({
      nodeId: input.nodeId === undefined || input.nodeId === 'local' ? 'local' : input.nodeId,
      workspaceId: input.workspaceId,
      workspaceTitle: 'Work',
    }),
    spawn: async (sessionId: string, input: { nodeId?: string; workspaceId: string }) => ({
      requestId: 'test',
      sessionId: `child-${sessionId}`,
      outcome: 'accepted',
      lineage: {
        sessionId: `child-${sessionId}`,
        parentSessionId: sessionId,
        nodeId: input.nodeId ?? 'local',
        workspaceId: input.workspaceId,
        requestId: 'test',
        createdAt: clock,
      },
    }),
  } as unknown as SessionToolsHost
  const consent = new OwnerConsentService({
    authority,
    host,
    now: () => clock,
    userQuestions: () => ({
      ask: async (request) => ({
        answers: [
          {
            id: request.questions[0]?.id ?? '',
            selected: [request.questions[0]?.intent.approve ?? 'Allow access'],
          },
        ],
      }),
    }),
  })
  const approve = async (sessionId: string) => {
    await consent.spawnFromTool({ agent: { session: { id: sessionId } } }, { workspaceId: 'ws1' })
  }
  return { authority, consent, approve, clock: () => clock }
}

function makeFakeConnection() {
  const routes: ConnectionFetchRouteLike[] = []
  let disposed = 0
  const connection = {
    fetch: {
      register(route: ConnectionFetchRouteLike) {
        routes.push(route)
        return () => {
          disposed += 1
        }
      },
    },
  }
  return {
    connection,
    routes,
    disposed: () => disposed,
  }
}

function routeFor(
  routes: readonly ConnectionFetchRouteLike[],
  path: string,
): ConnectionFetchRouteLike {
  const route = routes.find((candidate) => candidate.path === path)
  if (route === undefined) throw new Error(`missing route ${path}`)
  return route
}

function jsonRequest(path: string, init?: RequestInit): Request {
  return new Request(`http://dsh.internal${path}`, init)
}

describe('owner-access routes', () => {
  it('registers both owner-only Fetch routes and removes them on dispose', async () => {
    const h = makeDirectHarness()
    const fake = makeFakeConnection()
    const dispose = registerOwnerAccessRoutes(fake.connection, h.consent)
    expect(fake.routes.map((route) => [route.path, route.methods, route.requestBody])).toEqual([
      [OWNER_ACCESS_PATH, ['GET'], 'buffered'],
      [OWNER_ACCESS_REVOKE_PATH, ['POST'], 'buffered'],
    ])
    expect(ownerAccessRoutes(h.consent)).toHaveLength(2)
    dispose()
    expect(fake.disposed()).toBe(2)
    expect(registerOwnerAccessRoutes(undefined, h.consent)()).toBeUndefined()
    expect(registerOwnerAccessRoutes({}, h.consent)()).toBeUndefined()
  })

  it('returns a sanitized active owner-consent view with Host remaining time and labels', async () => {
    const h = makeDirectHarness()
    await h.approve('session-a')
    const fake = makeFakeConnection()
    registerOwnerAccessRoutes(fake.connection, h.consent)
    const route = routeFor(fake.routes, OWNER_ACCESS_PATH)
    const response = await route.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=session-a`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as OwnerAccessResponse
    expect(body).toEqual({
      ok: true,
      grant: {
        sessionId: 'session-a',
        expiresAt: 1_600_000,
        remainingMs: 600_000,
        totalSpawns: 0,
        reservedSpawns: 0,
        maxTotalSpawns: 3,
        maxActiveChildren: 2,
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        remainingDepth: 0,
        workspaceTitle: 'Work',
        spawnedSessions: [],
      },
    })
  })

  it('lists only direct owner-consent children of the selected session with sanitized fields', async () => {
    const h = makeDirectHarness()
    const spawnUnder = (
      callerSessionId: string,
      requestId: string,
      sessionId: string,
      nodeId: 'local' | 'n2' = 'local',
    ) => {
      const reserved = h.authority.reserveSpawn({
        callerSessionId,
        requestId,
        nodeId,
        workspaceId: 'ws1',
        activeChildren: 0,
      })
      if (reserved.kind !== 'reserved') throw new Error('expected reservation')
      h.authority.completeSpawn(requestId, { outcome: 'accepted', sessionId })
    }
    h.authority.grant(limits({ sessionId: 'session-a', campaign: 'owner-consent' }))
    spawnUnder('session-a', 'req-local', 'child-local')
    h.authority.grant(limits({ sessionId: 'child-local', campaign: 'owner-consent' }))
    spawnUnder('child-local', 'req-grandchild', 'grandchild')
    h.authority.grant(
      limits({
        sessionId: 'session-b',
        allowedNodeIds: ['local', 'n2'],
        campaign: 'owner-consent',
      }),
    )
    spawnUnder('session-b', 'req-remote', 'child-remote', 'n2')
    h.authority.grant(limits({ sessionId: 'session-c', campaign: 'automation' }))
    spawnUnder('session-c', 'req-legacy', 'child-legacy')
    h.authority.revoke('session-c')
    h.authority.grant(limits({ sessionId: 'session-c', campaign: 'owner-consent' }))
    spawnUnder('session-c', 'req-owner', 'child-owner')

    const fake = makeFakeConnection()
    registerOwnerAccessRoutes(fake.connection, h.consent)
    const route = routeFor(fake.routes, OWNER_ACCESS_PATH)
    const viewOf = async (sessionId: string) => {
      const response = await route.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=${sessionId}`))
      expect(response.status).toBe(200)
      return ((await response.json()) as OwnerAccessResponse).grant?.spawnedSessions
    }
    expect(await viewOf('session-a')).toEqual([
      { sessionId: 'child-local', nodeId: 'local', workspaceId: 'ws1', createdAt: 1_000_000 },
    ])
    expect(await viewOf('session-b')).toEqual([
      { sessionId: 'child-remote', nodeId: 'n2', workspaceId: 'ws1', createdAt: 1_000_000 },
    ])
    expect(await viewOf('session-c')).toEqual([
      { sessionId: 'child-owner', nodeId: 'local', workspaceId: 'ws1', createdAt: 1_000_000 },
    ])
  })

  it('supports owner-wide selection of another session and excludes automation and child grants', async () => {
    const h = makeDirectHarness()
    await h.approve('session-a')
    await h.approve('session-b')
    h.authority.setGuardActive(true)
    h.authority.setPolicy({
      taskId: 'task-1',
      targetPin: { kind: 'new', workspaceId: 'ws1' },
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 1,
      maxTotalSpawns: 1,
      maxSpawnsPerMinute: 1,
      remainingDepth: 0,
      expiresAt: 2_000_000,
      grantTtlMs: 60_000,
    })
    h.authority.approvePolicy('task-1')
    h.authority.attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'automation-session',
      occurrenceKey: 'msg-1',
    })
    h.authority.grant(
      limits({
        sessionId: 'parent-session',
        remainingDepth: 1,
        childPolicy: {
          operations: ['spawn'],
          allowedNodeIds: ['local'],
          allowedWorkspaceIds: ['ws1'],
          maxActiveChildren: 1,
          maxTotalSpawns: 1,
          maxSpawnsPerMinute: 1,
          remainingDepth: 0,
          expiresAt: 1_500_000,
        },
      }),
    )
    const reserved = h.authority.reserveSpawn({
      callerSessionId: 'parent-session',
      requestId: 'child-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    h.authority.completeSpawn('child-request', {
      outcome: 'accepted',
      sessionId: 'child-session',
    })
    expect(h.authority.getGrant('child-session')?.source).toBe('child')
    expect(h.authority.getGrant('automation-session')?.source).toBe('automation')

    const fake = makeFakeConnection()
    registerOwnerAccessRoutes(fake.connection, h.consent)
    const getRoute = routeFor(fake.routes, OWNER_ACCESS_PATH)
    const postRoute = routeFor(fake.routes, OWNER_ACCESS_REVOKE_PATH)

    const viewB = (await (
      await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=session-b`))
    ).json()) as OwnerAccessResponse
    expect(viewB.grant?.sessionId).toBe('session-b')

    const revokeA = (await (
      await postRoute.fetch(
        jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'session-a' }),
        }),
      )
    ).json()) as OwnerAccessRevokeResponse
    expect(revokeA).toEqual({ ok: true, revoked: true })
    const viewAAfter = (await (
      await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=session-a`))
    ).json()) as OwnerAccessResponse
    expect(viewAAfter.grant).toBeNull()
    const second = (await (
      await postRoute.fetch(
        jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'session-a' }),
        }),
      )
    ).json()) as OwnerAccessRevokeResponse
    expect(second).toEqual({ ok: true, revoked: false })

    for (const sessionId of ['automation-session', 'child-session']) {
      const view = (await (
        await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=${sessionId}`))
      ).json()) as OwnerAccessResponse
      expect(view.grant).toBeNull()
      const revoke = (await (
        await postRoute.fetch(
          jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId }),
          }),
        )
      ).json()) as OwnerAccessRevokeResponse
      expect(revoke).toEqual({ ok: true, revoked: false })
      expect(h.authority.getGrant(sessionId)?.revoked).toBe(false)
    }

    const revokeB = (await (
      await postRoute.fetch(
        jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'session-b' }),
        }),
      )
    ).json()) as OwnerAccessRevokeResponse
    expect(revokeB).toEqual({ ok: true, revoked: true })
    expect(h.authority.getGrant('session-b')?.revoked).toBe(true)
  })

  it('rejects malformed queries, bodies, and wrong methods without changing state', async () => {
    const h = makeDirectHarness()
    await h.approve('session-a')
    const fake = makeFakeConnection()
    registerOwnerAccessRoutes(fake.connection, h.consent)
    const getRoute = routeFor(fake.routes, OWNER_ACCESS_PATH)
    const postRoute = routeFor(fake.routes, OWNER_ACCESS_REVOKE_PATH)

    expect((await getRoute.fetch(jsonRequest(OWNER_ACCESS_PATH))).status).toBe(400)
    expect((await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=`))).status).toBe(400)
    expect(
      (await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=a&sessionId=session-a`)))
        .status,
    ).toBe(400)
    const viewSpy = vi.spyOn(h.consent, 'view')
    expect(
      (await getRoute.fetch(jsonRequest(`${OWNER_ACCESS_PATH}?sessionId=session-a&extra=1`)))
        .status,
    ).toBe(400)
    expect(viewSpy).not.toHaveBeenCalled()
    viewSpy.mockRestore()
    expect(
      (
        await getRoute.fetch(
          jsonRequest(OWNER_ACCESS_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: 'session-a' }),
          }),
        )
      ).status,
    ).toBe(405)
    expect(
      (
        await postRoute.fetch(
          jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
            method: 'GET',
          }),
        )
      ).status,
    ).toBe(405)
    expect(
      (
        await postRoute.fetch(
          jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{not-json',
          }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await postRoute.fetch(
          jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await postRoute.fetch(
          jsonRequest(OWNER_ACCESS_REVOKE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: 'session-a', extra: true }),
          }),
        )
      ).status,
    ).toBe(400)
    expect(h.authority.getActiveGrant('session-a')).toBeDefined()
  })
})

describe('owner-access real DSH admission contract', () => {
  it('admits only live owner Peers and rejects unauthenticated, cross-origin, disposed, and non-owner callers', async () => {
    const connectionModule = '@deepseek-ai/dsh-client-connection'
    const { ConnectionAuthentication, HostConnectionService } = (await import(
      /* @vite-ignore */ connectionModule
    )) as {
      readonly ConnectionAuthentication: new (ctx: unknown) => unknown
      readonly HostConnectionService: new (
        ctx: unknown,
        trustedHosts: readonly string[],
      ) => {
        readonly authentication: {
          register(provider: unknown): unknown
        }
        createPeer(options: { readonly principal: unknown }): {
          readonly principal: { readonly kind: string }
          dispose(): Promise<void>
        }
        createSharedFetchHandler(channel: '/api'): {
          fetch(request: Request, peer: unknown): Promise<Response>
        }
        admit(request: {
          readonly headers: Record<string, string>
          readonly method: string
          readonly url: string
          readonly transport: 'http'
        }):
          | { readonly peer: { readonly principal: { readonly kind: string } } }
          | { readonly rejection: number }
      }
    }
    const dir = mkdtempSync(join(tmpdir(), 'owner-access-admission-'))
    dirs.push(dir)
    const ctx = new Context()
    contexts.push(ctx)
    new ConnectionAuthentication(ctx)
    const connection = new HostConnectionService(ctx, [])
    const owner = connection.createPeer({ principal: { kind: 'owner' } })
    const nonOwner = connection.createPeer({ principal: { kind: 'other' } as never })
    const disposed = connection.createPeer({ principal: { kind: 'owner' } })
    await disposed.dispose()
    connection.authentication.register({
      authenticate(request: {
        readonly headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
      }) {
        const headers =
          request.headers instanceof Headers
            ? request.headers
            : (request.headers as Record<string, string | undefined>)
        const credential =
          headers instanceof Headers ? headers.get('x-test-auth') : headers['x-test-auth']
        if (credential === 'owner') return owner
        if (credential === 'non-owner') return nonOwner
        if (credential === 'disposed') return disposed
        return undefined
      },
    })
    await ctx.plugin(SessionToolsPlugin, { stateDir: join(dir, 'state') })
    const authority = ctx.get('sessionSpawnAuthority') as SessionSpawnAuthority
    authority.grant(limits({ sessionId: 'session-b', expiresAt: Date.now() + 60_000 }))
    const shared = connection.createSharedFetchHandler('/api')
    const url = new URL(`http://127.0.0.1:1234${OWNER_ACCESS_PATH}?sessionId=session-b`)
    const request = (credential?: string, headers: Record<string, string> = {}) => {
      const all: Record<string, string> = { host: '127.0.0.1:1234', ...headers }
      if (credential !== undefined) all['x-test-auth'] = credential
      return new Request(url, { headers: all })
    }

    expect(
      connection.admit({
        headers: { host: '127.0.0.1:1234' },
        method: 'GET',
        url: url.href,
        transport: 'http',
      }),
    ).toEqual({ rejection: 401 })
    expect(
      connection.admit({
        headers: {
          host: '127.0.0.1:1234',
          origin: 'http://evil.example',
          'x-test-auth': 'owner',
        },
        method: 'GET',
        url: url.href,
        transport: 'http',
      }),
    ).toEqual({ rejection: 403 })
    expect(
      connection.admit({
        headers: { host: '127.0.0.1:1234', 'x-test-auth': 'disposed' },
        method: 'GET',
        url: url.href,
        transport: 'http',
      }),
    ).toEqual({ rejection: 401 })

    const nonOwnerAdmission = connection.admit({
      headers: { host: '127.0.0.1:1234', 'x-test-auth': 'non-owner' },
      method: 'GET',
      url: url.href,
      transport: 'http',
    })
    if (!('peer' in nonOwnerAdmission)) throw new Error('expected non-owner peer admission')
    expect(nonOwnerAdmission.peer.principal.kind).toBe('other')
    const nonOwnerResponse = await shared.fetch(request('non-owner'), nonOwnerAdmission.peer)
    expect(nonOwnerResponse.status).toBe(403)

    const ownerAdmission = connection.admit({
      headers: { host: '127.0.0.1:1234', 'x-test-auth': 'owner' },
      method: 'GET',
      url: url.href,
      transport: 'http',
    })
    if (!('peer' in ownerAdmission)) throw new Error('expected owner peer admission')
    expect(ownerAdmission.peer.principal.kind).toBe('owner')
    const ownerResponse = await shared.fetch(request('owner'), ownerAdmission.peer)
    expect(ownerResponse.status).toBe(200)
    const ownerBody = (await ownerResponse.json()) as OwnerAccessResponse
    expect(ownerBody).toMatchObject({
      ok: true,
      grant: { sessionId: 'session-b' },
    })
    const unsupported = await shared.fetch(
      new Request(`http://127.0.0.1:1234${OWNER_ACCESS_PATH}?sessionId=session-b`, {
        method: 'PUT',
        headers: { host: '127.0.0.1:1234', 'x-test-auth': 'owner' },
      }),
      ownerAdmission.peer,
    )
    expect(unsupported.status).toBe(404)
    expect(authority.getActiveGrant('session-b')).toBeDefined()

    const revokeRequest = new Request(`http://127.0.0.1:1234${OWNER_ACCESS_REVOKE_PATH}`, {
      method: 'POST',
      headers: {
        host: '127.0.0.1:1234',
        origin: 'http://127.0.0.1:1234',
        'content-type': 'application/json',
        'x-test-auth': 'owner',
      },
      body: JSON.stringify({ sessionId: 'session-b' }),
    })
    const revokeResponse = await shared.fetch(revokeRequest, ownerAdmission.peer)
    expect(revokeResponse.status).toBe(200)
    expect((await revokeResponse.json()) as OwnerAccessRevokeResponse).toEqual({
      ok: true,
      revoked: true,
    })
    expect(authority.getActiveGrant('session-b')).toBeUndefined()
  })
})
