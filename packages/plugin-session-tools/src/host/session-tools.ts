import { randomUUID } from 'node:crypto'
import { SessionToolsError } from './errors.js'
import type { SessionSpawnAuthority } from './grant-authority.js'
import type {
  PromptOutcome,
  RemoteRootSessionTransport,
  RemoteSessionTarget,
  RootSessionToolsService,
  SpawnOutcome,
  StopOutcome,
  WaitResult,
} from './types.js'

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/
const DEFAULT_WAIT_MS = 30_000
const MAX_WAIT_MS = 300_000
const DEFAULT_EVENT_LIMIT = 100
const MAX_EVENT_LIMIT = 500
const MAX_ANSWER_CHARS = 8_000
const MAX_EVENT_CHARS = 32 * 1024
const DEFINITE_CREATE_REFUSALS = new Set([
  'workspace/not-found',
  'workspace-not-found',
  'gateway/bad-request',
  'invalid-request',
  'agent-preset/conflict',
  'session/conflict',
])
const DEFINITE_REMOTE_REFUSALS = new Set([
  'not-trusted',
  'node-revoked',
  'unknown-node',
  'not-configured',
  'unconfigured',
  'address-mismatch',
  'invalid-request',
  'invalid-delegation',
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
  'policy-suspended',
  'policy-state-corrupt',
  'policy-state-persist-failed',
  'owner-proof-required',
  'invalid-proof',
  'proof-replayed',
  'trust-unconfirmed',
  'unknown-owner-device',
  'origin-mismatch',
  'cluster-mismatch',
  'forbidden',
  'payload-too-large',
  'node-offline',
  'remote-unavailable',
])

interface RawEvent {
  readonly seq?: unknown
  readonly type?: unknown
  readonly time?: unknown
  readonly data?: unknown
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: unknown
  readonly ignorable?: unknown
}

interface SessionHeaderLike {
  readonly id?: unknown
  readonly createdAt?: unknown
  readonly cwd?: unknown
  readonly agentPreset?: unknown
  readonly parentSession?: unknown
  readonly origin?: unknown
  readonly delegationDepth?: unknown
}

interface LiveSessionLike {
  readonly id?: unknown
  readonly header?: SessionHeaderLike
  snapshotEvents?(): readonly RawEvent[]
}

export interface SessionControllerLike {
  list?(request?: unknown): Promise<{
    readonly items?: readonly { readonly sessionId?: unknown; readonly running?: unknown }[]
  }>
  create?(request: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly agentPreset?: string
  }): Promise<{ readonly sessionId?: unknown; readonly agentPreset?: unknown } | string>
  prompt?(
    request: {
      readonly requestId: string
      readonly sessionId: string
      readonly mode: 'queue'
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    },
    signal: AbortSignal,
  ): Promise<{ readonly accepted?: unknown }>
  cancel?(request: { readonly sessionId: string }): { readonly accepted?: unknown }
  wait?(
    request: {
      readonly sessionId: string
      readonly timeoutMs?: number
      readonly afterSeq?: number
      readonly maxMessages?: number
    },
    signal: AbortSignal,
  ): Promise<WaitValueLike>
}

interface WaitValueLike {
  readonly reason?: unknown
  readonly state?: {
    readonly active?: unknown
    readonly running?: unknown
    readonly cursor?: unknown
    readonly queue?: unknown
    readonly pendingInput?: unknown
  }
  readonly output?: {
    readonly records?: unknown
    readonly truncated?: unknown
  }
}

export interface WorkspaceRegistryLike {
  list?(): readonly {
    readonly id: string
    readonly title?: string
    readonly path?: string
  }[]
  resolveBySession?(sessionId: string): { readonly id: string } | undefined
  environments?: {
    mainDirectory?(id: string): string
  }
}

export interface SessionsLike {
  get?(sessionId: string): LiveSessionLike | undefined
  flush?(session: LiveSessionLike): Promise<boolean>
}

export interface SessionQueryLike {
  readSession?(sessionId: string): Promise<{
    readonly session?: SessionHeaderLike
    readonly header?: SessionHeaderLike
    readonly events?: readonly RawEvent[]
  }>
}

type ServiceSource<T> = T | (() => T | undefined) | undefined

export interface SessionToolsHostOptions {
  readonly authority: SessionSpawnAuthority
  readonly controller?: ServiceSource<SessionControllerLike>
  readonly workspaceRegistry?: ServiceSource<WorkspaceRegistryLike>
  readonly sessions?: ServiceSource<SessionsLike>
  readonly sessionQuery?: ServiceSource<SessionQueryLike>
  readonly remoteTransport?: ServiceSource<RemoteRootSessionTransport>
}

export interface ResolvedConsentTarget {
  readonly nodeId: string
  readonly nodeLabel?: string
  readonly workspaceId: string
  readonly workspaceTitle?: string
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

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function resolveService<T>(source: ServiceSource<T>): T | undefined {
  return typeof source === 'function' ? (source as () => T | undefined)() : source
}

function codeOf(error: unknown, fallback: string): string {
  if (isRecord(error) && typeof error.code === 'string' && error.code.length > 0) return error.code
  return fallback
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return fallback
}

function uncertain(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function requestIdOrGenerated(value: unknown): string {
  if (value === undefined) return randomUUID()
  if (!nonEmptyString(value) || !REQUEST_ID_PATTERN.test(value)) {
    throw new SessionToolsError('invalid-request', 'requestId is invalid')
  }
  return value
}

interface BoundState {
  remaining: number
  truncated: boolean
}

function sanitizeEvent(
  event: RawEvent,
  state: BoundState = { remaining: MAX_EVENT_CHARS, truncated: false },
): Record<string, unknown> | undefined {
  if (typeof event.seq !== 'number' || typeof event.type !== 'string') return undefined
  const base: Record<string, unknown> = {
    seq: event.seq,
    type: event.type.slice(0, 128),
    ...(typeof event.time === 'number' ? { time: event.time } : {}),
    ...(event.ignorable === true ? { ignorable: true } : {}),
  }
  if (state.remaining <= 0) {
    state.truncated = true
    return undefined
  }
  const full: Record<string, unknown> = {
    ...base,
    ...('data' in event ? { data: event.data } : {}),
    ...(event.surfaceOp === undefined ? {} : { surfaceOp: event.surfaceOp }),
    ...(event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs }),
  }
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(full)
  } catch {
    serialized = undefined
  }
  if (serialized !== undefined && serialized.length <= state.remaining) {
    state.remaining -= serialized.length
    return full
  }
  state.truncated = true
  const baseText = JSON.stringify(base)
  if (baseText.length > state.remaining) return undefined
  let preview: string | undefined
  if ('data' in event) {
    try {
      preview = JSON.stringify(event.data)
    } catch {
      preview = undefined
    }
  }
  if (preview === undefined) {
    state.remaining -= baseText.length
    return base
  }
  let keep = Math.max(0, state.remaining - baseText.length - 32)
  while (keep > 0) {
    const candidate = { ...base, data: preview.slice(0, keep) }
    const candidateText = JSON.stringify(candidate)
    if (candidateText.length <= state.remaining) {
      state.remaining -= candidateText.length
      return candidate
    }
    keep = Math.floor(keep / 2)
  }
  const minimal = { ...base, data: '' }
  const minimalText = JSON.stringify(minimal)
  if (minimalText.length <= state.remaining) {
    state.remaining -= minimalText.length
    return minimal
  }
  state.remaining -= baseText.length
  return base
}

