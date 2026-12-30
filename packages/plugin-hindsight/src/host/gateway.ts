/** Stable loopback memory gateway with allowlisted routes and ownership fencing. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface GatewayOwnership {
  readonly writerNodeId: string
  readonly generation: number
  readonly localIsWriter: boolean
}

export interface GatewayHttpRequest {
  readonly method: string
  readonly path: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: Uint8Array
}

export interface GatewayHttpResponse {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: Uint8Array
}

export interface GatewayRpcCall {
  readonly writerNodeId: string
  readonly generation: number
  readonly request: GatewayHttpRequest
}

export interface GatewayRpcResult extends GatewayHttpResponse {
  readonly error?: { readonly code: string; readonly message: string }
}

export interface MemoryGatewayOptions {
  readonly resolveOwnership: () => GatewayOwnership | null
  readonly forwardLocal: (request: GatewayHttpRequest) => Promise<GatewayHttpResponse>
  readonly callCurrentWriter?: (
    writerNodeId: string,
    generation: number,
    request: GatewayHttpRequest,
  ) => Promise<GatewayHttpResponse>
  readonly verifyPeer?: (peerNodeId: string) => void
  readonly maxBodyBytes?: number
  readonly fetchImpl?: typeof fetch
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024
const FORWARDED_REQUEST_HEADERS = new Set(['accept', 'content-type', 'x-request-id'])
const FORWARDED_RESPONSE_HEADERS = new Set([
  'content-type',
  'cache-control',
  'etag',
  'x-request-id',
])
const MEMORY_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeJson(status: number, body: unknown): GatewayHttpResponse {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    body: new TextEncoder().encode(JSON.stringify(body)),
  }
}

function errorResponse(status: number, code: string, message: string): GatewayHttpResponse {
  return encodeJson(status, { ok: false, error: { code, message } })
}

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined
}

function sanitizedHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  allowed: ReadonlySet<string>,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (allowed.has(name.toLowerCase())) result[name.toLowerCase()] = value
  }
  return result
}

function pathnameOf(path: string): string | undefined {
  try {
    return new URL(path, 'http://127.0.0.1').pathname
  } catch {
    return undefined
  }
}

/**
 * Memory routes exposed by the official Hindsight client and allowed through
 * the gateway. Administrative, transfer and webhook routes are not forwarded.
 */
export function isAllowlistedMemoryRoute(method: string, path: string): boolean {
  const normalizedMethod = method.toUpperCase()
  if (!MEMORY_METHODS.has(normalizedMethod)) return false
  const pathname = pathnameOf(path)
  if (pathname === undefined) return false
  if (
    normalizedMethod === 'GET' &&
    (pathname === '/version' ||
      pathname === '/v1/version' ||
      pathname === '/health' ||
      pathname === '/health/ready')
  ) {
    return true
  }
  const segments = pathname.split('/').filter((segment) => segment !== '')
  if (
    segments.length < 5 ||
    segments[0] !== 'v1' ||
    segments[1] !== 'default' ||
    segments[2] !== 'banks' ||
    segments[3] === '' ||
    segments[4] === undefined
  ) {
    return false
  }
  if (segments.slice(0, 4).some((segment) => segment.includes('..'))) return false
  const resource = segments[4]
  if (resource === 'memories') {
    if (segments.length === 5) return normalizedMethod === 'POST'
    return segments[5] === 'recall' && segments.length === 6 && normalizedMethod === 'POST'
  }
  if (resource === 'reflect') {
    return segments.length === 5 && normalizedMethod === 'POST'
  }
  if (resource === 'import') {
    return segments.length === 5 && normalizedMethod === 'POST'
  }
  if (resource === 'config') {
    return segments.length === 5 && normalizedMethod === 'GET'
  }
  if (resource === 'documents') {
    if (segments.length === 5) {
      return (
        normalizedMethod === 'GET' || normalizedMethod === 'DELETE' || normalizedMethod === 'POST'
      )
    }
    return segments.length === 6 && (normalizedMethod === 'GET' || normalizedMethod === 'DELETE')
  }
  if (resource === 'operations') {
    if (segments.length === 5) return normalizedMethod === 'GET'
    return segments.length === 6 && normalizedMethod === 'GET'
  }
  if (resource === 'knowledge-base') {
    if (segments.length === 5) return false
    return (
      normalizedMethod === 'GET' ||
      normalizedMethod === 'POST' ||
      normalizedMethod === 'PUT' ||
      normalizedMethod === 'PATCH' ||
      normalizedMethod === 'DELETE'
    )
  }
  return false
}

