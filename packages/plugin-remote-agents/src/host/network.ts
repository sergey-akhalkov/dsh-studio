/** Real Host networking: authenticated mesh listener, LAN discovery and RPC names. */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createMeshRaftTransport,
  type DiscoveredJoinTarget,
  MeshDiscovery,
  type MeshPeerEndpoint,
  type MeshPskConfig,
  type MeshTlsConfig,
  MeshTransport,
  type RaftTransport,
} from '@dsh-studio/mesh-core'

export const DEFAULT_JOIN_DISCOVERY_PORT = 47824

export const REMOTE_AGENTS_RPC_METHODS = {
  leadOpen: 'remote-agents.lead.open',
  leadStream: 'remote-agents.lead.stream',
  leadPrompt: 'remote-agents.lead.prompt',
  workerAdmit: 'remote-agents.worker.admit',
  workerFollowUp: 'remote-agents.worker.followUp',
  workerCancel: 'remote-agents.worker.cancel',
  workerReconcile: 'remote-agents.worker.reconcile',
  workerStatus: 'remote-agents.worker.status',
  workerPlacement: 'remote-agents.worker.placement',
  workerPendingEvents: 'remote-agents.worker.pendingEvents',
  workerAcknowledgeEvent: 'remote-agents.worker.acknowledgeEvent',
  clusterAuthorize: 'remote-agents.cluster.authorize',
  pairingJoinRequest: 'remote-agents.pairing.joinRequest',
  pairingJoinConfirm: 'remote-agents.pairing.joinConfirm',
  pairingJoinComplete: 'remote-agents.pairing.joinComplete',
  remoteCatalog: 'remote-agents.remote.catalog',
  remoteSessionOpen: 'remote-agents.remote.sessionOpen',
  remoteSessionStream: 'remote-agents.remote.sessionStream',
  remotePrompt: 'remote-agents.remote.prompt',
  remoteStop: 'remote-agents.remote.stop',
  remoteDecision: 'remote-agents.remote.decision',
  remoteSessionUi: 'remote-agents.remote.sessionUi',
  remoteSessionAction: 'remote-agents.remote.sessionAction',
  rootSessionCatalog: 'remote-agents.root-session.catalog',
  rootSessionSpawn: 'remote-agents.root-session.spawn',
  rootSessionPrompt: 'remote-agents.root-session.prompt',
  rootSessionWait: 'remote-agents.root-session.wait',
  rootSessionStop: 'remote-agents.root-session.stop',
  rootSessionOwnerCommand: 'remote-agents.root-session.ownerCommand',
} as const

export interface HostNetworkTlsConfig {
  readonly caPath: string
  readonly certPath: string
  readonly keyPath: string
}

export interface HostNetworkPskConfig {
  readonly keyPath: string
}

export interface HostNetworkPeerConfig {
  readonly id: string
  readonly host: string
  readonly port: number
}

export interface HostNetworkDiscoveryConfig {
  readonly port: number
  readonly targets?: readonly string[]
  readonly targetPorts?: readonly number[]
  readonly announceIntervalMs?: number
}

export interface HostNetworkConfig {
  readonly host: string
  readonly port: number
  readonly peers?: readonly HostNetworkPeerConfig[]
  readonly tls?: HostNetworkTlsConfig
  readonly psk?: HostNetworkPskConfig
  readonly discovery?: HostNetworkDiscoveryConfig
  readonly requestTimeoutMs?: number
  readonly maxBodyBytes?: number
}

const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

// Session catalogs grow with history and easily exceed MeshTransport's 1 MiB default.
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function portOf(value: unknown, label: string, allowZero = false): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (allowZero ? 0 : 1) ||
    value > 65535
  ) {
    throw new Error(`remote-agents ${label} must be a valid port`)
  }
  return value
}

function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`remote-agents ${label} must be a non-empty string`)
  }
  return value
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`remote-agents ${label} must be a positive integer`)
  }
  return value
}