function assistantText(event: RawEvent): string | undefined {
  if (event.type !== 'assistant/message' || !isRecord(event.data)) return undefined
  const message = event.data.message
  if (!isRecord(message) || !Array.isArray(message.content)) return undefined
  const text = message.content
    .filter(
      (block): block is { readonly type: 'text'; readonly text: string } =>
        isRecord(block) && block.type === 'text' && typeof block.text === 'string',
    )
    .map((block) => block.text)
    .join('\n')
    .trim()
  return text === '' ? undefined : text
}

function completionEvidence(
  events: readonly RawEvent[],
  afterSeq: number,
  promptRequestId: string,
  maxMessages: number,
): { readonly completed: boolean; readonly answer: string; readonly truncated: boolean } {
  const ordered = events
    .filter(
      (event): event is RawEvent & { readonly seq: number; readonly type: string } =>
        typeof event.seq === 'number' && typeof event.type === 'string',
    )
    .toSorted((left, right) => left.seq - right.seq)
  let currentTurn: number | undefined
  let promptTurn: number | undefined
  let promptSeq: number | undefined
  let endSeq: number | undefined
  for (const event of ordered) {
    const data = isRecord(event.data) ? event.data : undefined
    if (event.type === 'turn/start' && typeof data?.turn === 'number') {
      currentTurn = data.turn
      continue
    }
    if (
      promptTurn === undefined &&
      event.seq > afterSeq &&
      event.type === 'user/message' &&
      isRecord(data?.source) &&
      data.source.rpcId === promptRequestId &&
      currentTurn !== undefined
    ) {
      promptTurn = currentTurn
      promptSeq = event.seq
      continue
    }
    if (
      promptTurn !== undefined &&
      promptSeq !== undefined &&
      event.type === 'turn/end' &&
      typeof data?.turn === 'number' &&
      data.turn === promptTurn &&
      event.seq > promptSeq
    ) {
      endSeq = event.seq
      break
    }
  }
  if (endSeq === undefined || promptSeq === undefined) {
    return { completed: false, answer: '', truncated: false }
  }
  const texts = ordered
    .filter((event) => event.seq > promptSeq && event.seq < endSeq)
    .map((event) => assistantText(event))
    .filter((text): text is string => text !== undefined)
  const boundedMessages = texts.slice(-maxMessages)
  let truncated = boundedMessages.length < texts.length
  let answer = boundedMessages.join('\n\n')
  if (answer.length > MAX_ANSWER_CHARS) {
    truncated = true
    answer = `${answer.slice(0, MAX_ANSWER_CHARS)}…[truncated]`
  }
  return { completed: true, answer, truncated }
}

export class SessionToolsHost implements RootSessionToolsService {
  readonly authority: SessionSpawnAuthority
  private readonly options: SessionToolsHostOptions
  private readonly promptBaselines = new Map<string, number>()
  private readonly spawnInFlight = new Map<string, Promise<SpawnOutcome>>()
  private readonly spawnLocks = new Map<string, Promise<void>>()

  constructor(options: SessionToolsHostOptions) {
    this.options = options
    this.authority = options.authority
  }

