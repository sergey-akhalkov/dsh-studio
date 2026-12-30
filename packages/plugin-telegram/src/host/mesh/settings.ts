/** Machine-local LAN mesh settings. Secrets stay in the profile or TLS files, never in state. */
import { readFileSync } from 'node:fs'
import type { MeshPeerEndpoint, MeshTlsConfig } from '@dsh-studio/mesh-core'

/** One static peer endpoint on the trusted LAN. */
export interface MeshPeerConfig {
  readonly id: string
  readonly host: string
  readonly port: number
}

/** Validated machine-local mesh configuration embedded under the telegram row's `mesh` key. */
export interface MeshConfig {
  readonly label?: string
  readonly listenHost: string
  readonly listenPort: number
  readonly peers: readonly MeshPeerConfig[]
  readonly caFile: string
  readonly certFile: string
  readonly keyFile: string
  readonly stateDir?: string
  readonly heartbeatIntervalMs?: number
  readonly electionTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly handoffDelayMs?: number
  readonly rpcTimeoutMs?: number
  readonly pollTimeoutSec?: number
  readonly questionTtlMs?: number
  readonly approvalWaitMs?: number
  /** Timeout without an active quorum leader before emergency Hub ownership (default 300000 ms). */
  readonly failoverTimeoutMs?: number
}

export type MeshConfigResult =
  | { readonly kind: 'valid'; readonly config: MeshConfig }
  | { readonly kind: 'invalid'; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Validate the machine-local config without touching the network or filesystem. */
export function resolveMeshConfig(value: unknown, nodeId: string): MeshConfigResult {
  if (!isRecord(value)) return { kind: 'invalid', reason: 'mesh must be an object' }
  const host = value.listenHost
  const port = value.listenPort
  if (typeof host !== 'string' || host.trim() === '')
    return { kind: 'invalid', reason: 'mesh.listenHost is required' }
  if (!Number.isSafeInteger(port) || (port as number) < 1 || (port as number) > 65535) {
    return { kind: 'invalid', reason: 'mesh.listenPort must be an integer from 1 to 65535' }
  }
  for (const key of ['caFile', 'certFile', 'keyFile'] as const) {
    if (typeof value[key] !== 'string' || (value[key] as string).trim() === '') {
      return { kind: 'invalid', reason: `mesh.${key} is required` }
    }
  }
  if (!Array.isArray(value.peers)) return { kind: 'invalid', reason: 'mesh.peers must be an array' }
  const peers: MeshPeerConfig[] = []
  const ids = new Set<string>([nodeId])
  for (const [index, raw] of value.peers.entries()) {
    if (!isRecord(raw)) return { kind: 'invalid', reason: `mesh.peers[${index}] must be an object` }
    const id = raw.id
    const rawHost = raw.host
    const rawPort = raw.port
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
      return { kind: 'invalid', reason: `mesh.peers[${index}].id is invalid` }
    }
    if (ids.has(id)) return { kind: 'invalid', reason: `duplicate or local peer id: ${id}` }
    ids.add(id)
    if (typeof rawHost !== 'string' || rawHost.trim() === '') {
      return { kind: 'invalid', reason: `mesh.peers[${index}].host is required` }
    }
    if (!Number.isSafeInteger(rawPort) || (rawPort as number) < 1 || (rawPort as number) > 65535) {
      return { kind: 'invalid', reason: `mesh.peers[${index}].port is invalid` }
    }
    peers.push({ id, host: rawHost.trim(), port: rawPort as number })
  }
  const optional: Array<[keyof MeshConfig, string]> = [
    ['heartbeatIntervalMs', 'heartbeatIntervalMs'],
    ['electionTimeoutMs', 'electionTimeoutMs'],
    ['leaseDurationMs', 'leaseDurationMs'],
    ['handoffDelayMs', 'handoffDelayMs'],
    ['rpcTimeoutMs', 'rpcTimeoutMs'],
    ['pollTimeoutSec', 'pollTimeoutSec'],
    ['questionTtlMs', 'questionTtlMs'],
    ['approvalWaitMs', 'approvalWaitMs'],
    ['failoverTimeoutMs', 'failoverTimeoutMs'],
  ]
  const timings: Partial<Record<string, number>> = {}
  for (const [key, label] of optional) {
    if (value[key] === undefined) continue
    const parsed = positiveInt(value[key])
    if (parsed === undefined)
      return { kind: 'invalid', reason: `mesh.${label} must be a positive integer` }
    timings[key] = parsed
  }
  const label =
    typeof value.label === 'string' && value.label.trim() !== '' ? value.label.trim() : undefined
  const stateDir =
    typeof value.stateDir === 'string' && value.stateDir.trim() !== ''
      ? value.stateDir.trim()
      : undefined
  return {
    kind: 'valid',
    config: {
      listenHost: host.trim(),
      listenPort: port as number,
      peers,
      caFile: value.caFile as string,
      certFile: value.certFile as string,
      keyFile: value.keyFile as string,
      ...(label === undefined ? {} : { label }),
      ...(stateDir === undefined ? {} : { stateDir }),
      ...timings,
    },
  }
}

/** Load PEM files only when this is a voting Hub candidate; files are machine-local. */
export function loadMeshTls(config: MeshConfig): MeshTlsConfig {
  return {
    ca: readFileSync(config.caFile),
    cert: readFileSync(config.certFile),
    key: readFileSync(config.keyFile),
  }
}

/** Every configured node is both a Connector and a Hub voter. */
export function meshPeers(config: Pick<MeshConfig, 'peers'>): readonly MeshPeerEndpoint[] {
  return config.peers.map((peer) => ({ id: peer.id, host: peer.host, port: peer.port }))
}

/** Stable voter set: local node plus every configured peer. */
export function meshVoters(nodeId: string, config: Pick<MeshConfig, 'peers'>): readonly string[] {
  return [nodeId, ...config.peers.map((peer) => peer.id)]
}

/** Quorum for the fixed voter set. */
export function meshQuorum(voters: readonly string[]): number {
  return Math.floor(voters.length / 2) + 1
}