function sameOwnership(left: GatewayOwnership | null, right: GatewayOwnership | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.writerNodeId === right.writerNodeId &&
    left.generation === right.generation &&
    left.localIsWriter === right.localIsWriter
  )
}

function validateRequest(
  request: GatewayHttpRequest,
  maxBodyBytes: number,
): GatewayHttpResponse | undefined {
  if (
    typeof request !== 'object' ||
    request === null ||
    typeof request.method !== 'string' ||
    typeof request.path !== 'string'
  ) {
    return errorResponse(400, 'invalid-request', 'memory request is invalid')
  }
  if (!MEMORY_METHODS.has(request.method.toUpperCase())) {
    return errorResponse(405, 'method-not-allowed', 'memory method is not allowed')
  }
  if (!isAllowlistedMemoryRoute(request.method, request.path)) {
    return errorResponse(404, 'route-not-allowed', 'memory route is not allowlisted')
  }
  if ((request.body?.byteLength ?? 0) > maxBodyBytes) {
    return errorResponse(413, 'request-too-large', 'memory request exceeds the gateway limit')
  }
  return undefined
}

/**
 * Ownership-checked gateway core. Every forwarded call is checked before and
 * after; a mid-call ownership change never returns the upstream success body.
 */
export class MemoryGateway {
  private readonly options: MemoryGatewayOptions
  private readonly maxBodyBytes: number

  constructor(options: MemoryGatewayOptions) {
    this.options = options
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  }

  private sanitizeRequest(request: GatewayHttpRequest): GatewayHttpRequest {
    return {
      method: request.method.toUpperCase(),
      path: request.path,
      ...(request.headers === undefined
        ? {}
        : { headers: sanitizedHeaders(request.headers, FORWARDED_REQUEST_HEADERS) }),
      ...(request.body === undefined ? {} : { body: request.body }),
    }
  }

  private sanitizeResponse(response: GatewayHttpResponse): GatewayHttpResponse {
    return {
      status: response.status,
      ...(response.headers === undefined
        ? {}
        : { headers: sanitizedHeaders(response.headers, FORWARDED_RESPONSE_HEADERS) }),
      ...(response.body === undefined ? {} : { body: response.body }),
    }
  }

  /** Handle a request from a session using this PC's stable loopback gateway. */
  async handleLocalRequest(request: GatewayHttpRequest): Promise<GatewayHttpResponse> {
    const invalid = validateRequest(request, this.maxBodyBytes)
    if (invalid !== undefined) return invalid
    const ownership = this.options.resolveOwnership()
    if (
      ownership === null ||
      ownership.writerNodeId === '' ||
      !Number.isInteger(ownership.generation) ||
      ownership.generation < 0
    ) {
      return errorResponse(503, 'owner-unavailable', 'no current memory writer')
    }
    const sanitized = this.sanitizeRequest(request)
    if (ownership.localIsWriter) {
      let response: GatewayHttpResponse
      try {
        response = await this.options.forwardLocal(sanitized)
      } catch {
        return errorResponse(502, 'memory-unavailable', 'local Hindsight memory is unavailable')
      }
      if (!sameOwnership(ownership, this.options.resolveOwnership())) {
        return errorResponse(
          503,
          'ownership-changed',
          'memory writer ownership changed during the call',
        )
      }
      return this.sanitizeResponse(response)
    }
    if (this.options.callCurrentWriter === undefined) {
      return errorResponse(503, 'writer-unavailable', 'the current memory writer cannot be reached')
    }
    let response: GatewayHttpResponse
    try {
      response = await this.options.callCurrentWriter(
        ownership.writerNodeId,
        ownership.generation,
        sanitized,
      )
    } catch {
      return errorResponse(503, 'writer-unavailable', 'the current memory writer is unavailable')
    }
    if (!sameOwnership(ownership, this.options.resolveOwnership())) {
      return errorResponse(
        503,
        'ownership-changed',
        'memory writer ownership changed during the call',
      )
    }
    return this.sanitizeResponse(response)
  }

