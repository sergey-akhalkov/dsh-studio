/** Authenticated same-origin Host routes under /plugins/dsh-studio-hindsight/. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { type HindsightSettingsWorkflow, HindsightWorkflowError } from './settings-workflow.js'

export const HINDSIGHT_ROUTE_BASE = '/plugins/dsh-studio-hindsight'

export const HINDSIGHT_ROUTES = Object.freeze({
  status: `${HINDSIGHT_ROUTE_BASE}/status`,
  credentials: `${HINDSIGHT_ROUTE_BASE}/credentials`,
  settings: `${HINDSIGHT_ROUTE_BASE}/settings`,
  initialize: `${HINDSIGHT_ROUTE_BASE}/initialize`,
  verifyRepository: `${HINDSIGHT_ROUTE_BASE}/repository/verify`,
  backupLocal: `${HINDSIGHT_ROUTE_BASE}/backup/now`,
  checkRemote: `${HINDSIGHT_ROUTE_BASE}/check-remote`,
  retryRestore: `${HINDSIGHT_ROUTE_BASE}/restore/retry`,
  ownerBegin: `${HINDSIGHT_ROUTE_BASE}/owner/begin`,
  ownerStatus: `${HINDSIGHT_ROUTE_BASE}/owner/status`,
  ownerCancel: `${HINDSIGHT_ROUTE_BASE}/owner/cancel`,
  ownerConsume: `${HINDSIGHT_ROUTE_BASE}/owner/consume`,
  ownerBrowserUnavailable: `${HINDSIGHT_ROUTE_BASE}/owner/browser-unavailable`,
} as const)

export const HINDSIGHT_ROUTE_METHODS: Readonly<
  Record<(typeof HINDSIGHT_ROUTES)[keyof typeof HINDSIGHT_ROUTES], readonly string[]>
> = Object.freeze({
  [HINDSIGHT_ROUTES.status]: ['GET'],
  [HINDSIGHT_ROUTES.credentials]: ['GET', 'POST'],
  [HINDSIGHT_ROUTES.settings]: ['POST'],
  [HINDSIGHT_ROUTES.initialize]: ['POST'],
  [HINDSIGHT_ROUTES.verifyRepository]: ['POST'],
  [HINDSIGHT_ROUTES.backupLocal]: ['POST'],
  [HINDSIGHT_ROUTES.checkRemote]: ['POST'],
  [HINDSIGHT_ROUTES.retryRestore]: ['POST'],
  [HINDSIGHT_ROUTES.ownerBegin]: ['POST'],
  [HINDSIGHT_ROUTES.ownerStatus]: ['GET'],
  [HINDSIGHT_ROUTES.ownerCancel]: ['POST'],
  [HINDSIGHT_ROUTES.ownerConsume]: ['POST'],
  [HINDSIGHT_ROUTES.ownerBrowserUnavailable]: ['POST'],
})

const MAX_BODY_BYTES = 64 * 1024

export interface HindsightRouteRequest {
  readonly method: string
  readonly url: string
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>
  readonly body?: unknown
  /** Carrier authentication: false models a missing/expired peer session. */
  readonly authenticated?: boolean
  /** Same-origin source check supplied by the Host connection service. */
  readonly sameOrigin?: boolean
}

export interface HindsightRouteResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

export interface HindsightSettingsRouteOptions {
  readonly workflow: HindsightSettingsWorkflow
  readonly authorize?: (request: HindsightRouteRequest) => Promise<boolean> | boolean
  readonly log?: (line: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): HindsightRouteResponse {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
    body,
  }
}

function errorResponse(error: HindsightWorkflowError): HindsightRouteResponse {
  return jsonResponse(error.status, {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  })
}

function requireBodyObject(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new HindsightWorkflowError('invalid-request', 'Request body must be a JSON object.', 400)
  }
  return body
}

function queryValue(url: URL, name: string): string | undefined {
  const value = url.searchParams.get(name)
  return value === null || value === undefined ? undefined : value
}

function parseOperation(
  value: unknown,
): 'settings.save' | 'initialize' | 'credential.write' | undefined {
  return value === 'settings.save' || value === 'initialize' || value === 'credential.write'
    ? value
    : undefined
}

