import { execFileSync } from 'node:child_process'
import type { BindingConfig } from './config.js'
import { HostSessionDriver } from './host-sessions.js'
import {
  type SessionDriver,
  type SessionEvent,
  SessionHistoryUnavailableError,
  type SessionPromptResult,
} from './sessions.js'
import type { JobRecord, WorkItemRecord } from './store.js'

export interface ClusterStatusLike {
  readonly configured: boolean
  readonly running?: boolean
  readonly nodeId?: string | null
  readonly activeLeader?: boolean
  readonly voters?: readonly string[]
  readonly workers?: readonly string[]
}

export interface IssueClusterService {
  status(): ClusterStatusLike
  subscribe?(listener: (status: ClusterStatusLike) => void): () => void
  callPeer<T>(nodeId: string, method: string, params: unknown, timeoutMs?: number): Promise<T>
  registerPeerRpc(
    method: string,
    handler: (params: unknown, from: string) => unknown | Promise<unknown>,
  ): () => void
}

export interface ClusterWorkspace {
  readonly id: string
  readonly title?: string
  readonly path?: string
  readonly remotes: readonly string[]
}

export interface ClusterNodeCatalog {
  readonly nodeId: string
  readonly maxTasksPerPc: number
  readonly workspaces: readonly ClusterWorkspace[]
}

export interface PlacementChoice {
  readonly nodeId: string
  readonly workspaceId: string
}

export interface PlacementInput {
  readonly binding: BindingConfig
  readonly item: WorkItemRecord
  readonly items: readonly WorkItemRecord[]
  readonly reservations: ReadonlyMap<string, number>
  readonly maxLocal: number
}

export interface Placement {
  choose(input: PlacementInput): Promise<PlacementChoice | undefined>
}

export interface RepoIdentity {
  readonly host: string
  readonly path: string
}

const ACTIVE_JOB_STATES = new Set<JobRecord['state']>([
  'pending',
  'dispatching',
  'queued',
  'unknown',
])
const SESSION_RPC = 'plugin.openspec-issues.session'
const CATALOG_RPC = 'plugin.openspec-issues.catalog'
const PUBLISH_RPC = 'plugin.openspec-issues.publish'
const SYNC_RPC = 'plugin.openspec-issues.sync'
const RPC_TIMEOUT_MS = 3_000
const PUBLISH_TIMEOUT_MS = 60_000

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizePath(path: string): string {
  return path
    .replace(/^\/+|\/+$/gu, '')
    .replace(/\.git$/iu, '')
    .toLowerCase()
}

/** Parse https, ssh, git and scp-style remotes into host + repository path. */
export function parseRepoRemote(value: string): RepoIdentity | undefined {
  const raw = value.trim()
  if (raw === '') return undefined
  let host = ''
  let path = ''
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) {
    try {
      const url = new URL(raw)
      if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return undefined
      host = url.hostname.toLowerCase()
      path = url.pathname
    } catch {
      return undefined
    }
  } else {
    const scp = /^(?:[^@\s]+@)?([^:/\s]+):(.+)$/u.exec(raw)
    if (scp === null) return undefined
    host = (scp[1] ?? '').toLowerCase()
    path = scp[2] ?? ''
  }
  const normalized = normalizePath(path)
  if (host === '' || normalized === '') return undefined
  return { host, path: normalized }
}