  /** Writer-side authenticated mesh entry point. */
  async handleWriterRpc(call: GatewayRpcCall, fromPeer: string): Promise<GatewayRpcResult> {
    try {
      if (this.options.verifyPeer === undefined) throw new Error('peer verification unavailable')
      this.options.verifyPeer(fromPeer)
    } catch (error) {
      return {
        ...errorResponse(
          403,
          errorCode(error) ?? 'peer-rejected',
          'peer is not trusted for memory access',
        ),
        error: {
          code: errorCode(error) ?? 'peer-rejected',
          message: 'peer is not trusted for memory access',
        },
      }
    }
    if (
      !isRecord(call) ||
      typeof call.writerNodeId !== 'string' ||
      !Number.isInteger(call.generation) ||
      call.generation < 0 ||
      !isRecord(call.request)
    ) {
      return {
        ...errorResponse(400, 'invalid-request', 'gateway RPC call is invalid'),
        error: { code: 'invalid-request', message: 'gateway RPC call is invalid' },
      }
    }
    const invalid = validateRequest(
      call.request as unknown as GatewayHttpRequest,
      this.maxBodyBytes,
    )
    if (invalid !== undefined) {
      return {
        ...invalid,
        error: { code: 'invalid-request', message: 'memory request is invalid' },
      }
    }
    const ownership = this.options.resolveOwnership()
    if (ownership === null || !ownership.localIsWriter) {
      return {
        ...errorResponse(503, 'not-writer', 'this node is not the current memory writer'),
        error: { code: 'not-writer', message: 'this node is not the current memory writer' },
      }
    }
    if (ownership.writerNodeId !== call.writerNodeId || ownership.generation !== call.generation) {
      return {
        ...errorResponse(409, 'stale-generation', 'memory writer identity or generation is stale'),
        error: {
          code: 'stale-generation',
          message: 'memory writer identity or generation is stale',
        },
      }
    }
    const sanitized = this.sanitizeRequest(call.request as unknown as GatewayHttpRequest)
    let response: GatewayHttpResponse
    try {
      response = await this.options.forwardLocal(sanitized)
    } catch {
      return {
        ...errorResponse(502, 'memory-unavailable', 'local Hindsight memory is unavailable'),
        error: { code: 'memory-unavailable', message: 'local Hindsight memory is unavailable' },
      }
    }
    if (!sameOwnership(ownership, this.options.resolveOwnership())) {
      return {
        ...errorResponse(
          503,
          'ownership-changed',
          'memory writer ownership changed during the call',
        ),
        error: {
          code: 'ownership-changed',
          message: 'memory writer ownership changed during the call',
        },
      }
    }
    return this.sanitizeResponse(response)
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Uint8Array | undefined> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    total += buffer.byteLength
    if (total > limit) return undefined
    chunks.push(buffer)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

function nodeHeaders(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') headers[key] = value
    else if (Array.isArray(value)) headers[key] = value.join(', ')
  }
  return headers
}

function sendNodeResponse(response: ServerResponse, result: GatewayHttpResponse): void {
  response.writeHead(result.status, {
    ...(result.headers ?? {}),
    ...(result.body === undefined ? {} : { 'content-length': result.body.byteLength }),
  })
  response.end(result.body === undefined ? undefined : Buffer.from(result.body))
}

/**
 * Loopback-only HTTP server. It never binds a LAN address and exposes only the
 * allowlisted memory routes through the ownership-fenced gateway.
 */
export class LoopbackMemoryGateway {
  private readonly gateway: MemoryGateway
  private readonly port: number
  private readonly maxBodyBytes: number
  private server: ReturnType<typeof createServer> | undefined
  private boundPort: number | undefined

