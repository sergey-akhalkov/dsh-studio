/**
 * Remote-agents Host read model.
 *
 * Reads real DSH sessions and workspaces for the Workspaces-first Client:
 * catalog, paged history with cursors, pending interactions and addressed
 * commands. Nothing here is replicated through Raft; histories stay local.
 */
import { randomBytes } from 'node:crypto'
import type {
  AdapterPromptContentPart,
  AdapterSession,
  AdapterSessionController,
  AdapterSessionEvent,
  AdapterSessionQuery,
  AdapterSessions,
  AdapterSessionTitleService,
} from '@dsh-studio/mesh-core'
import { interactionDecisionBinding, type OwnerProofBinding } from '@dsh-studio/mesh-core'
import { type BridgeInteraction, PendingInteractionBridge } from './interaction-bridge.js'

const DEFAULT_PAGE_EVENTS = 200
const MAX_PAGE_EVENTS = 1000

export interface ReadModelWorkspaceLike {
  readonly id: string
  readonly title: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
  readonly sessionIds?: readonly string[]
}

export interface ReadModelWorkspaceRegistry {
  list?(): readonly ReadModelWorkspaceLike[]
  readonly archivedSessionIds?: readonly string[]
  resolveBySession?(sessionId: string): ReadModelWorkspaceLike | undefined
  readonly environments?: {
    mainDirectory(id: string): string
  }
}

export interface RemoteRelationLinks {
  readonly lead?: {
    readonly nodeId: string
    readonly sessionId: string
    readonly term: number
    readonly epoch: number
    readonly active: boolean
  }
  readonly helpers?: readonly {
    readonly sessionId: string
    readonly leadSessionId?: string
    readonly leadNodeId?: string
    readonly taskId?: string
    readonly title?: string
    readonly status?: string
  }[]
}

export interface RemoteReadModelOptions {
  readonly nodeId: string
  readonly clusterId?: string
  readonly controller?: AdapterSessionController
  readonly sessions?: AdapterSessions
  readonly sessionTitle?: AdapterSessionTitleService
  readonly sessionQuery?: AdapterSessionQuery
  readonly workspaceRegistry?: ReadModelWorkspaceRegistry
  readonly interactions?: PendingInteractionBridge
  readonly relations?: () => RemoteRelationLinks
  readonly now?: () => number
  readonly pageEvents?: number
}

export interface RemoteWorkspaceRow {
  readonly id: string
  readonly title: string
  readonly path?: string
  readonly sessionIds: readonly string[]
}

export interface RemoteSessionRow {
  readonly nodeId: string
  readonly clusterId?: string
  readonly sessionId: string
  readonly title: string
  readonly workspaceId?: string
  readonly parentSessionId?: string
  readonly origin?: 'subagent' | 'side' | 'rewind'
  readonly running: boolean
  readonly archived: boolean
  readonly status: 'active' | 'completed' | 'archived'
  readonly updatedAt?: number
  readonly cwd?: string
  readonly role?: 'lead' | 'helper'
  readonly leadSessionId?: string
  readonly taskId?: string
  readonly attention: boolean
  readonly attentionCount: number
}

export interface RemoteCatalog {
  readonly nodeId: string
  readonly clusterId?: string
  readonly workspaces: readonly RemoteWorkspaceRow[]
  readonly sessions: readonly RemoteSessionRow[]
  readonly subagents: readonly RemoteSessionRow[]
  readonly generatedAt: number
}

export interface RemoteHistoryEvent {
  readonly seq: number
  readonly type: string
  readonly time?: number
  readonly data?: unknown
}

export interface RemoteSessionOpen {
  readonly nodeId: string
  readonly clusterId?: string
  readonly sessionId: string
  readonly title: string
  readonly session: RemoteSessionRow | null
  readonly history: readonly RemoteHistoryEvent[]
  readonly cursor: number
  readonly truncated: boolean
  readonly reset: boolean
  readonly capabilities: RemoteSessionCapabilities
  readonly pendingInteractions: readonly BridgeInteraction[]
  readonly subagents: readonly RemoteSessionRow[]
  readonly workspace?: RemoteWorkspaceRow
}

export interface RemoteSessionStream {
  readonly nodeId: string
  readonly sessionId: string
  readonly events: readonly RemoteHistoryEvent[]
  readonly cursor: number
  readonly truncated: boolean
  readonly reset: boolean
}