/**
 * Carrier-authentication aware route dispatcher. Every route is same-origin
 * only; credential values never appear in responses, errors or logs.
 */
export class HindsightSettingsRoutes {
  private readonly workflow: HindsightSettingsWorkflow
  private readonly authorize:
    | ((request: HindsightRouteRequest) => Promise<boolean> | boolean)
    | undefined
  private readonly log: (line: string) => void

  constructor(options: HindsightSettingsRouteOptions) {
    this.workflow = options.workflow
    this.authorize = options.authorize
    this.log = options.log ?? (() => undefined)
  }

  async handle(request: HindsightRouteRequest): Promise<HindsightRouteResponse> {
    const method = request.method.toUpperCase()
    let url: URL
    try {
      url = new URL(request.url, 'http://127.0.0.1')
    } catch {
      return jsonResponse(400, {
        ok: false,
        error: { code: 'invalid-request', message: 'Request URL is invalid.' },
      })
    }
    const path = url.pathname
    const allowed = HINDSIGHT_ROUTE_METHODS[path as keyof typeof HINDSIGHT_ROUTE_METHODS]
    if (allowed === undefined) {
      return jsonResponse(404, {
        ok: false,
        error: { code: 'not-found', message: 'Route not found.' },
      })
    }
    if (this.authorize === undefined && request.authenticated === false) {
      return jsonResponse(401, {
        ok: false,
        error: {
          code: 'unauthorized',
          message: 'Authentication is required for Hindsight memory routes.',
        },
      })
    }
    if (this.authorize === undefined && request.sameOrigin === false) {
      return jsonResponse(403, {
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Hindsight memory routes accept only same-origin requests.',
        },
      })
    }
    if (this.authorize !== undefined) {
      let authorized = false
      try {
        authorized = (await this.authorize(request)) === true
      } catch {
        authorized = false
      }
      if (!authorized) {
        return jsonResponse(401, {
          ok: false,
          error: {
            code: 'unauthorized',
            message: 'Authentication is required for Hindsight memory routes.',
          },
        })
      }
    }
    if (!allowed.includes(method)) {
      return jsonResponse(
        405,
        {
          ok: false,
          error: {
            code: 'method-not-allowed',
            message: `${method} is not allowed for this route.`,
          },
        },
        { allow: allowed.join(', ') },
      )
    }
    try {
      const result = await this.dispatch(path, method, url, request.body)
      return jsonResponse(200, { ...(isRecord(result) ? result : { data: result }), ok: true })
    } catch (error) {
      if (error instanceof HindsightWorkflowError) return errorResponse(error)
      this.log(`hindsight route ${method} ${path} failed with an internal error`)
      return jsonResponse(500, {
        ok: false,
        error: { code: 'internal-error', message: 'Hindsight request failed.' },
      })
    }
  }

  private async dispatch(
    path: string,
    method: string,
    url: URL,
    rawBody: unknown,
  ): Promise<Record<string, unknown> | unknown> {
    if (path === HINDSIGHT_ROUTES.status && method === 'GET') {
      return await this.workflow.getStatus()
    }
    if (path === HINDSIGHT_ROUTES.credentials && method === 'GET') {
      const draftUrl = queryValue(url, 'url')
      const draftBranch = queryValue(url, 'branch')
      return await this.workflow.getCredentialStatus(
        draftUrl === undefined && draftBranch === undefined
          ? undefined
          : { url: draftUrl, branch: draftBranch },
      )
    }
    if (path === HINDSIGHT_ROUTES.credentials && method === 'POST') {
      const body = requireBodyObject(rawBody)
      if (this.workflow.standaloneMode) {
        return await this.workflow.writeStandaloneCredential(body.kind, body.value)
      }
      if (typeof body.requestId !== 'string' || body.requestId.trim() === '') {
        throw new HindsightWorkflowError(
          'owner-approval-required',
          'Changing cluster credentials requires owner confirmation.',
          409,
        )
      }
      const kind = body.kind === 'llm' || body.kind === 'git' ? body.kind : undefined
      return await this.workflow.consumeOwnerApproval(body.requestId, {
        value: body.value,
        expectedOperation: 'credential.write',
        ...(kind === undefined ? {} : { expectedCredentialKind: kind }),
      })
    }
    if (path === HINDSIGHT_ROUTES.settings && method === 'POST') {
      const body = requireBodyObject(rawBody)
      if (this.workflow.standaloneMode) {
        return await this.workflow.saveStandaloneSettings({
          settings: body.settings,
          ...(body.expectedRevision === undefined
            ? {}
            : { expectedRevision: body.expectedRevision as number }),
        })
      }
      if (typeof body.requestId !== 'string' || body.requestId.trim() === '') {
        throw new HindsightWorkflowError(
          'owner-approval-required',
          'Saving cluster memory settings requires owner confirmation.',
          409,
        )
      }
      return await this.workflow.consumeOwnerApproval(body.requestId, {
        expectedOperation: 'settings.save',
      })
    }
    if (path === HINDSIGHT_ROUTES.initialize && method === 'POST') {
      const body = requireBodyObject(rawBody)
      if (this.workflow.standaloneMode) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Standalone memory is already available; cluster initialization is not used.',
          400,
        )
      }
      if (typeof body.requestId !== 'string' || body.requestId.trim() === '') {
        throw new HindsightWorkflowError(
          'owner-approval-required',
          'Initializing cluster memory requires explicit owner confirmation.',
          409,
        )
      }
      return await this.workflow.consumeOwnerApproval(body.requestId, {
        expectedOperation: 'initialize',
      })
    }
    if (path === HINDSIGHT_ROUTES.verifyRepository && method === 'POST') {
      const body = requireBodyObject(rawBody)
      return await this.workflow.verifyRepository({ url: body.url, branch: body.branch })
    }
    if (path === HINDSIGHT_ROUTES.backupLocal && method === 'POST') {
      return { result: await this.workflow.runRecovery('backup-local') }
    }
    if (path === HINDSIGHT_ROUTES.checkRemote && method === 'POST') {
      return { result: await this.workflow.runRecovery('check-remote') }
    }
    if (path === HINDSIGHT_ROUTES.retryRestore && method === 'POST') {
      return { result: await this.workflow.runRecovery('retry-restore') }
    }
    if (path === HINDSIGHT_ROUTES.ownerBegin && method === 'POST') {
      return await this.workflow.beginOwnerApproval(rawBody)
    }
    if (path === HINDSIGHT_ROUTES.ownerStatus && method === 'GET') {
      return await this.workflow.getOwnerStatus(queryValue(url, 'requestId'))
    }
    if (path === HINDSIGHT_ROUTES.ownerCancel && method === 'POST') {
      const body = requireBodyObject(rawBody)
      return await this.workflow.cancelOwner(body.requestId)
    }
    if (path === HINDSIGHT_ROUTES.ownerConsume && method === 'POST') {
      const body = requireBodyObject(rawBody)
      const operation = parseOperation(body.operation)
      if (body.operation !== undefined && operation === undefined) {
        throw new HindsightWorkflowError('invalid-request', 'Owner operation is invalid.', 400)
      }
      return await this.workflow.consumeOwnerApproval(body.requestId, {
        ...(body.value === undefined ? {} : { value: body.value }),
        ...(operation === undefined ? {} : { expectedOperation: operation }),
      })
    }
    if (path === HINDSIGHT_ROUTES.ownerBrowserUnavailable && method === 'POST') {
      const body = requireBodyObject(rawBody)
      return await this.workflow.browserUnavailableOwner(
        body.requestId,
        typeof body.message === 'string' ? body.message : undefined,
      )
    }
    throw new HindsightWorkflowError('not-found', 'Route not found.', 404)
  }
}

