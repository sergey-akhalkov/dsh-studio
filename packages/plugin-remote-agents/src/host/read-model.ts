/**
 * Remote-agents Host read model.
 *
 * Reads real DSH sessions and workspaces for the Workspaces-first Client:
 * catalog, paged history with cursors, pending interactions and addressed
 * commands. Nothing here is replicated through Raft; histories stay local.
 */
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { isAbsolute, relative, resolve } from 'node:path'
import type {
  AdapterColdSessionSnapshot,
  AdapterPromptContentPart,
  AdapterSession,
  AdapterSessionController,
  AdapterSessionEvent,
  AdapterSessionQuery,
  AdapterSessions,
  AdapterSessionTitleService,
} from '@dsh-studio/mesh-core'
import { interactionDecisionBinding, type OwnerProofBinding } from '@dsh-studio/mesh-core'
import {
  type BridgeEvent,
  type BridgeInteraction,
  PendingInteractionBridge,
} from './interaction-bridge.js'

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
    readonly leadProfileId?: string
    readonly leadInstanceId?: string
    readonly taskId?: string
    readonly title?: string
    readonly status?: string
  }[]
}

export interface RemoteReadModelOptions {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  /** Workspace roots this Host permits remote views to read and control. */
  readonly allowedWorkspaceRoots?: readonly string[]
  /** Workspace ids explicitly permitted regardless of path. */
  readonly allowedWorkspaceIds?: readonly string[]
  readonly controller?: AdapterSessionController
  readonly sessions?: AdapterSessions
  readonly sessionTitle?: AdapterSessionTitleService
  readonly sessionQuery?: AdapterSessionQuery
  readonly sessionProjections?: {
    getProjections(
      session: unknown,
      keys?: unknown,
    ): {
      readonly asOfSeq: number
      readonly values: Readonly<Record<string, unknown>>
    }
  }
  readonly workspaceRegistry?: ReadModelWorkspaceRegistry
  readonly interactions?: PendingInteractionBridge
  readonly relations?: () => RemoteRelationLinks
  readonly now?: () => number
  readonly pageEvents?: number
}

export interface RemoteProjectionBaseline {
  readonly asOfSeq: number
  readonly values: Readonly<Record<string, unknown>>
}

export interface RemoteProjectionHints extends RemoteProjectionBaseline {
  readonly kind: 'cached' | 'sequenced'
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
  readonly profileId: string
  readonly instanceId: string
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
  readonly leadNodeId?: string
  readonly leadProfileId?: string
  readonly leadInstanceId?: string
  readonly environment: {
    readonly nodeId: string
    readonly profileId: string
    readonly instanceId: string
    readonly workspaceId?: string
    readonly workspaceTitle?: string
    readonly workspacePath?: string
    readonly cwd?: string
  }
  readonly attention: boolean
  readonly attentionCount: number
  readonly projections?: RemoteProjectionHints
}

export interface RemoteCatalog {
  readonly nodeId: string
  readonly hostName?: string
  readonly services?: {
    readonly controller: boolean
    readonly workspaceRegistry: boolean
  }
  readonly clusterId?: string
  readonly profileId: string
  readonly instanceId: string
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
  readonly ignorable?: true
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: unknown
}

export interface RemoteSessionOpen {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId: string
  readonly instanceId: string
  readonly sessionId: string
  readonly address: {
    readonly clusterId?: string
    readonly nodeId: string
    readonly profileId: string
    readonly instanceId: string
    readonly workspaceId?: string
    readonly sessionId: string
  }
  readonly title: string
  readonly hasOlder?: boolean
  readonly session: RemoteSessionRow | null
  readonly history: readonly RemoteHistoryEvent[]
  readonly cursor: number
  readonly projections?: RemoteProjectionBaseline
  readonly truncated: boolean
  readonly reset: boolean
  readonly capabilities: RemoteSessionCapabilities
  readonly pendingInteractions: readonly BridgeInteraction[]
  readonly interactionCursor: number
  readonly interactionIncarnation: string
  readonly interactionEvents: readonly BridgeEvent[]
  readonly subagents: readonly RemoteSessionRow[]
  readonly workspace?: RemoteWorkspaceRow
  readonly environment: RemoteSessionRow['environment']
}

