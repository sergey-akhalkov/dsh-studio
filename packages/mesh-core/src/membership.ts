/** Replicated cluster membership: voter/worker roles and membership change context. */
import { isRecord } from './guards.js'
import type { MeshAuthorizationPolicy } from './policy.js'
import type { RaftClusterConfig, RaftPeerEndpoint } from './raft.js'

/** A node can vote, receive work, or both; roles are derived from the config rosters. */
export type MembershipRole = 'voter' | 'worker' | 'both'

export type MembershipChangeKind = 'voter.add' | 'voter.remove' | 'worker.add' | 'worker.remove'

export interface MembershipChange {
  readonly kind: MembershipChangeKind
  readonly nodeId: string
  /** Endpoint recorded for a voter or worker addition. */
  readonly endpoint?: RaftPeerEndpoint
  /** Opaque plugin authorization context, for example a signed owner-device proof. */
  readonly authorization?: unknown
}

export interface MembershipChangeOptions {
  /** Opaque plugin authorization context carried into the replicated config entry. */
  readonly authorization?: unknown
  readonly timeoutMs?: number
}

/** A plugin policy for membership changes; `authorizeApply` receives no wall-clock input. */
export type MembershipAuthorizationPolicy<TState = unknown> = MeshAuthorizationPolicy<
  MembershipChange,
  TState
>

const MEMBERSHIP_CHANGE_KINDS: readonly MembershipChangeKind[] = [
  'voter.add',
  'voter.remove',
  'worker.add',
  'worker.remove',
]

export function workersOf(config: Pick<RaftClusterConfig, 'workers'>): readonly string[] {
  return config.workers ?? []
}

export function isVoter(config: Pick<RaftClusterConfig, 'voters'>, nodeId: string): boolean {
  return config.voters.includes(nodeId)
}

export function isWorker(config: Pick<RaftClusterConfig, 'workers'>, nodeId: string): boolean {
  return workersOf(config).includes(nodeId)
}

export function membershipRoleOf(
  config: Pick<RaftClusterConfig, 'voters' | 'workers'>,
  nodeId: string,
): MembershipRole | undefined {
  const voter = isVoter(config, nodeId)
  const worker = isWorker(config, nodeId)
  if (voter && worker) return 'both'
  if (voter) return 'voter'
  if (worker) return 'worker'
  return undefined
}

function isEndpoint(value: unknown): value is RaftPeerEndpoint {
  return (
    isRecord(value) &&
    typeof value.host === 'string' &&
    value.host.length > 0 &&
    typeof value.port === 'number' &&
    Number.isSafeInteger(value.port) &&
    value.port >= 1 &&
    value.port <= 65535
  )
}

export function isMembershipChange(value: unknown): value is MembershipChange {
  if (!isRecord(value)) return false
  if (
    typeof value.kind !== 'string' ||
    !MEMBERSHIP_CHANGE_KINDS.includes(value.kind as MembershipChangeKind)
  ) {
    return false
  }
  if (typeof value.nodeId !== 'string' || value.nodeId.length === 0) return false
  if (value.endpoint !== undefined && !isEndpoint(value.endpoint)) return false
  return true
}

export function cloneMembershipChange(change: MembershipChange): MembershipChange {
  return {
    kind: change.kind,
    nodeId: change.nodeId,
    ...(change.endpoint === undefined
      ? {}
      : { endpoint: { host: change.endpoint.host, port: change.endpoint.port } }),
    ...(change.authorization === undefined ? {} : { authorization: change.authorization }),
  }
}