  private async withSpawnLock<T>(callerSessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.spawnLocks.get(callerSessionId) ?? Promise.resolve()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => gate)
    this.spawnLocks.set(callerSessionId, tail)
    await previous.catch(() => undefined)
    try {
      return await work()
    } finally {
      release()
      if (this.spawnLocks.get(callerSessionId) === tail) {
        this.spawnLocks.delete(callerSessionId)
      }
    }
  }

  private controller(): SessionControllerLike | undefined {
    return resolveService(this.options.controller)
  }

  private workspaceRegistry(): WorkspaceRegistryLike | undefined {
    return resolveService(this.options.workspaceRegistry)
  }

  private sessions(): SessionsLike | undefined {
    return resolveService(this.options.sessions)
  }

  private sessionQuery(): SessionQueryLike | undefined {
    return resolveService(this.options.sessionQuery)
  }

  private remoteTransport(): RemoteRootSessionTransport | undefined {
    return resolveService(this.options.remoteTransport)
  }

  private localWorkspaces(): readonly {
    readonly id: string
    readonly title?: string
    readonly path?: string
  }[] {
    return (
      this.workspaceRegistry()
        ?.list?.()
        .map((workspace) => ({
          id: workspace.id,
          ...(workspace.title === undefined ? {} : { title: workspace.title }),
          ...(workspace.path === undefined ? {} : { path: workspace.path }),
        })) ?? []
    )
  }

  private async readEvents(sessionId: string): Promise<readonly RawEvent[]> {
    const live = this.sessions()?.get?.(sessionId)
    if (live?.snapshotEvents !== undefined) return live.snapshotEvents()
    const query = this.sessionQuery()
    if (query?.readSession !== undefined) {
      try {
        const snapshot = await query.readSession(sessionId)
        return snapshot.events ?? []
      } catch {
        return []
      }
    }
    return []
  }

  private async activeChildren(callerSessionId: string): Promise<number> {
    const baseVersion = this.authority.childrenVersion()
    const childIds = new Set(
      this.authority.lineageChildren(callerSessionId).map((record) => record.sessionId),
    )
    if (childIds.size === 0) return 0
    const controller = this.controller()
    const live = new Set<string>()
    let observed = false
    if (controller?.list !== undefined) {
      try {
        const listed = await controller.list({})
        if (Array.isArray(listed.items)) {
          observed = true
          for (const item of listed.items) {
            if (typeof item.sessionId === 'string') live.add(item.sessionId)
          }
        }
      } catch {
        observed = false
      }
    }
    const sessions = this.sessions()
    if (sessions?.get !== undefined) {
      observed = true
      for (const sessionId of childIds) {
        if (sessions.get(sessionId) !== undefined) live.add(sessionId)
      }
    }
    if (!observed) return childIds.size
    const remoteChildren = new Set(
      this.authority
        .lineageChildren(callerSessionId)
        .filter((record) => record.nodeId !== 'local')
        .map((record) => record.sessionId),
    )
    const activeIds = [...childIds].filter(
      (sessionId) => remoteChildren.has(sessionId) || live.has(sessionId),
    )
    this.authority.syncActiveChildren(callerSessionId, activeIds, baseVersion)
    return activeIds.length
  }

  async sessionBinding(sessionId: string): Promise<
    | {
        readonly sessionId: string
        readonly createdAt: number
        readonly cwd?: string
        readonly workspaceId?: string
        readonly agentPreset?: string
        readonly origin?: string
        readonly delegationDepth?: number
      }
    | undefined
  > {
    let header: SessionHeaderLike | undefined
    const live = this.sessions()?.get?.(sessionId)
    header = live?.header
    if (header === undefined || typeof header.createdAt !== 'number') {
      try {
        const snapshot = await this.sessionQuery()?.readSession?.(sessionId)
        header = snapshot?.session ?? snapshot?.header
      } catch {
        return undefined
      }
    }
    if (header === undefined || typeof header.createdAt !== 'number') return undefined
    const cwd = typeof header.cwd === 'string' ? header.cwd : undefined
    const agentPreset =
      typeof header.agentPreset === 'string' && header.agentPreset.trim() !== ''
        ? header.agentPreset.trim()
        : undefined
    let workspaceId: string | undefined
    try {
      workspaceId = this.workspaceRegistry()?.resolveBySession?.(sessionId)?.id
    } catch {
      workspaceId = undefined
    }
    if (workspaceId === undefined && cwd !== undefined) {
      workspaceId = this.localWorkspaces().find(
        (workspace) =>
          workspace.path !== undefined &&
          (cwd === workspace.path ||
            cwd.startsWith(`${workspace.path}\\`) ||
            cwd.startsWith(`${workspace.path}/`)),
      )?.id
    }
    const origin = typeof header.origin === 'string' ? header.origin : undefined
    const delegationDepth =
      typeof header.delegationDepth === 'number' &&
      Number.isSafeInteger(header.delegationDepth) &&
      header.delegationDepth >= 0
        ? header.delegationDepth
        : undefined
    return {
      sessionId,
      createdAt: header.createdAt,
      ...(cwd === undefined ? {} : { cwd }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
      ...(origin === undefined ? {} : { origin }),
      ...(delegationDepth === undefined ? {} : { delegationDepth }),
    }
  }

  async list(callerSessionId: string, input: { readonly nodeId?: string } = {}): Promise<unknown> {
    if (!nonEmptyString(callerSessionId)) {
      throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
    }
    const nodeId = input.nodeId?.trim()
    if (nodeId !== undefined && nodeId !== '' && nodeId !== 'local') {
      const grant = this.authority.getGrant(callerSessionId)
      if (grant?.allowedNodeIds !== undefined && !grant.allowedNodeIds.includes(nodeId)) {
        throw new SessionToolsError(
          'target-not-allowed',
          'target PC is outside the caller grant scope',
        )
      }
      const transport = this.remoteTransport()
      if (transport === undefined) {
        throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
      }
      const targets = await transport.listTargets()
      return {
        local: undefined,
        remote: {
          available: true,
          targets: targets
            .filter(
              (target) =>
                target.nodeId === nodeId &&
                (grant?.allowedNodeIds === undefined ||
                  grant.allowedNodeIds.includes(target.nodeId)),
            )
            .map((target) => ({
              ...target,
              workspaces:
                grant?.allowedWorkspaceIds === undefined
                  ? target.workspaces
                  : target.workspaces.filter((workspace) =>
                      grant.allowedWorkspaceIds.includes(workspace.id),
                    ),
            })),
        },
      }
    }
    const grant = this.authority.getGrant(callerSessionId)
    const lineage = this.authority.lineageChildren(callerSessionId).map((record) => ({ ...record }))
    const localAllowed =
      grant?.allowedNodeIds === undefined || grant.allowedNodeIds.includes('local')
    const local = {
      nodeId: 'local',
      workspaces: localAllowed
        ? this.localWorkspaces().filter(
            (workspace) =>
              grant?.allowedWorkspaceIds === undefined ||
              grant.allowedWorkspaceIds.includes(workspace.id),
          )
        : [],
      sessions: lineage,
    }
    const transport = this.remoteTransport()
    if (transport === undefined) {
      return {
        local,
        remote: { available: false, code: 'remote-unavailable', targets: [] },
      }
    }
    try {
      const targets: readonly RemoteSessionTarget[] = (await transport.listTargets())
        .filter(
          (target) =>
            (target.nodeId === 'local' ? localAllowed : true) &&
            (grant?.allowedNodeIds === undefined || grant.allowedNodeIds.includes(target.nodeId)),
        )
        .map((target) => ({
          ...target,
          workspaces:
            grant?.allowedWorkspaceIds === undefined
              ? target.workspaces
              : target.workspaces.filter((workspace) =>
                  grant.allowedWorkspaceIds.includes(workspace.id),
                ),
        }))
      return {
        local,
        remote: { available: true, targets },
      }
    } catch (error) {
      return {
        local,
        remote: {
          available: true,
          targets: [],
          error: {
            code: codeOf(error, 'remote-unavailable'),
            message: messageOf(error, 'remote list failed'),
          },
        },
      }
    }
  }

  async localCatalog(): Promise<{
    readonly nodeId: 'local'
    readonly workspaces: readonly {
      readonly id: string
      readonly title?: string
      readonly path?: string
    }[]
  }> {
    return { nodeId: 'local', workspaces: this.localWorkspaces() }
  }

  async resolveConsentTarget(input: {
    readonly nodeId?: string
    readonly workspaceId: string
  }): Promise<ResolvedConsentTarget> {
    if (!isRecord(input) || !nonEmptyString(input.workspaceId)) {
      throw new SessionToolsError('invalid-request', 'workspaceId is required')
    }
    const workspaceId = input.workspaceId.trim()
    const rawNode = input.nodeId === undefined ? 'local' : input.nodeId
    if (!nonEmptyString(rawNode)) {
      throw new SessionToolsError('invalid-request', 'nodeId is invalid')
    }
    const nodeId = rawNode.trim() === 'local' ? 'local' : rawNode.trim()
    if (nodeId !== 'local') {
      const transport = this.remoteTransport()
      if (transport === undefined) {
        throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
      }
      let targets: readonly RemoteSessionTarget[]
      try {
        targets = await transport.listTargets()
      } catch (error) {
        throw new SessionToolsError(
          codeOf(error, 'remote-unavailable'),
          messageOf(error, 'remote target list failed'),
        )
      }
      const target = targets.find((candidate) => candidate.nodeId === nodeId)
      if (target === undefined) {
        throw new SessionToolsError('unknown-node', `target PC ${nodeId} is not available`)
      }
      if (!target.reachable) {
        throw new SessionToolsError(
          target.error?.code ?? 'remote-unavailable',
          target.error?.message ?? 'target PC is unavailable',
        )
      }
      const workspace = target.workspaces.find((candidate) => candidate.id === workspaceId)
      if (workspace === undefined) {
        throw new SessionToolsError(
          'workspace-not-found',
          'the requested workspace is not registered on this Host',
        )
      }
      return {
        nodeId,
        ...(target.label === undefined ? {} : { nodeLabel: target.label }),
        workspaceId,
        ...(workspace.title === undefined ? {} : { workspaceTitle: workspace.title }),
      }
    }
    const controller = this.controller()
    if (controller?.create === undefined) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session controller cannot create sessions',
      )
    }
    const workspace = this.localWorkspaces().find((candidate) => candidate.id === workspaceId)
    if (workspace === undefined) {
      throw new SessionToolsError(
        'workspace-not-found',
        'the requested workspace is not registered on this Host',
      )
    }
    return {
      nodeId: 'local',
      workspaceId,
      ...(workspace.title === undefined ? {} : { workspaceTitle: workspace.title }),
    }
  }

  async spawn(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly workspaceId: string
      readonly agentPreset?: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<SpawnOutcome> {
    if (!nonEmptyString(callerSessionId)) {
      throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
    }
    if (!isRecord(input)) throw new SessionToolsError('invalid-request', 'spawn input is required')
    if (!nonEmptyString(input.workspaceId)) {
      throw new SessionToolsError('invalid-request', 'workspaceId is required')
    }
    if (input.agentPreset !== undefined && !nonEmptyString(input.agentPreset)) {
      throw new SessionToolsError('invalid-request', 'agentPreset must be a non-empty string')
    }
    const nodeId = input.nodeId === undefined || input.nodeId === 'local' ? 'local' : input.nodeId
    if (!nonEmptyString(nodeId)) throw new SessionToolsError('invalid-request', 'nodeId is invalid')
    const requestId = requestIdOrGenerated(input.requestId)
    const inFlightKey = `${callerSessionId}\u0000${requestId}`
    const existing = this.spawnInFlight.get(inFlightKey)
    if (existing !== undefined) return await existing
    const run = this.spawnOnce(callerSessionId, {
      nodeId,
      workspaceId: input.workspaceId.trim(),
      ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset.trim() }),
      requestId,
      ...(signal === undefined ? {} : { signal }),
    })
    this.spawnInFlight.set(inFlightKey, run)
    try {
      return await run
    } finally {
      if (this.spawnInFlight.get(inFlightKey) === run) this.spawnInFlight.delete(inFlightKey)
    }
  }

  private async spawnOnce(
    callerSessionId: string,
    input: {
      readonly nodeId: string
      readonly workspaceId: string
      readonly agentPreset?: string
      readonly requestId: string
      readonly signal?: AbortSignal
    },
  ): Promise<SpawnOutcome> {
    const remote = input.nodeId !== 'local'
    const transport = remote ? this.remoteTransport() : undefined
    if (remote && transport === undefined) {
      throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
    }
    const controller = this.controller()
    if (!remote && controller?.create === undefined) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session controller cannot create sessions',
      )
    }
    if (remote === false) {
      const workspaces = this.localWorkspaces()
      if (!workspaces.some((workspace) => workspace.id === input.workspaceId)) {
        throw new SessionToolsError(
          'workspace-not-found',
          'the requested workspace is not registered on this Host',
        )
      }
    }
    const reserved = await this.withSpawnLock(callerSessionId, async () => {
      const activeChildren = await this.activeChildren(callerSessionId)
      if (input.signal?.aborted === true) return undefined
      return this.authority.reserveSpawn({
        callerSessionId,
        requestId: input.requestId,
        nodeId: input.nodeId,
        workspaceId: input.workspaceId,
        ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
        activeChildren,
      })
    })
    if (reserved === undefined) {
      throw new SessionToolsError('cancelled', 'the spawn was cancelled before reservation')
    }
    if (reserved.kind === 'replay') return reserved.outcome
    if (this.authority.isDisposed()) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session spawn authority is disposed',
      )
    }
    if (input.signal?.aborted === true) {
      this.authority.completeSpawn(input.requestId, {
        outcome: 'refused',
        code: 'cancelled',
        message: 'spawn was cancelled before session creation',
      })
      throw new SessionToolsError('cancelled', 'the spawn was cancelled before session creation')
    }
    const reservation = reserved.reservation
    if (remote) {
      try {
        const grant = this.authority.getGrant(callerSessionId)
        const result = await transport?.spawn(
          {
            nodeId: input.nodeId,
            workspaceId: input.workspaceId,
            ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
            requestId: input.requestId,
            sessionId: reservation.sessionId,
            callerSessionId,
            ...(grant === undefined
              ? {}
              : {
                  callerGrant: {
                    campaign: grant.campaign,
                    taskId: grant.taskId,
                    remainingDepth: grant.remainingDepth,
                    operations: grant.operations,
                    allowedNodeIds: grant.allowedNodeIds,
                    allowedWorkspaceIds: grant.allowedWorkspaceIds,
                    maxActiveChildren: grant.maxActiveChildren,
                    maxTotalSpawns: grant.maxTotalSpawns,
                    maxSpawnsPerMinute: grant.maxSpawnsPerMinute,
                    expiresAt: grant.expiresAt,
                    foreignSessionIds: grant.foreignSessionIds,
                    childPolicy: grant.childPolicy,
                  },
                }),
          },
          input.signal,
        )
        if (!isRecord(result) || typeof result.outcome !== 'string') {
          return this.authority.completeSpawn(input.requestId, {
            outcome: 'unknown',
            code: 'invalid-response',
            message: 'remote spawn returned no valid outcome',
          })
        }
        if (result.outcome === 'accepted') {
          const sessionId = nonEmptyString(result.sessionId)
            ? result.sessionId.trim()
            : reservation.sessionId
          const agentPreset = nonEmptyString(result.agentPreset)
            ? result.agentPreset.trim()
            : input.agentPreset
          return this.authority.completeSpawn(input.requestId, {
            outcome: 'accepted',
            sessionId,
            ...(agentPreset === undefined ? {} : { agentPreset }),
          })
        }
        if (result.outcome === 'refused') {
          return this.authority.completeSpawn(input.requestId, {
            outcome: 'refused',
            code: typeof result.code === 'string' ? result.code : 'create-refused',
            message:
              typeof result.message === 'string' ? result.message : 'remote spawn was refused',
          })
        }
        return this.authority.completeSpawn(input.requestId, {
          outcome: 'unknown',
          code: typeof result.code === 'string' ? result.code : 'delivery-unknown',
          message:
            typeof result.message === 'string' ? result.message : 'remote spawn outcome is unknown',
        })
      } catch (error) {
        const code = codeOf(error, 'delivery-unknown')
        if (uncertain(error) || !DEFINITE_REMOTE_REFUSALS.has(code)) {
          return this.authority.completeSpawn(input.requestId, {
            outcome: 'unknown',
            code: 'delivery-unknown',
            message: messageOf(error, 'remote spawn outcome is unknown'),
          })
        }
        return this.authority.completeSpawn(input.requestId, {
          outcome: 'refused',
          code,
          message: messageOf(error, 'remote spawn refused'),
        })
      }
    }
    try {
      const created = await controller?.create?.({
        workspaceId: input.workspaceId,
        sessionId: reservation.sessionId,
        ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
      })
      const sessionId =
        typeof created === 'string'
          ? created
          : isRecord(created) && nonEmptyString(created.sessionId)
            ? created.sessionId
            : undefined
      if (sessionId === undefined) {
        return this.authority.completeSpawn(input.requestId, {
          outcome: 'unknown',
          code: 'invalid-response',
          message: 'session controller returned no session id',
        })
      }
      const agentPreset =
        isRecord(created) && nonEmptyString(created.agentPreset)
          ? created.agentPreset
          : input.agentPreset
      return this.authority.completeSpawn(input.requestId, {
        outcome: 'accepted',
        sessionId,
        ...(agentPreset === undefined ? {} : { agentPreset }),
      })
    } catch (error) {
      const code = codeOf(error, 'create-refused')
      if (uncertain(error) || !DEFINITE_CREATE_REFUSALS.has(code)) {
        return this.authority.completeSpawn(input.requestId, {
          outcome: 'unknown',
          code: code === 'create-refused' ? 'delivery-unknown' : code,
          message: messageOf(error, 'root session creation outcome is unknown'),
        })
      }
      if (await this.sessionExists(reservation.sessionId)) {
        return this.authority.completeSpawn(input.requestId, {
          outcome: 'unknown',
          code: 'create-unknown',
          message: messageOf(error, 'root session creation outcome is unknown'),
        })
      }
      return this.authority.completeSpawn(input.requestId, {
        outcome: 'refused',
        code,
        message: messageOf(error, 'root session creation failed'),
      })
    }
  }

  private async sessionExists(sessionId: string): Promise<boolean> {
    if (this.sessions()?.get?.(sessionId) !== undefined) return true
    const controller = this.controller()
    if (controller?.list === undefined) return false
    try {
      const listed = await controller.list({})
      return (
        Array.isArray(listed.items) && listed.items.some((item) => item.sessionId === sessionId)
      )
    } catch {
      return false
    }
  }

  async prompt(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly sessionId: string
      readonly text: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<PromptOutcome> {
    if (!nonEmptyString(callerSessionId)) {
      throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
    }
    if (!isRecord(input) || !nonEmptyString(input.sessionId)) {
      throw new SessionToolsError('invalid-request', 'sessionId is required')
    }
    if (!nonEmptyString(input.text))
      throw new SessionToolsError('invalid-request', 'text is required')
    const sessionId = input.sessionId.trim()
    const requestId = requestIdOrGenerated(input.requestId)
    const nodeId = input.nodeId === undefined || input.nodeId === 'local' ? 'local' : input.nodeId
    if (!nonEmptyString(nodeId)) throw new SessionToolsError('invalid-request', 'nodeId is invalid')
    this.authority.authorizeSessionOperation(callerSessionId, 'prompt', sessionId)
    if (nodeId !== 'local') {
      const transport = this.remoteTransport()
      if (transport === undefined) {
        throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
      }
      const grant = this.authority.getGrant(callerSessionId)
      let result: Record<string, unknown>
      try {
        result = await transport.prompt(
          {
            nodeId,
            sessionId,
            text: input.text,
            requestId,
            callerSessionId,
            ...(grant === undefined ? {} : { callerGrant: grant }),
          },
          signal,
        )
      } catch (error) {
        const code = codeOf(error, 'delivery-unknown')
        return {
          requestId,
          sessionId,
          outcome: !uncertain(error) && DEFINITE_REMOTE_REFUSALS.has(code) ? 'refused' : 'unknown',
          code: !uncertain(error) && DEFINITE_REMOTE_REFUSALS.has(code) ? code : 'delivery-unknown',
          message: messageOf(error, 'prompt delivery outcome is unknown'),
          cursorBeforePrompt: 0,
        }
      }
      if (!isRecord(result) || typeof result.outcome !== 'string') {
        throw new SessionToolsError('invalid-response', 'remote prompt returned no valid outcome')
      }
      return {
        requestId,
        sessionId,
        outcome:
          result.outcome === 'accepted' ||
          result.outcome === 'refused' ||
          result.outcome === 'unknown'
            ? result.outcome
            : 'unknown',
        ...(typeof result.code === 'string' ? { code: result.code } : {}),
        ...(typeof result.message === 'string' ? { message: result.message } : {}),
        cursorBeforePrompt:
          typeof result.cursorBeforePrompt === 'number' ? result.cursorBeforePrompt : 0,
      }
    }
    const controller = this.controller()
    if (controller?.prompt === undefined) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session controller cannot prompt',
      )
    }
    const events = await this.readEvents(sessionId)
    const currentCursor = events.reduce(
      (max, event) => (typeof event.seq === 'number' && event.seq > max ? event.seq : max),
      0,
    )
    const baselineKey = `${sessionId}\u0000${requestId}`
    if (!this.promptBaselines.has(baselineKey)) {
      this.promptBaselines.set(baselineKey, currentCursor)
    }
    const cursorBeforePrompt = this.promptBaselines.get(baselineKey) as number
    try {
      const result = await controller.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: input.text }],
        },
        signal ?? AbortSignal.timeout(170_000),
      )
      if (result?.accepted !== true) {
        return {
          requestId,
          sessionId,
          outcome: 'refused',
          code: 'prompt-refused',
          message: 'the session controller rejected the prompt',
          cursorBeforePrompt,
        }
      }
      const sessions = this.sessions()
      if (sessions?.flush !== undefined) {
        const live = sessions.get?.(sessionId)
        let flushed = false
        try {
          flushed = live !== undefined && (await sessions.flush(live))
        } catch {
          flushed = false
        }
        if (!flushed) {
          return {
            requestId,
            sessionId,
            outcome: 'unknown',
            code: 'delivery-unknown',
            message: 'prompt durability was not confirmed',
            cursorBeforePrompt,
          }
        }
      }
      return { requestId, sessionId, outcome: 'accepted', cursorBeforePrompt }
    } catch (error) {
      if (uncertain(error)) {
        return {
          requestId,
          sessionId,
          outcome: 'unknown',
          code: 'delivery-unknown',
          message: messageOf(error, 'prompt delivery outcome is unknown'),
          cursorBeforePrompt,
        }
      }
      return {
        requestId,
        sessionId,
        outcome: 'refused',
        code: codeOf(error, 'prompt-refused'),
        message: messageOf(error, 'prompt delivery was refused'),
        cursorBeforePrompt,
      }
    }
  }

  async wait(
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
  ): Promise<WaitResult> {
    if (!nonEmptyString(callerSessionId)) {
      throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
    }
    if (!isRecord(input) || !nonEmptyString(input.sessionId)) {
      throw new SessionToolsError('invalid-request', 'sessionId is required')
    }
    if (!nonEmptyString(input.promptRequestId)) {
      throw new SessionToolsError('invalid-request', 'promptRequestId is required')
    }
    const sessionId = input.sessionId.trim()
    const promptRequestId = input.promptRequestId.trim()
    const nodeId = input.nodeId === undefined || input.nodeId === 'local' ? 'local' : input.nodeId
    if (!nonEmptyString(nodeId)) throw new SessionToolsError('invalid-request', 'nodeId is invalid')
    if (input.afterSeq !== undefined && !nonNegativeInteger(input.afterSeq)) {
      throw new SessionToolsError('invalid-request', 'afterSeq must be a non-negative integer')
    }
    if (
      input.timeoutMs !== undefined &&
      (!positiveInteger(input.timeoutMs) || input.timeoutMs > MAX_WAIT_MS)
    ) {
      throw new SessionToolsError(
        'invalid-request',
        `timeoutMs must be a positive integer up to ${String(MAX_WAIT_MS)}`,
      )
    }
    if (input.maxMessages !== undefined && !positiveInteger(input.maxMessages)) {
      throw new SessionToolsError('invalid-request', 'maxMessages must be a positive integer')
    }
    if (
      input.limit !== undefined &&
      (!positiveInteger(input.limit) || input.limit > MAX_EVENT_LIMIT)
    ) {
      throw new SessionToolsError(
        'invalid-request',
        `limit must be a positive integer up to ${String(MAX_EVENT_LIMIT)}`,
      )
    }
    const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_MS
    const maxMessages = input.maxMessages ?? 20
    const limit = input.limit ?? DEFAULT_EVENT_LIMIT
    this.authority.authorizeSessionOperation(callerSessionId, 'wait', sessionId)
    if (nodeId !== 'local') {
      const transport = this.remoteTransport()
      if (transport === undefined) {
        throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
      }
      const grant = this.authority.getGrant(callerSessionId)
      const result = await transport.wait(
        {
          nodeId,
          sessionId,
          promptRequestId,
          ...(input.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
          timeoutMs,
          maxMessages,
          limit,
          callerSessionId,
          ...(grant === undefined ? {} : { callerGrant: grant }),
        },
        signal,
      )
      if (
        !isRecord(result) ||
        typeof result.reason !== 'string' ||
        result.sessionId !== sessionId
      ) {
        throw new SessionToolsError('invalid-response', 'remote wait returned no valid result')
      }
      return result as unknown as WaitResult
    }
    const controller = this.controller()
    if (controller?.wait === undefined) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session controller cannot wait',
      )
    }
    const baseline = this.promptBaselines.get(`${sessionId}\u0000${promptRequestId}`)
    const afterSeq = input.afterSeq ?? baseline ?? 0
    let waitResult: WaitValueLike
    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs + 1_000)
      const waitSignal =
        signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])
      waitResult = await controller.wait(
        { sessionId, timeoutMs, afterSeq, maxMessages },
        waitSignal,
      )
    } catch (error) {
      if (uncertain(error)) {
        const events = await this.readEvents(sessionId)
        const freshAll = events.filter(
          (event): event is RawEvent & { readonly seq: number } =>
            typeof event.seq === 'number' && event.seq > afterSeq,
        )
        const fresh = events
          .filter(
            (event): event is RawEvent & { readonly seq: number } =>
              typeof event.seq === 'number' && event.seq > afterSeq,
          )
          .slice(0, limit)
        const boundState: BoundState = { remaining: MAX_EVENT_CHARS, truncated: false }
        return {
          requestId: promptRequestId,
          sessionId,
          reason: 'timeout',
          state: {
            active: true,
            running: true,
            cursor: fresh.at(-1)?.seq ?? afterSeq,
            queuedPrompt: false,
            pendingInput: [],
          },
          answer: '',
          events: fresh
            .map((event) => sanitizeEvent(event, boundState))
            .filter((event): event is Record<string, unknown> => event !== undefined),
          cursor: fresh.at(-1)?.seq ?? afterSeq,
          truncated: freshAll.length > fresh.length || boundState.truncated,
        }
      }
      throw new SessionToolsError(
        codeOf(error, 'session-service-unavailable'),
        messageOf(error, 'session wait failed'),
        { cause: error },
      )
    }
    const rawState = waitResult.state
    const pendingInput = Array.isArray(rawState?.pendingInput)
      ? rawState.pendingInput.filter(
          (item): item is 'approval' | 'question' | 'other' =>
            item === 'approval' || item === 'question' || item === 'other',
        )
      : []
    const queue = Array.isArray(rawState?.queue) ? rawState.queue : []
    const queuedPrompt = queue.some((item) => isRecord(item) && item.rpcId === promptRequestId)
    const events = await this.readEvents(sessionId)
    const evidence = completionEvidence(events, baseline ?? 0, promptRequestId, maxMessages)
    const freshAll = events.filter(
      (event): event is RawEvent & { readonly seq: number } =>
        typeof event.seq === 'number' && event.seq > afterSeq,
    )
    const fresh = freshAll.slice(0, limit)
    const cursor = fresh.at(-1)?.seq ?? afterSeq
    const boundState: BoundState = { remaining: MAX_EVENT_CHARS, truncated: false }
    const state = {
      active: rawState?.active === true,
      running: rawState?.running === true,
      cursor: typeof rawState?.cursor === 'number' ? rawState.cursor : cursor,
      queuedPrompt,
      pendingInput,
    }
    const base = {
      requestId: promptRequestId,
      sessionId,
      state,
      answer: evidence.answer,
      events: fresh
        .map((event) => sanitizeEvent(event, boundState))
        .filter((event): event is Record<string, unknown> => event !== undefined),
      cursor,
      truncated: freshAll.length > fresh.length || evidence.truncated || boundState.truncated,
    }
    if (pendingInput.length > 0 || waitResult.reason === 'input-required') {
      return { ...base, reason: 'input-required' }
    }
    if (evidence.completed && !queuedPrompt) {
      return { ...base, reason: 'completed' }
    }
    if (waitResult.reason === 'timeout') {
      return { ...base, reason: 'timeout' }
    }
    return { ...base, reason: 'queued' }
  }

  async stop(
    callerSessionId: string,
    input: {
      readonly nodeId?: string
      readonly sessionId: string
      readonly requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<StopOutcome> {
    if (!nonEmptyString(callerSessionId)) {
      throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
    }
    if (!isRecord(input) || !nonEmptyString(input.sessionId)) {
      throw new SessionToolsError('invalid-request', 'sessionId is required')
    }
    const sessionId = input.sessionId.trim()
    const requestId =
      input.requestId === undefined ? undefined : requestIdOrGenerated(input.requestId)
    const nodeId = input.nodeId === undefined || input.nodeId === 'local' ? 'local' : input.nodeId
    if (!nonEmptyString(nodeId)) throw new SessionToolsError('invalid-request', 'nodeId is invalid')
    this.authority.authorizeSessionOperation(callerSessionId, 'stop', sessionId)
    if (nodeId !== 'local') {
      const transport = this.remoteTransport()
      if (transport === undefined) {
        throw new SessionToolsError('remote-unavailable', 'Remote agents transport is unavailable')
      }
      const grant = this.authority.getGrant(callerSessionId)
      let result: Record<string, unknown>
      try {
        result = await transport.stop(
          {
            nodeId,
            sessionId,
            ...(requestId === undefined ? {} : { requestId }),
            callerSessionId,
            ...(grant === undefined ? {} : { callerGrant: grant }),
          },
          signal,
        )
      } catch (error) {
        const code = codeOf(error, 'delivery-unknown')
        return {
          sessionId,
          ...(requestId === undefined ? {} : { requestId }),
          outcome: !uncertain(error) && DEFINITE_REMOTE_REFUSALS.has(code) ? 'refused' : 'unknown',
          code: !uncertain(error) && DEFINITE_REMOTE_REFUSALS.has(code) ? code : 'delivery-unknown',
          message: messageOf(error, 'stop outcome is unknown'),
        }
      }
      if (!isRecord(result) || typeof result.outcome !== 'string') {
        throw new SessionToolsError('invalid-response', 'remote stop returned no valid outcome')
      }
      return {
        sessionId,
        ...(requestId === undefined ? {} : { requestId }),
        outcome:
          result.outcome === 'accepted' ||
          result.outcome === 'refused' ||
          result.outcome === 'unknown'
            ? result.outcome
            : 'unknown',
        ...(typeof result.code === 'string' ? { code: result.code } : {}),
        ...(typeof result.message === 'string' ? { message: result.message } : {}),
      }
    }
    const controller = this.controller()
    if (controller?.cancel === undefined) {
      throw new SessionToolsError(
        'session-service-unavailable',
        'the session controller cannot stop runs',
      )
    }
    try {
      const result = controller.cancel({ sessionId })
      if (result?.accepted !== true) {
        return {
          sessionId,
          ...(requestId === undefined ? {} : { requestId }),
          outcome: 'refused',
          code: 'stop-refused',
          message: 'the stop request was not accepted',
        }
      }
      return {
        sessionId,
        ...(requestId === undefined ? {} : { requestId }),
        outcome: 'accepted',
      }
    } catch (error) {
      if (uncertain(error)) {
        return {
          sessionId,
          ...(requestId === undefined ? {} : { requestId }),
          outcome: 'unknown',
          code: 'delivery-unknown',
          message: messageOf(error, 'stop outcome is unknown'),
        }
      }
      return {
        sessionId,
        ...(requestId === undefined ? {} : { requestId }),
        outcome: 'refused',
        code: codeOf(error, 'stop-refused'),
        message: messageOf(error, 'stop request was refused'),
      }
    }
  }
}

export interface RootSessionToolExec {
  readonly agent?: { readonly session?: { readonly id?: unknown } }
  readonly sessionId?: string
  readonly signal?: AbortSignal
}

export interface RootSessionToolOptions {
  readonly ownerConsent?: OwnerConsentPort
}

export interface OwnerConsentPort {
  spawnFromTool(
    exec: RootSessionToolExec,
    input: {
      readonly nodeId?: string
      readonly workspaceId: string
      readonly agentPreset?: string
      readonly requestId?: string
    },
  ): Promise<SpawnOutcome>
}

export interface RootSessionToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly unknown[]
  }
  execute(args: unknown, exec: RootSessionToolExec): Promise<unknown>
}