  constructor(options: MemoryGatewayOptions & { readonly port: number }) {
    this.port = options.port
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    this.gateway = new MemoryGateway(options)
  }

  get url(): string | undefined {
    return this.boundPort === undefined ? undefined : `http://127.0.0.1:${this.boundPort}`
  }

  get address(): { readonly host: string; readonly port: number } | undefined {
    return this.boundPort === undefined ? undefined : { host: '127.0.0.1', port: this.boundPort }
  }

  /** Convert a Fetch request to one gateway call, used by HTTP and tests. */
  async handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const hasBody = method !== 'GET' && method !== 'HEAD'
    let body: Uint8Array | undefined
    if (hasBody) {
      const buffer = new Uint8Array(await request.arrayBuffer())
      if (buffer.byteLength > this.maxBodyBytes) {
        const tooLarge = errorResponse(
          413,
          'request-too-large',
          'memory request exceeds the gateway limit',
        )
        return new Response(tooLarge.body as unknown as BodyInit, {
          status: tooLarge.status,
          headers: tooLarge.headers,
        })
      }
      body = buffer
    }
    const headers: Record<string, string> = {}
    request.headers.forEach((value, key) => {
      headers[key] = value
    })
    const result = await this.gateway.handleLocalRequest({
      method,
      path: `${url.pathname}${url.search}`,
      headers,
      ...(body === undefined ? {} : { body }),
    })
    return new Response(result.body === undefined ? null : (result.body as unknown as BodyInit), {
      status: result.status,
      headers: result.headers,
    })
  }

  async start(): Promise<string> {
    if (this.server !== undefined) return this.url ?? `http://127.0.0.1:${this.boundPort}`
    const server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        const method = (request.method ?? 'GET').toUpperCase()
        let body: Uint8Array | undefined
        if (method !== 'GET' && method !== 'HEAD') {
          const read = await readBody(request, this.maxBodyBytes)
          if (read === undefined) {
            sendNodeResponse(
              response,
              errorResponse(413, 'request-too-large', 'memory request exceeds the gateway limit'),
            )
            return
          }
          body = read
        }
        const result = await this.gateway.handleLocalRequest({
          method,
          path: `${url.pathname}${url.search}`,
          headers: nodeHeaders(request),
          ...(body === undefined ? {} : { body }),
        })
        sendNodeResponse(response, result)
      })().catch(() => {
        if (!response.headersSent) {
          sendNodeResponse(response, errorResponse(503, 'gateway-error', 'gateway request failed'))
        } else {
          response.end()
        }
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    const address = server.address() as AddressInfo | null
    this.boundPort = address?.port
    return this.url ?? `http://127.0.0.1:${this.boundPort ?? 0}`
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.boundPort = undefined
    if (server === undefined) return
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  }
}

/** Process the writer-side mesh RPC payload through a gateway and return a JSON-safe result. */
export function registerGatewayRpcHandler(
  gateway: MemoryGateway,
): (params: unknown, from: string) => Promise<GatewayRpcResult> {
  return async (params, from) => await gateway.handleWriterRpc(params as GatewayRpcCall, from)
}

/** Default forwarding adapter from the gateway to the writer's loopback Hindsight endpoint. */
export function createLoopbackForwarder(
  hindsightUrl: string,
  fetchImpl: typeof fetch = fetch,
): (request: GatewayHttpRequest) => Promise<GatewayHttpResponse> {
  const base = hindsightUrl.replace(/\/+$/u, '')
  return async (request) => {
    const response = await fetchImpl(`${base}${request.path}`, {
      method: request.method,
      headers: { ...(request.headers ?? {}) },
      ...(request.body === undefined ? {} : { body: request.body as unknown as BodyInit }),
    })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })
    return {
      status: response.status,
      headers,
      body: new Uint8Array(await response.arrayBuffer()),
    }
  }
}