export interface RemoteSessionCapabilities {
  readonly prompt: boolean
  readonly stop: boolean
  readonly history: boolean
  readonly fork: false
  readonly archive: false
  readonly attachments: false
}

export interface RemoteCommandOutcome {
  readonly requestId: string
  readonly sessionId: string
  readonly outcome: 'accepted' | 'refused' | 'unknown'
  readonly code?: string
  readonly message?: string
}

export class ReadModelError extends Error {
  override readonly name = 'ReadModelError'

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function clampLimit(limit: number | undefined, fallback: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback
  return Math.max(1, Math.min(MAX_PAGE_EVENTS, Math.floor(limit)))
}

function shortId(value: string): string {
  return value.length > 12 ? value.slice(0, 8) : value
}

function mapEvent(
  event:
    | AdapterSessionEvent
    | {
        readonly type?: unknown
        readonly seq?: unknown
        readonly time?: unknown
        readonly data?: unknown
      },
): RemoteHistoryEvent | undefined {
  if (typeof event !== 'object' || event === null) return undefined
  const seq = (event as { seq?: unknown }).seq
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return undefined
  const type = (event as { type?: unknown }).type
  const time = (event as { time?: unknown }).time
  return {
    seq,
    type: typeof type === 'string' ? type : 'event',
    ...(typeof time === 'number' ? { time } : {}),
    ...('data' in event ? { data: (event as { data?: unknown }).data } : {}),
  }
}

function pendingCount(
  interactions: PendingInteractionBridge | undefined,
  sessionId: string,
): number {
  return interactions?.pending(sessionId).length ?? 0
}

/** Local Host read model and addressed command surface. */
export class RemoteSessionReadModel {
  readonly nodeId: string
  readonly clusterId?: string
  readonly interactions: PendingInteractionBridge
  private readonly options: RemoteReadModelOptions
  private readonly commandResults = new Map<string, RemoteCommandOutcome>()
  private readonly now: () => number
  private readonly pageEvents: number

  constructor(options: RemoteReadModelOptions) {
    if (!isNonEmptyString(options.nodeId)) {
      throw new ReadModelError('invalid-config', 'read model node id is required')
    }
    this.options = options
    this.nodeId = options.nodeId
    if (options.clusterId !== undefined) this.clusterId = options.clusterId
    this.interactions = options.interactions ?? new PendingInteractionBridge()
    this.now = options.now ?? Date.now
    this.pageEvents = clampLimit(options.pageEvents, DEFAULT_PAGE_EVENTS)
  }

  /** Watch a session so the bridge claims its real DSH question/approval requests. */
  watch(sessionId: string): () => void {
    return this.interactions.watch(sessionId)
  }

  /** Pending and recently closed interactions, optionally for one session. */
  pendingInteractions(sessionId?: string): readonly BridgeInteraction[] {
    return this.interactions.list(sessionId)
  }