export interface RemoteSessionStream {
  readonly nodeId: string
  readonly sessionId: string
  readonly events: readonly RemoteHistoryEvent[]
  readonly cursor: number
  readonly projections?: RemoteProjectionBaseline
  readonly truncated: boolean
  readonly reset: boolean
  readonly interactionEvents: readonly BridgeEvent[]
  readonly interactionCursor: number
  readonly interactionIncarnation: string
  readonly interactionReset: boolean
  readonly pendingInteractions?: readonly BridgeInteraction[]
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

export interface HostAddressExpectation {
  readonly nodeId?: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
}

export function assertHostAddress(
  target: {
    readonly nodeId: string
    readonly clusterId?: string
    readonly profileId: string
    readonly instanceId: string
  },
  expected: HostAddressExpectation,
): void {
  const mismatch = (value: string | undefined, actual: string | undefined): boolean =>
    value !== undefined && value !== actual
  if (
    mismatch(expected.nodeId, target.nodeId) ||
    mismatch(expected.clusterId, target.clusterId) ||
    mismatch(expected.profileId, target.profileId) ||
    mismatch(expected.instanceId, target.instanceId)
  ) {
    throw new ReadModelError(
      'address-mismatch',
      'session address no longer matches the selected PC, profile or instance',
    )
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

function isSafeNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

const SURFACE_EVENT_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

function isReplaceSurfaceOp(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    Object.keys(record).length === 3 &&
    record.op === 'replace' &&
    isSafeNonNegativeInteger(record.startSeq) &&
    isSafeNonNegativeInteger(record.endSeq) &&
    record.startSeq <= record.endSeq
  )
}

/** Validate the DSH 0.4.0-rc.1 wire envelope before it crosses the mesh. */
export function assertRemoteHistoryEvent(value: unknown): asserts value is RemoteHistoryEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReadModelError('invalid-event', 'session event must be an object')
  }
  const event = value as Record<string, unknown>
  for (const key of Object.keys(event)) {
    if (
      key !== 'type' &&
      key !== 'seq' &&
      key !== 'time' &&
      key !== 'data' &&
      key !== 'ignorable' &&
      key !== 'surfaceOp' &&
      key !== 'sourceEventSeqs'
    ) {
      throw new ReadModelError('invalid-event', `session event has unexpected field ${key}`)
    }
  }
  if (
    typeof event.type !== 'string' ||
    !isSafeNonNegativeInteger(event.seq) ||
    typeof event.time !== 'number' ||
    !Number.isSafeInteger(event.time) ||
    !Object.hasOwn(event, 'data') ||
    event.data === undefined ||
    (Object.hasOwn(event, 'ignorable') && event.ignorable !== true)
  ) {
    throw new ReadModelError('invalid-event', 'session event has an invalid envelope')
  }
  const isSurface = SURFACE_EVENT_TYPES.has(event.type)
  if (!isSurface) {
    if (
      event.ignorable !== true &&
      (event.surfaceOp !== undefined || event.sourceEventSeqs !== undefined)
    ) {
      throw new ReadModelError(
        'invalid-event',
        'non-surface session event carries surface metadata',
      )
    }
    return
  }
  const surfaceOp = event.surfaceOp
  if (surfaceOp !== 'append' && !isReplaceSurfaceOp(surfaceOp)) {
    throw new ReadModelError('invalid-event', 'surface session event has an invalid surfaceOp')
  }
  if (surfaceOp !== 'append') {
    const replace = surfaceOp as { readonly startSeq: number; readonly endSeq: number }
    if (replace.startSeq >= event.seq || replace.endSeq >= event.seq) {
      throw new ReadModelError('invalid-event', 'surface replacement must reference earlier events')
    }
  }
  const sources = event.sourceEventSeqs
  if (sources !== undefined) {
    if (event.type === 'assistant/message') {
      throw new ReadModelError('invalid-event', 'assistant/message cannot cite source events')
    }
    if (!Array.isArray(sources) || sources.length === 0) {
      throw new ReadModelError('invalid-event', 'sourceEventSeqs must be a non-empty array')
    }
    const seen = new Set<number>()
    for (const source of sources) {
      if (!isSafeNonNegativeInteger(source) || source >= event.seq || seen.has(source)) {
        throw new ReadModelError('invalid-event', 'sourceEventSeqs contains an invalid reference')
      }
      seen.add(source)
    }
  }
}