function parseTls(value: unknown): HostNetworkTlsConfig {
  if (!isRecord(value)) throw new Error('remote-agents network.tls must be an object')
  return {
    caPath: resolve(nonEmpty(value.caPath, 'network.tls.caPath')),
    certPath: resolve(nonEmpty(value.certPath, 'network.tls.certPath')),
    keyPath: resolve(nonEmpty(value.keyPath, 'network.tls.keyPath')),
  }
}

function parsePsk(value: unknown): HostNetworkPskConfig {
  if (!isRecord(value)) throw new Error('remote-agents network.psk must be an object')
  return {
    keyPath: resolve(nonEmpty(value.keyPath, 'network.psk.keyPath')),
  }
}

function parsePeers(value: unknown): HostNetworkPeerConfig[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('remote-agents network.peers must be an array')
  const seen = new Set<string>()
  return value.map((raw, index) => {
    if (!isRecord(raw)) throw new Error(`remote-agents network.peers[${index}] is invalid`)
    const id = nonEmpty(raw.id, `network.peers[${index}].id`)
    if (!ID_PATTERN.test(id)) throw new Error(`remote-agents network.peers[${index}].id is invalid`)
    if (seen.has(id)) throw new Error(`remote-agents network.peers[${index}].id is duplicated`)
    seen.add(id)
    return {
      id,
      host: nonEmpty(raw.host, `network.peers[${index}].host`),
      port: portOf(raw.port, `network.peers[${index}].port`),
    }
  })
}

export function parseDiscovery(value: unknown): HostNetworkDiscoveryConfig | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('remote-agents network.discovery must be an object')
  const targets =
    value.targets === undefined
      ? undefined
      : Array.isArray(value.targets) &&
          value.targets.every((item) => typeof item === 'string' && item.trim() !== '')
        ? [...value.targets]
        : (() => {
            throw new Error('remote-agents network.discovery.targets must be strings')
          })()
  const targetPorts =
    value.targetPorts === undefined
      ? undefined
      : Array.isArray(value.targetPorts)
        ? value.targetPorts.map((item, index) =>
            portOf(item, `network.discovery.targetPorts[${index}]`),
          )
        : (() => {
            throw new Error('remote-agents network.discovery.targetPorts must be an array')
          })()
  const announceIntervalMs =
    value.announceIntervalMs === undefined
      ? undefined
      : positiveInt(value.announceIntervalMs, 'network.discovery.announceIntervalMs')
  return {
    port: portOf(value.port, 'network.discovery.port'),
    ...(targets === undefined ? {} : { targets }),
    ...(targetPorts === undefined ? {} : { targetPorts }),
    ...(announceIntervalMs === undefined ? {} : { announceIntervalMs }),
  }
}

export interface ManagedHostNetwork {
  readonly host: string
  readonly port: number
  readonly pskKey: Buffer
  readonly peers: readonly HostNetworkPeerConfig[]
  readonly requestTimeoutMs?: number
  readonly maxBodyBytes?: number
}

/** Parse the optional machine-local network block; rejecting partial/mixed auth configs. */
export function parseHostNetworkConfig(value: unknown): HostNetworkConfig | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('remote-agents network must be an object')
  const host = nonEmpty(value.host, 'network.host')
  const port = portOf(value.port, 'network.port')
  const tls = value.tls === undefined ? undefined : parseTls(value.tls)
  const psk = value.psk === undefined ? undefined : parsePsk(value.psk)
  if ((tls === undefined) === (psk === undefined)) {
    throw new Error('remote-agents network requires exactly one of tls or psk')
  }
  const peers = parsePeers(value.peers)
  const discovery = parseDiscovery(value.discovery)
  const requestTimeoutMs =
    value.requestTimeoutMs === undefined
      ? undefined
      : positiveInt(value.requestTimeoutMs, 'network.requestTimeoutMs')
  const maxBodyBytes =
    value.maxBodyBytes === undefined
      ? undefined
      : positiveInt(value.maxBodyBytes, 'network.maxBodyBytes')
  return {
    host,
    port,
    ...(peers.length === 0 ? {} : { peers }),
    ...(tls === undefined ? {} : { tls }),
    ...(psk === undefined ? {} : { psk }),
    ...(discovery === undefined ? {} : { discovery }),
    ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
    ...(maxBodyBytes === undefined ? {} : { maxBodyBytes }),
  }
}

