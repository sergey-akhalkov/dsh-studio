import { mkdtempSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHindsightWebRoutes,
  HINDSIGHT_ROUTE_BASE,
  HINDSIGHT_ROUTE_METHODS,
  HINDSIGHT_ROUTES,
  HindsightSettingsRoutes,
  registerHindsightSettingsRoutes,
  registerHindsightSettingsRoutesWhenAvailable,
} from '../lib/index.js'
import { makeWorkflowHarness, VALID_SETTINGS } from './settings-harness.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-routes-'))
  tempDirs.push(directory)
  return directory
}

const passwordUrl =
  'https://owner:sentinel-routes-password@github.com/acme/memory.git?token=sentinel-routes-query'
const secretValue = 'sentinel-routes-credential-value'

function routesFor(harness: ReturnType<typeof makeWorkflowHarness>, logs: string[] = []) {
  return new HindsightSettingsRoutes({
    workflow: harness.workflow,
    log: (line) => logs.push(line),
  })
}

describe('Hindsight authenticated Host routes', () => {
  it('rejects unauthenticated and cross-origin requests and restricts methods and unknown paths', async () => {
    const h = makeWorkflowHarness(tempDir())
    const routes = routesFor(h)
    expect(
      await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status, authenticated: false }),
    ).toMatchObject({
      status: 401,
      body: { ok: false, error: { code: 'unauthorized' } },
    })
    expect(
      await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status, sameOrigin: false }),
    ).toMatchObject({
      status: 403,
      body: { ok: false, error: { code: 'forbidden' } },
    })
    const custom = new HindsightSettingsRoutes({
      workflow: h.workflow,
      authorize: async () => false,
    })
    expect(await custom.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status })).toMatchObject({
      status: 401,
    })
    expect(await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.ownerBegin })).toMatchObject({
      status: 405,
      headers: { allow: 'POST' },
    })
    expect(
      await routes.handle({ method: 'POST', url: HINDSIGHT_ROUTES.status, body: {} }),
    ).toMatchObject({
      status: 405,
      headers: { allow: 'GET' },
    })
    expect(
      await routes.handle({ method: 'GET', url: '/plugins/dsh-studio-hindsight/nope' }),
    ).toMatchObject({
      status: 404,
    })
    for (const path of Object.values(HINDSIGHT_ROUTES)) {
      expect(path.startsWith(`${HINDSIGHT_ROUTE_BASE}/`)).toBe(true)
      expect(HINDSIGHT_ROUTE_METHODS[path]?.length).toBeGreaterThan(0)
    }
  })

  it('registers required-peer exact routes and rejects carrier-rejected requests before the workflow runs', async () => {
    const h = makeWorkflowHarness(tempDir())
    const spy = vi.spyOn(h.workflow, 'getStatus')
    const routes = createHindsightWebRoutes({
      workflow: h.workflow,
      connection: {
        requestRejection: () => ({ status: 403, message: 'cross-origin request rejected' }),
      },
    })
    expect(routes.every((route) => route.kind === 'exact' && route.auth === 'required')).toBe(true)
    expect(routes.some((route) => route.path === HINDSIGHT_ROUTES.status)).toBe(true)
    const statusRoute = routes.find((route) => route.path === HINDSIGHT_ROUTES.status)
    if (statusRoute === undefined) throw new Error('missing status route')
    const req = Readable.from([]) as unknown as IncomingMessage
    req.method = 'GET'
    req.url = HINDSIGHT_ROUTES.status
    req.headers = {}
    let status = 0
    let body = ''
    const res = {
      writeHead(code: number) {
        status = code
      },
      end(chunk?: string) {
        body = String(chunk ?? '')
      },
    } as unknown as ServerResponse
    await statusRoute.handler(req, res)
    expect(status).toBe(403)
    expect(JSON.parse(body)).toMatchObject({
      ok: false,
      error: { code: 'request-rejected', message: 'cross-origin request rejected' },
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('returns Host-verified status and read-only non-owner status without credential values', async () => {
    const h = makeWorkflowHarness(tempDir())
    h.credentials.values.set('llm', secretValue)
    const routes = routesFor(h)
    const status = await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status })
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({
      ok: true,
      state: 'ready',
      ready: true,
      readOnly: false,
      credentials: { llm: { configured: true, writable: true } },
    })
    expect(JSON.stringify(status.body)).not.toContain(secretValue)
    const credentials = await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.credentials })
    expect(credentials).toMatchObject({
      status: 200,
      body: {
        ok: true,
        llm: { configured: true },
        git: { configured: false },
      },
    })
    expect(JSON.stringify(credentials.body)).not.toContain(secretValue)

    h.authority.owner = false
    const readOnly = await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status })
    expect(readOnly.body).toMatchObject({ ok: true, readOnly: true })
  })

  it('validates repository URLs before any owner request and never echoes credential-bearing values', async () => {
    const logs: string[] = []
    const h = makeWorkflowHarness(tempDir(), { log: (line) => logs.push(line) })
    const routes = routesFor(h, logs)
    const verify = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.verifyRepository,
      body: { url: passwordUrl, branch: 'main' },
    })
    expect(verify.status).toBe(400)
    expect(JSON.stringify(verify.body)).not.toContain('sentinel-routes-password')
    expect(JSON.stringify(verify.body)).not.toContain('sentinel-routes-query')
    expect(verify.body).toMatchObject({ ok: false, error: { code: 'invalid-request' } })

    const begin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'settings.save',
        settings: { ...VALID_SETTINGS, remote: { url: passwordUrl, branch: 'main' } },
        expectedRevision: 1,
      },
    })
    expect(begin.status).toBe(400)
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(JSON.stringify(begin.body)).not.toContain('sentinel-routes-password')
    expect(logs.join('\n')).not.toContain('sentinel-routes-password')
    expect(logs.join('\n')).not.toContain('sentinel-routes-query')

    const valid = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.verifyRepository,
      body: { url: VALID_SETTINGS.remote.url, branch: 'cluster-memory' },
    })
    expect(valid).toMatchObject({ status: 200, body: { ok: true } })
  })

  it('runs owner-confirmed settings save and initialization through begin/status/consume routes with no mutation while waiting', async () => {
    const h = makeWorkflowHarness(tempDir())
    const routes = routesFor(h)
    const rejected = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: { settings: VALID_SETTINGS },
    })
    expect(rejected.status).toBe(409)
    expect(rejected.body).toMatchObject({ ok: false, error: { code: 'owner-approval-required' } })
    expect(h.cluster?.writes).toHaveLength(0)

    const proposed = { ...VALID_SETTINGS, enabled: false }
    const begin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: { operation: 'settings.save', settings: proposed, expectedRevision: 1 },
    })
    expect(begin.status).toBe(200)
    const handle = begin.body as {
      requestId: string
      security?: unknown
      summary?: Record<string, unknown>
    }
    expect(handle).toMatchObject({
      ok: true,
      operation: 'settings.save',
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      summary: {
        operation: 'settings.save',
        repository: VALID_SETTINGS.remote.url,
        branch: VALID_SETTINGS.remote.branch,
        scheduleMinutes: 15,
      },
    })
    expect(JSON.stringify(begin.body)).not.toContain('proof')
    expect(JSON.stringify(begin.body)).not.toContain('signature')
    expect(h.cluster?.writes).toHaveLength(0)
    const statusPending = await routes.handle({
      method: 'GET',
      url: `${HINDSIGHT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(handle.requestId)}`,
    })
    expect(statusPending.body).toMatchObject({
      ok: true,
      requestId: handle.requestId,
      state: 'pending',
      operation: 'settings.save',
    })
    const pendingConsume = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: { requestId: handle.requestId },
    })
    expect(pendingConsume.status).toBe(409)
    expect(pendingConsume.body).toMatchObject({
      ok: false,
      error: { code: 'owner-approval-pending' },
    })
    expect(h.cluster?.writes).toHaveLength(0)

    h.broker.approve(handle.requestId)
    const approvedStatus = await routes.handle({
      method: 'GET',
      url: `${HINDSIGHT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(handle.requestId)}`,
    })
    expect(approvedStatus.body).toMatchObject({ ok: true, state: 'approved' })
    expect(JSON.stringify(approvedStatus.body)).not.toContain('proof')

    const saved = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: { requestId: handle.requestId },
    })
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({
      ok: true,
      operation: 'settings.save',
      status: 'saved',
      revision: 2,
      settings: { enabled: false },
    })
    expect(h.cluster?.writes).toHaveLength(1)
    const replay = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerConsume,
      body: { requestId: handle.requestId },
    })
    expect(replay.status).toBe(404)

    const initBegin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: { operation: 'initialize', settings: VALID_SETTINGS, expectedRevision: 2 },
    })
    const initHandle = initBegin.body as { requestId: string }
    const initializeWithoutApproval = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.initialize,
      body: { requestId: initHandle.requestId },
    })
    expect(initializeWithoutApproval.status).toBe(409)
    expect(initializeWithoutApproval.body).toMatchObject({
      error: { code: 'owner-approval-pending' },
    })
    h.broker.approve(initHandle.requestId)
    const restored = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.initialize,
      body: { requestId: initHandle.requestId },
    })
    expect(restored.status).toBe(200)
    expect(restored.body).toMatchObject({
      ok: true,
      operation: 'initialize',
      status: 'ready',
      restored: true,
      generationId: 'snap-existing',
    })
    expect(h.initializeCalls).toHaveLength(1)
  })

  it('cancels owner confirmation without mutation and maps unavailable owner/browser errors', async () => {
    const h = makeWorkflowHarness(tempDir())
    const routes = routesFor(h)
    const begin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: { operation: 'credentials.write' },
    })
    expect(begin.status).toBe(400)
    const valid = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'set',
        revision: 1,
      },
    })
    const handle = valid.body as { requestId: string }
    const cancelled = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerCancel,
      body: { requestId: handle.requestId },
    })
    expect(cancelled.body).toMatchObject({ ok: true, state: 'cancelled' })
    expect(
      await routes.handle({
        method: 'POST',
        url: HINDSIGHT_ROUTES.ownerConsume,
        body: { requestId: handle.requestId },
      }),
    ).toMatchObject({ status: 404 })

    h.broker.unavailableCode = 'owner-proof-required'
    const unavailable = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'set',
        revision: 1,
      },
    })
    expect(unavailable.status).toBe(409)
    expect(unavailable.body).toMatchObject({
      ok: false,
      error: { code: 'owner-proof-required' },
    })
    h.broker.unavailableCode = undefined
    const browserBegin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'git',
        credentialMode: 'set',
        revision: 1,
      },
    })
    const browserHandle = browserBegin.body as { requestId: string }
    const browserError = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBrowserUnavailable,
      body: { requestId: browserHandle.requestId, message: 'system browser not available' },
    })
    expect(browserError.body).toMatchObject({
      ok: true,
      state: 'failed',
      error: { code: 'missing-browser' },
    })
    expect(h.credentials.writes).toHaveLength(0)
  })

  it('writes cluster credentials only after owner approval, hides secrets in every response/log and burns failed proofs', async () => {
    const logs: string[] = []
    const h = makeWorkflowHarness(tempDir(), { log: (line) => logs.push(line) })
    const routes = routesFor(h, logs)
    const rejectedInput = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'replace',
        revision: 1,
        value: secretValue,
      },
    })
    expect(rejectedInput.status).toBe(400)
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(JSON.stringify(rejectedInput.body)).not.toContain(secretValue)

    const begin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'replace',
        revision: 1,
      },
    })
    const handle = begin.body as { requestId: string }
    expect(JSON.stringify(begin.body)).not.toContain(secretValue)
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain(secretValue)
    expect(h.credentials.values.has('llm')).toBe(false)
    h.broker.approve(handle.requestId)
    const consumed = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.credentials,
      body: { requestId: handle.requestId, kind: 'llm', value: secretValue },
    })
    expect(consumed.status).toBe(200)
    expect(consumed.body).toMatchObject({
      ok: true,
      operation: 'credential.write',
      status: 'saved',
      credentialKind: 'llm',
    })
    expect(h.credentials.values.get('llm')).toBe(secretValue)
    expect(JSON.stringify(consumed.body)).not.toContain(secretValue)
    expect(logs.join('\n')).not.toContain(secretValue)
    const afterwards = await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.credentials })
    expect(afterwards.body).toMatchObject({ ok: true, llm: { configured: true } })
    expect(JSON.stringify(afterwards.body)).not.toContain(secretValue)

    h.credentials.failWrite = true
    const failedBegin = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerBegin,
      body: {
        operation: 'credential.write',
        credentialKind: 'git',
        credentialMode: 'set',
        revision: 1,
      },
    })
    const failedHandle = failedBegin.body as { requestId: string }
    h.broker.approve(failedHandle.requestId)
    const failedWrite = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerConsume,
      body: {
        requestId: failedHandle.requestId,
        operation: 'credential.write',
        value: secretValue,
      },
    })
    expect(failedWrite.status).toBe(503)
    expect(failedWrite.body).toMatchObject({
      ok: false,
      error: { code: 'credential-store-failed' },
    })
    expect(JSON.stringify(failedWrite.body)).not.toContain(secretValue)
    expect(h.broker.records.get(failedHandle.requestId)?.consumed).toBe(true)
    expect(h.credentials.values.has('git')).toBe(false)
    const replay = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.ownerConsume,
      body: {
        requestId: failedHandle.requestId,
        operation: 'credential.write',
        value: secretValue,
      },
    })
    expect(replay.status).toBe(404)
    expect(logs.join('\n')).not.toContain(secretValue)
  })

  it('supports standalone local writes without owner ceremony and keeps recovery status Host-verified', async () => {
    const h = makeWorkflowHarness(tempDir(), { standalone: true })
    const routes = routesFor(h)
    const settings = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: {
        settings: {
          ...VALID_SETTINGS,
          remote: { url: null, branch: null },
          backup: { scheduleMinutes: 5 },
        },
        expectedRevision: 0,
      },
    })
    expect(settings.status).toBe(200)
    expect(settings.body).toMatchObject({ ok: true, revision: 1 })
    const invalid = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: { settings: { ...VALID_SETTINGS, unknownField: true }, expectedRevision: 1 },
    })
    expect(invalid.status).toBe(400)
    const stale = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.settings,
      body: {
        settings: { ...VALID_SETTINGS, remote: { url: null, branch: null } },
        expectedRevision: 0,
      },
    })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ ok: false, error: { code: 'conflict' } })
    const credential = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.credentials,
      body: { kind: 'llm', value: secretValue },
    })
    expect(credential.status).toBe(200)
    expect(credential.body).toMatchObject({ ok: true, kind: 'llm', status: { configured: true } })
    expect(JSON.stringify(credential.body)).not.toContain(secretValue)
    expect(
      await routes.handle({ method: 'POST', url: HINDSIGHT_ROUTES.initialize, body: {} }),
    ).toMatchObject({ status: 400 })
    expect(h.broker.beginCalls).toHaveLength(0)
    const status = await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.status })
    expect(status.body).toMatchObject({
      ok: true,
      state: 'standalone',
      ready: true,
      policy: 'standalone',
    })

    const backup = await routes.handle({
      method: 'POST',
      url: HINDSIGHT_ROUTES.backupLocal,
      body: {},
    })
    expect(backup.body).toMatchObject({
      ok: true,
      result: { ok: true, queued: true, remoteDurable: false },
    })
    expect(
      await routes.handle({ method: 'POST', url: HINDSIGHT_ROUTES.checkRemote, body: {} }),
    ).toMatchObject({
      status: 200,
    })
    expect(
      await routes.handle({ method: 'POST', url: HINDSIGHT_ROUTES.retryRestore, body: {} }),
    ).toMatchObject({
      status: 200,
    })
    expect(await routes.handle({ method: 'GET', url: HINDSIGHT_ROUTES.backupLocal })).toMatchObject(
      {
        status: 405,
      },
    )
  })

  it('registers through Cordis get() without reading undeclared service properties', () => {
    const h = makeWorkflowHarness(tempDir())
    const registered: Array<{ readonly path: string }> = []
    const context = {
      get(name: string): unknown {
        if (name === 'webServer') {
          return {
            register(route: { readonly path: string }) {
              registered.push(route)
              return () => undefined
            },
          }
        }
        return undefined
      },
      effect(callback: () => (() => void) | undefined) {
        callback()
      },
    }
    Object.defineProperty(context, 'webServer', {
      get() {
        throw new Error("cannot get property 'webServer' without inject")
      },
    })
    Object.defineProperty(context, 'connection', {
      get() {
        throw new Error("cannot get property 'connection' without inject")
      },
    })
    expect(registerHindsightSettingsRoutes(context as never, h.workflow)).toBe(true)
    expect(registered.map((route) => route.path)).toContain(HINDSIGHT_ROUTES.status)

    const headless = {
      get: () => undefined,
      effect: () => undefined,
    }
    expect(registerHindsightSettingsRoutes(headless as never, h.workflow)).toBe(false)

    let lateRegister: ((scope: never) => void) | undefined
    const waiting = {
      get: () => undefined,
      inject(names: string[], callback: (scope: never) => void) {
        if (names.includes('webServer')) lateRegister = callback
      },
    }
    registerHindsightSettingsRoutesWhenAvailable(waiting as never, h.workflow)
    expect(lateRegister).toBeDefined()
    const latePaths: string[] = []
    if (lateRegister !== undefined) {
      lateRegister({
        get(name: string) {
          if (name !== 'webServer') return undefined
          return {
            register(route: { readonly path: string }) {
              latePaths.push(route.path)
              return () => undefined
            },
          }
        },
        effect(callback: () => (() => void) | undefined) {
          callback()
        },
      } as never)
    }
    expect(latePaths).toContain(HINDSIGHT_ROUTES.status)
  })
})