function mapProjectionHints(value: unknown): RemoteProjectionHints | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (
    (record.kind !== 'cached' && record.kind !== 'sequenced') ||
    typeof record.asOfSeq !== 'number' ||
    !Number.isFinite(record.asOfSeq) ||
    typeof record.values !== 'object' ||
    record.values === null ||
    Array.isArray(record.values)
  ) {
    return undefined
  }
  return {
    kind: record.kind,
    asOfSeq: record.asOfSeq,
    values: { ...(record.values as Record<string, unknown>) },
  }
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
  const mapped: Record<string, unknown> = {
    seq,
    type: typeof type === 'string' ? type : 'event',
    ...(typeof time === 'number' ? { time } : {}),
    ...('data' in event ? { data: (event as { data?: unknown }).data } : {}),
  }
  const raw = event as Record<string, unknown>
  if (raw.ignorable === true) mapped.ignorable = true
  if (raw.surfaceOp !== undefined) mapped.surfaceOp = raw.surfaceOp
  if (raw.sourceEventSeqs !== undefined) mapped.sourceEventSeqs = raw.sourceEventSeqs
  assertRemoteHistoryEvent(mapped)
  return mapped as unknown as RemoteHistoryEvent
}

function pendingCount(
  interactions: PendingInteractionBridge | undefined,
  sessionId: string,
): number {
  return interactions?.pending(sessionId).length ?? 0
}

function openTurnOf(
  events: readonly { readonly type?: string; readonly data?: unknown }[],
): number | null {
  const open = new Set<number>()
  for (const event of events) {
    if (typeof event.data !== 'object' || event.data === null) continue
    const turn = (event.data as { turn?: unknown }).turn
    if (typeof turn !== 'number') continue
    if (event.type === 'turn/start') open.add(turn)
    else if (event.type === 'turn/end') open.delete(turn)
  }
  let highest: number | null = null
  for (const turn of open) {
    if (highest === null || turn > highest) highest = turn
  }
  return highest
}

/** Local Host read model and addressed command surface. */
export class RemoteSessionReadModel {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId: string
  readonly instanceId: string
  readonly interactions: PendingInteractionBridge
  private readonly options: RemoteReadModelOptions
  private readonly commandResults = new Map<
    string,
    {
      readonly fingerprint: string
      result?: RemoteCommandOutcome
      promise?: Promise<RemoteCommandOutcome>
    }
  >()
  private readonly stopTurns = new Map<
    string,
    { readonly fingerprint: string; readonly turn: number | null }
  >()
  private readonly allowedRoots: readonly string[]
  private readonly allowedWorkspaceIds: ReadonlySet<string>
  private readonly unrestricted: boolean
  private readonly now: () => number
  private readonly pageEvents: number

  constructor(options: RemoteReadModelOptions) {
    if (!isNonEmptyString(options.nodeId)) {
      throw new ReadModelError('invalid-config', 'read model node id is required')
    }
    this.options = options
    this.nodeId = options.nodeId
    this.profileId = options.profileId ?? 'default'
    this.instanceId = options.instanceId ?? 'default'
    if (options.clusterId !== undefined) this.clusterId = options.clusterId
    this.interactions = options.interactions ?? new PendingInteractionBridge()
    this.now = options.now ?? Date.now
    this.pageEvents = clampLimit(options.pageEvents, DEFAULT_PAGE_EVENTS)
    this.allowedRoots = (options.allowedWorkspaceRoots ?? []).map((root) => resolve(root))
    this.allowedWorkspaceIds = new Set(options.allowedWorkspaceIds ?? [])
    this.unrestricted = this.allowedRoots.length === 0 && this.allowedWorkspaceIds.size === 0
  }

  /** Watch a session so the bridge claims its real DSH question/approval requests. */
  async watch(sessionId: string): Promise<() => void> {
    await this.assertSessionAllowed(sessionId)
    return this.interactions.watch(sessionId)
  }

