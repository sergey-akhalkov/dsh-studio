import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import {
  type OwnerAuthorityConfig,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustState,
  ownerPayloadHash,
  verifyOwnerProofAtIngress,
} from '@dsh-studio/mesh-core'
import { ClusterError } from './cluster.js'
import { REMOTE_AGENTS_RPC_METHODS } from './network.js'

const OPERATIONS = new Set(['spawn', 'prompt', 'wait', 'stop'])
const MAX_DEPTH = 8

export interface RootSessionBinding {
  readonly sessionId: string
  readonly createdAt: number
  readonly cwd?: string
  readonly workspaceId?: string
}

export interface RootSessionHostPort {
  list(callerSessionId: string, input?: { readonly nodeId?: string }): Promise<unknown>
  localCatalog?(): Promise<{
    readonly nodeId: 'local'
    readonly workspaces: readonly {
      readonly id: string
      readonly title?: string
      readonly path?: string
    }[]
  }>
  spawn(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly workspaceId: string
      readonly agentPreset?: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prompt(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly sessionId: string
      readonly text: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  wait(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly sessionId: string
      readonly promptRequestId: string
      readonly afterSeq?: number
      readonly timeoutMs?: number
      readonly maxMessages?: number
      readonly limit?: number
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  stop(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly sessionId: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  sessionBinding(sessionId: string): Promise<RootSessionBinding | undefined>
}

export interface RootSessionAuthorityPort {
  grant(request: unknown): unknown
  revoke(sessionId: string): boolean
  setPolicy(policy: unknown): unknown
  approvePolicy(taskId: string): unknown
  suspendPolicy(taskId: string, reason?: string): unknown
  clearPolicy(taskId: string): boolean
}

export interface RootSessionServices {
  readonly sessionToolsHost?: RootSessionHostPort
  readonly sessionSpawnAuthority?: RootSessionAuthorityPort
}

export interface RemoteRootSessionTarget {
  readonly nodeId: string
  readonly label?: string
  readonly reachable: boolean
  readonly workspaces: readonly {
    readonly id: string
    readonly title?: string
    readonly path?: string
  }[]
  readonly error?: { readonly code: string; readonly message: string }
}

export interface RemoteRootSessionTransportPort {
  listTargets(): Promise<readonly RemoteRootSessionTarget[]>
  spawn(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  wait(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  stop(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
}

export interface RootSessionAddress {
  readonly nodeId: string
  readonly clusterId: string
  readonly profileId: string
  readonly instanceId: string
}

export interface OwnerTrustViewLike {
  readonly state: OwnerTrustState
  readonly confirmation: { readonly revision: number; readonly confirmedAt: number } | null
}

export interface RootSessionTransportOptions {
  readonly status: () => {
    readonly configured: boolean
    readonly nodeId?: string
    readonly clusterId?: string
  }
  readonly peerNodeIds: () => readonly string[]
  readonly isTrustedNode: (nodeId: string) => boolean
  readonly isRevokedNode: (nodeId: string) => boolean
  readonly assertPeerAuthorized: (nodeId: string) => void
  readonly requestPeer: <T>(
    nodeId: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    signal?: AbortSignal,
  ) => Promise<T>
  readonly targetAddress: () => RootSessionAddress
  readonly assertTargetAddress: (expected: {
    readonly nodeId?: string
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  }) => void
  readonly host: () => RootSessionHostPort | undefined
  readonly authority: () => RootSessionAuthorityPort | undefined
  readonly allowedWorkspaceIds: () => readonly string[] | undefined
  readonly allowedWorkspaceRoots?: () => readonly string[] | undefined
  readonly label?: () => string | undefined
  readonly now: () => number
  readonly ownerTrustView: () => OwnerTrustViewLike
  readonly ownerConfig: () => OwnerAuthorityConfig
  readonly verifier: OwnerProofVerifier
  readonly maxOwnerTrustStalenessMs: number
  readonly proofStatePath?: string
}

interface ForwardedLimits {
  readonly operations: readonly string[]
  readonly allowedNodeIds: readonly string[]
  readonly allowedWorkspaceIds: readonly string[]
  readonly maxActiveChildren: number
  readonly maxTotalSpawns: number
  readonly maxSpawnsPerMinute: number
  readonly remainingDepth: number
  readonly expiresAt: number
}

interface ForwardedChildPolicy extends ForwardedLimits {
  readonly childPolicy?: ForwardedChildPolicy
}

interface ForwardedGrant extends ForwardedLimits {
  readonly campaign?: string
  readonly taskId?: string
  readonly foreignSessionIds?: readonly string[]
  readonly childPolicy?: ForwardedChildPolicy
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function invalidDelegation(message: string): ClusterError {
  return new ClusterError('invalid-delegation', message)
}

function readStringList(value: unknown, label: string, allowEmpty = false): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || (value.length === 0 && !allowEmpty)) {
    throw invalidDelegation(`${label} must be a non-empty array`)
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!nonEmptyString(item)) throw invalidDelegation(`${label} must contain strings`)
    const trimmed = item.trim()
    if (seen.has(trimmed)) throw invalidDelegation(`${label} contains a duplicate`)
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

function parseLimits(value: unknown, label: string, now: number): ForwardedLimits {
  if (!isRecord(value)) throw invalidDelegation(`${label} must be an object`)
  if (!Array.isArray(value.operations) || value.operations.length === 0) {
    throw invalidDelegation(`${label}.operations must be a non-empty array`)
  }
  const operations: string[] = []
  for (const operation of value.operations) {
    if (typeof operation !== 'string' || !OPERATIONS.has(operation)) {
      throw invalidDelegation(`${label}.operations contains an unsupported operation`)
    }
    if (!operations.includes(operation)) operations.push(operation)
  }
  if (!positiveInteger(value.maxActiveChildren)) {
    throw invalidDelegation(`${label}.maxActiveChildren must be a positive integer`)
  }
  if (!positiveInteger(value.maxTotalSpawns)) {
    throw invalidDelegation(`${label}.maxTotalSpawns must be a positive integer`)
  }
  if (!positiveInteger(value.maxSpawnsPerMinute)) {
    throw invalidDelegation(`${label}.maxSpawnsPerMinute must be a positive integer`)
  }
  if (
    typeof value.remainingDepth !== 'number' ||
    !Number.isSafeInteger(value.remainingDepth) ||
    value.remainingDepth < 0 ||
    value.remainingDepth > MAX_DEPTH
  ) {
    throw invalidDelegation(
      `${label}.remainingDepth must be an integer from 0 to ${String(MAX_DEPTH)}`,
    )
  }
  if (!positiveInteger(value.expiresAt) || value.expiresAt <= now) {
    throw new ClusterError('grant-expired', 'forwarded grant expiry is missing or expired')
  }
  const allowedNodeIds = readStringList(value.allowedNodeIds, `${label}.allowedNodeIds`)
  const allowedWorkspaceIds = readStringList(
    value.allowedWorkspaceIds,
    `${label}.allowedWorkspaceIds`,
  )
  if (allowedNodeIds === undefined) throw invalidDelegation(`${label}.allowedNodeIds is required`)
  if (allowedWorkspaceIds === undefined) {
    throw invalidDelegation(`${label}.allowedWorkspaceIds is required`)
  }
  return {
    operations,
    allowedNodeIds,
    allowedWorkspaceIds,
    maxActiveChildren: value.maxActiveChildren,
    maxTotalSpawns: value.maxTotalSpawns,
    maxSpawnsPerMinute: value.maxSpawnsPerMinute,
    remainingDepth: value.remainingDepth,
    expiresAt: value.expiresAt,
  }
}

function parseChildPolicy(
  value: unknown,
  label: string,
  parent: ForwardedLimits,
  now: number,
): ForwardedChildPolicy {
  const child = parseLimits(value, label, now)
  if (parent.remainingDepth === 0) {
    throw invalidDelegation(`${label}: a depth-zero parent cannot grant a child`)
  }
  if (child.remainingDepth > parent.remainingDepth - 1) {
    throw invalidDelegation(
      `${label}.remainingDepth must be at most parent remainingDepth minus one`,
    )
  }
  if (child.expiresAt > parent.expiresAt) {
    throw invalidDelegation(`${label}.expiresAt must not exceed the parent expiry`)
  }
  if (child.allowedNodeIds.some((id) => !parent.allowedNodeIds.includes(id))) {
    throw invalidDelegation(`${label}.allowedNodeIds must be inside the parent scope`)
  }
  if (child.allowedWorkspaceIds.some((id) => !parent.allowedWorkspaceIds.includes(id))) {
    throw invalidDelegation(`${label}.allowedWorkspaceIds must be inside the parent scope`)
  }
  if (child.operations.some((operation) => !parent.operations.includes(operation))) {
    throw invalidDelegation(`${label}.operations must be inside the parent operations`)
  }
  if (child.maxActiveChildren > parent.maxActiveChildren) {
    throw invalidDelegation(`${label}.maxActiveChildren must not exceed the parent limit`)
  }
  if (child.maxTotalSpawns > parent.maxTotalSpawns) {
    throw invalidDelegation(`${label}.maxTotalSpawns must not exceed the parent limit`)
  }
  if (child.maxSpawnsPerMinute > parent.maxSpawnsPerMinute) {
    throw invalidDelegation(`${label}.maxSpawnsPerMinute must not exceed the parent limit`)
  }
  if (!isRecord(value)) throw invalidDelegation(`${label} must be an object`)
  const nested =
    value.childPolicy === undefined
      ? undefined
      : parseChildPolicy(value.childPolicy, `${label}.childPolicy`, child, now)
  return { ...child, ...(nested === undefined ? {} : { childPolicy: nested }) }
}

function parseForwardedGrant(
  value: unknown,
  context: {
    readonly operation: string
    readonly targetNodeId: string
    readonly workspaceId?: string
    readonly now: number
  },
): ForwardedGrant {
  if (!isRecord(value))
    throw new ClusterError('grant-required', 'a forwarded caller grant is required')
  const limits = parseLimits(value, 'callerGrant', context.now)
  if (!limits.operations.includes(context.operation)) {
    throw new ClusterError(
      'operation-not-allowed',
      `caller grant does not allow ${context.operation}`,
    )
  }
  if (!limits.allowedNodeIds.includes(context.targetNodeId)) {
    throw new ClusterError('target-not-allowed', 'caller grant does not include this target PC')
  }
  if (
    context.workspaceId !== undefined &&
    !limits.allowedWorkspaceIds.includes(context.workspaceId)
  ) {
    throw new ClusterError('target-not-allowed', 'caller grant does not include this workspace')
  }
  if (value.campaign !== undefined && !nonEmptyString(value.campaign)) {
    throw invalidDelegation('callerGrant.campaign must be a non-empty string')
  }
  if (value.taskId !== undefined && !nonEmptyString(value.taskId)) {
    throw invalidDelegation('callerGrant.taskId must be a non-empty string')
  }
  const foreignSessionIds = readStringList(
    value.foreignSessionIds,
    'callerGrant.foreignSessionIds',
    true,
  )
  const childPolicy =
    value.childPolicy === undefined
      ? undefined
      : parseChildPolicy(value.childPolicy, 'callerGrant.childPolicy', limits, context.now)
  return {
    ...limits,
    ...(nonEmptyString(value.campaign) ? { campaign: value.campaign.trim() } : {}),
    ...(nonEmptyString(value.taskId) ? { taskId: value.taskId.trim() } : {}),
    ...(foreignSessionIds === undefined ? {} : { foreignSessionIds }),
    ...(childPolicy === undefined ? {} : { childPolicy }),
  }
}

function mapChildPolicy(
  policy: ForwardedChildPolicy,
  targetNodeId: string,
  callerNodeId: string,
): ForwardedChildPolicy {
  const allowedNodeIds = [
    ...new Set(
      policy.allowedNodeIds.map((id) =>
        id === targetNodeId ? 'local' : id === 'local' ? callerNodeId : id,
      ),
    ),
  ]
  return {
    operations: [...policy.operations],
    allowedNodeIds,
    allowedWorkspaceIds: [...policy.allowedWorkspaceIds],
    maxActiveChildren: policy.maxActiveChildren,
    maxTotalSpawns: policy.maxTotalSpawns,
    maxSpawnsPerMinute: policy.maxSpawnsPerMinute,
    remainingDepth: policy.remainingDepth,
    expiresAt: policy.expiresAt,
    ...(policy.childPolicy === undefined
      ? {}
      : { childPolicy: mapChildPolicy(policy.childPolicy, targetNodeId, callerNodeId) }),
  }
}

function remoteCallerKey(from: string, callerSessionId: string): string {
  return `remote-root:${from}:${callerSessionId}`
}

function codeOf(error: unknown, fallback: string): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code
  }
  return fallback
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function definiteRemoteRefusal(code: string): boolean {
  return new Set([
    'not-trusted',
    'node-revoked',
    'unknown-node',
    'not-configured',
    'unconfigured',
    'address-mismatch',
    'invalid-request',
    'invalid-delegation',
    'invalid-proof',
    'owner-proof-required',
    'proof-replayed',
    'trust-unconfirmed',
    'unknown-owner-device',
    'origin-mismatch',
    'cluster-mismatch',
    'grant-required',
    'grant-expired',
    'grant-revoked',
    'operation-not-allowed',
    'target-not-allowed',
    'workspace-not-found',
    'session-not-found',
    'session-service-unavailable',
    'schedule-guard-unavailable',
    'policy-not-found',
    'policy-expired',
    'policy-state-corrupt',
    'policy-state-persist-failed',
    'forbidden',
    'payload-too-large',
    'node-offline',
  ]).has(code)
}

function asOwnerProof(value: unknown): OwnerProof {
  if (!isRecord(value))
    throw new ClusterError('owner-proof-required', 'owner-device proof is required')
  if (
    value.version !== 1 ||
    !nonEmptyString(value.proofId) ||
    !nonEmptyString(value.nonce) ||
    !nonEmptyString(value.credentialId) ||
    !nonEmptyString(value.signature) ||
    !nonEmptyString(value.action) ||
    !nonEmptyString(value.targetNode) ||
    !nonEmptyString(value.payloadHash) ||
    typeof value.issuedAt !== 'number' ||
    typeof value.expiresAt !== 'number' ||
    typeof value.userVerified !== 'boolean'
  ) {
    throw new ClusterError('invalid-proof', 'owner-device proof is malformed')
  }
  return value as unknown as OwnerProof
}

export function rootSessionOwnerCommandBinding(
  clusterId: string,
  targetNode: string,
  command: unknown,
): OwnerProofBinding {
  return {
    action: 'session-tools.owner-command',
    targetNode,
    payloadHash: ownerPayloadHash({
      clusterId,
      action: 'session-tools.owner-command',
      command,
    }),
  }
}

export class RootSessionTransport {
  private readonly addresses = new Map<string, RootSessionAddress>()
  private readonly consumedProofs = new Map<string, number>()
  private proofStateError: string | undefined

  readonly transport: RemoteRootSessionTransportPort = {
    listTargets: () => this.listTargets(),
    spawn: (request, signal) => this.request('spawn', request, signal),
    prompt: (request, signal) => this.request('prompt', request, signal),
    wait: (request, signal) => this.request('wait', request, signal),
    stop: (request, signal) => this.request('stop', request, signal),
  }

  constructor(private readonly options: RootSessionTransportOptions) {
    this.loadConsumedProofs()
  }

  private proofStatePath(): string | undefined {
    return this.options.proofStatePath === undefined
      ? undefined
      : resolve(this.options.proofStatePath)
  }

  private loadConsumedProofs(): void {
    const path = this.proofStatePath()
    if (path === undefined || !existsSync(path)) return
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
      if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.consumed)) {
        throw new Error('invalid proof state')
      }
      const loaded = new Map<string, number>()
      for (const entry of parsed.consumed) {
        if (
          !isRecord(entry) ||
          !nonEmptyString(entry.proofId) ||
          !positiveInteger(entry.expiresAt)
        ) {
          throw new Error('invalid proof entry')
        }
        loaded.set(entry.proofId.trim(), entry.expiresAt)
      }
      for (const [proofId, expiresAt] of loaded) {
        if (expiresAt > this.options.now()) this.consumedProofs.set(proofId, expiresAt)
      }
    } catch {
      this.proofStateError = 'owner-proof-state-corrupt'
      this.consumedProofs.clear()
    }
  }

  private persistConsumedProofs(): void {
    const path = this.proofStatePath()
    if (path === undefined) return
    try {
      mkdirSync(dirname(path), { recursive: true })
      const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(
        temp,
        `${JSON.stringify({
          version: 1,
          consumed: [...this.consumedProofs.entries()].map(([proofId, expiresAt]) => ({
            proofId,
            expiresAt,
          })),
        })}\n`,
        'utf8',
      )
      renameSync(temp, path)
    } catch {
      throw new ClusterError(
        'owner-proof-state-persist-failed',
        'owner proof consumption state could not be persisted',
      )
    }
  }

  private status(): {
    readonly configured: boolean
    readonly nodeId?: string
    readonly clusterId?: string
  } {
    return this.options.status()
  }

  private requireConfigured(): { readonly nodeId: string; readonly clusterId: string } {
    const status = this.status()
    if (!status.configured || !nonEmptyString(status.nodeId) || !nonEmptyString(status.clusterId)) {
      throw new ClusterError('unconfigured', 'remote agents cluster is not configured')
    }
    return { nodeId: status.nodeId, clusterId: status.clusterId }
  }

  private requireHost(): RootSessionHostPort {
    const host = this.options.host()
    if (host === undefined) {
      throw new ClusterError(
        'session-service-unavailable',
        'the owning Host session-tools service is unavailable',
      )
    }
    return host
  }

  private requireAuthority(): RootSessionAuthorityPort {
    const authority = this.options.authority()
    if (authority === undefined) {
      throw new ClusterError(
        'session-service-unavailable',
        'the owning Host session-spawn authority is unavailable',
      )
    }
    return authority
  }

  private async targetAddress(nodeId: string): Promise<RootSessionAddress> {
    this.requireConfigured()
    const cached = this.addresses.get(nodeId)
    if (cached !== undefined) return cached
    const status = this.requireConfigured()
    const response = await this.options.requestPeer<unknown>(
      nodeId,
      REMOTE_AGENTS_RPC_METHODS.rootSessionCatalog,
      { nodeId, clusterId: status.clusterId },
      3_000,
    )
    const address = this.parseTargetAddress(response, nodeId)
    this.addresses.set(nodeId, address)
    return address
  }

  private parseTargetAddress(response: unknown, nodeId: string): RootSessionAddress {
    const address = isRecord(response) && isRecord(response.address) ? response.address : undefined
    if (
      address === undefined ||
      !nonEmptyString(address.nodeId) ||
      !nonEmptyString(address.clusterId) ||
      !nonEmptyString(address.profileId) ||
      !nonEmptyString(address.instanceId) ||
      address.nodeId !== nodeId
    ) {
      throw new ClusterError('invalid-response', 'target Host returned no valid address')
    }
    return {
      nodeId: address.nodeId,
      clusterId: address.clusterId,
      profileId: address.profileId,
      instanceId: address.instanceId,
    }
  }

  private async request(
    operation: 'spawn' | 'prompt' | 'wait' | 'stop',
    raw: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const status = this.requireConfigured()
    if (!isRecord(raw) || !nonEmptyString(raw.nodeId)) {
      throw new ClusterError('invalid-request', 'target nodeId is required')
    }
    const nodeId = raw.nodeId.trim()
    if (nodeId === status.nodeId || nodeId === 'local') {
      throw new ClusterError(
        'not-trusted',
        'a local target cannot be sent through the remote transport',
      )
    }
    if (this.options.isRevokedNode(nodeId)) {
      throw new ClusterError('node-revoked', `node ${nodeId} has been revoked`)
    }
    if (!this.options.isTrustedNode(nodeId)) {
      throw new ClusterError('not-trusted', `node ${nodeId} is not an available paired PC`)
    }
    const address = await this.targetAddress(nodeId)
    const method =
      operation === 'spawn'
        ? REMOTE_AGENTS_RPC_METHODS.rootSessionSpawn
        : operation === 'prompt'
          ? REMOTE_AGENTS_RPC_METHODS.rootSessionPrompt
          : operation === 'wait'
            ? REMOTE_AGENTS_RPC_METHODS.rootSessionWait
            : REMOTE_AGENTS_RPC_METHODS.rootSessionStop
    const timeoutMs =
      operation === 'wait' && typeof raw.timeoutMs === 'number'
        ? Math.min(raw.timeoutMs + 5_000, 310_000)
        : operation === 'spawn'
          ? 30_000
          : 8_000
    try {
      const result = await this.options.requestPeer<unknown>(
        nodeId,
        method,
        { ...raw, ...address },
        timeoutMs,
        signal,
      )
      if (!isRecord(result)) {
        throw new ClusterError('invalid-response', 'target Host returned no valid response')
      }
      return result
    } catch (error) {
      const code = codeOf(error, 'delivery-unknown')
      if (definiteRemoteRefusal(code)) throw error
      const uncertain = new Error(messageOf(error, 'remote root-session delivery is unknown'))
      uncertain.name = 'TimeoutError'
      Object.assign(uncertain, { code })
      throw uncertain
    }
  }

  private async listTargets(): Promise<readonly RemoteRootSessionTarget[]> {
    const status = this.requireConfigured()
    const ids = new Set<string>(this.options.peerNodeIds())
    const targets: RemoteRootSessionTarget[] = []
    for (const nodeId of ids) {
      if (
        nodeId === status.nodeId ||
        !nonEmptyString(nodeId) ||
        !this.options.isTrustedNode(nodeId) ||
        this.options.isRevokedNode(nodeId)
      ) {
        continue
      }
      try {
        const response = await this.options.requestPeer<unknown>(
          nodeId,
          REMOTE_AGENTS_RPC_METHODS.rootSessionCatalog,
          { nodeId, clusterId: status.clusterId },
          3_000,
        )
        const address = this.parseTargetAddress(response, nodeId)
        this.addresses.set(nodeId, address)
        const record = response as Record<string, unknown>
        const workspaces = Array.isArray(record.workspaces)
          ? record.workspaces
              .filter(isRecord)
              .filter((workspace): workspace is Record<string, unknown> & { id: string } =>
                nonEmptyString(workspace.id),
              )
              .map((workspace) => ({
                id: workspace.id,
                ...(nonEmptyString(workspace.title) ? { title: workspace.title } : {}),
                ...(nonEmptyString(workspace.path) ? { path: workspace.path } : {}),
              }))
          : []
        targets.push({
          nodeId,
          ...(nonEmptyString(record.label) ? { label: record.label } : {}),
          reachable: true,
          workspaces,
        })
      } catch (error) {
        targets.push({
          nodeId,
          reachable: false,
          workspaces: [],
          error: {
            code: codeOf(error, 'remote-unavailable'),
            message: messageOf(error, 'target PC is unavailable'),
          },
        })
      }
    }
    return targets
  }

  private assertPeerAddress(params: Record<string, unknown>): RootSessionAddress {
    const address = this.options.targetAddress()
    for (const field of ['nodeId', 'clusterId', 'profileId', 'instanceId'] as const) {
      if (!nonEmptyString(params[field])) {
        throw new ClusterError('invalid-request', `${field} is required`)
      }
    }
    const expected = {
      nodeId: String(params.nodeId),
      clusterId: String(params.clusterId),
      profileId: String(params.profileId),
      instanceId: String(params.instanceId),
    }
    this.options.assertTargetAddress(expected)
    return address
  }

  private async targetWorkspaces(
    from: string,
  ): Promise<readonly { id: string; title?: string; path?: string }[]> {
    const host = this.requireHost()
    let raw: readonly unknown[] = []
    if (host.localCatalog !== undefined) {
      const catalog = await host.localCatalog()
      raw = catalog.workspaces
    } else {
      const listed = await host.list(`remote-catalog:${from}`)
      const local = isRecord(listed) && isRecord(listed.local) ? listed.local : undefined
      raw = local !== undefined && Array.isArray(local.workspaces) ? local.workspaces : []
    }
    const allowed = this.options.allowedWorkspaceIds()
    const roots = this.options.allowedWorkspaceRoots?.()
    const unrestricted =
      (allowed === undefined || allowed.length === 0) && (roots === undefined || roots.length === 0)
    return raw
      .filter(isRecord)
      .filter((workspace): workspace is Record<string, unknown> & { id: string } =>
        nonEmptyString(workspace.id),
      )
      .filter((workspace) => {
        if (unrestricted) return true
        if (allowed?.includes(workspace.id)) return true
        if (roots === undefined || roots.length === 0) return false
        if (typeof workspace.path !== 'string' || workspace.path === '') return false
        const workspacePath = resolve(workspace.path)
        return roots.some((root) => {
          const resolvedRoot = resolve(root)
          return workspacePath === resolvedRoot || workspacePath.startsWith(`${resolvedRoot}${sep}`)
        })
      })
      .map((workspace) => ({
        id: workspace.id,
        ...(nonEmptyString(workspace.title) ? { title: workspace.title } : {}),
        ...(nonEmptyString(workspace.path) ? { path: workspace.path } : {}),
      }))
  }

  private async handleCatalog(params: unknown, from: string): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    const address = this.options.targetAddress()
    if (!isRecord(params)) throw new ClusterError('invalid-request', 'catalog request is required')
    if (params.nodeId !== undefined || params.clusterId !== undefined) {
      if (params.nodeId !== address.nodeId || params.clusterId !== address.clusterId) {
        throw new ClusterError('address-mismatch', 'target address does not match this Host')
      }
    }
    const workspaces = await this.targetWorkspaces(from)
    const label = this.options.label?.()
    return {
      nodeId: address.nodeId,
      ...(nonEmptyString(label) ? { label } : {}),
      workspaces,
      address,
    }
  }

  private async handleSpawn(params: unknown, from: string): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    if (!isRecord(params)) throw new ClusterError('invalid-request', 'spawn request is required')
    const address = this.assertPeerAddress(params)
    if (!nonEmptyString(params.workspaceId) || !nonEmptyString(params.requestId)) {
      throw new ClusterError('invalid-request', 'workspaceId and requestId are required')
    }
    if (!nonEmptyString(params.callerSessionId)) {
      throw new ClusterError('invalid-request', 'callerSessionId is required')
    }
    if (params.agentPreset !== undefined && !nonEmptyString(params.agentPreset)) {
      throw new ClusterError('invalid-request', 'agentPreset must be a non-empty string')
    }
    const workspaceId = params.workspaceId.trim()
    const requestId = params.requestId.trim()
    const callerSessionId = params.callerSessionId.trim()
    const host = this.requireHost()
    const authority = this.requireAuthority()
    const workspaces = await this.targetWorkspaces(from)
    if (!workspaces.some((workspace) => workspace.id === workspaceId)) {
      throw new ClusterError(
        'workspace-not-found',
        'the requested workspace is not registered on this Host',
      )
    }
    const grant = parseForwardedGrant(params.callerGrant, {
      operation: 'spawn',
      targetNodeId: address.nodeId,
      workspaceId,
      now: this.options.now(),
    })
    const childPolicy =
      grant.childPolicy === undefined
        ? undefined
        : mapChildPolicy(grant.childPolicy, address.nodeId, from)
    const syntheticAllowedNodeIds =
      childPolicy === undefined
        ? ['local']
        : childPolicy.allowedNodeIds.includes('local')
          ? [...childPolicy.allowedNodeIds]
          : ['local', ...childPolicy.allowedNodeIds]
    const syntheticAllowedWorkspaceIds =
      childPolicy === undefined
        ? [workspaceId]
        : childPolicy.allowedWorkspaceIds.includes(workspaceId)
          ? [...childPolicy.allowedWorkspaceIds]
          : [workspaceId, ...childPolicy.allowedWorkspaceIds]
    const remoteKey = remoteCallerKey(from, callerSessionId)
    authority.grant({
      sessionId: remoteKey,
      operations: grant.operations,
      allowedNodeIds: syntheticAllowedNodeIds,
      allowedWorkspaceIds: syntheticAllowedWorkspaceIds,
      ...(grant.foreignSessionIds === undefined || grant.foreignSessionIds.length === 0
        ? {}
        : { foreignSessionIds: grant.foreignSessionIds }),
      maxActiveChildren: grant.maxActiveChildren,
      maxTotalSpawns: grant.maxTotalSpawns,
      maxSpawnsPerMinute: grant.maxSpawnsPerMinute,
      remainingDepth: grant.remainingDepth,
      expiresAt: grant.expiresAt,
      ...(grant.campaign === undefined ? {} : { campaign: grant.campaign }),
      ...(childPolicy === undefined ? {} : { childPolicy }),
    })
    return await host.spawn(remoteKey, {
      workspaceId,
      requestId,
      ...(params.agentPreset === undefined
        ? {}
        : { agentPreset: String(params.agentPreset).trim() }),
    })
  }

  private async installRemoteGrant(
    from: string,
    callerSessionId: string,
    grant: ForwardedGrant,
    workspaceId?: string,
  ): Promise<string> {
    const authority = this.requireAuthority()
    const remoteKey = remoteCallerKey(from, callerSessionId)
    const allowedNodeIds = ['local']
    const allowedWorkspaceIds =
      workspaceId === undefined ? [...grant.allowedWorkspaceIds] : [workspaceId]
    authority.grant({
      sessionId: remoteKey,
      operations: grant.operations,
      allowedNodeIds,
      allowedWorkspaceIds,
      ...(grant.foreignSessionIds === undefined || grant.foreignSessionIds.length === 0
        ? {}
        : { foreignSessionIds: grant.foreignSessionIds }),
      maxActiveChildren: grant.maxActiveChildren,
      maxTotalSpawns: grant.maxTotalSpawns,
      maxSpawnsPerMinute: grant.maxSpawnsPerMinute,
      remainingDepth: grant.remainingDepth,
      expiresAt: grant.expiresAt,
      ...(grant.campaign === undefined ? {} : { campaign: grant.campaign }),
    })
    return remoteKey
  }

  private async checkTargetSessionScope(
    host: RootSessionHostPort,
    grant: ForwardedGrant,
    sessionId: string,
    from: string,
  ): Promise<void> {
    const binding = await host.sessionBinding(sessionId)
    if (binding?.workspaceId === undefined) {
      throw new ClusterError('target-not-allowed', 'target session workspace is unavailable')
    }
    if (!grant.allowedWorkspaceIds.includes(binding.workspaceId)) {
      throw new ClusterError(
        'target-not-allowed',
        'target session is outside the caller workspace scope',
      )
    }
    const allowed = await this.targetWorkspaces(from)
    if (!allowed.some((workspace) => workspace.id === binding.workspaceId)) {
      throw new ClusterError('target-not-allowed', 'target workspace is not permitted by this Host')
    }
  }

  private async handlePrompt(
    params: unknown,
    from: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    if (!isRecord(params)) throw new ClusterError('invalid-request', 'prompt request is required')
    const address = this.assertPeerAddress(params)
    if (
      !nonEmptyString(params.sessionId) ||
      !nonEmptyString(params.text) ||
      !nonEmptyString(params.requestId) ||
      !nonEmptyString(params.callerSessionId)
    ) {
      throw new ClusterError(
        'invalid-request',
        'sessionId, text, requestId and callerSessionId are required',
      )
    }
    const sessionId = params.sessionId.trim()
    const host = this.requireHost()
    const grant = parseForwardedGrant(params.callerGrant, {
      operation: 'prompt',
      targetNodeId: address.nodeId,
      now: this.options.now(),
    })
    await this.checkTargetSessionScope(host, grant, sessionId, from)
    const remoteKey = await this.installRemoteGrant(from, params.callerSessionId.trim(), grant)
    return await host.prompt(
      remoteKey,
      { sessionId, text: params.text, requestId: params.requestId.trim() },
      signal,
    )
  }

  private async handleWait(params: unknown, from: string, signal?: AbortSignal): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    if (!isRecord(params)) throw new ClusterError('invalid-request', 'wait request is required')
    const address = this.assertPeerAddress(params)
    if (
      !nonEmptyString(params.sessionId) ||
      !nonEmptyString(params.promptRequestId) ||
      !nonEmptyString(params.callerSessionId)
    ) {
      throw new ClusterError(
        'invalid-request',
        'sessionId, promptRequestId and callerSessionId are required',
      )
    }
    const sessionId = params.sessionId.trim()
    const host = this.requireHost()
    const grant = parseForwardedGrant(params.callerGrant, {
      operation: 'wait',
      targetNodeId: address.nodeId,
      now: this.options.now(),
    })
    await this.checkTargetSessionScope(host, grant, sessionId, from)
    const remoteKey = await this.installRemoteGrant(from, params.callerSessionId.trim(), grant)
    return await host.wait(
      remoteKey,
      {
        sessionId,
        promptRequestId: params.promptRequestId.trim(),
        ...(typeof params.afterSeq === 'number' ? { afterSeq: params.afterSeq } : {}),
        ...(typeof params.timeoutMs === 'number' ? { timeoutMs: params.timeoutMs } : {}),
        ...(typeof params.maxMessages === 'number' ? { maxMessages: params.maxMessages } : {}),
        ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
      },
      signal,
    )
  }