  /** Build the real DSH workspace/session catalog for this PC. */
  async catalog(): Promise<RemoteCatalog> {
    const registry = this.options.workspaceRegistry
    const listed: readonly ReadModelWorkspaceLike[] = registry?.list?.() ?? []
    const workspaces: RemoteWorkspaceRow[] = listed.map((workspace) => {
      let path = workspace.path
      if (path === undefined && workspace.defaultEnvironmentId !== undefined) {
        try {
          path = registry?.environments?.mainDirectory(workspace.defaultEnvironmentId)
        } catch {
          path = undefined
        }
      }
      return {
        id: workspace.id,
        title: workspace.title,
        ...(path === undefined ? {} : { path }),
        sessionIds: [...(workspace.sessionIds ?? [])],
      }
    })
    const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
    const archived = new Set(registry?.archivedSessionIds ?? [])
    const relations = this.options.relations?.() ?? {}
    const lead = relations.lead
    const helpers = new Map((relations.helpers ?? []).map((item) => [item.sessionId, item]))

    let items: readonly {
      readonly sessionId: string
      readonly origin?: 'subagent'
      readonly parentSessionId?: string
      readonly running?: boolean
      readonly updatedAt?: number
    }[] = []
    if (this.options.controller !== undefined) {
      try {
        items = (await this.options.controller.list({})).items
      } catch (error) {
        throw new ReadModelError(
          'catalog-failed',
          error instanceof Error ? error.message : 'the session list failed',
        )
      }
    }

    const sessions: RemoteSessionRow[] = []
    const subagents: RemoteSessionRow[] = []
    for (const item of items) {
      if (!isNonEmptyString(item.sessionId)) continue
      const live = this.options.sessions?.get(item.sessionId)
      let title: string | undefined
      let cwd: string | undefined
      let origin: 'subagent' | 'side' | 'rewind' | undefined = item.origin
      let parentSessionId = item.parentSessionId
      if (live !== undefined) {
        title = this.options.sessionTitle?.get(live)?.title
        cwd = live.header.cwd
        if (origin === undefined) origin = live.header.origin
        if (parentSessionId === undefined) parentSessionId = live.header.parentSession
      } else if (this.options.sessionQuery?.readTitle !== undefined) {
        try {
          title = (await this.options.sessionQuery.readTitle(item.sessionId))?.title
        } catch {
          title = undefined
        }
      }
      let workspaceId: string | undefined
      for (const workspace of workspaces) {
        if (workspace.sessionIds.includes(item.sessionId)) {
          workspaceId = workspace.id
          break
        }
      }
      if (workspaceId === undefined) {
        try {
          workspaceId = registry?.resolveBySession?.(item.sessionId)?.id
        } catch {
          workspaceId = undefined
        }
      }
      if (workspaceId === undefined && cwd !== undefined) {
        const match = workspaces.find(
          (workspace) =>
            workspace.path !== undefined &&
            (cwd === workspace.path ||
              cwd.startsWith(`${workspace.path}\\`) ||
              cwd.startsWith(`${workspace.path}/`)),
        )
        workspaceId = match?.id
      }
      if (workspaceId !== undefined && !workspaceById.has(workspaceId)) workspaceId = undefined
      const interactionCount = pendingCount(this.interactions, item.sessionId)
      const helper = helpers.get(item.sessionId)
      const isSubagent = origin === 'subagent' || parentSessionId !== undefined
      const isLead =
        lead !== undefined && lead.sessionId === item.sessionId && lead.nodeId === this.nodeId
      const row: RemoteSessionRow = {
        nodeId: this.nodeId,
        ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
        sessionId: item.sessionId,
        title: title ?? shortId(item.sessionId),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(parentSessionId === undefined ? {} : { parentSessionId }),
        ...(origin === undefined ? {} : { origin }),
        running: item.running === true,
        archived: archived.has(item.sessionId),
        status:
          item.running === true
            ? 'active'
            : archived.has(item.sessionId)
              ? 'archived'
              : 'completed',
        ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(isLead
          ? { role: 'lead' as const, leadSessionId: item.sessionId }
          : helper === undefined
            ? {}
            : {
                role: 'helper' as const,
                ...(helper.leadSessionId === undefined
                  ? {}
                  : { leadSessionId: helper.leadSessionId }),
                ...(helper.taskId === undefined ? {} : { taskId: helper.taskId }),
              }),
        attention: interactionCount > 0,
        attentionCount: interactionCount,
      }
      if (isSubagent) subagents.push(row)
      else sessions.push(row)
    }
    return {
      nodeId: this.nodeId,
      ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
      workspaces,
      sessions,
      subagents,
      generatedAt: this.now(),
    }
  }

  /** Open one remote session with its latest history and pending interactions. */
  async openSession(
    sessionId: string,
    options: { readonly afterSeq?: number; readonly limit?: number } = {},
  ): Promise<RemoteSessionOpen> {
    this.assertSessionId(sessionId)
    const view = await this.readEvents(sessionId)
    const limit = clampLimit(options.limit, this.pageEvents)
    let history: readonly RemoteHistoryEvent[]
    let truncated: boolean
    let reset = false
    if (options.afterSeq !== undefined) {
      if (!Number.isFinite(options.afterSeq) || options.afterSeq < 0) {
        throw new ReadModelError('invalid-request', 'history cursor is invalid')
      }
      history = view.events.filter((event) => event.seq > options.afterSeq!)
      if (
        options.afterSeq > view.lastSeq ||
        (view.events.length > 0 && options.afterSeq < (view.firstSeq ?? 0) - 1)
      ) {
        reset = true
        history = view.events.slice(-limit)
        truncated = view.events.length > limit
      } else {
        truncated = history.length > limit
        history = history.slice(0, limit)
      }
    } else {
      truncated = view.events.length > limit
      history = truncated ? view.events.slice(-limit) : view.events
    }
    const catalog = await this.catalog()
    const session =
      catalog.sessions.find((row) => row.sessionId === sessionId) ??
      catalog.subagents.find((row) => row.sessionId === sessionId) ??
      null
    const workspace =
      session?.workspaceId === undefined
        ? undefined
        : catalog.workspaces.find((row) => row.id === session.workspaceId)
    return {
      nodeId: this.nodeId,
      ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
      sessionId,
      title: session?.title ?? shortId(sessionId),
      session,
      history,
      cursor: history.at(-1)?.seq ?? options.afterSeq ?? 0,
      truncated,
      reset,
      capabilities: {
        prompt: this.options.controller !== undefined,
        stop: this.options.controller !== undefined,
        history: true,
        fork: false,
        archive: false,
        attachments: false,
      },
      pendingInteractions: this.interactions.list(sessionId),
      subagents: catalog.subagents.filter((row) => row.parentSessionId === sessionId),
      ...(workspace === undefined ? {} : { workspace }),
    }
  }

