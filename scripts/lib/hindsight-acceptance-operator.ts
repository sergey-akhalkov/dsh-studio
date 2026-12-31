/** Authenticated operator channel for cross-PC Hindsight acceptance orchestration. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const OPERATOR_KEY_ENV = 'HINDSIGHT_ACCEPT_OPERATOR_KEY'
export const OPERATOR_NODE_ID = 'acceptance-operator'
export const OPERATOR_METHODS = {
  describe: 'acceptance.operator.describe',
  prepare: 'acceptance.operator.prepare',
  start: 'acceptance.operator.start',
  stop: 'acceptance.operator.stop',
  status: 'acceptance.operator.status',
  dispose: 'acceptance.operator.dispose',
} as const

export type OperatorMethod = (typeof OPERATOR_METHODS)[keyof typeof OPERATOR_METHODS]

const OPERATOR_METHOD_SET = new Set<string>(Object.values(OPERATOR_METHODS))
const NODE_ID = /^[A-Za-z0-9._-]{1,64}$/u

export interface AcceptancePeerSpec {
  readonly id: string
  readonly host?: string
  readonly port?: number
}

export interface OperatorEndpoint {
  readonly id: string
  readonly host: string
  readonly port: number
}

/** Parse `node-id` or `node-id=host:port`; the endpoint form is required for remote control. */
export function parseAcceptancePeerSpec(raw: string): AcceptancePeerSpec | undefined {
  const separator = raw.indexOf('=')
  const id = separator < 0 ? raw : raw.slice(0, separator)
  if (!NODE_ID.test(id)) return undefined
  if (separator < 0) return { id }
  const endpoint = raw.slice(separator + 1)
  const match = /^\[([^\]]+)\]:(\d+)$/u.exec(endpoint) ?? /^([^:\s]+):(\d+)$/u.exec(endpoint)
  if (match === null) return undefined
  const host = match[1]
  const port = Number(match[2])
  if (
    host === undefined ||
    host === '' ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    return undefined
  }
  return { id, host, port }
}

/** Derive the operator channel PSK; the raw secret is never logged or written to a report. */
export function deriveOperatorKey(secret: string | undefined): Buffer | undefined {
  if (secret === undefined || secret.length < 32) return undefined
  return createHash('sha256').update(secret, 'utf8').digest()
}

export interface OperatorChannel {
  request<T = unknown>(
    peerId: string,
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Promise<T>
  close(): Promise<void>
}

export interface OperatorServer {
  readonly port: number
  close(): Promise<void>
}

interface MeshTransportLike {
  readonly port: number
  request<T = unknown>(
    peerId: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
  register(
    method: string,
    handler: (params: unknown, from: string) => unknown | Promise<unknown>,
  ): void
  start(): Promise<void>
  stop(): Promise<void>
}

type MeshTransportConstructor = new (options: {
  readonly nodeId: string
  readonly host: string
  readonly port: number
  readonly psk: { readonly key: Buffer; readonly identity: string }
  readonly peers: readonly OperatorEndpoint[]
  readonly requestTimeoutMs?: number
}) => MeshTransportLike

async function loadMeshTransport(repoRoot: string): Promise<MeshTransportConstructor> {
  const module = (await import(
    pathToFileURL(join(repoRoot, 'packages', 'mesh-core', 'lib', 'transport.js')).href
  )) as { MeshTransport: MeshTransportConstructor }
  return module.MeshTransport
}

/** Open the orchestrator side of the authenticated operator channel. */
export async function openMeshOperatorChannel(options: {
  readonly repoRoot: string
  readonly key: Buffer
  readonly peers: readonly OperatorEndpoint[]
  readonly requestTimeoutMs?: number
}): Promise<OperatorChannel> {
  const MeshTransport = await loadMeshTransport(options.repoRoot)
  const mesh = new MeshTransport({
    nodeId: OPERATOR_NODE_ID,
    host: '127.0.0.1',
    port: 0,
    psk: { key: options.key, identity: OPERATOR_NODE_ID },
    peers: options.peers,
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs }),
  })
  await mesh.start()
  let closed = false
  return {
    request: async <T = unknown>(
      peerId: string,
      method: string,
      params?: unknown,
      timeoutMs?: number,
    ): Promise<T> =>
      await mesh.request<T>(
        peerId,
        method,
        params ?? {},
        timeoutMs === undefined ? {} : { timeoutMs },
      ),
    close: async () => {
      if (closed) return
      closed = true
      await mesh.stop()
    },
  }
}

/** Start a peer operator listener; only the authenticated operator identity may call it. */
export async function openMeshOperatorServer(options: {
  readonly repoRoot: string
  readonly nodeId: string
  readonly host: string
  readonly port: number
  readonly key: Buffer
  readonly onRequest: (method: string, params: unknown, from: string) => Promise<unknown>
}): Promise<OperatorServer> {
  const MeshTransport = await loadMeshTransport(options.repoRoot)
  const mesh = new MeshTransport({
    nodeId: options.nodeId,
    host: options.host,
    port: options.port,
    psk: { key: options.key, identity: options.nodeId },
    peers: [{ id: OPERATOR_NODE_ID, host: '127.0.0.1', port: 1 }],
    requestTimeoutMs: 30_000,
  })
  for (const method of OPERATOR_METHOD_SET) {
    mesh.register(method, async (params, from) => {
      if (from !== OPERATOR_NODE_ID) throw new Error('operator peer is not authorized')
      return await options.onRequest(method, params, from)
    })
  }
  await mesh.start()
  let closed = false
  return {
    port: mesh.port,
    close: async () => {
      if (closed) return
      closed = true
      await mesh.stop()
    },
  }
}

/** Typed operator RPC facade; orchestration logic only depends on the channel. */
export class OperatorController {
  private readonly channel: OperatorChannel

  constructor(channel: OperatorChannel) {
    this.channel = channel
  }

  describe<T>(peerId: string, timeoutMs = 15_000): Promise<T> {
    return this.channel.request<T>(peerId, OPERATOR_METHODS.describe, {}, timeoutMs)
  }

  prepare<T>(peerId: string, config: unknown, timeoutMs = 120_000): Promise<T> {
    return this.channel.request<T>(peerId, OPERATOR_METHODS.prepare, config, timeoutMs)
  }

  start<T>(peerId: string, timeoutMs = 120_000): Promise<T> {
    return this.channel.request<T>(peerId, OPERATOR_METHODS.start, {}, timeoutMs)
  }

  stop<T>(peerId: string, timeoutMs = 60_000): Promise<T> {
    return this.channel.request<T>(peerId, OPERATOR_METHODS.stop, {}, timeoutMs)
  }

  status<T>(peerId: string, timeoutMs = 15_000): Promise<T> {
    return this.channel.request<T>(peerId, OPERATOR_METHODS.status, {}, timeoutMs)
  }

  dispose(): Promise<void> {
    return this.channel.close()
  }
}