/**
 * Expose workflow routes through the Host web server; required-peer auth and
 * same-origin source checks are the carrier contract. A headless Host remains
 * inert.
 */
export interface HindsightWebServerLike {
  register(route: {
    readonly kind: 'exact'
    readonly path: string
    readonly auth: 'required'
    readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  }): () => void
}

export interface HindsightConnectionLike {
  requestRejection?(input: {
    readonly headers: IncomingMessage['headers']
  }): { readonly status?: number; readonly message?: string; readonly body?: unknown } | undefined
}

export interface HindsightHostContextLike {
  get?(name: string): unknown
  effect?(callback: () => (() => void) | undefined, label?: string): unknown
  webServer?: unknown
  connection?: unknown
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']
  if (
    contentType !== undefined &&
    typeof contentType === 'string' &&
    !contentType.toLowerCase().startsWith('application/json')
  ) {
    throw new HindsightWorkflowError(
      'unsupported-media-type',
      'Expected an application/json request.',
      415,
    )
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += bytes.byteLength
    if (size > MAX_BODY_BYTES) {
      throw new HindsightWorkflowError('request-too-large', 'Request body is too large.', 413)
    }
    chunks.push(bytes)
  }
  if (size === 0) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HindsightWorkflowError('invalid-request', 'Request body is not valid JSON.', 400)
  }
}