function loadAuth(
  config: HostNetworkConfig | undefined,
  nodeId: string,
): { tls?: MeshTlsConfig; psk?: MeshPskConfig } {
  if (config === undefined) {
    // Single-node loopback default: ephemeral random PSK with no configured
    // peers. It never leaves memory and cannot authenticate a remote node.
    return { psk: { key: randomBytes(32), identity: nodeId } }
  }
  if (config.tls !== undefined) {
    let ca: Buffer
    let cert: Buffer
    let key: Buffer
    try {
      ca = readFileSync(config.tls.caPath)
      cert = readFileSync(config.tls.certPath)
      key = readFileSync(config.tls.keyPath)
    } catch {
      throw new Error('remote-agents network TLS material could not be read')
    }
    return { tls: { ca, cert, key } }
  }
  if (config.psk !== undefined) {
    let key: Buffer
    try {
      key = readFileSync(config.psk.keyPath)
    } catch {
      throw new Error('remote-agents network PSK could not be read')
    }
    if (key.length < 16) throw new Error('remote-agents network PSK must be at least 16 bytes')
    return { psk: { key, identity: nodeId } }
  }
  throw new Error('remote-agents network has no authentication material')
}

/** Create the authenticated mesh listener for one node; caller starts and stops it. */
export function createHostMeshTransport(
  config: HostNetworkConfig | undefined,
  nodeId: string,
): MeshTransport {
  const auth = loadAuth(config, nodeId)
  const peers: MeshPeerEndpoint[] = (config?.peers ?? []).map((peer) => ({
    id: peer.id,
    host: peer.host,
    port: peer.port,
  }))
  return new MeshTransport({
    nodeId,
    host: config?.host ?? '127.0.0.1',
    port: config?.port ?? 0,
    ...(auth.tls === undefined ? {} : { tls: auth.tls }),
    ...(auth.psk === undefined ? {} : { psk: auth.psk }),
    peers,
    ...(config?.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: config.requestTimeoutMs }),
    // Uploads and large prompts are base64 JSON actions; keep the request bound
    // aligned with the response bound instead of MeshTransport's 1 MiB default.
    maxBodyBytes: config?.maxBodyBytes ?? MAX_RESPONSE_BYTES,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  })
}

/** Authenticated mesh transport backed by plugin-generated managed network material. */
export function createManagedMeshTransport(
  network: ManagedHostNetwork,
  nodeId: string,
): MeshTransport {
  return new MeshTransport({
    nodeId,
    host: network.host,
    port: network.port,
    psk: { key: network.pskKey, identity: nodeId },
    peers: network.peers.map((peer) => ({ id: peer.id, host: peer.host, port: peer.port })),
    ...(network.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: network.requestTimeoutMs }),
    maxBodyBytes: network.maxBodyBytes ?? MAX_RESPONSE_BYTES,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  })
}