export interface RootSessionToolRegistry {
  register(definition: RootSessionToolDefinition): unknown
}

const JSON_OUTPUT: RootSessionToolDefinition['output'] = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

function callerFromExec(exec: unknown): string {
  if (!isRecord(exec)) {
    throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
  }
  if (nonEmptyString(exec.sessionId)) return exec.sessionId.trim()
  const agent = exec.agent
  if (isRecord(agent) && isRecord(agent.session) && nonEmptyString(agent.session.id)) {
    return agent.session.id.trim()
  }
  throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
}

function argumentsRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value))
    throw new SessionToolsError('invalid-request', 'arguments must be an object')
  return value
}

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    throw new SessionToolsError('invalid-request', `unknown argument(s): ${unknown.join(', ')}`)
  }
}

function stringArg(
  record: Record<string, unknown>,
  name: string,
  required: boolean,
): string | undefined {
  const value = record[name]
  if (value === undefined) {
    if (required) throw new SessionToolsError('invalid-request', `${name} is required`)
    return undefined
  }
  if (!nonEmptyString(value)) {
    throw new SessionToolsError('invalid-request', `${name} must be a non-empty string`)
  }
  return value.trim()
}

function integerArg(
  record: Record<string, unknown>,
  name: string,
  minimum: number,
): number | undefined {
  const value = record[name]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new SessionToolsError(
      'invalid-request',
      `${name} must be an integer >= ${String(minimum)}`,
    )
  }
  return value
}