function writeNodeJson(res: ServerResponse, response: HindsightRouteResponse): void {
  res.writeHead(response.status, { ...response.headers })
  res.end(JSON.stringify(response.body))
}

export interface CreateHindsightWebRoutesOptions {
  readonly workflow: HindsightSettingsWorkflow
  readonly connection?: HindsightConnectionLike
  readonly authorize?: HindsightSettingsRouteOptions['authorize']
  readonly log?: (line: string) => void
}

export function createHindsightWebRoutes(options: CreateHindsightWebRoutesOptions): Array<{
  readonly kind: 'exact'
  readonly path: string
  readonly auth: 'required'
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}> {
  const routes = new HindsightSettingsRoutes({
    workflow: options.workflow,
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  const paths = Object.keys(HINDSIGHT_ROUTE_METHODS)
  return paths.map((path) => ({
    kind: 'exact' as const,
    path,
    auth: 'required' as const,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const rejection = options.connection?.requestRejection?.({ headers: req.headers })
      if (rejection !== undefined) {
        writeNodeJson(res, {
          status: typeof rejection.status === 'number' ? rejection.status : 403,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
          body: rejection.body ?? {
            ok: false,
            error: {
              code: 'request-rejected',
              message: rejection.message ?? 'Request source was rejected.',
            },
          },
        })
        return
      }
      let body: unknown
      try {
        body = (req.method ?? 'GET').toUpperCase() === 'GET' ? undefined : await readJsonBody(req)
      } catch (error) {
        if (error instanceof HindsightWorkflowError) {
          writeNodeJson(res, errorResponse(error))
        } else {
          writeNodeJson(
            res,
            errorResponse(
              new HindsightWorkflowError('invalid-request', 'Invalid request body.', 400),
            ),
          )
        }
        return
      }
      const response = await routes.handle({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        ...(body === undefined ? {} : { body }),
        authenticated: true,
        sameOrigin: true,
      })
      writeNodeJson(res, response)
    },
  }))
}

/** Register all exact routes once the Host web server is available. */
export function registerHindsightSettingsRoutes(
  ctx: HindsightHostContextLike,
  workflow: HindsightSettingsWorkflow,
  options: { readonly log?: (line: string) => void } = {},
): boolean {
  // Cordis throws on direct service property reads that are not declared in
  // inject; this optional route registration must work without an inject entry.
  const webServer = (typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer) as
    | HindsightWebServerLike
    | undefined
  if (webServer === undefined || typeof webServer.register !== 'function') return false
  const connection = (typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection) as
    | HindsightConnectionLike
    | undefined
  const routes = createHindsightWebRoutes({
    workflow,
    ...(connection === undefined ? {} : { connection }),
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  for (const route of routes) {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => webServer.register(route), `hindsight route ${route.path}`)
    } else {
      webServer.register(route)
    }
  }
  return true
}

/**
 * Register routes immediately when the Host web server is present, or wait for
 * the live webServer service when the plugin starts before that service.
 */
export function registerHindsightSettingsRoutesWhenAvailable(
  ctx: HindsightHostContextLike,
  workflow: HindsightSettingsWorkflow,
  options: { readonly log?: (line: string) => void } = {},
): void {
  if (registerHindsightSettingsRoutes(ctx, workflow, options)) return
  const inject = (
    ctx as HindsightHostContextLike & {
      inject?: (names: string[], callback: (scope: HindsightHostContextLike) => void) => unknown
    }
  ).inject
  if (typeof inject !== 'function') return
  inject.call(ctx, ['webServer'], (scope) => {
    registerHindsightSettingsRoutes(scope, workflow, options)
  })
}