/** Optional UDP discovery, advertising this node only as a join candidate. */
export function createHostDiscovery(
  config: HostNetworkConfig | undefined,
  context: {
    readonly nodeId: string
    readonly label: string
    readonly publicKey: string
    readonly onCandidate: (candidate: {
      readonly nodeId: string
      readonly label: string
      readonly host: string
      readonly port: number
      readonly joinPort: number
      readonly publicKey: string
      readonly seenAt: number
    }) => void
  },
  meshPort: number,
): MeshDiscovery | undefined {
  const discovery = config?.discovery
  if (discovery === undefined) return undefined
  return new MeshDiscovery({
    role: 'available',
    protocol: 'remote-agents',
    nodeId: context.nodeId,
    label: context.label,
    port: meshPort,
    discoveryPort: discovery.port,
    joinPort: meshPort,
    publicKey: context.publicKey,
    ...(discovery.targets === undefined ? {} : { targets: discovery.targets }),
    ...(discovery.targetPorts === undefined ? {} : { targetPorts: discovery.targetPorts }),
    ...(discovery.announceIntervalMs === undefined
      ? {}
      : { announceIntervalMs: discovery.announceIntervalMs }),
    onCandidate: context.onCandidate,
  })
}

/** Configured trusted PC discovery: a public join target only, never cluster secrets. */
export function createHostJoinTargetDiscovery(
  discoveryConfig: HostNetworkDiscoveryConfig | undefined,
  context: {
    readonly nodeId: string
    readonly label: string
    readonly publicKey: string
    readonly onCandidate?: (candidate: {
      readonly nodeId: string
      readonly label: string
      readonly host: string
      readonly port: number
      readonly joinPort: number
      readonly publicKey: string
      readonly seenAt: number
    }) => void
  },
  meshPort: number,
  joinPort: number,
): MeshDiscovery | undefined {
  if (discoveryConfig === undefined) return undefined
  return new MeshDiscovery({
    role: 'join-target',
    protocol: 'remote-agents',
    nodeId: context.nodeId,
    label: context.label,
    port: meshPort,
    discoveryPort: discoveryConfig.port,
    joinPort,
    publicKey: context.publicKey,
    ...(discoveryConfig.targets === undefined ? {} : { targets: discoveryConfig.targets }),
    ...(discoveryConfig.targetPorts === undefined
      ? {}
      : { targetPorts: discoveryConfig.targetPorts }),
    ...(discoveryConfig.announceIntervalMs === undefined
      ? {}
      : { announceIntervalMs: discoveryConfig.announceIntervalMs }),
    ...(context.onCandidate === undefined ? {} : { onCandidate: context.onCandidate }),
  })
}

/** Fresh PC opt-in scan: listens for trusted join targets and never announces or trusts. */
export function createHostJoinScanDiscovery(
  discoveryConfig: HostNetworkDiscoveryConfig | undefined,
  nodeId: string,
  onJoinTarget: (target: DiscoveredJoinTarget) => void,
): MeshDiscovery {
  const config = discoveryConfig ?? { port: DEFAULT_JOIN_DISCOVERY_PORT }
  return new MeshDiscovery({
    role: 'scan',
    protocol: 'remote-agents',
    nodeId,
    label: nodeId,
    port: 0,
    discoveryPort: config.port,
    ...(config.targets === undefined ? {} : { targets: config.targets }),
    ...(config.targetPorts === undefined ? {} : { targetPorts: config.targetPorts }),
    ...(config.announceIntervalMs === undefined
      ? {}
      : { announceIntervalMs: config.announceIntervalMs }),
    onJoinTarget,
  })
}

/** Raft transport backed by the mesh listener, resolved lazily when the listener starts. */
export function createDeferredMeshRaftTransport(
  getMesh: () => MeshTransport | undefined,
  timeoutMs?: number,
): RaftTransport {
  return {
    requestVote: (peer, request, signal) => {
      const mesh = getMesh()
      if (mesh === undefined) return Promise.reject(new Error('peer transport is not configured'))
      return createMeshRaftTransport(
        mesh,
        timeoutMs === undefined ? {} : { timeoutMs },
      ).requestVote(peer, request, signal)
    },
    appendEntries: (peer, request, signal) => {
      const mesh = getMesh()
      if (mesh === undefined) return Promise.reject(new Error('peer transport is not configured'))
      return createMeshRaftTransport(
        mesh,
        timeoutMs === undefined ? {} : { timeoutMs },
      ).appendEntries(peer, request, signal)
    },
  }
}