const NODE_ID = {
  type: 'string',
  description: 'Target paired PC id; omit or use local for this Host.',
}

export function rootSessionToolDefinitions(
  host: RootSessionToolsService,
  options: RootSessionToolOptions = {},
): readonly RootSessionToolDefinition[] {
  return [
    {
      name: 'root_sessions_list',
      description:
        'List this Host and available paired PCs with their registered workspaces and the sessions you spawned within your grant scope. Listing needs no spawn grant and never exposes credentials or grants as authority.',
      parameters: {
        type: 'object',
        properties: { nodeId: NODE_ID },
        additionalProperties: false,
      },
      output: JSON_OUTPUT,
      execute: async (args, exec) => {
        const caller = callerFromExec(exec)
        const record = argumentsRecord(args)
        rejectUnknown(record, ['nodeId'])
        const nodeId = stringArg(record, 'nodeId', false)
        return await host.list(caller, nodeId === undefined ? {} : { nodeId })
      },
    },
    {
      name: 'root_sessions_spawn',
      description:
        'Spawn an ordinary root session in an existing registered workspace on this Host or a paired PC. Uses an active owner-issued grant with spawn scope and quota, or asks the owner for a bounded grant when none is active. Arbitrary cwd, workspace registry mutation, and grant arguments are forbidden; the new session receives no spawn grant unless the owner grant has a child policy.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: NODE_ID,
          workspaceId: { type: 'string', description: 'Existing registered workspace id.' },
          agentPreset: { type: 'string', description: 'Optional agent preset id.' },
          requestId: {
            type: 'string',
            description: 'Optional stable request id for idempotent retry.',
          },
        },
        required: ['workspaceId'],
        additionalProperties: false,
      },
      output: JSON_OUTPUT,
      execute: async (args, exec) => {
        const record = argumentsRecord(args)
        rejectUnknown(record, ['nodeId', 'workspaceId', 'agentPreset', 'requestId'])
        const nodeId = stringArg(record, 'nodeId', false)
        const workspaceId = stringArg(record, 'workspaceId', true) as string
        const agentPreset = stringArg(record, 'agentPreset', false)
        const requestId = stringArg(record, 'requestId', false)
        const input = {
          ...(nodeId === undefined ? {} : { nodeId }),
          workspaceId,
          ...(agentPreset === undefined ? {} : { agentPreset }),
          ...(requestId === undefined ? {} : { requestId }),
        }
        if (options.ownerConsent !== undefined) {
          return await options.ownerConsent.spawnFromTool(exec, input)
        }
        return await host.spawn(callerFromExec(exec), input, exec.signal)
      },
    },
    {
      name: 'root_sessions_prompt',
      description:
        'Send a prompt with a stable request id to one of your spawned sessions or an owner-authorised existing session. Returns accepted, refused, or unknown delivery with the cursor before the prompt. It does not wait for the answer.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: NODE_ID,
          sessionId: { type: 'string', description: 'Target session id.' },
          text: { type: 'string', description: 'Prompt text.' },
          requestId: {
            type: 'string',
            description: 'Optional stable request id for idempotent retry.',
          },
        },
        required: ['sessionId', 'text'],
        additionalProperties: false,
      },
      output: JSON_OUTPUT,
      execute: async (args, exec) => {
        const caller = callerFromExec(exec)
        const record = argumentsRecord(args)
        rejectUnknown(record, ['nodeId', 'sessionId', 'text', 'requestId'])
        const nodeId = stringArg(record, 'nodeId', false)
        const sessionId = stringArg(record, 'sessionId', true) as string
        const text = stringArg(record, 'text', true) as string
        const requestId = stringArg(record, 'requestId', false)
        return await host.prompt(
          caller,
          {
            ...(nodeId === undefined ? {} : { nodeId }),
            sessionId,
            text,
            ...(requestId === undefined ? {} : { requestId }),
          },
          exec.signal,
        )
      },
    },
    {
      name: 'root_sessions_wait',
      description:
        'Wait for a prompt request to complete and return bounded answer/events, pending-input state, and the next cursor. Completion requires the matching user message and its turn end; queued delivery or a cancelled earlier turn is not completion. A timeout does not stop the session and pending approvals/questions are never answered by this tool.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: NODE_ID,
          sessionId: { type: 'string', description: 'Target session id.' },
          promptRequestId: {
            type: 'string',
            description: 'Request id returned by root_sessions_prompt.',
          },
          afterSeq: {
            type: 'integer',
            description: 'Optional exclusive event cursor before the prompt.',
          },
          timeoutMs: {
            type: 'integer',
            description: `Wait deadline in milliseconds (default ${String(DEFAULT_WAIT_MS)}).`,
          },
          maxMessages: {
            type: 'integer',
            description: 'Optional bounded assistant message count.',
          },
          limit: {
            type: 'integer',
            description: `Optional bounded event count (default ${String(DEFAULT_EVENT_LIMIT)}).`,
          },
        },
        required: ['sessionId', 'promptRequestId'],
        additionalProperties: false,
      },
      output: JSON_OUTPUT,
      execute: async (args, exec) => {
        const caller = callerFromExec(exec)
        const record = argumentsRecord(args)
        rejectUnknown(record, [
          'nodeId',
          'sessionId',
          'promptRequestId',
          'afterSeq',
          'timeoutMs',
          'maxMessages',
          'limit',
        ])
        const nodeId = stringArg(record, 'nodeId', false)
        const sessionId = stringArg(record, 'sessionId', true) as string
        const promptRequestId = stringArg(record, 'promptRequestId', true) as string
        const afterSeq = integerArg(record, 'afterSeq', 0)
        const timeoutMs = integerArg(record, 'timeoutMs', 1)
        const maxMessages = integerArg(record, 'maxMessages', 1)
        const limit = integerArg(record, 'limit', 1)
        return await host.wait(
          caller,
          {
            ...(nodeId === undefined ? {} : { nodeId }),
            sessionId,
            promptRequestId,
            ...(afterSeq === undefined ? {} : { afterSeq }),
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
            ...(maxMessages === undefined ? {} : { maxMessages }),
            ...(limit === undefined ? {} : { limit }),
          },
          exec.signal,
        )
      },
    },
    {
      name: 'root_sessions_stop',
      description:
        'Stop the current run of one of your spawned sessions or an owner-authorised existing session. This is separate from revoking a grant; stopping does not grant or remove spawn authority.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: NODE_ID,
          sessionId: { type: 'string', description: 'Target session id.' },
          requestId: {
            type: 'string',
            description: 'Optional stable request id for idempotent retry.',
          },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
      output: JSON_OUTPUT,
      execute: async (args, exec) => {
        const caller = callerFromExec(exec)
        const record = argumentsRecord(args)
        rejectUnknown(record, ['nodeId', 'sessionId', 'requestId'])
        const nodeId = stringArg(record, 'nodeId', false)
        const sessionId = stringArg(record, 'sessionId', true) as string
        const requestId = stringArg(record, 'requestId', false)
        return await host.stop(
          caller,
          {
            ...(nodeId === undefined ? {} : { nodeId }),
            sessionId,
            ...(requestId === undefined ? {} : { requestId }),
          },
          exec.signal,
        )
      },
    },
  ]
}

export function registerRootSessionTools(
  registry: RootSessionToolRegistry,
  host: RootSessionToolsService,
  options: RootSessionToolOptions = {},
): () => void {
  const disposers: (() => void)[] = []
  for (const definition of rootSessionToolDefinitions(host, options)) {
    const result = registry.register(definition)
    if (typeof result === 'function') disposers.push(result as () => void)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
