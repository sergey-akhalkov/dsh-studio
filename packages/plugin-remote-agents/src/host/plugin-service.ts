/** Narrow cluster service exposed to other Host plugins. */
import { ClusterError } from './cluster.js'

export type ClusterCapabilityMode = 'normal' | 'emergency' | 'none'

/** Last known fixed owner for one capability. Null means no permitted owner. */
export interface ClusterCapabilityOwnership {
  readonly capability: string
  readonly ownerNodeId: string | null
  readonly generation: number
  readonly mode: ClusterCapabilityMode
  readonly term: number | null
  readonly epoch: number | null
  readonly updatedAt: number
}

export interface ClusterPluginHostStatus {
  readonly configured: boolean
  readonly running: boolean
  readonly nodeId: string | null
  readonly clusterId: string | null
  readonly role: string | null
  readonly leaderId: string | null
  readonly activeLeader: boolean
  readonly term: number
  readonly commitIndex: number
  readonly quorum: number
  readonly voters: readonly string[]
  readonly workers: readonly string[]
  readonly lease: {
    readonly term: number
    readonly epoch: number
    readonly leaderId: string
  } | null
}

export interface ClusterPluginStatus extends ClusterPluginHostStatus {
  readonly owners: Readonly<Record<string, ClusterCapabilityOwnership>>
}

export type ClusterPluginListener = (status: ClusterPluginStatus) => void

export type ClusterPeerRpcHandler = (
  params: unknown,
  from: string,
) => unknown | Promise<unknown>

export interface ClusterPluginServiceHost {
  status(): ClusterPluginHostStatus
  authorizePeer(nodeId: string): void
  requestPeer<T>(nodeId: string, method: string, params: unknown, timeoutMs?: number): Promise<T>
  registerInbound(
    method: string,
    handler: (params: unknown, from: string) => Promise<unknown>,
  ): () => void
}

export interface ClusterPluginServiceOptions {
  readonly host: ClusterPluginServiceHost
  readonly pollIntervalMs?: number
}

export interface CallCurrentWriterOptions {
  readonly timeoutMs?: number
}

interface RegisteredRpc {
  readonly handler: ClusterPeerRpcHandler
  readonly disposeInbound: () => void
}

const PLUGIN_RPC_METHOD = /^plugin\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/
const MAX_PLUGIN_RPC_METHOD_LENGTH = 128
const DEFAULT_POLL_INTERVAL_MS = 200

function cloneOwnership(value: ClusterCapabilityOwnership): ClusterCapabilityOwnership {
  return { ...value }
}

function cloneStatus(
  base: ClusterPluginHostStatus,
  owners: ReadonlyMap<string, ClusterCapabilityOwnership>,
): ClusterPluginStatus {
  return {
    ...base,
    voters: [...base.voters],
    workers: [...base.workers],
    ...(base.lease === null ? { lease: null } : { lease: { ...base.lease } }),
    owners: Object.fromEntries(
      [...owners.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([capability, owner]) => [capability, cloneOwnership(owner)]),
    ),
  }
}

/**
 * Public host-plugin seam. It exposes read-only cluster observations, a single
 * owner-addressed RPC path, and explicitly registered `plugin.<id>.<method>`
 * handlers. Peer identity always comes from the authenticated mesh transport.
 */
export class ClusterPluginService {
  private readonly host: ClusterPluginServiceHost
  private readonly pollIntervalMs: number
  private readonly listeners = new Set<ClusterPluginListener>()
  private readonly owners = new Map<string, ClusterCapabilityOwnership>()
  private readonly rpcs = new Map<string, RegisteredRpc>()
  private timer: ReturnType<typeof setInterval> | undefined
  private lastPublished: string | undefined

  constructor(options: ClusterPluginServiceOptions) {
    this.host = options.host
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  }

  status(): ClusterPluginStatus {
    return cloneStatus(this.host.status(), this.owners)
  }