  private async handleStop(params: unknown, from: string, signal?: AbortSignal): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    if (!isRecord(params)) throw new ClusterError('invalid-request', 'stop request is required')
    const address = this.assertPeerAddress(params)
    if (!nonEmptyString(params.sessionId) || !nonEmptyString(params.callerSessionId)) {
      throw new ClusterError('invalid-request', 'sessionId and callerSessionId are required')
    }
    if (params.requestId !== undefined && !nonEmptyString(params.requestId)) {
      throw new ClusterError('invalid-request', 'requestId must be a non-empty string')
    }
    const sessionId = params.sessionId.trim()
    const host = this.requireHost()
    const grant = parseForwardedGrant(params.callerGrant, {
      operation: 'stop',
      targetNodeId: address.nodeId,
      now: this.options.now(),
    })
    await this.checkTargetSessionScope(host, grant, sessionId, from)
    const remoteKey = await this.installRemoteGrant(from, params.callerSessionId.trim(), grant)
    return await host.stop(
      remoteKey,
      {
        sessionId,
        ...(params.requestId === undefined ? {} : { requestId: params.requestId.trim() }),
      },
      signal,
    )
  }

  private reserveProof(proof: OwnerProof, now: number): void {
    if (this.proofStateError !== undefined) {
      throw new ClusterError(this.proofStateError, 'owner proof state is unavailable')
    }
    for (const [proofId, expiresAt] of this.consumedProofs) {
      if (expiresAt <= now) this.consumedProofs.delete(proofId)
    }
    if (this.consumedProofs.has(proof.proofId)) {
      throw new ClusterError('proof-replayed', 'owner proof was already consumed')
    }
    this.consumedProofs.set(proof.proofId, proof.expiresAt)
    try {
      this.persistConsumedProofs()
    } catch (error) {
      this.consumedProofs.delete(proof.proofId)
      throw error
    }
  }

  async applyOwnerCommand(command: unknown, proof: unknown): Promise<unknown> {
    const status = this.requireConfigured()
    if (!isRecord(command) || !nonEmptyString(command.kind)) {
      throw new ClusterError('invalid-request', 'owner command is required')
    }
    if (proof === undefined || proof === null) {
      throw new ClusterError('owner-proof-required', 'owner-device proof is required')
    }
    const parsedProof = asOwnerProof(proof)
    const trust = this.options.ownerTrustView()
    const now = this.options.now()
    this.reserveProof(parsedProof, now)
    if (
      trust.confirmation === null ||
      trust.confirmation.revision !== trust.state.revision ||
      !Number.isFinite(trust.confirmation.confirmedAt) ||
      now - trust.confirmation.confirmedAt > this.options.maxOwnerTrustStalenessMs
    ) {
      throw new ClusterError(
        'trust-unconfirmed',
        'owner trust is not confirmed current by the active quorum',
      )
    }
    const config = this.options.ownerConfig()
    const binding = rootSessionOwnerCommandBinding(status.clusterId, status.nodeId, command)
    try {
      await verifyOwnerProofAtIngress(
        parsedProof,
        binding,
        trust.state,
        config,
        this.options.verifier,
        now,
      )
    } catch (error) {
      throw new ClusterError(
        codeOf(error, 'invalid-proof'),
        messageOf(error, 'owner proof is invalid'),
      )
    }
    const authority = this.requireAuthority()
    switch (command.kind) {
      case 'grant':
        if (!isRecord(command.request)) {
          throw new ClusterError('invalid-request', 'grant request is required')
        }
        return authority.grant(command.request)
      case 'revoke':
        if (!nonEmptyString(command.sessionId)) {
          throw new ClusterError('invalid-request', 'sessionId is required')
        }
        return authority.revoke(command.sessionId.trim())
      case 'setPolicy':
        if (!isRecord(command.policy)) {
          throw new ClusterError('invalid-request', 'policy is required')
        }
        return authority.setPolicy(command.policy)
      case 'approvePolicy':
        if (!nonEmptyString(command.taskId)) {
          throw new ClusterError('invalid-request', 'taskId is required')
        }
        return authority.approvePolicy(command.taskId.trim())
      case 'suspendPolicy':
        if (!nonEmptyString(command.taskId)) {
          throw new ClusterError('invalid-request', 'taskId is required')
        }
        if (command.reason !== undefined && !nonEmptyString(command.reason)) {
          throw new ClusterError('invalid-request', 'reason must be a non-empty string')
        }
        return authority.suspendPolicy(
          command.taskId.trim(),
          typeof command.reason === 'string' ? command.reason.trim() : undefined,
        )
      case 'clearPolicy':
        if (!nonEmptyString(command.taskId)) {
          throw new ClusterError('invalid-request', 'taskId is required')
        }
        return authority.clearPolicy(command.taskId.trim())
      default:
        throw new ClusterError('invalid-request', `unsupported owner command: ${command.kind}`)
    }
  }

  private async handleOwnerCommand(params: unknown, from: string): Promise<unknown> {
    this.options.assertPeerAuthorized(from)
    if (!isRecord(params))
      throw new ClusterError('invalid-request', 'owner command request is required')
    return await this.applyOwnerCommand(params.command, params.proof)
  }

  rpcHandlers(): Record<string, (params: unknown, from: string) => Promise<unknown>> {
    return {
      [REMOTE_AGENTS_RPC_METHODS.rootSessionCatalog]: (params, from) =>
        this.handleCatalog(params, from),
      [REMOTE_AGENTS_RPC_METHODS.rootSessionSpawn]: (params, from) =>
        this.handleSpawn(params, from),
      [REMOTE_AGENTS_RPC_METHODS.rootSessionPrompt]: (params, from) =>
        this.handlePrompt(params, from),
      [REMOTE_AGENTS_RPC_METHODS.rootSessionWait]: (params, from) => this.handleWait(params, from),
      [REMOTE_AGENTS_RPC_METHODS.rootSessionStop]: (params, from) => this.handleStop(params, from),
      [REMOTE_AGENTS_RPC_METHODS.rootSessionOwnerCommand]: (params, from) =>
        this.handleOwnerCommand(params, from),
    }
  }
}