function serverHost(server: string): string | undefined {
  const raw = server.trim()
  if (raw === '') return undefined
  try {
    return new URL(
      /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`,
    ).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

export function remoteMatchesBinding(remote: string, binding: BindingConfig): boolean {
  const parsed = parseRepoRemote(remote)
  if (parsed === undefined) return false
  return parsed.host === serverHost(binding.server) && parsed.path === normalizePath(binding.scope)
}

export function workspaceMatchesBinding(
  workspace: ClusterWorkspace,
  binding: BindingConfig,
): boolean {
  return workspace.remotes.some((remote) => remoteMatchesBinding(remote, binding))
}

export function readGitRemotes(path: string): string[] {
  try {
    const output = execFileSync('git', ['-C', path, 'remote', '-v'], {
      encoding: 'utf8',
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const remotes = new Set<string>()
    for (const line of output.split(/\r?\n/u)) {
      const match = /^\S+\s+(\S+)\s+\((?:fetch|push)\)$/u.exec(line.trim())
      if (match?.[1] !== undefined) remotes.add(match[1])
    }
    return [...remotes].sort()
  } catch {
    return []
  }
}

export function localWorkspaceCatalog(
  get: (name: string) => unknown,
  maxTasksPerPc: number,
  nodeId: string,
  readRemotes: (path: string) => readonly string[] = readGitRemotes,
): ClusterNodeCatalog {
  const registry = get('workspaceRegistry') as { list?(): readonly unknown[] } | undefined
  let listed: readonly unknown[] = []
  try {
    const value = registry?.list?.()
    if (Array.isArray(value)) listed = value
  } catch {
    listed = []
  }
  const workspaces: ClusterWorkspace[] = []
  for (const entry of listed) {
    const record = recordOf(entry)
    if (record === undefined || !nonEmpty(record.id)) continue
    const path = nonEmpty(record.path) ? record.path.trim() : undefined
    const title = nonEmpty(record.title) ? record.title.trim() : undefined
    workspaces.push({
      id: record.id.trim(),
      ...(title === undefined ? {} : { title }),
      ...(path === undefined ? {} : { path }),
      remotes: path === undefined ? [] : [...readRemotes(path)],
    })
  }
  workspaces.sort((left, right) => left.id.localeCompare(right.id))
  return { nodeId, maxTasksPerPc, workspaces }
}

function activeCount(
  nodeId: string,
  items: readonly WorkItemRecord[],
  reservations: ReadonlyMap<string, number>,
  localNodeId: string,
): number {
  let count = reservations.get(nodeId) ?? 0
  for (const item of items) {
    if (
      item.job !== undefined &&
      ACTIVE_JOB_STATES.has(item.job.state) &&
      (item.assignedNodeId ?? localNodeId) === nodeId
    ) {
      count += 1
    }
  }
  return count
}

function pickWorkspace(catalog: ClusterNodeCatalog, binding: BindingConfig): string | undefined {
  return catalog.workspaces.find((workspace) => workspaceMatchesBinding(workspace, binding))?.id
}

/** Local-only placement preserves the existing single-Host behavior. */
export class LocalPlacement implements Placement {
  async choose(input: PlacementInput): Promise<PlacementChoice | undefined> {
    if (input.item.assignedNodeId !== undefined && input.item.assignedNodeId !== 'local') {
      return undefined
    }
    if (activeCount('local', input.items, input.reservations, 'local') >= input.maxLocal) {
      return undefined
    }
    return { nodeId: 'local', workspaceId: input.binding.workspaceId }
  }
}

/** Chooses the least-loaded eligible PC that has a workspace for the issue repository. */
export class AdaptivePlacement implements Placement {
  readonly #getCluster: () => IssueClusterService | undefined
  readonly #localCatalog: (nodeId: string) => ClusterNodeCatalog
  readonly #requireCluster: boolean

  constructor(options: {
    readonly getCluster: () => IssueClusterService | undefined
    readonly localCatalog: (nodeId: string) => ClusterNodeCatalog
    readonly requireCluster?: boolean
  }) {
    this.#getCluster = options.getCluster
    this.#localCatalog = options.localCatalog
    this.#requireCluster = options.requireCluster === true
  }

  async choose(input: PlacementInput): Promise<PlacementChoice | undefined> {
    const cluster = this.#getCluster()
    let status: ClusterStatusLike | undefined
    try {
      status = cluster?.status()
    } catch {
      status = undefined
    }
    if (cluster === undefined || status?.configured !== true) {
      if (this.#requireCluster) return undefined
      return await new LocalPlacement().choose(input)
    }
    const localNodeId = status.nodeId ?? 'local'
    const local = this.#localCatalog(localNodeId)
    const item = input.item

    if (item.assignedNodeId !== undefined) {
      const nodeId = item.assignedNodeId
      const catalog = nodeId === localNodeId ? local : await this.#peerCatalog(cluster, nodeId)
      if (catalog === undefined) return undefined
      const workspaceId =
        item.assignedWorkspaceId ??
        (nodeId === localNodeId && item.sessionConfirmed === true
          ? (catalog.workspaces.find((workspace) => workspace.id === input.binding.workspaceId)
              ?.id ?? pickWorkspace(catalog, input.binding))
          : undefined)
      if (workspaceId === undefined) return undefined
      const workspace = catalog.workspaces.find((entry) => entry.id === workspaceId)
      if (workspace === undefined) return undefined
      if (nodeId !== localNodeId && !workspaceMatchesBinding(workspace, input.binding)) {
        return undefined
      }
      if (
        activeCount(nodeId, input.items, input.reservations, localNodeId) >= catalog.maxTasksPerPc
      ) {
        return undefined
      }
      return { nodeId, workspaceId }
    }

    if (item.sessionConfirmed === true) {
      const workspaceId =
        local.workspaces.find((workspace) => workspace.id === input.binding.workspaceId)?.id ??
        pickWorkspace(local, input.binding)
      if (workspaceId === undefined) return undefined
      if (
        activeCount(localNodeId, input.items, input.reservations, localNodeId) >=
        local.maxTasksPerPc
      ) {
        return undefined
      }
      return { nodeId: localNodeId, workspaceId }
    }

    const peers = new Set<string>([...(status.voters ?? []), ...(status.workers ?? [])])
    peers.delete(localNodeId)
    const peerCatalog = await Promise.all(
      [...peers].map(async (nodeId) => await this.#peerCatalog(cluster, nodeId)),
    )
    const catalogs: ClusterNodeCatalog[] = [
      local,
      ...peerCatalog.filter((entry): entry is ClusterNodeCatalog => entry !== undefined),
    ]
    const candidates: Array<{ nodeId: string; workspaceId: string; active: number }> = []
    for (const catalog of catalogs) {
      const active = activeCount(catalog.nodeId, input.items, input.reservations, localNodeId)
      if (active >= catalog.maxTasksPerPc) continue
      const workspaceId = pickWorkspace(catalog, input.binding)
      if (workspaceId === undefined) continue
      candidates.push({ nodeId: catalog.nodeId, workspaceId, active })
    }
    candidates.sort(
      (left, right) => left.active - right.active || left.nodeId.localeCompare(right.nodeId),
    )
    const chosen = candidates[0]
    return chosen === undefined
      ? undefined
      : { nodeId: chosen.nodeId, workspaceId: chosen.workspaceId }
  }

  async #peerCatalog(
    cluster: IssueClusterService,
    nodeId: string,
  ): Promise<ClusterNodeCatalog | undefined> {
    try {
      const raw = await cluster.callPeer<unknown>(nodeId, CATALOG_RPC, {}, RPC_TIMEOUT_MS)
      return parseCatalog(raw)
    } catch {
      return undefined
    }
  }
}

function parseCatalog(value: unknown): ClusterNodeCatalog | undefined {
  const record = recordOf(value)
  if (record === undefined || !nonEmpty(record.nodeId)) return undefined
  if (
    typeof record.maxTasksPerPc !== 'number' ||
    !Number.isInteger(record.maxTasksPerPc) ||
    record.maxTasksPerPc < 1
  ) {
    return undefined
  }
  if (!Array.isArray(record.workspaces)) return undefined
  const workspaces: ClusterWorkspace[] = []
  for (const entry of record.workspaces) {
    const workspace = recordOf(entry)
    if (workspace === undefined || !nonEmpty(workspace.id)) return undefined
    if (
      !Array.isArray(workspace.remotes) ||
      workspace.remotes.some((remote) => typeof remote !== 'string')
    ) {
      return undefined
    }
    workspaces.push({
      id: workspace.id.trim(),
      ...(nonEmpty(workspace.title) ? { title: workspace.title.trim() } : {}),
      ...(nonEmpty(workspace.path) ? { path: workspace.path.trim() } : {}),
      remotes: workspace.remotes.filter((remote): remote is string => typeof remote === 'string'),
    })
  }
  return { nodeId: record.nodeId.trim(), maxTasksPerPc: record.maxTasksPerPc, workspaces }
}

function unwrapSession<T>(value: unknown): T {
  const record = recordOf(value)
  if (record === undefined) throw new Error('session worker returned an invalid response')
  if (record.ok === true) return record.result as T
  if (record.code === 'session-history-unavailable') throw new SessionHistoryUnavailableError()
  throw new Error(nonEmpty(record.message) ? record.message : 'remote session operation failed')
}

/** Routes lead-session operations to the PC that owns the item's workspace. */
export class RoutingSessionDriver implements SessionDriver {
  readonly #local: SessionDriver
  readonly #getCluster: () => IssueClusterService | undefined
  readonly #localNodeId: () => string

  constructor(options: {
    readonly local: SessionDriver
    readonly getCluster: () => IssueClusterService | undefined
    readonly localNodeId: () => string
  }) {
    this.#local = options.local
    this.#getCluster = options.getCluster
    this.#localNodeId = options.localNodeId
  }

  #remote(nodeId?: string): IssueClusterService | undefined {
    if (nodeId === undefined || nodeId === 'local' || nodeId === this.#localNodeId()) {
      return undefined
    }
    const cluster = this.#getCluster()
    if (cluster === undefined) throw new Error('cluster session transport is unavailable')
    return cluster
  }

  async ensure(input: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly agentPreset: string
    readonly nodeId?: string
  }): Promise<{ readonly sessionId: string }> {
    const cluster = this.#remote(input.nodeId)
    if (cluster === undefined) return await this.#local.ensure(input)
    const result = unwrapSession<{ sessionId?: unknown }>(
      await cluster.callPeer(
        input.nodeId as string,
        SESSION_RPC,
        {
          op: 'ensure',
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          agentPreset: input.agentPreset,
        },
        30_000,
      ),
    )
    if (typeof result.sessionId !== 'string' || result.sessionId !== input.sessionId) {
      throw new Error('remote session controller did not adopt the reserved session id')
    }
    return { sessionId: result.sessionId }
  }

  async exists(sessionId: string, nodeId?: string): Promise<boolean> {
    const cluster = this.#remote(nodeId)
    if (cluster === undefined) return await this.#local.exists(sessionId)
    const result = unwrapSession<{ exists?: unknown }>(
      await cluster.callPeer(
        nodeId as string,
        SESSION_RPC,
        { op: 'exists', sessionId },
        RPC_TIMEOUT_MS,
      ),
    )
    return result.exists === true
  }

  async prompt(
    sessionId: string,
    requestId: string,
    text: string,
    nodeId?: string,
  ): Promise<SessionPromptResult> {
    const cluster = this.#remote(nodeId)
    if (cluster === undefined) return await this.#local.prompt(sessionId, requestId, text)
    const result = unwrapSession<SessionPromptResult>(
      await cluster.callPeer(
        nodeId as string,
        SESSION_RPC,
        {
          op: 'prompt',
          sessionId,
          requestId,
          text,
        },
        175_000,
      ),
    )
    if (
      result.outcome !== 'accepted' &&
      result.outcome !== 'refused' &&
      result.outcome !== 'unknown'
    ) {
      throw new Error('remote session prompt returned an invalid outcome')
    }
    return result
  }

  async events(
    sessionId: string,
    afterSeq: number,
    nodeId?: string,
  ): Promise<readonly SessionEvent[]> {
    const cluster = this.#remote(nodeId)
    if (cluster === undefined) return await this.#local.events(sessionId, afterSeq)
    const result = unwrapSession<{ events?: unknown }>(
      await cluster.callPeer(
        nodeId as string,
        SESSION_RPC,
        { op: 'events', sessionId, afterSeq },
        RPC_TIMEOUT_MS,
      ),
    )
    if (!Array.isArray(result.events)) throw new Error('remote session history is invalid')
    return result.events as readonly SessionEvent[]
  }
}

export interface ClusterEngineLike {
  publish(sessionId: string, args: unknown): Promise<Record<string, unknown>>
  syncSession(sessionId: string): Promise<void>
}

function envelopeError(error: unknown): { ok: false; code: string; message: string } {
  const record = recordOf(error)
  const code =
    record !== undefined && nonEmpty(record.code)
      ? record.code
      : error instanceof Error && error.name === 'OrchestratorError'
        ? 'orchestrator-error'
        : 'error'
  return { ok: false, code, message: messageOf(error) }
}

/** Registers the worker-side RPC surface and optional coordinator APIs on a cluster member. */
export function installClusterWorker(options: {
  readonly cluster: IssueClusterService
  readonly get: (name: string) => unknown
  readonly maxTasksPerPc: number
  readonly getEngine: () => ClusterEngineLike | undefined
  readonly readRemotes?: (path: string) => readonly string[]
  readonly onManagedSession?: (sessionId: string) => void
}): () => void {
  const local = new HostSessionDriver(options.get)
  const catalog = (): ClusterNodeCatalog =>
    localWorkspaceCatalog(
      options.get,
      options.maxTasksPerPc,
      options.cluster.status().nodeId ?? 'local',
      options.readRemotes,
    )
  const session = async (
    params: unknown,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> => {
    const record = recordOf(params)
    if (record === undefined || !nonEmpty(record.op) || !nonEmpty(record.sessionId)) {
      return { ok: false, code: 'invalid-request', message: 'op and sessionId are required' }
    }
    try {
      const sessionId = record.sessionId
      if (record.op === 'ensure') {
        if (!nonEmpty(record.workspaceId) || !nonEmpty(record.agentPreset)) {
          return {
            ok: false,
            code: 'invalid-request',
            message: 'workspaceId and agentPreset are required',
          }
        }
        const workspace = catalog().workspaces.find((entry) => entry.id === record.workspaceId)
        if (workspace === undefined) {
          return {
            ok: false,
            code: 'workspace-not-found',
            message: 'workspace is not registered on this PC',
          }
        }
        options.onManagedSession?.(sessionId)
        return {
          ok: true,
          result: await local.ensure({
            workspaceId: record.workspaceId,
            sessionId,
            agentPreset: record.agentPreset,
          }),
        }
      }
      if (record.op === 'exists')
        return { ok: true, result: { exists: await local.exists(sessionId) } }
      if (record.op === 'prompt') {
        if (!nonEmpty(record.requestId) || typeof record.text !== 'string') {
          return { ok: false, code: 'invalid-request', message: 'requestId and text are required' }
        }
        options.onManagedSession?.(sessionId)
        return {
          ok: true,
          result: await local.prompt(sessionId, record.requestId, record.text),
        }
      }
      if (record.op === 'events') {
        const afterSeq = typeof record.afterSeq === 'number' ? record.afterSeq : 0
        return { ok: true, result: { events: await local.events(sessionId, afterSeq) } }
      }
      return { ok: false, code: 'invalid-request', message: 'unsupported session operation' }
    } catch (error) {
      if (error instanceof SessionHistoryUnavailableError) {
        return { ok: false, code: 'session-history-unavailable', message: messageOf(error) }
      }
      return envelopeError(error)
    }
  }
  const publish = async (params: unknown): Promise<unknown> => {
    const record = recordOf(params)
    if (record === undefined || !nonEmpty(record.sessionId)) {
      return { ok: false, code: 'invalid-request', message: 'sessionId is required' }
    }
    const engine = options.getEngine()
    if (engine === undefined) {
      return {
        ok: false,
        code: 'not-coordinator',
        message: 'coordinator is not running on this PC',
      }
    }
    try {
      return { ok: true, value: await engine.publish(record.sessionId, record.args) }
    } catch (error) {
      return envelopeError(error)
    }
  }
  const sync = async (params: unknown): Promise<unknown> => {
    const record = recordOf(params)
    if (record === undefined || !nonEmpty(record.sessionId)) {
      return { ok: false, code: 'invalid-request', message: 'sessionId is required' }
    }
    const engine = options.getEngine()
    if (engine === undefined) {
      return {
        ok: false,
        code: 'not-coordinator',
        message: 'coordinator is not running on this PC',
      }
    }
    void engine.syncSession(record.sessionId).catch(() => {})
    return { ok: true }
  }
  const disposers = [
    options.cluster.registerPeerRpc(CATALOG_RPC, () => catalog()),
    options.cluster.registerPeerRpc(SESSION_RPC, session),
    options.cluster.registerPeerRpc(PUBLISH_RPC, publish),
    options.cluster.registerPeerRpc(SYNC_RPC, sync),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}

function peerIds(cluster: IssueClusterService): string[] {
  let status: ClusterStatusLike
  try {
    status = cluster.status()
  } catch {
    return []
  }
  const local = status.nodeId ?? 'local'
  return [...new Set([...(status.voters ?? []), ...(status.workers ?? [])])].filter(
    (nodeId) => nodeId !== local,
  )
}

/** Forward a worker session's publish call to whichever trusted peer runs the coordinator. */
export async function forwardPublish(
  cluster: IssueClusterService,
  sessionId: string,
  args: unknown,
): Promise<Record<string, unknown>> {
  let lastError: unknown
  for (const nodeId of peerIds(cluster)) {
    try {
      const response = recordOf(
        await cluster.callPeer<unknown>(
          nodeId,
          PUBLISH_RPC,
          { sessionId, args },
          PUBLISH_TIMEOUT_MS,
        ),
      )
      if (response?.ok === true) {
        return (response.value ?? {}) as Record<string, unknown>
      }
      if (response?.code === 'item-missing' || response?.code === 'not-coordinator') continue
      if (response !== undefined) {
        throw new Error(nonEmpty(response.message) ? response.message : 'publish failed')
      }
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    lastError instanceof Error
      ? lastError.message
      : 'OpenSpec issues coordinator is unavailable on the cluster',
  )
}

/** Tell coordinator peers that a remote session produced events. */
export async function notifySessionPeers(
  cluster: IssueClusterService,
  sessionId: string,
): Promise<void> {
  await Promise.all(
    peerIds(cluster).map(async (nodeId) => {
      try {
        await cluster.callPeer(nodeId, SYNC_RPC, { sessionId }, RPC_TIMEOUT_MS)
      } catch {
        // Another peer may be the coordinator or the coordinator may be temporarily unavailable.
      }
    }),
  )
}