  subscribe(listener: ClusterPluginListener): () => void {
    const wrapped: ClusterPluginListener = (status) => listener(status)
    this.listeners.add(wrapped)
    const snapshot = this.status()
    this.lastPublished ??= JSON.stringify(snapshot)
    this.notify(wrapped, snapshot)
    return () => {
      this.listeners.delete(wrapped)
    }
  }

  refresh(): void {
    const snapshot = this.status()
    const serialized = JSON.stringify(snapshot)
    if (serialized === this.lastPublished) return
    this.lastPublished = serialized
    for (const listener of this.listeners) this.notify(listener, snapshot)
  }

  start(): void {
    if (this.timer !== undefined || this.pollIntervalMs <= 0) return
    this.refresh()
    this.timer = setInterval(() => this.refresh(), this.pollIntervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer === undefined) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  dispose(): void {
    this.stop()
    this.listeners.clear()
    for (const rpc of [...this.rpcs.values()]) rpc.disposeInbound()
    this.rpcs.clear()
  }

  /** Trusted runtime policy updates the current capability owner; plugins only read it. */
  updateCapabilityOwnership(ownership: ClusterCapabilityOwnership): void {
    if (ownership.capability.trim() === '') {
      throw new ClusterError('invalid-request', 'capability name is required')
    }
    this.owners.set(ownership.capability, cloneOwnership(ownership))
    this.refresh()
  }

  currentWriter(capability = 'memory-writer'): string | null {
    const explicit = this.owners.get(capability)
    if (explicit !== undefined) return explicit.ownerNodeId
    const base = this.host.status()
    return base.configured ? base.leaderId : null
  }

  registerPeerRpc(method: string, handler: ClusterPeerRpcHandler): () => void {
    if (
      typeof method !== 'string' ||
      method.length > MAX_PLUGIN_RPC_METHOD_LENGTH ||
      !PLUGIN_RPC_METHOD.test(method)
    ) {
      throw new ClusterError(
        'invalid-request',
        'plugin RPC method must match plugin.<pluginId>.<method>',
      )
    }
    if (typeof handler !== 'function') {
      throw new ClusterError('invalid-request', 'plugin RPC handler must be a function')
    }
    if (this.rpcs.has(method)) {
      throw new ClusterError('invalid-request', `plugin RPC ${method} is already registered`)
    }
    let registered: RegisteredRpc | undefined
    const inbound = async (params: unknown, from: string): Promise<unknown> => {
      if (registered === undefined || this.rpcs.get(method) !== registered) {
        throw new ClusterError('invalid-request', `plugin RPC ${method} is not registered`)
      }
      this.host.authorizePeer(from)
      return await handler(params, from)
    }
    const disposeInbound = this.host.registerInbound(method, inbound)
    registered = { handler, disposeInbound }
    this.rpcs.set(method, registered)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.rpcs.get(method) !== registered) return
      this.rpcs.delete(method)
      disposeInbound()
    }
  }

  async callCurrentWriter<T>(
    capability: string,
    method: string,
    params: unknown,
    options: CallCurrentWriterOptions = {},
  ): Promise<T> {
    const owner = this.currentWriter(capability)
    if (owner === null) {
      throw new ClusterError('leader-unavailable', `no current owner for ${capability}`)
    }
    const rpc = this.rpcs.get(method)
    if (rpc === undefined) {
      throw new ClusterError('invalid-request', `plugin RPC ${method} is not registered`)
    }
    const status = this.host.status()
    if (owner === status.nodeId) {
      this.host.authorizePeer(owner)
      return (await rpc.handler(params, owner)) as T
    }
    return await this.host.requestPeer<T>(owner, method, params, options.timeoutMs)
  }

  private notify(listener: ClusterPluginListener, snapshot: ClusterPluginStatus): void {
    try {
      listener(snapshot)
    } catch {
      // A broken observer must not prevent other plugins from receiving leadership changes.
    }
  }
}