  private pathAllowed(path: string | undefined): boolean {
    if (this.unrestricted) return true
    if (path === undefined || !isAbsolute(path)) return false
    const target = resolve(path)
    return this.allowedRoots.some((root) => {
      const rel = relative(root, target)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
  }

  private workspaceAllowed(
    workspace: ReadModelWorkspaceLike & { readonly path?: string },
  ): boolean {
    if (this.unrestricted) return true
    return this.allowedWorkspaceIds.has(workspace.id) || this.pathAllowed(workspace.path)
  }

  private registryWorkspaces(): readonly (ReadModelWorkspaceLike & { readonly path?: string })[] {
    const listed = this.options.workspaceRegistry?.list?.() ?? []
    return listed.map((workspace) => {
      let path = workspace.path
      if (path === undefined && workspace.defaultEnvironmentId !== undefined) {
        try {
          path = this.options.workspaceRegistry?.environments?.mainDirectory(
            workspace.defaultEnvironmentId,
          )
        } catch {
          path = undefined
        }
      }
      return {
        id: workspace.id,
        title: workspace.title,
        ...(workspace.defaultEnvironmentId === undefined
          ? {}
          : { defaultEnvironmentId: workspace.defaultEnvironmentId }),
        ...(workspace.sessionIds === undefined ? {} : { sessionIds: [...workspace.sessionIds] }),
        ...(path === undefined ? {} : { path }),
      }
    })
  }

  private workspaceForSession(
    sessionId: string,
  ): (ReadModelWorkspaceLike & { readonly path?: string }) | undefined {
    const workspaces = this.registryWorkspaces()
    const direct = workspaces.find((workspace) => workspace.sessionIds?.includes(sessionId))
    if (direct !== undefined) return direct
    try {
      return this.options.workspaceRegistry?.resolveBySession?.(sessionId)
    } catch {
      return undefined
    }
  }

  /** Refuse sessions outside the configured permitted workspaces. */
  async assertSessionAllowed(sessionId: string, depth = 0): Promise<void> {
    if (this.unrestricted) return
    if (depth > 8) {
      throw new ReadModelError('forbidden', 'session relation depth exceeds the permitted scope')
    }
    const workspace = this.workspaceForSession(sessionId)
    if (workspace !== undefined && this.workspaceAllowed(workspace)) return
    const live = this.options.sessions?.get(sessionId)
    if (live !== undefined) {
      if (this.pathAllowed(live.header.cwd)) return
      if (live.header.parentSession !== undefined) {
        await this.assertSessionAllowed(live.header.parentSession, depth + 1)
        return
      }
    } else if (this.options.sessionQuery !== undefined) {
      let snapshot: AdapterColdSessionSnapshot
      try {
        snapshot = await this.options.sessionQuery.readSession(sessionId)
      } catch (error) {
        throw new ReadModelError(
          'session-not-found',
          error instanceof Error ? error.message : 'the session could not be read',
        )
      }
      if (this.pathAllowed(snapshot.session.cwd)) return
      if (snapshot.session.parentSession !== undefined) {
        await this.assertSessionAllowed(snapshot.session.parentSession, depth + 1)
        return
      }
    }
    throw new ReadModelError('forbidden', 'session is outside the permitted workspaces')
  }

  /** Pending and recently closed interactions, optionally for one session. */
  pendingInteractions(sessionId?: string): readonly BridgeInteraction[] {
    return this.interactions.list(sessionId)
  }

  /** Build the real DSH workspace/session catalog for this PC. */
  async catalog(): Promise<RemoteCatalog> {
    const registry = this.options.workspaceRegistry
    const listed = this.registryWorkspaces()
    const allWorkspaces: RemoteWorkspaceRow[] = listed.map((workspace) => ({
      id: workspace.id,
      title: workspace.title,
      ...(workspace.path === undefined ? {} : { path: workspace.path }),
      sessionIds: [...(workspace.sessionIds ?? [])],
    }))
    const workspaces = allWorkspaces.filter((workspace) => this.workspaceAllowed(workspace))
    const workspaceById = new Map(allWorkspaces.map((workspace) => [workspace.id, workspace]))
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
      readonly projections?: unknown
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

    const allRows: RemoteSessionRow[] = []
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
      } else if (item.projections !== undefined) {
        const projected = (
          item.projections as { readonly values?: { readonly title?: unknown } } | undefined
        )?.values?.title
        if (typeof projected === 'string' && projected.length > 0) title = projected
      } else if (this.options.sessionQuery?.readTitle !== undefined) {
        try {
          title = (await this.options.sessionQuery.readTitle(item.sessionId))?.title
        } catch {
          title = undefined
        }
      }
      let workspaceId: string | undefined
      for (const workspace of allWorkspaces) {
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
        const match = allWorkspaces.find(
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
      const isLead =
        lead !== undefined && lead.sessionId === item.sessionId && lead.nodeId === this.nodeId
      const projectionHints = mapProjectionHints(item.projections)
      const row: RemoteSessionRow = {
        nodeId: this.nodeId,
        ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
        profileId: this.profileId,
        instanceId: this.instanceId,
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
                ...(helper.leadNodeId === undefined ? {} : { leadNodeId: helper.leadNodeId }),
                ...(helper.leadProfileId === undefined
                  ? {}
                  : { leadProfileId: helper.leadProfileId }),
                ...(helper.leadInstanceId === undefined
                  ? {}
                  : { leadInstanceId: helper.leadInstanceId }),
              }),
        environment: {
          nodeId: this.nodeId,
          profileId: this.profileId,
          instanceId: this.instanceId,
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(workspaceId === undefined || workspaceById.get(workspaceId)?.title === undefined
            ? {}
            : { workspaceTitle: workspaceById.get(workspaceId)?.title }),
          ...(workspaceId === undefined || workspaceById.get(workspaceId)?.path === undefined
            ? {}
            : { workspacePath: workspaceById.get(workspaceId)?.path }),
          ...(cwd === undefined ? {} : { cwd }),
        },
        attention: interactionCount > 0,
        attentionCount: interactionCount,
        ...(projectionHints === undefined ? {} : { projections: projectionHints }),
      }
      allRows.push(row)
    }
    const allowedWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id))
    const allowedSessionIds = new Set<string>()
    const sessions: RemoteSessionRow[] = []
    const subagents: RemoteSessionRow[] = []
    if (this.unrestricted) {
      for (const row of allRows) {
        allowedSessionIds.add(row.sessionId)
        if (row.origin === 'subagent' || row.parentSessionId !== undefined) subagents.push(row)
        else sessions.push(row)
      }
    } else {
      let changed = true
      while (changed) {
        changed = false
        for (const row of allRows) {
          if (allowedSessionIds.has(row.sessionId)) continue
          const allowed =
            (row.workspaceId !== undefined && allowedWorkspaceIds.has(row.workspaceId)) ||
            this.pathAllowed(row.cwd) ||
            (row.parentSessionId !== undefined && allowedSessionIds.has(row.parentSessionId))
          if (allowed) {
            allowedSessionIds.add(row.sessionId)
            changed = true
          }
        }
      }
      for (const row of allRows) {
        if (!allowedSessionIds.has(row.sessionId)) continue
        if (row.origin === 'subagent' || row.parentSessionId !== undefined) subagents.push(row)
        else sessions.push(row)
      }
    }
    return {
      nodeId: this.nodeId,
      hostName: process.env.COMPUTERNAME?.trim() || hostname(),
      services: {
        controller: this.options.controller !== undefined,
        workspaceRegistry: this.options.workspaceRegistry !== undefined,
      },
      ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
      profileId: this.profileId,
      instanceId: this.instanceId,
      workspaces,
      sessions,
      subagents,
      generatedAt: this.now(),
    }
  }

  /** Open one remote session with its latest history and pending interactions. */
  async openSession(
    sessionId: string,
    options: {
      readonly afterSeq?: number
      readonly beforeSeq?: number
      readonly limit?: number
    } = {},
  ): Promise<RemoteSessionOpen> {
    this.assertSessionId(sessionId)
    await this.assertSessionAllowed(sessionId)
    const view = await this.readEvents(sessionId)
    const limit = clampLimit(options.limit, this.pageEvents)
    let history: readonly RemoteHistoryEvent[]
    let truncated: boolean
    let reset = false
    let hasOlder = false
    if (options.beforeSeq !== undefined) {
      if (!Number.isFinite(options.beforeSeq) || options.beforeSeq < 0) {
        throw new ReadModelError('invalid-request', 'history cursor is invalid')
      }
      const beforeSeq = options.beforeSeq
      const earlier = view.events.filter((event) => event.seq < beforeSeq)
      hasOlder = earlier.length > limit
      truncated = hasOlder
      history = hasOlder ? earlier.slice(-limit) : earlier
    } else if (options.afterSeq !== undefined) {
      if (!Number.isFinite(options.afterSeq) || options.afterSeq < 0) {
        throw new ReadModelError('invalid-request', 'history cursor is invalid')
      }
      const afterSeq = options.afterSeq
      history = view.events.filter((event) => event.seq > afterSeq)
      if (
        afterSeq > view.lastSeq ||
        (view.events.length > 0 && afterSeq < (view.firstSeq ?? 0) - 1)
      ) {
        reset = true
        history = view.events.slice(-limit)
        truncated = view.events.length > limit
        hasOlder = truncated
      } else {
        truncated = history.length > limit
        history = history.slice(0, limit)
      }
    } else {
      truncated = view.events.length > limit
      hasOlder = truncated
      history = truncated ? view.events.slice(-limit) : view.events
    }
    const catalog = await this.catalog()
    const session =
      catalog.sessions.find((row) => row.sessionId === sessionId) ??
      catalog.subagents.find((row) => row.sessionId === sessionId) ??
      null
    const projections =
      (await this.readProjections(sessionId, this.options.sessions?.get(sessionId))) ??
      (session?.projections === undefined
        ? undefined
        : { asOfSeq: session.projections.asOfSeq, values: { ...session.projections.values } })
    const workspace =
      session?.workspaceId === undefined
        ? undefined
        : catalog.workspaces.find((row) => row.id === session.workspaceId)
    const interactionSnapshot = this.interactions.snapshot(sessionId)
    return {
      nodeId: this.nodeId,
      ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
      profileId: this.profileId,
      instanceId: this.instanceId,
      sessionId,
      address: {
        ...(this.clusterId === undefined ? {} : { clusterId: this.clusterId }),
        nodeId: this.nodeId,
        profileId: this.profileId,
        instanceId: this.instanceId,
        ...(session?.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
        sessionId,
      },
      title: session?.title ?? shortId(sessionId),
      ...(hasOlder ? { hasOlder: true } : {}),
      session,
      history,
      cursor: history.at(-1)?.seq ?? options.afterSeq ?? 0,
      ...(projections === undefined ? {} : { projections }),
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
      pendingInteractions: interactionSnapshot.interactions,
      interactionCursor: interactionSnapshot.cursor,
      interactionIncarnation: interactionSnapshot.incarnation,
      interactionEvents: [],
      subagents: catalog.subagents.filter((row) => row.parentSessionId === sessionId),
      ...(workspace === undefined ? {} : { workspace }),
      environment: session?.environment ?? {
        nodeId: this.nodeId,
        profileId: this.profileId,
        instanceId: this.instanceId,
        ...(workspace?.id === undefined ? {} : { workspaceId: workspace.id }),
        ...(workspace?.title === undefined ? {} : { workspaceTitle: workspace.title }),
        ...(workspace?.path === undefined ? {} : { workspacePath: workspace.path }),
      },
    }
  }

  /** Read events after a cursor; an unrecoverable cursor asks the view to reset. */
  async stream(
    sessionId: string,
    cursor?: number,
    options: {
      readonly limit?: number
      readonly interactionCursor?: number
      readonly interactionIncarnation?: string
    } = {},
  ): Promise<RemoteSessionStream> {
    this.assertSessionId(sessionId)
    await this.assertSessionAllowed(sessionId)
    if (cursor !== undefined && (!Number.isFinite(cursor) || cursor < 0)) {
      throw new ReadModelError('invalid-request', 'history cursor is invalid')
    }
    const view = await this.readEvents(sessionId)
    const projections = await this.readProjections(sessionId, this.options.sessions?.get(sessionId))
    const limit = clampLimit(options.limit, this.pageEvents)
    const interactionPage = this.interactions.eventsSince(
      options.interactionCursor,
      sessionId,
      options.interactionIncarnation,
    )
    const interactionFields = {
      interactionEvents: interactionPage.events,
      interactionCursor: interactionPage.cursor,
      interactionIncarnation: interactionPage.incarnation,
      interactionReset: interactionPage.reset,
      ...(interactionPage.interactions === undefined
        ? {}
        : { pendingInteractions: interactionPage.interactions }),
    }
    if (cursor === undefined)
      return {
        nodeId: this.nodeId,
        sessionId,
        events: view.events.slice(-limit),
        cursor: view.events.at(-1)?.seq ?? 0,
        ...(projections === undefined ? {} : { projections }),
        truncated: view.events.length > limit,
        reset: false,
        ...interactionFields,
      }
    if (cursor > view.lastSeq || (view.events.length > 0 && cursor < (view.firstSeq ?? 0) - 1)) {
      const events = view.events.slice(-limit)
      return {
        nodeId: this.nodeId,
        sessionId,
        events,
        cursor: events.at(-1)?.seq ?? 0,
        ...(projections === undefined ? {} : { projections }),
        truncated: view.events.length > limit,
        reset: true,
        ...interactionFields,
      }
    }
    const remaining = view.events.filter((event) => event.seq > cursor)
    const events = remaining.slice(0, limit)
    return {
      nodeId: this.nodeId,
      sessionId,
      events,
      cursor: events.at(-1)?.seq ?? cursor,
      ...(projections === undefined ? {} : { projections }),
      truncated: remaining.length > events.length,
      reset: false,
      ...interactionFields,
    }
  }

  /** Deliver a prompt to the real DSH session with request-id idempotence. */
  async prompt(sessionId: string, text: string, requestId: string): Promise<RemoteCommandOutcome> {
    this.assertSessionId(sessionId)
    await this.assertSessionAllowed(sessionId)
    if (!isNonEmptyString(text)) {
      throw new ReadModelError('invalid-request', 'prompt text is required')
    }
    if (!isNonEmptyString(requestId)) {
      throw new ReadModelError('invalid-request', 'request id is required')
    }
    const fingerprint = `prompt\u0000${sessionId}\u0000${requestId}\u0000${text}`
    return await this.runCommand(requestId, fingerprint, async () => {
      if (this.options.controller === undefined) {
        return {
          requestId,
          sessionId,
          outcome: 'refused' as const,
          code: 'session-service-unavailable',
          message: 'the session controller is not available',
        }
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
        return {
          requestId,
          sessionId,
          outcome: uncertain ? ('unknown' as const) : ('refused' as const),
          code: uncertain ? 'delivery-unknown' : 'prompt-refused',
          message: error instanceof Error ? error.message : 'prompt delivery failed',
        }
      }
      const live = this.options.sessions?.get(sessionId)
      if (live === undefined) {
        return {
          requestId,
          sessionId,
          outcome: 'unknown' as const,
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
            outcome: 'unknown' as const,
            code: 'flush-unconfirmed',
            message: 'the session flush did not commit',
          }
        }
      }
      return { requestId, sessionId, outcome: 'accepted' as const }
    })
  }

  /** Stop the current run of a real DSH session. */
  async stop(sessionId: string, requestId: string): Promise<RemoteCommandOutcome> {
    this.assertSessionId(sessionId)
    await this.assertSessionAllowed(sessionId)
    if (!isNonEmptyString(requestId)) {
      throw new ReadModelError('invalid-request', 'request id is required')
    }
    const fingerprint = `stop\u0000${sessionId}\u0000${requestId}`
    return await this.runCommand(requestId, fingerprint, async () => {
      const live = this.options.sessions?.get(sessionId)
      const currentTurn = live === undefined ? null : openTurnOf(live.snapshotEvents())
      const previousStop = this.stopTurns.get(requestId)
      if (
        previousStop !== undefined &&
        previousStop.fingerprint === fingerprint &&
        previousStop.turn !== currentTurn
      ) {
        return {
          requestId,
          sessionId,
          outcome: 'unknown' as const,
          code: 'stop-reconciled-unknown',
          message:
            'The original turn is no longer current; the later run was not cancelled and the original stop outcome is unconfirmed.',
        }
      }
      if (previousStop === undefined || previousStop.fingerprint !== fingerprint) {
        this.stopTurns.set(requestId, { fingerprint, turn: currentTurn })
      }
      if (this.options.controller === undefined) {
        return {
          requestId,
          sessionId,
          outcome: 'refused' as const,
          code: 'session-service-unavailable',
          message: 'the session controller is not available',
        }
      }
      try {
        const result = this.options.controller.cancel({ sessionId })
        if (result.accepted === true) {
          return { requestId, sessionId, outcome: 'accepted' as const }
        }
        return {
          requestId,
          sessionId,
          outcome: 'refused' as const,
          code: 'stop-refused',
          message: 'the stop request was not accepted',
        }
      } catch (error) {
        const uncertain = error instanceof Error && error.name === 'TimeoutError'
        return {
          requestId,
          sessionId,
          outcome: uncertain ? ('unknown' as const) : ('refused' as const),
          code: uncertain ? 'delivery-unknown' : 'stop-refused',
          message: error instanceof Error ? error.message : 'stop request failed',
        }
      }
    })
  }

  /** Answer a bridged interaction once; later answers are refused by the bridge. */
  decide(
    interactionId: string,
    value: unknown,
    source: 'local-owner-ui' | 'remote-owner',
    requestId?: string,
  ): BridgeInteraction {
    return this.interactions.decide(interactionId, value, source, requestId)
  }

  /** Enforce the current workspace policy before a remotely relayed decision. */
  async assertRemoteDecisionAllowed(interactionId: string): Promise<void> {
    const interaction = this.interactions.get(interactionId)
    if (interaction === undefined) {
      throw new ReadModelError('interaction-not-found', 'the pending interaction does not exist')
    }
    if (interaction.status !== 'pending') return
    await this.assertSessionAllowed(interaction.sessionId)
  }

  private assertSessionId(sessionId: string): void {
    if (!isNonEmptyString(sessionId)) {
      throw new ReadModelError('invalid-request', 'session id is required')
    }
  }

  private runCommand(
    requestId: string,
    fingerprint: string,
    run: () => Promise<RemoteCommandOutcome>,
  ): Promise<RemoteCommandOutcome> {
    const existing = this.commandResults.get(requestId)
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        return Promise.reject(
          new ReadModelError(
            'request-id-conflict',
            'request id was already used for another command',
          ),
        )
      }
      if (existing.result !== undefined) return Promise.resolve(existing.result)
      if (existing.promise !== undefined) return existing.promise
    }
    const entry =
      existing ??
      (() => {
        const created: {
          readonly fingerprint: string
          result?: RemoteCommandOutcome
          promise?: Promise<RemoteCommandOutcome>
        } = { fingerprint }
        this.commandResults.set(requestId, created)
        return created
      })()
    const promise = run().then(
      (result) => {
        if (entry.promise === promise) entry.promise = undefined
        if (result.outcome !== 'unknown') entry.result = result
        return result
      },
      (error: unknown) => {
        if (entry.promise === promise) entry.promise = undefined
        throw error
      },
    )
    entry.promise = promise
    if (this.commandResults.size > 512) {
      for (const [key, item] of this.commandResults) {
        if (item.promise === undefined && item.result !== undefined) {
          this.commandResults.delete(key)
          break
        }
      }
    }
    return promise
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

  private async readProjections(
    sessionId: string,
    live: AdapterSession | undefined,
  ): Promise<RemoteProjectionBaseline | undefined> {
    try {
      if (live !== undefined && this.options.sessionProjections !== undefined) {
        const snapshot = this.options.sessionProjections.getProjections(live)
        if (typeof snapshot.asOfSeq === 'number' && Number.isFinite(snapshot.asOfSeq)) {
          return { asOfSeq: snapshot.asOfSeq, values: { ...snapshot.values } }
        }
      }
    } catch {
      // Fall through to the cold observation path or omit projections.
    }
    const query = this.options.sessionQuery
    if (query?.observeSession === undefined) return undefined
    const observe = query.observeSession.bind(query)
    let observation: Awaited<ReturnType<typeof observe>> | undefined
    try {
      observation = await observe(sessionId, { projectionMode: 'all' })
      const snapshot = observation.projections
      if (snapshot === undefined) return undefined
      return { asOfSeq: snapshot.asOfSeq, values: { ...snapshot.values } }
    } catch {
      return undefined
    } finally {
      if (observation !== undefined) {
        const disposer = observation[Symbol.dispose]
        if (typeof disposer === 'function') disposer.call(observation)
        else observation.dispose?.()
      }
    }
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
