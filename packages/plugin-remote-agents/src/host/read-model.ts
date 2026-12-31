/**
 * Remote-agents Host read model.
 *
 * Reads real DSH sessions and workspaces for the Workspaces-first Client:
 * catalog, paged history with cursors, pending interactions and addressed
 * commands. Nothing here is replicated through Raft; histories stay local.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type {
  AdapterColdSessionSnapshot,
  AdapterPresetRegistry,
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
  readonly pinnedSessionIds?: readonly string[]
  resolveBySession?(sessionId: string): ReadModelWorkspaceLike | undefined
  readonly environments?: {
    mainDirectory(id: string): string
    get?(id: string): {
      readonly id: string
      readonly resources: readonly { readonly kind: 'dir'; readonly path: string }[]
    }
  }
  archiveSession?(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  unarchiveSession?(sessionId: string): Promise<void>
  pinSession?(sessionId: string): Promise<void>
  unpinSession?(sessionId: string): Promise<void>
  insertSessionBefore?(
    workspaceId: string,
    sessionId: string,
    beforeSessionId?: string,
  ): Promise<unknown>
}

export interface RemoteEnvironmentView {
  readonly id: string
  readonly resources: readonly { readonly kind: 'dir'; readonly path: string }[]
}

export interface RemotePresetDescriptor {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly broken?: string
  readonly isDefault?: boolean
}

export interface RemoteModelDescriptor {
  readonly provider: string
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly inputModalities?: readonly string[]
  readonly badge?: unknown
}

export interface RemoteCatalogCapabilities {
  readonly create: boolean
  readonly prompt: boolean
  readonly steer: boolean
  readonly stop: boolean
  readonly rename: boolean
  readonly fork: boolean
  readonly archive: boolean
  readonly unarchive: boolean
  readonly pin: boolean
  readonly unpin: boolean
  readonly reorder: boolean
  readonly search: boolean
  readonly queue: boolean
  readonly steerQueue: boolean
  readonly selectModel: boolean
  readonly command: boolean
  readonly attachment: boolean
  readonly upload: boolean
  readonly uploadImage: boolean
  readonly workspaceMutation: false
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
  readonly statePath?: string
  readonly agentPresets?: AdapterPresetRegistry
  readonly llm?: {
    listProviders(): readonly { readonly id: string; readonly name: string }[]
    listModels(provider: string): Promise<readonly RemoteModelDescriptor[]>
  }
  readonly sessionCommands?: {
    execute(sessionId: string, line: string, args?: readonly unknown[]): Promise<unknown>
  }
  readonly fileUploads?: {
    uploadStream(request: {
      readonly sessionId: string
      readonly data: AsyncIterable<Uint8Array>
      readonly name?: string
    }): Promise<unknown>
    uploadImageStream?(request: {
      readonly sessionId: string
      readonly data: AsyncIterable<Uint8Array>
      readonly mediaType: string
      readonly name?: string
    }): Promise<unknown>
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
  readonly defaultEnvironmentId?: string
  readonly environment?: RemoteEnvironmentView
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
  readonly blank?: boolean
  readonly archived: boolean
  readonly pinned?: boolean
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
  readonly environments?: readonly RemoteEnvironmentView[]
  readonly presets?: readonly RemotePresetDescriptor[]
  readonly models?: readonly RemoteModelDescriptor[]
  readonly capabilities?: RemoteCatalogCapabilities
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
  readonly result?: unknown
}

export const REMOTE_SESSION_ACTIONS = [
  'create',
  'prompt',
  'stop',
  'rename',
  'fork',
  'updateQueue',
  'resumeQueue',
  'selectModel',
  'command',
  'attachment',
  'search',
  'archive',
  'unarchive',
  'pin',
  'unpin',
  'reorder',
  'selectPreset',
  'presetComposed',
  'presetLabel',
  'upload',
  'uploadImage',
] as const

export type RemoteSessionActionKind = (typeof REMOTE_SESSION_ACTIONS)[number]

export interface RemoteSessionActionRequest {
  readonly action: RemoteSessionActionKind
  readonly requestId: string
  readonly sessionId?: string
  readonly workspaceId?: string
  readonly agentPreset?: string
  readonly cwd?: string
  readonly text?: string
  readonly content?: readonly AdapterPromptContentPart[]
  readonly mode?: 'queue' | 'steer'
  readonly title?: string
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly atSeq?: number
  readonly allowMigration?: boolean
  readonly itemId?: string
  readonly queueAction?: unknown
  readonly line?: string
  readonly args?: readonly unknown[]
  readonly attachment?: unknown
  readonly query?: string
  readonly archived?: string
  readonly expanded?: boolean
  readonly seen?: readonly string[]
  readonly continuation?: boolean
  readonly beforeSessionId?: string
  readonly stopActivity?: boolean
  readonly data?: string
  readonly name?: string
  readonly mediaType?: string
  readonly nodeId?: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
}

interface StoredCommandRecord {
  readonly fingerprint: string
  readonly status: 'attempted' | 'done' | 'unknown'
  readonly result?: RemoteCommandOutcome
  readonly stopTurn?: number | null
  readonly sessionId?: string
}

const ACTION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/
const MAX_SEARCH_ITEMS = 200

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
}

function errorCode(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code
    if (typeof code === 'string' && code.length > 0 && code.length <= 80) return code
  }
  return fallback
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

/** Validate the DSH 0.4.0-rc.2 wire envelope before it crosses the mesh. */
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
  private readonly storedCommands = new Map<string, StoredCommandRecord>()
  private readonly loadedUnknown = new Set<string>()
  private readonly stopTurns = new Map<
    string,
    { readonly fingerprint: string; readonly turn: number | null }
  >()
  private readonly allowedRoots: readonly string[]
  private readonly allowedWorkspaceIds: ReadonlySet<string>
  private readonly unrestricted: boolean
  private readonly now: () => number
  private readonly pageEvents: number
  private discoveryCache:
    | {
        readonly readAt: number
        readonly presets: readonly RemotePresetDescriptor[]
        readonly models: readonly RemoteModelDescriptor[]
      }
    | undefined
  private discoveryInFlight:
    | Promise<{
        readonly presets: readonly RemotePresetDescriptor[]
        readonly models: readonly RemoteModelDescriptor[]
      }>
    | undefined
  private readonly coldTitles = new Map<
    string,
    { readonly updatedAt: number | undefined; readonly title: string | undefined }
  >()
  private readonly coldTitleReads = new Map<string, Promise<string | undefined>>()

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
    this.loadState()
  }

  private loadState(): void {
    const path = this.options.statePath
    if (path === undefined || !existsSync(path)) return
    const invalid = (message: string): ReadModelError =>
      new ReadModelError('state-load-failed', `command state could not be loaded: ${message}`)
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : 'unreadable state file')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw invalid('state must be an object')
    }
    const state = parsed as { readonly schema?: unknown; readonly records?: unknown }
    if (
      state.schema !== 1 ||
      typeof state.records !== 'object' ||
      state.records === null ||
      Array.isArray(state.records)
    ) {
      throw invalid('unsupported schema or records')
    }
    for (const [requestId, raw] of Object.entries(state.records as Record<string, unknown>)) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw invalid('record must be an object')
      }
      const record = raw as Record<string, unknown>
      const rawResult =
        typeof record.result === 'object' && record.result !== null && !Array.isArray(record.result)
          ? (record.result as Record<string, unknown>)
          : undefined
      const result =
        rawResult !== undefined &&
        typeof rawResult.requestId === 'string' &&
        typeof rawResult.sessionId === 'string' &&
        (rawResult.outcome === 'accepted' ||
          rawResult.outcome === 'refused' ||
          rawResult.outcome === 'unknown') &&
        (rawResult.code === undefined || typeof rawResult.code === 'string') &&
        (rawResult.message === undefined || typeof rawResult.message === 'string')
          ? (rawResult as unknown as RemoteCommandOutcome)
          : undefined
      if (
        (record.status !== 'attempted' &&
          record.status !== 'done' &&
          record.status !== 'unknown') ||
        typeof record.fingerprint !== 'string' ||
        (record.result !== undefined && result === undefined) ||
        ((record.status === 'done' || record.status === 'unknown') && result === undefined) ||
        (record.stopTurn !== undefined &&
          record.stopTurn !== null &&
          typeof record.stopTurn !== 'number') ||
        (record.sessionId !== undefined && typeof record.sessionId !== 'string')
      ) {
        throw invalid('record fields are invalid')
      }
      const stored: StoredCommandRecord = {
        fingerprint: record.fingerprint,
        status: record.status,
        ...(result === undefined ? {} : { result }),
        ...(record.stopTurn === null || typeof record.stopTurn === 'number'
          ? { stopTurn: record.stopTurn }
          : {}),
        ...(typeof record.sessionId === 'string' ? { sessionId: record.sessionId } : {}),
      }
      this.storedCommands.set(requestId, stored)
      if (stored.status === 'done' && stored.result !== undefined) {
        this.commandResults.set(requestId, {
          fingerprint: stored.fingerprint,
          result: stored.result,
        })
      } else {
        this.commandResults.set(requestId, { fingerprint: stored.fingerprint })
        if (stored.result !== undefined) this.loadedUnknown.add(requestId)
      }
    }
    this.trimStoredCommands()
  }

  private persistState(): void {
    const path = this.options.statePath
    if (path === undefined) return
    try {
      mkdirSync(dirname(path), { recursive: true })
      const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      const records: Record<string, StoredCommandRecord> = {}
      for (const [requestId, record] of this.storedCommands) records[requestId] = record
      writeFileSync(temp, JSON.stringify({ schema: 1, records }), 'utf8')
      renameSync(temp, path)
    } catch (error) {
      throw new ReadModelError(
        'state-persist-failed',
        error instanceof Error ? error.message : 'command state could not be persisted',
      )
    }
  }

  private trimStoredCommands(): void {
    if (this.storedCommands.size <= 512) return
    for (const [requestId, record] of this.storedCommands) {
      if (record.status === 'done' && this.commandResults.get(requestId)?.promise === undefined) {
        this.storedCommands.delete(requestId)
        if (this.storedCommands.size <= 512) break
      }
    }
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

  private async coldTitle(
    sessionId: string,
    updatedAt: number | undefined,
  ): Promise<string | undefined> {
    const cached = this.coldTitles.get(sessionId)
    if (cached !== undefined && cached.updatedAt === updatedAt) return cached.title
    const query = this.options.sessionQuery
    if (query?.readTitle === undefined) return undefined
    const key = `${sessionId}\u0000${String(updatedAt ?? '')}`
    let pending = this.coldTitleReads.get(key)
    if (pending === undefined) {
      pending = query.readTitle(sessionId).then((snapshot) => snapshot?.title)
      this.coldTitleReads.set(key, pending)
      const clear = (): void => {
        if (this.coldTitleReads.get(key) === pending) this.coldTitleReads.delete(key)
      }
      void pending.then(clear, clear)
    }
    try {
      const title = await pending
      if (this.coldTitles.size >= 1024 && !this.coldTitles.has(sessionId)) {
        const oldest = this.coldTitles.keys().next().value
        if (oldest !== undefined) this.coldTitles.delete(oldest)
      }
      this.coldTitles.set(sessionId, { updatedAt, title })
      return title
    } catch {
      return undefined
    }
  }

  /** Pending and recently closed interactions, optionally for one session. */
  pendingInteractions(sessionId?: string): readonly BridgeInteraction[] {
    return this.interactions.list(sessionId)
  }

  /**
   * Presets and model descriptors change slowly and model discovery may hit
   * provider networks; cache them and never block session history on them.
   */
  private async discoverDescriptors(): Promise<{
    readonly presets: readonly RemotePresetDescriptor[]
    readonly models: readonly RemoteModelDescriptor[]
  }> {
    const cached = this.discoveryCache
    if (cached !== undefined && this.now() - cached.readAt < 60_000) {
      return { presets: cached.presets, models: cached.models }
    }
    if (this.discoveryInFlight !== undefined) return await this.discoveryInFlight
    const run = (async () => {
      const presets: RemotePresetDescriptor[] = []
      if (this.options.agentPresets !== undefined) {
        try {
          for (const preset of await this.options.agentPresets.list()) {
            if (!isNonEmptyString(preset.id)) continue
            presets.push({
              id: preset.id,
              ...(preset.name === undefined ? {} : { name: preset.name }),
              ...(preset.description === undefined ? {} : { description: preset.description }),
              ...(preset.broken === undefined ? {} : { broken: preset.broken }),
              ...(preset.isDefault === undefined ? {} : { isDefault: preset.isDefault }),
            })
          }
        } catch {
          // Preset discovery is optional; session operations still work without it.
        }
      }
      const models: RemoteModelDescriptor[] = []
      if (this.options.llm !== undefined) {
        try {
          const providers = this.options.llm.listProviders().slice(0, 50)
          const discovered = await Promise.all(
            providers.map(async (provider) => {
              if (!isNonEmptyString(provider.id)) return [] as RemoteModelDescriptor[]
              let timer: ReturnType<typeof setTimeout> | undefined
              try {
                const timeout = new Promise<readonly RemoteModelDescriptor[]>((resolve) => {
                  timer = setTimeout(() => resolve([]), 1500)
                  timer.unref?.()
                })
                const models = await Promise.race([
                  this.options.llm?.listModels(provider.id) ?? Promise.resolve([]),
                  timeout,
                ])
                return models.slice(0, 200).flatMap((model): RemoteModelDescriptor[] => {
                  if (!isNonEmptyString(model.id)) return []
                  return [
                    {
                      provider: provider.id,
                      id: model.id,
                      ...(model.name === undefined ? {} : { name: model.name }),
                      ...(model.description === undefined
                        ? {}
                        : { description: model.description }),
                      ...(Array.isArray(model.inputModalities)
                        ? {
                            inputModalities: model.inputModalities.filter(
                              (item): item is string => typeof item === 'string',
                            ),
                          }
                        : {}),
                      ...(model.badge === undefined ? {} : { badge: model.badge }),
                    },
                  ]
                })
              } catch {
                return [] as RemoteModelDescriptor[]
              } finally {
                if (timer !== undefined) clearTimeout(timer)
              }
            }),
          )
          for (const list of discovered) models.push(...list)
        } catch {
          // Model discovery is optional.
        }
      }
      return { presets, models }
    })()
    this.discoveryInFlight = run
    try {
      const result = await run
      this.discoveryCache = { readAt: this.now(), ...result }
      return result
    } catch {
      return this.discoveryCache ?? { presets: [], models: [] }
    } finally {
      if (this.discoveryInFlight === run) this.discoveryInFlight = undefined
    }
  }

  /** Build the real DSH workspace/session catalog for this PC. */
  async catalog(options: { readonly discovery?: boolean } = {}): Promise<RemoteCatalog> {
    const registry = this.options.workspaceRegistry
    const listed = this.registryWorkspaces()
    const allWorkspaces: RemoteWorkspaceRow[] = listed.map((workspace) => {
      let environment: RemoteEnvironmentView | undefined
      if (
        workspace.defaultEnvironmentId !== undefined &&
        registry?.environments?.get !== undefined
      ) {
        try {
          const raw = registry.environments.get(workspace.defaultEnvironmentId)
          if (raw !== undefined) {
            environment = {
              id: raw.id,
              resources: raw.resources
                .filter((resource) => resource.kind === 'dir' && typeof resource.path === 'string')
                .map((resource) => ({ kind: 'dir' as const, path: resource.path })),
            }
          }
        } catch {
          environment = undefined
        }
      }
      return {
        id: workspace.id,
        title: workspace.title,
        ...(workspace.path === undefined ? {} : { path: workspace.path }),
        ...(workspace.defaultEnvironmentId === undefined
          ? {}
          : { defaultEnvironmentId: workspace.defaultEnvironmentId }),
        ...(environment === undefined ? {} : { environment }),
        sessionIds: [...(workspace.sessionIds ?? [])],
      }
    })
    const workspaces = allWorkspaces.filter((workspace) => this.workspaceAllowed(workspace))
    const environmentsById = new Map<string, RemoteEnvironmentView>()
    for (const workspace of workspaces) {
      if (workspace.environment !== undefined) {
        environmentsById.set(workspace.environment.id, workspace.environment)
      }
    }
    const workspaceById = new Map(allWorkspaces.map((workspace) => [workspace.id, workspace]))
    const archived = new Set(registry?.archivedSessionIds ?? [])
    const pinned = new Set(registry?.pinnedSessionIds ?? [])
    const relations = this.options.relations?.() ?? {}
    const lead = relations.lead
    const helpers = new Map((relations.helpers ?? []).map((item) => [item.sessionId, item]))

    let items: readonly {
      readonly sessionId: string
      readonly origin?: 'subagent'
      readonly parentSessionId?: string
      readonly running?: boolean
      readonly blank?: boolean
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
        title = await this.coldTitle(item.sessionId, item.updatedAt)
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
        ...(pinned.has(item.sessionId) ? { pinned: true } : {}),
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
        ...(item.blank === true ? { blank: true } : {}),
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
    const discovered = options.discovery === false ? undefined : await this.discoverDescriptors()
    const presets = discovered?.presets ?? []
    const models = discovered?.models ?? []
    const controller = this.options.controller
    const capabilities: RemoteCatalogCapabilities = {
      create:
        controller?.create !== undefined && this.options.workspaceRegistry?.list !== undefined,
      prompt: controller?.prompt !== undefined,
      steer: controller?.prompt !== undefined,
      stop: controller?.cancel !== undefined,
      rename: controller?.rename !== undefined,
      fork: controller?.fork !== undefined,
      archive: registry?.archiveSession !== undefined,
      unarchive: registry?.unarchiveSession !== undefined,
      pin: registry?.pinSession !== undefined,
      unpin: registry?.unpinSession !== undefined,
      reorder: registry?.insertSessionBefore !== undefined,
      search: controller?.searchStream !== undefined,
      queue: controller?.updateQueue !== undefined,
      steerQueue: controller?.updateQueue !== undefined,
      selectModel: controller?.selectModel !== undefined && this.options.llm !== undefined,
      command: this.options.sessionCommands !== undefined,
      attachment: controller?.attachment !== undefined,
      upload: this.options.fileUploads !== undefined,
      uploadImage: this.options.fileUploads?.uploadImageStream !== undefined,
      workspaceMutation: false,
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
      ...(environmentsById.size === 0 ? {} : { environments: [...environmentsById.values()] }),
      ...(this.options.agentPresets === undefined ? {} : { presets }),
      ...(this.options.llm === undefined ? {} : { models }),
      capabilities,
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
    const catalog = await this.catalog({ discovery: false })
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
    if (!isNonEmptyString(text)) {
      throw new ReadModelError('invalid-request', 'prompt text is required')
    }
    return await this.action({ action: 'prompt', sessionId, text, requestId, mode: 'queue' })
  }

  /** Stop the current run of a real DSH session. */
  async stop(sessionId: string, requestId: string): Promise<RemoteCommandOutcome> {
    return await this.action({ action: 'stop', sessionId, requestId })
  }

  /** Execute one addressed ordinary-session action with durable request-id idempotence. */
  async action(raw: unknown): Promise<RemoteCommandOutcome> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ReadModelError('invalid-request', 'session action must be an object')
    }
    const request = raw as RemoteSessionActionRequest
    const action = request.action
    if (!(REMOTE_SESSION_ACTIONS as readonly string[]).includes(action)) {
      throw new ReadModelError('invalid-request', 'unsupported session action')
    }
    const requestId = request.requestId
    if (!isNonEmptyString(requestId)) {
      throw new ReadModelError('invalid-request', 'request id is required')
    }
    if (action === 'create') return await this.createAction(request)
    const sessionId = request.sessionId
    if (action !== 'search') {
      if (!isNonEmptyString(sessionId)) {
        throw new ReadModelError('invalid-request', 'session id is required')
      }
      this.assertSessionId(sessionId)
      await this.assertSessionAllowed(sessionId)
    }
    const fingerprint = this.fingerprintOf(request)
    const retryUnknown = action === 'prompt' || action === 'search' || action === 'stop'
    if (action === 'stop') {
      if (!isNonEmptyString(sessionId)) {
        throw new ReadModelError('invalid-request', 'session id is required')
      }
      const live = this.options.sessions?.get(sessionId)
      const stopTurn = live === undefined ? null : openTurnOf(live.snapshotEvents())
      return await this.runCommand(
        requestId,
        fingerprint,
        async () => await this.performAction(request),
        {
          retryUnknown: true,
          stopTurn,
          sessionId,
          reconcile: async (stored) => {
            if (stored.stopTurn === stopTurn) return undefined
            return {
              requestId,
              sessionId,
              outcome: 'unknown',
              code: 'stop-reconciled-unknown',
              message:
                'The original turn is no longer current; the later run was not cancelled and the original stop outcome is unconfirmed.',
            }
          },
        },
      )
    }
    return await this.runCommand(
      requestId,
      fingerprint,
      async () => await this.performAction(request),
      { retryUnknown, sessionId },
    )
  }

  private fingerprintOf(request: RemoteSessionActionRequest): string {
    const { action, requestId, nodeId, clusterId, profileId, instanceId, ...payload } =
      request as RemoteSessionActionRequest & { readonly node?: unknown }
    void nodeId
    void clusterId
    void profileId
    void instanceId
    if (action === 'stop') return `stop\u0000${payload.sessionId ?? ''}\u0000${requestId}`
    if (action === 'prompt') {
      return `prompt\u0000${payload.sessionId ?? ''}\u0000${requestId}\u0000${canonicalJson({
        mode: payload.mode ?? 'queue',
        content: payload.content ?? [{ type: 'text', text: payload.text ?? '' }],
        text: payload.content === undefined ? (payload.text ?? '') : undefined,
      })}`
    }
    if (action === 'upload' || action === 'uploadImage') {
      return `${action}\u0000${canonicalJson({
        ...payload,
        data: createHash('sha256')
          .update(String(payload.data ?? ''))
          .digest('hex'),
      })}`
    }
    return `${action}\u0000${canonicalJson(payload)}`
  }

  private async createAction(request: RemoteSessionActionRequest): Promise<RemoteCommandOutcome> {
    const requestId = request.requestId
    if (request.cwd !== undefined) {
      throw new ReadModelError(
        'invalid-request',
        'arbitrary remote cwd is forbidden; name a registered workspace',
      )
    }
    const workspaceId = request.workspaceId
    if (!isNonEmptyString(workspaceId)) {
      throw new ReadModelError('invalid-request', 'workspace id is required to create a session')
    }
    const candidate =
      request.sessionId ??
      `ra-${createHash('sha256').update(`remote-agents:session:${requestId}`).digest('hex').slice(0, 24)}`
    if (!ACTION_ID_PATTERN.test(candidate)) {
      throw new ReadModelError('invalid-request', 'candidate session id is invalid')
    }
    const fingerprint = `create\u0000${canonicalJson({ workspaceId, candidate, agentPreset: request.agentPreset })}`
    const listed = this.registryWorkspaces()
    const workspace = listed.find((item) => item.id === workspaceId)
    if (workspace === undefined) {
      return await this.runCommand(
        requestId,
        fingerprint,
        async () => ({
          requestId,
          sessionId: candidate,
          outcome: 'refused' as const,
          code: 'workspace-not-found',
          message: 'the requested workspace is not registered on this Host',
        }),
        { sessionId: candidate },
      )
    }
    if (!this.workspaceAllowed(workspace)) {
      throw new ReadModelError('forbidden', 'workspace is outside the permitted scope')
    }
    return await this.runCommand(
      requestId,
      fingerprint,
      async () => {
        const controller = this.options.controller
        if (controller?.create === undefined) {
          return {
            requestId,
            sessionId: candidate,
            outcome: 'refused' as const,
            code: 'session-service-unavailable',
            message: 'the session controller cannot create sessions',
          }
        }
        try {
          const existing = (await controller.list({})).items.some(
            (item) => item.sessionId === candidate,
          )
          if (existing) {
            const ownsCandidate =
              workspace.sessionIds?.includes(candidate) === true ||
              this.workspaceForSession(candidate)?.id === workspaceId
            if (!ownsCandidate) {
              return {
                requestId,
                sessionId: candidate,
                outcome: 'refused' as const,
                code: 'session-id-conflict',
                message: 'the candidate session id already belongs to another workspace',
              }
            }
            return {
              requestId,
              sessionId: candidate,
              outcome: 'accepted' as const,
              result: { sessionId: candidate },
            }
          }
          const created = await controller.create({
            workspaceId,
            sessionId: candidate,
            ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
          })
          return {
            requestId,
            sessionId: created.sessionId,
            outcome: 'accepted' as const,
            result: {
              sessionId: created.sessionId,
              ...(created.agentPreset === undefined
                ? request.agentPreset === undefined
                  ? {}
                  : { agentPreset: request.agentPreset }
                : { agentPreset: created.agentPreset }),
            },
          }
        } catch (error) {
          if (error instanceof ReadModelError) throw error
          const uncertain =
            error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          return {
            requestId,
            sessionId: candidate,
            outcome: uncertain ? ('unknown' as const) : ('refused' as const),
            code: uncertain ? 'delivery-unknown' : 'create-refused',
            message: error instanceof Error ? error.message : 'session creation failed',
          }
        }
      },
      { retryUnknown: true, sessionId: candidate },
    )
  }

  private async safeSessionAllowed(sessionId: string): Promise<boolean> {
    try {
      await this.assertSessionAllowed(sessionId)
      return true
    } catch {
      return false
    }
  }

  private async performAction(request: RemoteSessionActionRequest): Promise<RemoteCommandOutcome> {
    const action = request.action
    const requestId = request.requestId
    const sessionId = request.sessionId ?? ''
    const refused = (code: string, message: string): RemoteCommandOutcome => ({
      requestId,
      sessionId,
      outcome: 'refused',
      code,
      message,
    })
    const unknown = (code: string, message: string): RemoteCommandOutcome => ({
      requestId,
      sessionId,
      outcome: 'unknown',
      code,
      message,
    })
    if (action === 'prompt') {
      if (request.mode !== undefined && request.mode !== 'queue' && request.mode !== 'steer') {
        throw new ReadModelError('invalid-request', 'prompt mode must be queue or steer')
      }
      let content: readonly AdapterPromptContentPart[]
      if (request.content !== undefined) {
        if (!Array.isArray(request.content)) {
          throw new ReadModelError('invalid-request', 'prompt content must be an array')
        }
        content = request.content
      } else {
        if (!isNonEmptyString(request.text)) {
          throw new ReadModelError('invalid-request', 'prompt text is required')
        }
        content = [{ type: 'text', text: request.text }]
      }
      const controller = this.options.controller
      if (controller === undefined) {
        return refused('session-service-unavailable', 'the session controller is not available')
      }
      try {
        await controller.prompt(
          { requestId, sessionId, mode: request.mode ?? 'queue', content },
          AbortSignal.timeout(170_000),
        )
      } catch (error) {
        if (error instanceof ReadModelError) throw error
        const uncertain =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        return uncertain
          ? unknown('delivery-unknown', error.message)
          : refused(
              'prompt-refused',
              error instanceof Error ? error.message : 'prompt delivery failed',
            )
      }
      const live = this.options.sessions?.get(sessionId)
      if (live === undefined) {
        return unknown('session-not-live', 'the session is not live after prompt admission')
      }
      if (this.options.sessions?.flush !== undefined) {
        let flushed = false
        try {
          flushed = await this.options.sessions.flush(live)
        } catch {
          flushed = false
        }
        if (!flushed) return unknown('flush-unconfirmed', 'the session flush did not commit')
      }
      return { requestId, sessionId, outcome: 'accepted' }
    }
    if (action === 'stop') {
      const live = this.options.sessions?.get(sessionId)
      const currentTurn = live === undefined ? null : openTurnOf(live.snapshotEvents())
      const fingerprint = this.fingerprintOf(request)
      const previousStop = this.stopTurns.get(requestId)
      if (
        previousStop !== undefined &&
        previousStop.fingerprint === fingerprint &&
        previousStop.turn !== currentTurn
      ) {
        return unknown(
          'stop-reconciled-unknown',
          'The original turn is no longer current; the later run was not cancelled and the original stop outcome is unconfirmed.',
        )
      }
      if (previousStop === undefined || previousStop.fingerprint !== fingerprint) {
        this.stopTurns.set(requestId, { fingerprint, turn: currentTurn })
      }
      const controller = this.options.controller
      if (controller === undefined) {
        return refused('session-service-unavailable', 'the session controller is not available')
      }
      try {
        const result = controller.cancel({ sessionId })
        if (result.accepted === true) return { requestId, sessionId, outcome: 'accepted' }
        return refused('stop-refused', 'the stop request was not accepted')
      } catch (error) {
        const uncertain = error instanceof Error && error.name === 'TimeoutError'
        return uncertain
          ? unknown(
              'delivery-unknown',
              error instanceof Error ? error.message : 'stop request failed',
            )
          : refused('stop-refused', error instanceof Error ? error.message : 'stop request failed')
      }
    }
    const controller = this.options.controller
    if (action === 'rename') {
      if (controller?.rename === undefined) {
        return refused('session-service-unavailable', 'rename is not available')
      }
      if (!isNonEmptyString(request.title)) {
        throw new ReadModelError('invalid-request', 'title is required')
      }
      try {
        const result = await controller.rename({ sessionId, title: request.title })
        this.coldTitles.delete(sessionId)
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'rename-refused')
      }
    }
    if (action === 'fork') {
      if (controller?.fork === undefined) {
        return refused('session-service-unavailable', 'fork is not available')
      }
      if (
        request.atSeq !== undefined &&
        (!Number.isSafeInteger(request.atSeq) || request.atSeq < 0)
      ) {
        throw new ReadModelError('invalid-request', 'fork sequence is invalid')
      }
      try {
        const result = await controller.fork({
          sessionId,
          ...(request.atSeq === undefined ? {} : { atSeq: request.atSeq }),
          ...(request.allowMigration === undefined
            ? {}
            : { allowMigration: request.allowMigration }),
        })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'fork-refused')
      }
    }
    if (action === 'selectModel') {
      if (controller?.selectModel === undefined || this.options.llm === undefined) {
        return refused('session-service-unavailable', 'model selection is not available')
      }
      if (!isNonEmptyString(request.provider) || !isNonEmptyString(request.model)) {
        throw new ReadModelError('invalid-request', 'provider and model are required')
      }
      try {
        const result = await controller.selectModel({
          sessionId,
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: request.reasoningEffort }),
        })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'model-refused')
      }
    }
    if (action === 'selectPreset' || action === 'presetComposed' || action === 'presetLabel') {
      if (
        action === 'selectPreset' &&
        (this.options.agentPresets?.select === undefined || controller?.resolveAgent === undefined)
      ) {
        return refused('session-service-unavailable', 'agent preset selection is not available')
      }
      if (!isNonEmptyString(request.agentPreset) && action === 'selectPreset') {
        throw new ReadModelError('invalid-request', 'agent preset id is required')
      }
      try {
        const resolved = await controller?.resolveAgent?.(sessionId)
        const agent = resolved?.agent
        if (resolved === undefined || agent === undefined) {
          return refused('session-not-found', 'the session agent is not available')
        }
        if (action === 'selectPreset') {
          const result = await this.options.agentPresets?.select?.(agent, request.agentPreset ?? '')
          return { requestId, sessionId, outcome: 'accepted', result }
        }
        if (action === 'presetComposed') {
          const result = await this.options.agentPresets?.composed?.(agent)
          return { requestId, sessionId, outcome: 'accepted', result: result ?? null }
        }
        const result = await this.options.agentPresets?.label?.(agent)
        return { requestId, sessionId, outcome: 'accepted', result: result ?? null }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'preset-refused')
      }
    }
    if (action === 'updateQueue') {
      if (controller?.updateQueue === undefined) {
        return refused('session-service-unavailable', 'queue updates are not available')
      }
      if (!isNonEmptyString(request.itemId) || request.queueAction === undefined) {
        throw new ReadModelError('invalid-request', 'itemId and queue action are required')
      }
      try {
        const result = await controller.updateQueue({
          sessionId,
          itemId: request.itemId,
          action: request.queueAction,
        })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'queue-refused')
      }
    }
    if (action === 'resumeQueue') {
      if (controller?.resumeQueue === undefined) {
        return refused('session-service-unavailable', 'queue resume is not available')
      }
      try {
        const result = await controller.resumeQueue({ sessionId })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'queue-refused')
      }
    }
    if (action === 'command') {
      if (this.options.sessionCommands === undefined) {
        return refused('session-service-unavailable', 'slash commands are not available')
      }
      if (!isNonEmptyString(request.line)) {
        throw new ReadModelError('invalid-request', 'command line is required')
      }
      try {
        const result = await this.options.sessionCommands.execute(
          sessionId,
          request.line,
          request.args ?? [],
        )
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'command-refused')
      }
    }
    if (action === 'attachment') {
      if (controller?.attachment === undefined) {
        return refused('session-service-unavailable', 'attachments are not available')
      }
      if (typeof request.attachment !== 'object' || request.attachment === null) {
        throw new ReadModelError('invalid-request', 'attachment reference is required')
      }
      try {
        const result = await controller.attachment({
          sessionId,
          attachment: request.attachment,
        })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'attachment-refused')
      }
    }
    if (action === 'upload' || action === 'uploadImage') {
      if (
        this.options.fileUploads === undefined ||
        (action === 'uploadImage' && this.options.fileUploads.uploadImageStream === undefined)
      ) {
        return refused('session-service-unavailable', 'file uploads are not available')
      }
      if (typeof request.data !== 'string') {
        throw new ReadModelError('invalid-request', 'upload data is required')
      }
      if (action === 'uploadImage' && !isNonEmptyString(request.mediaType)) {
        throw new ReadModelError('invalid-request', 'image media type is required')
      }
      const bytes = Buffer.from(request.data, 'base64')
      const data = async function* (): AsyncIterable<Uint8Array> {
        if (bytes.byteLength > 0) yield new Uint8Array(bytes)
      }
      try {
        const result =
          action === 'uploadImage'
            ? await this.options.fileUploads.uploadImageStream?.({
                sessionId,
                data: data(),
                mediaType: request.mediaType ?? '',
                ...(request.name === undefined ? {} : { name: request.name }),
              })
            : await this.options.fileUploads.uploadStream({
                sessionId,
                data: data(),
                ...(request.name === undefined ? {} : { name: request.name }),
              })
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'upload-refused')
      }
    }
    if (action === 'search') {
      if (controller?.searchStream === undefined) {
        return refused('session-service-unavailable', 'session search is not available')
      }
      if (!isNonEmptyString(request.query)) {
        throw new ReadModelError('invalid-request', 'search query is required')
      }
      const items: unknown[] = []
      let done: unknown
      try {
        const stream = controller.searchStream(
          {
            query: request.query,
            ...(request.archived === undefined ? {} : { archived: request.archived }),
            ...(request.expanded === undefined ? {} : { expanded: request.expanded }),
            ...(request.seen === undefined ? {} : { seen: request.seen }),
            ...(request.continuation === undefined ? {} : { continuation: request.continuation }),
          },
          AbortSignal.timeout(30_000),
        )
        for await (const frame of stream) {
          if (
            typeof frame === 'object' &&
            frame !== null &&
            (frame as { type?: unknown }).type === 'matches'
          ) {
            const matches = (frame as { items?: unknown }).items
            if (Array.isArray(matches)) {
              for (const item of matches) {
                if (items.length >= MAX_SEARCH_ITEMS) break
                const itemSessionId =
                  typeof item === 'object' && item !== null
                    ? (item as { sessionId?: unknown }).sessionId
                    : undefined
                if (typeof itemSessionId !== 'string') continue
                if (!(await this.safeSessionAllowed(itemSessionId))) continue
                items.push(item)
              }
            }
          } else {
            done = frame
          }
        }
        return {
          requestId,
          sessionId,
          outcome: 'accepted',
          result: { items, ...(done === undefined ? {} : { done }) },
        }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'search-refused')
      }
    }
    if (action === 'archive' || action === 'unarchive' || action === 'pin' || action === 'unpin') {
      const registry = this.options.workspaceRegistry
      const method =
        action === 'archive'
          ? registry?.archiveSession
          : action === 'unarchive'
            ? registry?.unarchiveSession
            : action === 'pin'
              ? registry?.pinSession
              : registry?.unpinSession
      if (method === undefined) {
        return refused('session-service-unavailable', `${action} is not available`)
      }
      try {
        if (action === 'archive') {
          await method.call(registry, sessionId, {
            ...(request.stopActivity === undefined ? {} : { stopActivity: request.stopActivity }),
          })
        } else {
          await method.call(registry, sessionId)
        }
        return { requestId, sessionId, outcome: 'accepted', result: { ok: true } }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, `${action}-refused`)
      }
    }
    if (action === 'reorder') {
      const registry = this.options.workspaceRegistry
      if (registry?.insertSessionBefore === undefined) {
        return refused('session-service-unavailable', 'reorder is not available')
      }
      const workspaceId = request.workspaceId
      if (!isNonEmptyString(workspaceId)) {
        throw new ReadModelError('invalid-request', 'workspace id is required for reorder')
      }
      const listed = this.registryWorkspaces()
      const workspace = listed.find((item) => item.id === workspaceId)
      if (workspace === undefined) {
        return refused('workspace-not-found', 'the requested workspace is not registered')
      }
      if (!this.workspaceAllowed(workspace)) {
        throw new ReadModelError('forbidden', 'workspace is outside the permitted scope')
      }
      if (
        workspace.sessionIds !== undefined &&
        !workspace.sessionIds.includes(sessionId) &&
        !this.unrestricted
      ) {
        return refused('session-not-in-workspace', 'session does not belong to this workspace')
      }
      try {
        const result = await registry.insertSessionBefore.call(
          registry,
          workspaceId,
          sessionId,
          request.beforeSessionId,
        )
        return { requestId, sessionId, outcome: 'accepted', result }
      } catch (error) {
        return this.actionFailure(error, requestId, sessionId, 'reorder-refused')
      }
    }
    return refused('invalid-request', 'unsupported session action')
  }

  private actionFailure(
    error: unknown,
    requestId: string,
    sessionId: string,
    fallbackCode: string,
  ): RemoteCommandOutcome {
    const uncertain =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return {
      requestId,
      sessionId,
      outcome: uncertain ? 'unknown' : 'refused',
      code: uncertain ? 'delivery-unknown' : errorCode(error, fallbackCode),
      message: error instanceof Error ? error.message : `${fallbackCode}`,
    }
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
    options: {
      readonly retryUnknown?: boolean
      readonly stopTurn?: number | null
      readonly sessionId?: string
      readonly reconcile?: (
        stored: StoredCommandRecord,
      ) => Promise<RemoteCommandOutcome | undefined>
    } = {},
  ): Promise<RemoteCommandOutcome> {
    const existing = this.commandResults.get(requestId)
    const stored = this.storedCommands.get(requestId)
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
    } else {
      if (stored !== undefined) {
        if (stored.fingerprint !== fingerprint) {
          return Promise.reject(
            new ReadModelError(
              'request-id-conflict',
              'request id was already used for another command',
            ),
          )
        }
        if (stored.status === 'done' && stored.result !== undefined) {
          this.commandResults.set(requestId, {
            fingerprint,
            result: stored.result,
          })
          return Promise.resolve(stored.result)
        }
      }
    }
    if (
      stored !== undefined &&
      stored.status === 'unknown' &&
      stored.result !== undefined &&
      options.retryUnknown !== true
    ) {
      this.commandResults.set(requestId, { fingerprint })
      return Promise.resolve(stored.result)
    }
    if (stored !== undefined && stored.status === 'unknown' && stored.result !== undefined) {
      this.loadedUnknown.delete(requestId)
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
    if (!this.storedCommands.has(requestId)) {
      this.storedCommands.set(requestId, {
        fingerprint,
        status: 'attempted',
        ...(options.stopTurn === undefined ? {} : { stopTurn: options.stopTurn }),
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      })
      try {
        this.persistState()
      } catch (error) {
        this.storedCommands.delete(requestId)
        this.commandResults.delete(requestId)
        return Promise.reject(error)
      }
    }
    const storedRecord = this.storedCommands.get(requestId)
    const recordedStopTurn =
      storedRecord !== undefined && Object.hasOwn(storedRecord, 'stopTurn')
        ? storedRecord.stopTurn
        : options.stopTurn
    const recordedSessionId = this.storedCommands.get(requestId)?.sessionId ?? options.sessionId
    const execute = async (): Promise<RemoteCommandOutcome> => {
      if (
        stored !== undefined &&
        (stored.status === 'unknown' || stored.status === 'attempted') &&
        options.reconcile !== undefined
      ) {
        const reconciled = await options.reconcile(stored)
        if (reconciled !== undefined) return reconciled
      }
      if (stored !== undefined && stored.status === 'attempted' && options.retryUnknown !== true) {
        return {
          requestId,
          sessionId: recordedSessionId ?? '',
          outcome: 'unknown',
          code: 'delivery-unknown',
          message:
            'the previous attempt was interrupted before its outcome was recorded; verify the target state before retrying',
        }
      }
      return await run()
    }
    const promise = execute().then(
      (result) => {
        if (entry.promise === promise) entry.promise = undefined
        const base = {
          fingerprint,
          ...(recordedStopTurn === undefined ? {} : { stopTurn: recordedStopTurn }),
          ...(recordedSessionId === undefined ? {} : { sessionId: recordedSessionId }),
        }
        if (result.outcome === 'unknown') {
          this.storedCommands.set(requestId, { ...base, status: 'unknown', result })
        } else {
          entry.result = result
          this.storedCommands.set(requestId, { ...base, status: 'done', result })
        }
        this.loadedUnknown.delete(requestId)
        try {
          this.persistState()
        } catch (error) {
          entry.result = undefined
          const uncertain: RemoteCommandOutcome = {
            requestId,
            sessionId: result.sessionId,
            outcome: 'unknown',
            code: 'state-persist-failed',
            message:
              error instanceof Error ? error.message : 'command state could not be persisted',
          }
          this.storedCommands.set(requestId, {
            ...base,
            status: 'unknown',
            result: uncertain,
          })
          return uncertain
        }
        this.trimStoredCommands()
        return result
      },
      (error: unknown) => {
        if (entry.promise === promise) entry.promise = undefined
        this.loadedUnknown.delete(requestId)
        throw error
      },
    )
    entry.promise = promise
    this.trimCommandResults()
    return promise
  }

  private trimCommandResults(): void {
    if (this.commandResults.size <= 512) return
    for (const [key, item] of this.commandResults) {
      if (item.promise === undefined && item.result !== undefined) {
        this.commandResults.delete(key)
        if (this.commandResults.size <= 512) break
      }
    }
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