  /** Read events after a cursor; an unrecoverable cursor asks the view to reset. */
  async stream(
    sessionId: string,
    cursor?: number,
    options: { readonly limit?: number } = {},
  ): Promise<RemoteSessionStream> {
    this.assertSessionId(sessionId)
    if (cursor !== undefined && (!Number.isFinite(cursor) || cursor < 0)) {
      throw new ReadModelError('invalid-request', 'history cursor is invalid')
    }
    const view = await this.readEvents(sessionId)
    const limit = clampLimit(options.limit, this.pageEvents)
    if (cursor === undefined)
      return {
        nodeId: this.nodeId,
        sessionId,
        events: view.events.slice(-limit),
        cursor: view.events.at(-1)?.seq ?? 0,
        truncated: view.events.length > limit,
        reset: false,
      }
    if (cursor > view.lastSeq || (view.events.length > 0 && cursor < (view.firstSeq ?? 0) - 1)) {
      const events = view.events.slice(-limit)
      return {
        nodeId: this.nodeId,
        sessionId,
        events,
        cursor: events.at(-1)?.seq ?? 0,
        truncated: view.events.length > limit,
        reset: true,
      }
    }
    const remaining = view.events.filter((event) => event.seq > cursor)
    const events = remaining.slice(0, limit)
    return {
      nodeId: this.nodeId,
      sessionId,
      events,
      cursor: events.at(-1)?.seq ?? cursor,
      truncated: remaining.length > events.length,
      reset: false,
    }
  }

  /** Deliver a prompt to the real DSH session with request-id idempotence. */
  async prompt(sessionId: string, text: string, requestId: string): Promise<RemoteCommandOutcome> {
    this.assertSessionId(sessionId)
    if (!isNonEmptyString(text)) {
      throw new ReadModelError('invalid-request', 'prompt text is required')
    }
    if (!isNonEmptyString(requestId)) {
      throw new ReadModelError('invalid-request', 'request id is required')
    }
    const previous = this.commandResults.get(requestId)
    if (previous !== undefined) return previous
    if (this.options.controller === undefined) {
      return this.record({
        requestId,
        sessionId,
        outcome: 'refused',
        code: 'session-service-unavailable',
        message: 'the session controller is not available',
      })
    }
    try {
      await this.options.controller.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text }] as readonly AdapterPromptContentPart[],
        },
        AbortSignal.timeout(170_000),
      )
    } catch (error) {
      const uncertain =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      const result: RemoteCommandOutcome = {
        requestId,
        sessionId,
        outcome: uncertain ? 'unknown' : 'refused',
        code: uncertain ? 'delivery-unknown' : 'prompt-refused',
        message: error instanceof Error ? error.message : 'prompt delivery failed',
      }
      return uncertain ? result : this.record(result)
    }
    const live = this.options.sessions?.get(sessionId)
    if (live === undefined) {
      return {
        requestId,
        sessionId,
        outcome: 'unknown',
        code: 'session-not-live',
        message: 'the session is not live after prompt admission',
      }
    }
    if (this.options.sessions?.flush !== undefined) {
      let flushed = false
      try {
        flushed = await this.options.sessions.flush(live)
      } catch {
        flushed = false
      }
      if (!flushed) {
        return {
          requestId,
          sessionId,
          outcome: 'unknown',
          code: 'flush-unconfirmed',
          message: 'the session flush did not commit',
        }
      }
    }
    return this.record({ requestId, sessionId, outcome: 'accepted' })
  }

  /** Stop the current run of a real DSH session. */
  async stop(sessionId: string, requestId: string): Promise<RemoteCommandOutcome> {
    this.assertSessionId(sessionId)
    if (!isNonEmptyString(requestId)) {
      throw new ReadModelError('invalid-request', 'request id is required')
    }
    const previous = this.commandResults.get(requestId)
    if (previous !== undefined) return previous
    if (this.options.controller === undefined) {
      return this.record({
        requestId,
        sessionId,
        outcome: 'refused',
        code: 'session-service-unavailable',
        message: 'the session controller is not available',
      })
    }
    try {
      const result = this.options.controller.cancel({ sessionId })
      if (result.accepted === true) {
        return this.record({ requestId, sessionId, outcome: 'accepted' })
      }
      return this.record({
        requestId,
        sessionId,
        outcome: 'refused',
        code: 'stop-refused',
        message: 'the stop request was not accepted',
      })
    } catch (error) {
      const uncertain = error instanceof Error && error.name === 'TimeoutError'
      return this.record({
        requestId,
        sessionId,
        outcome: uncertain ? 'unknown' : 'refused',
        code: uncertain ? 'delivery-unknown' : 'stop-refused',
        message: error instanceof Error ? error.message : 'stop request failed',
      })
    }
  }

  /** Answer a bridged interaction once; later answers are refused by the bridge. */
  decide(
    interactionId: string,
    value: unknown,
    source: 'local-owner-ui' | 'remote-owner',
  ): BridgeInteraction {
    return this.interactions.decide(interactionId, value, source)
  }

  private assertSessionId(sessionId: string): void {
    if (!isNonEmptyString(sessionId)) {
      throw new ReadModelError('invalid-request', 'session id is required')
    }
  }

  private record(result: RemoteCommandOutcome): RemoteCommandOutcome {
    this.commandResults.set(result.requestId, result)
    if (this.commandResults.size > 512) {
      const first = this.commandResults.keys().next().value
      if (first !== undefined) this.commandResults.delete(first)
    }
    return result
  }

  private async readEvents(sessionId: string): Promise<{
    readonly events: readonly RemoteHistoryEvent[]
    readonly lastSeq: number
    readonly firstSeq?: number
  }> {
    let raw: readonly (
      | AdapterSessionEvent
      | {
          readonly type?: unknown
          readonly seq?: unknown
          readonly time?: unknown
          readonly data?: unknown
        }
    )[]
    const live: AdapterSession | undefined = this.options.sessions?.get(sessionId)
    if (live !== undefined) {
      raw = live.snapshotEvents()
    } else if (this.options.sessionQuery !== undefined) {
      try {
        raw = (await this.options.sessionQuery.readSession(sessionId)).events
      } catch (error) {
        throw new ReadModelError(
          'session-not-found',
          error instanceof Error ? error.message : 'the session could not be read',
        )
      }
    } else {
      throw new ReadModelError('session-unavailable', 'the session service is not available')
    }
    const events = raw
      .map(mapEvent)
      .filter((event): event is RemoteHistoryEvent => event !== undefined)
      .sort((left, right) => left.seq - right.seq)
    const lastSeq = events.at(-1)?.seq ?? 0
    const firstSeq = events[0]?.seq
    return { events, lastSeq, ...(firstSeq === undefined ? {} : { firstSeq }) }
  }
}

/** Generate a request id when the caller does not supply one. */
export function newCommandRequestId(): string {
  return randomBytes(12).toString('hex')
}

/** Canonical proof binding shared by the signer page and the deciding worker. */
export function remoteInteractionProofBinding(
  interaction: BridgeInteraction,
  value: unknown,
  targetNode: string,
): OwnerProofBinding {
  return interactionDecisionBinding(
    {
      id: interaction.id,
      kind: interaction.kind,
      request: interaction,
      sessionId: interaction.sessionId,
      ...(interaction.callId === undefined ? {} : { toolCallId: interaction.callId }),
      requestId: interaction.requestId,
      createdAt: interaction.createdAt,
      expiresAt: interaction.expiresAt ?? interaction.createdAt + 600_000,
    },
    value,
    targetNode,
  )
}
