/** Shared DSH node adapter: versioned, authorized, idempotent local session operations. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { MeshRpcError } from './errors.js'
import { isRecord } from './guards.js'
import type { PolicyResult } from './policy.js'

/** Protocol version advertised in status and encoded in RPC method names. */
export const NODE_ADAPTER_VERSION = 1

/** Every operation the shared node adapter can expose. */
export const NODE_ADAPTER_OPERATIONS = [
  'status',
  'title',
  'list',
  'create',
  'prompt',
  'stop',
  'events',
] as const

export type NodeAdapterOperation = (typeof NODE_ADAPTER_OPERATIONS)[number]

/** Versioned RPC method names accepted by `NodeAdapter.handle`. */
export const NODE_ADAPTER_METHODS = {
  status: 'node.v1.status',
  title: 'node.v1.title',
  list: 'node.v1.list',
  create: 'node.v1.create',
  prompt: 'node.v1.prompt',
  stop: 'node.v1.stop',
  events: 'node.v1.events',
} as const satisfies Record<NodeAdapterOperation, string>

/** One text block as the Host session log carries it. */
export interface AdapterTextBlock {
  readonly type: 'text'
  readonly text: string
}

/** One inline image part accepted by the Host prompt endpoint. */
export interface AdapterImageBlock {
  readonly type: 'image'
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  readonly data: string
  readonly name?: string
}

/** One staged file receipt part accepted by the Host prompt endpoint. */
export interface AdapterFileBlock {
  readonly type: 'file'
  readonly receiptId: string
}

/** One Host prompt content part. */
export type AdapterPromptContentPart = AdapterTextBlock | AdapterImageBlock | AdapterFileBlock

/** One session event as the Host log carries it. */
export interface AdapterSessionEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
  readonly ignorable?: true
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: unknown
}

/** One live session as the adapter reads it. */
export interface AdapterSession {
  readonly id: string
  readonly header: {
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly isSeeded?: boolean
    readonly parentSession?: string
    readonly cwd?: string
  }
  snapshotEvents(): readonly AdapterSessionEvent[]
}

/** One cold stored session log as `session-query.readSession` returns it. */
export interface AdapterColdSessionSnapshot {
  readonly session: {
    readonly id?: string
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly isSeeded?: boolean
    readonly parentSession?: string
    readonly cwd?: string
  }
  readonly events: readonly AdapterSessionEvent[]
}

/** One Session-list row from the Host controller. */
export interface AdapterSessionSummary {
  readonly sessionId: string
  readonly origin?: 'subagent'
  readonly parentSessionId?: string
  readonly running?: boolean
  readonly blank?: boolean
  readonly updatedAt?: number
  readonly projections?: unknown
}

/** Exact Host projection snapshot observed without activating a cold session. */
export interface AdapterSessionProjectionObservation {
  readonly projections?: {
    readonly asOfSeq: number
    readonly values: Readonly<Record<string, unknown>>
  }
  dispose?(): void
  [Symbol.dispose]?(): void
}

/** Creation request accepted by the Host session controller. */
export interface AdapterSessionCreateRequest {
  readonly workspaceId?: string
  readonly cwd?: string
  readonly sessionId?: string
  readonly agentPreset?: string
}

/** The subset of the Host session controller used by the adapter. */
export interface AdapterSessionController {
  list(request?: unknown): Promise<{ readonly items: readonly AdapterSessionSummary[] }>
  prompt(
    request: {
      readonly requestId: string
      readonly sessionId: string
      readonly mode: 'queue' | 'steer'
      readonly content: readonly AdapterPromptContentPart[]
    },
    signal: AbortSignal,
  ): Promise<{ readonly accepted: true }>
  cancel(request: { readonly sessionId: string }): { readonly accepted: true }
  create?(
    request: AdapterSessionCreateRequest,
  ): Promise<{ readonly sessionId: string; readonly agentPreset?: string }>
  selectModel?(request: {
    readonly sessionId: string
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }): Promise<unknown>
  rename?(request: {
    readonly sessionId: string
    readonly title: string
  }): Promise<{ readonly title: string; readonly seq: number }>
  fork?(request: {
    readonly sessionId: string
    readonly atSeq?: number
    readonly allowMigration?: boolean
  }): Promise<{ readonly sessionId: string }>
  updateQueue?(request: {
    readonly sessionId: string
    readonly itemId: string
    readonly action: unknown
  }): Promise<{ readonly accepted: true }>
  resumeQueue?(request: { readonly sessionId: string }): Promise<{ readonly accepted: true }>
  attachment?(request: {
    readonly sessionId: string
    readonly attachment: unknown
  }): Promise<{ readonly attachment: unknown; readonly data: string }>
  searchStream?(request: unknown, signal: AbortSignal): AsyncIterable<unknown>
  resolveAgent?(sessionId: string): Promise<{ readonly agent?: unknown; readonly error?: unknown }>
}

/** The subset of the Host session store used by the adapter. */
export interface AdapterSessions {
  get(sessionId: string): AdapterSession | undefined
  flush(session: AdapterSession): Promise<boolean>
}

/** The subset of the session-title service used by the adapter. */
export interface AdapterSessionTitleService {
  get(session: AdapterSession): { readonly title: string } | undefined
}

/** The subset of the session-query service that reads cold stored logs. */
export interface AdapterSessionQuery {
  readSession(sessionId: string): Promise<AdapterColdSessionSnapshot>
  readTitle?(sessionId: string): Promise<{ readonly title: string } | undefined>
  observeSession?(
    sessionId: string,
    options?: { readonly projectionMode?: 'all' | 'none' },
  ): Promise<AdapterSessionProjectionObservation>
}

/** Workspace/archive surface used by the adapter. */
export interface AdapterWorkspaceRegistry {
  readonly archivedSessionIds: readonly string[]
  list?(): readonly { readonly id: string; readonly title: string; readonly path?: string }[]
}

/** Agent-preset registry surface used by the adapter. */
export interface AdapterPresetRegistry {
  list(): Promise<
    readonly {
      readonly id: string
      readonly broken?: string
      readonly name?: string
      readonly description?: string
      readonly isDefault?: boolean
    }[]
  >
  select?(agent: unknown, agentPreset: string): Promise<string>
  composed?(agent: unknown): Promise<string | null>
  label?(agent: unknown): unknown
}

/** Logger facade accepted by the adapter. */
export interface AdapterLogger {
  info(message: string): void
  warn(message: string): void
  debug(message: string): void
  error(message: string): void
}

/** One workspace advertised by a node. */
export interface AdapterWorkspace {
  readonly id: string
  readonly title: string
  readonly path?: string
}

/** One concurrency/resource slot advertised by a node. */
export interface AdapterResourceSlot {
  readonly id: string
  readonly capacity?: number
  readonly available?: number
  readonly labels?: readonly string[]
}

/** Capacity configuration supplied by the node plugin. */
export interface AdapterCapacityConfig {
  readonly maxConcurrentRuns?: number
  readonly activeRuns?: number | (() => number)
  readonly resourceSlots?: readonly AdapterResourceSlot[]
}

/** Advertised capacity snapshot. */
export interface AdapterCapacity {
  readonly maxConcurrentRuns?: number
  readonly activeRuns: number
  readonly availableRuns?: number
  readonly resourceSlots: readonly AdapterResourceSlot[]
}

/** Configured request-size and durability policy. */
export interface AdapterRequestLimits {
  /** Maximum prompt text characters; unlimited when omitted. */
  readonly maxPromptCharacters?: number
  /** Maximum prompt text UTF-8 bytes; unlimited when omitted. */
  readonly maxPromptBytes?: number
  /** Maximum events returned by one event read; defaults to 200. */
  readonly maxEventRead?: number
  /** Adapter-side prompt call timeout; defaults to 170000 ms. */
  readonly promptTimeoutMs?: number
  /** Maximum persisted command records; defaults to 500. */
  readonly maxCommandRecords?: number
}

/** Public view of the configured request-size policy. */
export interface AdapterLimitsView {
  readonly maxPromptCharacters?: number
  readonly maxPromptBytes?: number
  readonly maxEventRead: number
}

/** Authenticated caller and its optional operation/session/workspace scope. */
export interface AdapterCaller {
  /** Authenticated peer identity bound by the transport. */
  readonly peerId: string
  /** Operations this caller may invoke; omitted means every supported operation. */
  readonly operations?: readonly NodeAdapterOperation[]
  /** Workspace ids this caller may use; omitted means every configured workspace. */
  readonly workspaceIds?: readonly string[]
  /** Session ids this caller may access; omitted means no per-caller session restriction. */
  readonly sessionIds?: readonly string[]
}

/** Input passed to a plugin-supplied authorization hook. */
export interface AdapterCallScope {
  readonly caller: AdapterCaller
  readonly operation: NodeAdapterOperation
  readonly sessionId?: string
  readonly workspaceId?: string
  readonly cwd?: string
  readonly agentPreset?: string
}

/** Pluggable caller authorization hook run before scope checks and side effects. */
export type AdapterAuthorizer = (scope: AdapterCallScope) => PolicyResult | Promise<PolicyResult>

/** Advertised node capabilities, capacity and request limits. */
export interface AdapterStatus {
  readonly protocolVersion: typeof NODE_ADAPTER_VERSION
  readonly nodeId: string
  readonly label: string
  readonly operations: readonly NodeAdapterOperation[]
  readonly workspaces: readonly AdapterWorkspace[]
  readonly presets: readonly string[]
  readonly capacity: AdapterCapacity
  readonly limits: AdapterLimitsView
}

/** Create one root session idempotently by request id. */
export interface AdapterCreateRequest {
  readonly requestId: string
  readonly workspaceId?: string
  readonly cwd?: string
  readonly agentPreset?: string
}

export interface AdapterCreateResult {
  readonly sessionId: string
}

/** Admit one prompt or follow-up idempotently by request id. */
export interface AdapterPromptRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly text?: string
  readonly content?: readonly AdapterPromptContentPart[]
}

export interface AdapterPromptResult {
  readonly accepted: true
  readonly outcome: 'delivered' | 'rejected' | 'unavailable'
  readonly notice?: string
}

/** Stop the currently observed run once per request id. */
export interface AdapterStopRequest {
  readonly requestId: string
  readonly sessionId: string
}

export interface AdapterStopResult {
  readonly stopped: boolean
  readonly notice?: string
}

/** Authorized bounded event/history read. */
export interface AdapterEventsRequest {
  readonly sessionId: string
  readonly afterSeq?: number
  readonly limit?: number
}

export interface AdapterEventsResult {
  readonly sessionId: string
  readonly events: readonly AdapterSessionEvent[]
  readonly truncated: boolean
}

export interface AdapterTitleResult {
  readonly title?: string
}

/** One root session row returned by session listing. */
export interface AdapterSessionRow {
  readonly sessionId: string
  readonly title: string
  readonly running: boolean
  readonly archived: boolean
  readonly cwd?: string
}

/** Options supplied by the node plugin. */
export interface NodeAdapterOptions {
  readonly nodeId: string
  readonly label?: string
  readonly statePath: string
  readonly controller?: AdapterSessionController | undefined
  readonly sessions?: AdapterSessions | undefined
  readonly sessionTitle?: AdapterSessionTitleService | undefined
  readonly sessionQuery?: AdapterSessionQuery | undefined
  readonly workspaceRegistry?: AdapterWorkspaceRegistry | undefined
  /** Explicit configured workspace list; overrides the registry listing when present. */
  readonly workspaces?: readonly AdapterWorkspace[] | undefined
  /** Allowed workspace roots; absolute cwd/workspace requests outside them are refused. */
  readonly allowedWorkspaceRoots?: readonly string[] | undefined
  readonly agentPresets?: AdapterPresetRegistry | undefined
  /** Static preset ids used when no preset registry is supplied. */
  readonly presets?: readonly string[] | undefined
  /** Authenticated peers allowed to call this node; omitted allows any authenticated peer. */
  readonly allowedPeers?: readonly string[] | undefined
  readonly authorize?: AdapterAuthorizer | undefined
  /** Enabled operations; omitted exposes every operation its configured services support. */
  readonly operations?: readonly NodeAdapterOperation[] | undefined
  readonly capacity?: AdapterCapacityConfig | undefined
  readonly limits?: AdapterRequestLimits | undefined
  /** Namespace for deterministic session ids derived from a create request id. */
  readonly sessionIdNamespace?: string | undefined
  readonly logger?: AdapterLogger | undefined
}

interface AdapterCommandRecord {
  readonly status: 'attempted' | 'done'
  readonly argKey: string
  readonly sessionId?: string
  readonly turn?: number | null
  readonly result?: unknown
}

interface AdapterStoreShape {
  readonly schema: 1
  events: unknown[]
  commands: Record<string, AdapterCommandRecord>
}

const DEFAULT_MAX_EVENT_READ = 200
const DEFAULT_PROMPT_TIMEOUT_MS = 170_000
const DEFAULT_MAX_COMMAND_RECORDS = 500
const DEFAULT_SESSION_ID_NAMESPACE = 'dsh-mesh:'

function emptyStore(): AdapterStoreShape {
  return { schema: 1, events: [], commands: {} }
}

function loadStore(path: string): AdapterStoreShape {
  try {
    if (!existsSync(path)) return emptyStore()
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<AdapterStoreShape>
    if (
      value.schema !== 1 ||
      typeof value.commands !== 'object' ||
      value.commands === null ||
      Array.isArray(value.commands)
    ) {
      return emptyStore()
    }
    return {
      schema: 1,
      events: Array.isArray(value.events) ? [...value.events] : [],
      commands: { ...value.commands },
    }
  } catch {
    return emptyStore()
  }
}

function saveStore(path: string, store: AdapterStoreShape): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function argKey(value: unknown): string {
  return JSON.stringify(value)
}

function errorCode(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code
  }
  return undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message?: unknown }).message)
      : 'unknown error'
}

function isPathWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function sessionTitleOf(title: string | undefined): string | undefined {
  const clean = title?.replace(/\s+/g, ' ').trim()
  return clean === undefined || clean === '' ? undefined : clean
}

function sessionFallbackTitle(sessionId: string): string {
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  return `Session ${bare.slice(0, 8) || 'unknown'}`
}

function sessionDisplayTitle(sessionId: string, title?: string): string {
  return sessionTitleOf(title) ?? sessionFallbackTitle(sessionId)
}

function isRootSession(session: AdapterSession): boolean {
  return (
    session.header.origin !== 'subagent' &&
    session.header.isSeeded !== true &&
    session.header.parentSession === undefined
  )
}

function openTurnOf(events: readonly AdapterSessionEvent[]): number | undefined {
  const open = new Set<number>()
  for (const event of events) {
    if (!isRecord(event.data) || typeof event.data.turn !== 'number') continue
    if (event.type === 'turn/start') open.add(event.data.turn)
    else if (event.type === 'turn/end') open.delete(event.data.turn)
  }
  let highest: number | undefined
  for (const turn of open) {
    if (highest === undefined || turn > highest) highest = turn
  }
  return highest
}

function promptResult(
  outcome: AdapterPromptResult['outcome'],
  notice?: string,
): AdapterPromptResult {
  return { accepted: true, outcome, ...(notice === undefined ? {} : { notice }) }
}

function promptTextSize(parts: readonly AdapterPromptContentPart[]): {
  readonly characters: number
  readonly bytes: number
} {
  let characters = 0
  let bytes = 0
  for (const part of parts) {
    if (part.type !== 'text') continue
    characters += [...part.text].length
    bytes += Buffer.byteLength(part.text, 'utf8')
  }
  return { characters, bytes }
}

function scopeOf(value: unknown): {
  readonly sessionId?: string
  readonly workspaceId?: string
  readonly cwd?: string
  readonly agentPreset?: string
} {
  if (!isRecord(value)) return {}
  const scope: {
    sessionId?: string
    workspaceId?: string
    cwd?: string
    agentPreset?: string
  } = {}
  if (typeof value.sessionId === 'string' && value.sessionId !== '') {
    scope.sessionId = value.sessionId
  }
  if (typeof value.workspaceId === 'string' && value.workspaceId !== '') {
    scope.workspaceId = value.workspaceId
  }
  if (typeof value.cwd === 'string' && value.cwd !== '') scope.cwd = value.cwd
  if (typeof value.agentPreset === 'string' && value.agentPreset !== '') {
    scope.agentPreset = value.agentPreset
  }
  return scope
}

function parseContentPart(value: unknown): AdapterPromptContentPart {
  if (!isRecord(value)) throw new MeshRpcError('invalid-request', 'prompt content part is invalid')
  if (value.type === 'text') {
    if (typeof value.text !== 'string') {
      throw new MeshRpcError('invalid-request', 'text content part needs text')
    }
    return { type: 'text', text: value.text }
  }
  if (value.type === 'image') {
    const mediaType = value.mediaType
    if (
      mediaType !== 'image/png' &&
      mediaType !== 'image/jpeg' &&
      mediaType !== 'image/webp' &&
      mediaType !== 'image/gif'
    ) {
      throw new MeshRpcError('invalid-request', 'image content part has an unsupported media type')
    }
    if (typeof value.data !== 'string') {
      throw new MeshRpcError('invalid-request', 'image content part needs data')
    }
    if (value.name !== undefined && typeof value.name !== 'string') {
      throw new MeshRpcError('invalid-request', 'image content part name must be a string')
    }
    return {
      type: 'image',
      mediaType,
      data: value.data,
      ...(value.name === undefined ? {} : { name: value.name }),
    }
  }
  if (value.type === 'file') {
    if (typeof value.receiptId !== 'string' || value.receiptId === '') {
      throw new MeshRpcError('invalid-request', 'file content part needs a receipt id')
    }
    return { type: 'file', receiptId: value.receiptId }
  }
  throw new MeshRpcError('invalid-request', 'prompt content part type is invalid')
}

function parseCreateRequest(value: unknown): AdapterCreateRequest {
  if (!isRecord(value)) throw new MeshRpcError('invalid-request', 'create request is invalid')
  const requestId = value.requestId
  if (typeof requestId !== 'string' || requestId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'requestId is required')
  }
  for (const field of ['workspaceId', 'cwd', 'agentPreset'] as const) {
    const raw = value[field]
    if (raw !== undefined && (typeof raw !== 'string' || raw === '')) {
      throw new MeshRpcError('invalid-request', `${field} must be a non-empty string`)
    }
  }
  return {
    requestId,
    ...(typeof value.workspaceId === 'string' ? { workspaceId: value.workspaceId } : {}),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(typeof value.agentPreset === 'string' ? { agentPreset: value.agentPreset } : {}),
  }
}

function parsePromptRequest(value: unknown): AdapterPromptRequest {
  if (!isRecord(value)) throw new MeshRpcError('invalid-request', 'prompt request is invalid')
  const requestId = value.requestId
  const sessionId = value.sessionId
  if (typeof requestId !== 'string' || requestId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'requestId is required')
  }
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'sessionId is required')
  }
  if (value.text !== undefined && typeof value.text !== 'string') {
    throw new MeshRpcError('invalid-request', 'text must be a string')
  }
  let content: AdapterPromptContentPart[] | undefined
  if (value.content !== undefined) {
    if (!Array.isArray(value.content)) {
      throw new MeshRpcError('invalid-request', 'content must be an array')
    }
    content = value.content.map(parseContentPart)
  }
  return {
    requestId,
    sessionId,
    ...(value.text === undefined ? {} : { text: value.text }),
    ...(content === undefined ? {} : { content }),
  }
}

function parseStopRequest(value: unknown): AdapterStopRequest {
  if (!isRecord(value)) throw new MeshRpcError('invalid-request', 'stop request is invalid')
  const requestId = value.requestId
  const sessionId = value.sessionId
  if (typeof requestId !== 'string' || requestId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'requestId is required')
  }
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'sessionId is required')
  }
  return { requestId, sessionId }
}

function parseEventsRequest(value: unknown): AdapterEventsRequest {
  if (!isRecord(value)) throw new MeshRpcError('invalid-request', 'events request is invalid')
  const sessionId = value.sessionId
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new MeshRpcError('invalid-request', 'sessionId is required')
  }
  const afterSeq = value.afterSeq
  if (
    afterSeq !== undefined &&
    (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)
  ) {
    throw new MeshRpcError('invalid-request', 'afterSeq must be a non-negative integer')
  }
  const limit = value.limit
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0)
  ) {
    throw new MeshRpcError('invalid-request', 'limit must be a positive integer')
  }
  return {
    sessionId,
    ...(afterSeq === undefined ? {} : { afterSeq }),
    ...(limit === undefined ? {} : { limit }),
  }
}

function operationOfMethod(method: string): NodeAdapterOperation | undefined {
  for (const operation of NODE_ADAPTER_OPERATIONS) {
    if (NODE_ADAPTER_METHODS[operation] === method) return operation
  }
  return undefined
}

/**
 * Shared node adapter for one local DSH host. Every operation authorizes the
 * authenticated caller before resolving resources, and create/prompt/stop
 * persist request-id records around their side effects.
 */
export class NodeAdapter {
  readonly nodeId: string
  readonly label: string
  private readonly options: NodeAdapterOptions
  private store: AdapterStoreShape
  private readonly promptsInFlight = new Map<string, Promise<AdapterPromptResult>>()

  constructor(options: NodeAdapterOptions) {
    this.options = options
    this.nodeId = options.nodeId
    this.label = options.label ?? options.nodeId
    this.store = loadStore(options.statePath)
  }

  private maxCommandRecords(): number {
    const value = this.options.limits?.maxCommandRecords
    return value !== undefined && Number.isSafeInteger(value) && value > 0
      ? value
      : DEFAULT_MAX_COMMAND_RECORDS
  }

  private maxEventRead(): number {
    const value = this.options.limits?.maxEventRead
    return value !== undefined && Number.isSafeInteger(value) && value > 0
      ? value
      : DEFAULT_MAX_EVENT_READ
  }

  private promptTimeoutMs(): number {
    const value = this.options.limits?.promptTimeoutMs
    return value !== undefined && Number.isFinite(value) && value > 0
      ? value
      : DEFAULT_PROMPT_TIMEOUT_MS
  }

  private saveCommand(): void {
    saveStore(this.options.statePath, this.store)
    const keys = Object.keys(this.store.commands)
    const max = this.maxCommandRecords()
    if (keys.length > max) {
      for (const key of keys.slice(0, keys.length - max)) delete this.store.commands[key]
    }
  }

  /** Stage one command record; roll the in-memory change back when its durable write fails. */
  private commitCommand(key: string, record: AdapterCommandRecord): void {
    const previous = this.store.commands[key]
    this.store.commands[key] = record
    try {
      this.saveCommand()
    } catch (error) {
      if (previous === undefined) delete this.store.commands[key]
      else this.store.commands[key] = previous
      throw error
    }
  }

  private allowedRoots(): readonly string[] {
    return (this.options.allowedWorkspaceRoots ?? []).map((root) => resolve(root))
  }

  private workspaceCandidates(): readonly AdapterWorkspace[] {
    if (this.options.workspaces !== undefined) return this.options.workspaces
    try {
      return (this.options.workspaceRegistry?.list?.() ?? []).map((workspace) => ({
        id: workspace.id,
        title: workspace.title,
        ...(workspace.path === undefined ? {} : { path: workspace.path }),
      }))
    } catch (error) {
      this.options.logger?.warn(`mesh node workspace listing failed: ${messageOf(error)}`)
      return []
    }
  }

  private configuredWorkspaces(): readonly AdapterWorkspace[] {
    const roots = this.allowedRoots()
    return this.workspaceCandidates().filter((workspace) => {
      if (roots.length === 0) return true
      const path = workspace.path
      if (path === undefined || !isAbsolute(path)) return true
      return roots.some((root) => isPathWithin(root, path))
    })
  }

  private async availablePresets(): Promise<readonly string[]> {
    if (this.options.agentPresets === undefined) return this.options.presets ?? []
    try {
      const presets = await this.options.agentPresets.list()
      return presets.filter((preset) => preset.broken === undefined).map((preset) => preset.id)
    } catch (error) {
      this.options.logger?.warn(`mesh node preset listing failed: ${messageOf(error)}`)
      return this.options.presets ?? []
    }
  }

  private serviceOperations(): NodeAdapterOperation[] {
    const operations: NodeAdapterOperation[] = ['status', 'title']
    if (this.options.controller !== undefined) operations.push('list', 'stop')
    if (this.options.controller?.create !== undefined) operations.push('create')
    if (this.options.controller !== undefined && this.options.sessions !== undefined) {
      operations.push('prompt')
    }
    if (this.options.sessions !== undefined || this.options.sessionQuery !== undefined) {
      operations.push('events')
    }
    return operations
  }

  /** Operations this node actually supports under its current configuration. */
  supportedOperations(): readonly NodeAdapterOperation[] {
    const available = this.serviceOperations()
    const configured = this.options.operations
    if (configured === undefined) {
      return NODE_ADAPTER_OPERATIONS.filter((operation) => available.includes(operation))
    }
    return NODE_ADAPTER_OPERATIONS.filter(
      (operation) =>
        operation === 'status' || (available.includes(operation) && configured.includes(operation)),
    )
  }

  private capacityStatus(): AdapterCapacity {
    const config = this.options.capacity
    const rawActive = config?.activeRuns
    const active = typeof rawActive === 'function' ? rawActive() : (rawActive ?? 0)
    const activeRuns = Number.isFinite(active) && active > 0 ? Math.floor(active) : 0
    const max = config?.maxConcurrentRuns
    return {
      ...(max === undefined ? {} : { maxConcurrentRuns: max }),
      activeRuns,
      ...(max === undefined ? {} : { availableRuns: Math.max(0, max - activeRuns) }),
      resourceSlots: (config?.resourceSlots ?? []).map((slot) => ({
        ...slot,
        ...(slot.labels === undefined ? {} : { labels: [...slot.labels] }),
      })),
    }
  }

  private limitsView(): AdapterLimitsView {
    const limits = this.options.limits ?? {}
    return {
      ...(limits.maxPromptCharacters === undefined
        ? {}
        : { maxPromptCharacters: limits.maxPromptCharacters }),
      ...(limits.maxPromptBytes === undefined ? {} : { maxPromptBytes: limits.maxPromptBytes }),
      maxEventRead: this.maxEventRead(),
    }
  }

  private async assertCaller(caller: AdapterCaller | null | undefined): Promise<void> {
    if (
      caller === undefined ||
      caller === null ||
      typeof caller !== 'object' ||
      typeof caller.peerId !== 'string' ||
      caller.peerId.trim() === ''
    ) {
      throw new MeshRpcError('unauthenticated', 'an authenticated caller is required')
    }
    if (
      this.options.allowedPeers !== undefined &&
      !this.options.allowedPeers.includes(caller.peerId)
    ) {
      throw new MeshRpcError('forbidden', 'caller is not authorized for this node')
    }
  }

  /** Authorize the authenticated caller for one operation and its scope before resolving anything. */
  private async authorizeCall(
    caller: AdapterCaller | null | undefined,
    operation: NodeAdapterOperation,
    scope: {
      readonly sessionId?: string
      readonly workspaceId?: string
      readonly cwd?: string
      readonly agentPreset?: string
    } = {},
  ): Promise<void> {
    await this.assertCaller(caller)
    if (caller === null || caller === undefined) return
    if (caller.operations !== undefined && !caller.operations.includes(operation)) {
      throw new MeshRpcError('forbidden', `caller is not authorized for ${operation}`)
    }
    if (!this.supportedOperations().includes(operation)) {
      throw new MeshRpcError('operation-not-supported', `operation is not supported: ${operation}`)
    }
    if (
      scope.sessionId !== undefined &&
      caller.sessionIds !== undefined &&
      !caller.sessionIds.includes(scope.sessionId)
    ) {
      throw new MeshRpcError('forbidden', 'session is outside the caller scope')
    }
    if (this.options.authorize !== undefined) {
      const result = await this.options.authorize({
        caller,
        operation,
        ...(scope.sessionId === undefined ? {} : { sessionId: scope.sessionId }),
        ...(scope.workspaceId === undefined ? {} : { workspaceId: scope.workspaceId }),
        ...(scope.cwd === undefined ? {} : { cwd: scope.cwd }),
        ...(scope.agentPreset === undefined ? {} : { agentPreset: scope.agentPreset }),
      })
      if (!result.ok) throw new MeshRpcError(result.code, result.message)
    }
  }

  private cwdAllowed(caller: AdapterCaller, cwd: string | undefined): boolean {
    if (cwd === undefined || !isAbsolute(cwd)) return true
    const roots = this.allowedRoots()
    if (roots.length > 0 && !roots.some((root) => isPathWithin(root, cwd))) return false
    if (caller.workspaceIds !== undefined) {
      const callerRoots = this.configuredWorkspaces()
        .filter((workspace) => caller.workspaceIds?.includes(workspace.id) === true)
        .map((workspace) => workspace.path)
        .filter((path): path is string => path !== undefined && isAbsolute(path))
      if (!callerRoots.some((root) => isPathWithin(root, cwd))) return false
    }
    return true
  }

  private assertCwdAllowed(caller: AdapterCaller, cwd: string | undefined): void {
    if (!this.cwdAllowed(caller, cwd)) {
      throw new MeshRpcError('forbidden', 'session is outside the allowed workspace scope')
    }
  }

  private hasWorkspaceScope(caller: AdapterCaller): boolean {
    return (
      (this.options.allowedWorkspaceRoots?.length ?? 0) > 0 || caller.workspaceIds !== undefined
    )
  }

  private assertColdCwdAllowed(caller: AdapterCaller, cwd: string | undefined): void {
    if (cwd === undefined || !isAbsolute(cwd)) {
      if (this.hasWorkspaceScope(caller)) {
        throw new MeshRpcError('forbidden', 'cold session workspace scope cannot be verified')
      }
      return
    }
    this.assertCwdAllowed(caller, cwd)
  }

  private isArchived(sessionId: string): boolean {
    return this.options.workspaceRegistry?.archivedSessionIds.includes(sessionId) === true
  }

  private sessionIdFor(requestId: string): string {
    const namespace = this.options.sessionIdNamespace ?? DEFAULT_SESSION_ID_NAMESPACE
    const hex = createHash('sha256').update(`${namespace}${requestId}`).digest('hex')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  }

  private async sessionExists(sessionId: string): Promise<boolean> {
    if (this.options.sessions?.get(sessionId) !== undefined) return true
    try {
      const listed = await this.options.controller?.list({})
      return listed?.items.some((item) => item.sessionId === sessionId) === true
    } catch {
      return false
    }
  }

  /** Advertise supported operations, configured workspaces/presets, capacity and limits. */
  async status(caller: AdapterCaller): Promise<AdapterStatus> {
    await this.authorizeCall(caller, 'status')
    return {
      protocolVersion: NODE_ADAPTER_VERSION,
      nodeId: this.nodeId,
      label: this.label,
      operations: this.supportedOperations(),
      workspaces: this.configuredWorkspaces(),
      presets: await this.availablePresets(),
      capacity: this.capacityStatus(),
      limits: this.limitsView(),
    }
  }

  /** Resolve one session title without walking every cold session in the workspace. */
  async sessionTitle(caller: AdapterCaller, sessionId: string): Promise<AdapterTitleResult> {
    await this.authorizeCall(caller, 'title', scopeOf({ sessionId }))
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new MeshRpcError('invalid-request', 'sessionId is required')
    }
    const live = this.options.sessions?.get(sessionId)
    if (live !== undefined) {
      this.assertCwdAllowed(caller, live.header.cwd)
      const liveTitle = sessionTitleOf(this.options.sessionTitle?.get(live)?.title)
      if (liveTitle !== undefined) return { title: liveTitle }
    }
    const query = this.options.sessionQuery
    if (query !== undefined) {
      if (live === undefined) {
        let snapshot: AdapterColdSessionSnapshot | undefined
        try {
          snapshot = await query.readSession(sessionId)
        } catch {
          snapshot = undefined
        }
        if (snapshot === undefined) {
          if (this.hasWorkspaceScope(caller)) {
            throw new MeshRpcError('forbidden', 'cold session workspace scope cannot be verified')
          }
        } else {
          this.assertColdCwdAllowed(caller, snapshot.session.cwd)
        }
      }
    }
    if (query?.readTitle !== undefined) {
      try {
        const title = sessionTitleOf((await query.readTitle(sessionId))?.title)
        if (title !== undefined) return { title }
      } catch {
        // An unreadable cold title falls back to the caller's short session label.
      }
    }
    return {}
  }

  /** List root sessions in the caller scope, including cold persisted sessions. */
  async listSessions(caller: AdapterCaller): Promise<readonly AdapterSessionRow[]> {
    await this.authorizeCall(caller, 'list')
    const controller = this.options.controller
    if (controller === undefined) return []
    const listed = await controller.list({})
    const archived = new Set(this.options.workspaceRegistry?.archivedSessionIds ?? [])
    const rows: AdapterSessionRow[] = []
    for (const item of listed.items) {
      if (item.origin === 'subagent' || item.parentSessionId !== undefined) continue
      if (caller.sessionIds !== undefined && !caller.sessionIds.includes(item.sessionId)) continue
      const live = this.options.sessions?.get(item.sessionId)
      let title: string | undefined
      let cwd: string | undefined
      if (live !== undefined) {
        if (!isRootSession(live)) continue
        title = this.options.sessionTitle?.get(live)?.title
        cwd = live.header.cwd
      } else if (this.options.sessionQuery !== undefined) {
        const query = this.options.sessionQuery
        let snapshot: AdapterColdSessionSnapshot
        try {
          snapshot = await query.readSession(item.sessionId)
        } catch (error) {
          this.options.logger?.warn(
            `mesh node cold session read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`,
          )
          // Without positive header evidence a cold fork must not be published as root.
          continue
        }
        const session: AdapterSession = {
          id: item.sessionId,
          header: {
            ...(snapshot.session.origin === undefined ? {} : { origin: snapshot.session.origin }),
            ...(snapshot.session.isSeeded === undefined
              ? {}
              : { isSeeded: snapshot.session.isSeeded }),
            ...(snapshot.session.parentSession === undefined
              ? {}
              : { parentSession: snapshot.session.parentSession }),
            ...(snapshot.session.cwd === undefined ? {} : { cwd: snapshot.session.cwd }),
          },
          snapshotEvents: () => snapshot.events,
        }
        if (!isRootSession(session)) continue
        if (query.readTitle !== undefined) {
          try {
            title = (await query.readTitle(item.sessionId))?.title
          } catch (error) {
            this.options.logger?.warn(
              `mesh node cold title read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`,
            )
          }
        } else {
          title = this.options.sessionTitle?.get(session)?.title
        }
        cwd = snapshot.session.cwd
      } else {
        continue
      }
      if (
        live === undefined &&
        (cwd === undefined || !isAbsolute(cwd)) &&
        this.hasWorkspaceScope(caller)
      ) {
        continue
      }
      if (!this.cwdAllowed(caller, cwd)) continue
      rows.push({
        sessionId: item.sessionId,
        title: sessionDisplayTitle(item.sessionId, title),
        running: item.running === true,
        archived: archived.has(item.sessionId),
        ...(cwd === undefined ? {} : { cwd }),
      })
    }
    return rows
  }

  private async validateCreateScope(
    caller: AdapterCaller,
    request: AdapterCreateRequest,
  ): Promise<void> {
    const roots = this.allowedRoots()
    const workspaces = this.configuredWorkspaces()
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new MeshRpcError('invalid-request', 'choose workspaceId or cwd, not both')
    }
    if (request.workspaceId !== undefined) {
      const workspace = workspaces.find((item) => item.id === request.workspaceId)
      if (workspace === undefined) {
        throw new MeshRpcError('workspace-not-allowed', 'workspace is not configured on this node')
      }
      if (caller.workspaceIds !== undefined && !caller.workspaceIds.includes(workspace.id)) {
        throw new MeshRpcError('forbidden', 'workspace is outside the caller scope')
      }
    } else if (request.cwd !== undefined) {
      const cwd = request.cwd
      if (!isAbsolute(cwd)) {
        throw new MeshRpcError(
          'workspace-not-allowed',
          'cwd must be an absolute path inside an allowed workspace root',
        )
      }
      if (roots.length === 0 || !roots.some((root) => isPathWithin(root, cwd))) {
        throw new MeshRpcError(
          'workspace-not-allowed',
          'cwd is outside the allowed workspace roots',
        )
      }
      if (caller.workspaceIds !== undefined) {
        const callerRoots = workspaces
          .filter((workspace) => caller.workspaceIds?.includes(workspace.id) === true)
          .map((workspace) => workspace.path)
          .filter((path): path is string => path !== undefined && isAbsolute(path))
        if (!callerRoots.some((root) => isPathWithin(root, cwd))) {
          throw new MeshRpcError('forbidden', 'cwd is outside the caller workspace scope')
        }
      }
    } else if (roots.length > 0 || caller.workspaceIds !== undefined) {
      throw new MeshRpcError('invalid-request', 'workspaceId or cwd is required')
    }
    if (request.agentPreset !== undefined) {
      const presets = await this.availablePresets()
      if (!presets.includes(request.agentPreset)) {
        throw new MeshRpcError('preset-not-allowed', 'agent preset is not configured on this node')
      }
    }
  }

  /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
  async create(caller: AdapterCaller, request: AdapterCreateRequest): Promise<AdapterCreateResult> {
    await this.authorizeCall(caller, 'create', scopeOf(request))
    const parsed = parseCreateRequest(request)
    const controller = this.options.controller
    if (controller?.create === undefined) {
      throw new MeshRpcError(
        'connector-error',
        'sessionController.create is unavailable on this machine',
      )
    }
    await this.validateCreateScope(caller, parsed)
    const key = `create:${parsed.requestId}`
    const keyArgs = argKey({
      workspaceId: parsed.workspaceId,
      cwd: parsed.cwd,
      agentPreset: parsed.agentPreset,
    })
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs) {
      return existing.result as AdapterCreateResult
    }
    let sessionId = existing?.argKey === keyArgs ? existing.sessionId : undefined
    if (sessionId === undefined) {
      sessionId = this.sessionIdFor(parsed.requestId)
      this.commitCommand(key, { status: 'attempted', argKey: keyArgs, sessionId })
    }
    if (existing?.status === 'attempted' && (await this.sessionExists(sessionId))) {
      const result: AdapterCreateResult = { sessionId }
      this.commitCommand(key, { status: 'done', argKey: keyArgs, sessionId, result })
      return result
    }
    const created = await controller.create({
      sessionId,
      ...(parsed.workspaceId === undefined ? {} : { workspaceId: parsed.workspaceId }),
      ...(parsed.cwd === undefined ? {} : { cwd: parsed.cwd }),
      ...(parsed.agentPreset === undefined ? {} : { agentPreset: parsed.agentPreset }),
    })
    const result: AdapterCreateResult = { sessionId: created.sessionId }
    this.commitCommand(key, {
      status: 'done',
      argKey: keyArgs,
      sessionId: result.sessionId,
      result,
    })
    return result
  }

  /** Share one in-flight admission per request id so retries do not repeat work. */
  async prompt(caller: AdapterCaller, request: AdapterPromptRequest): Promise<AdapterPromptResult> {
    await this.authorizeCall(caller, 'prompt', scopeOf(request))
    const parsed = parsePromptRequest(request)
    const running = this.promptsInFlight.get(parsed.requestId)
    if (running !== undefined) return await running
    const run = this.runPrompt(caller, parsed).finally(() => {
      if (this.promptsInFlight.get(parsed.requestId) === run) {
        this.promptsInFlight.delete(parsed.requestId)
      }
    })
    this.promptsInFlight.set(parsed.requestId, run)
    return await run
  }

  /** Admit one prompt/follow-up, requiring a true durable flush after delivery. */
  private async runPrompt(
    caller: AdapterCaller,
    request: AdapterPromptRequest,
  ): Promise<AdapterPromptResult> {
    const controller = this.options.controller
    const sessions = this.options.sessions
    if (controller === undefined || sessions === undefined) {
      return promptResult('unavailable', 'The session service is not ready.')
    }
    const text = request.text?.trim() ?? ''
    const content: AdapterPromptContentPart[] = [
      ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ...(request.content ?? []),
    ]
    if (content.length === 0) return promptResult('rejected', 'The prompt must contain text.')
    const size = promptTextSize(content)
    const limits = this.options.limits ?? {}
    if (limits.maxPromptCharacters !== undefined && size.characters > limits.maxPromptCharacters) {
      return promptResult(
        'rejected',
        `The prompt text must contain at most ${limits.maxPromptCharacters} characters.`,
      )
    }
    if (limits.maxPromptBytes !== undefined && size.bytes > limits.maxPromptBytes) {
      return promptResult(
        'rejected',
        `The prompt text must contain at most ${limits.maxPromptBytes} bytes.`,
      )
    }
    const liveSession = sessions.get(request.sessionId)
    if (liveSession !== undefined) this.assertCwdAllowed(caller, liveSession.header.cwd)
    else if (this.options.sessionQuery !== undefined) {
      let snapshot: AdapterColdSessionSnapshot | undefined
      try {
        snapshot = await this.options.sessionQuery.readSession(request.sessionId)
      } catch {
        snapshot = undefined
      }
      if (snapshot === undefined) {
        if (this.hasWorkspaceScope(caller)) {
          throw new MeshRpcError('forbidden', 'cold session workspace scope cannot be verified')
        }
      } else {
        this.assertColdCwdAllowed(caller, snapshot.session.cwd)
      }
    } else if (this.hasWorkspaceScope(caller)) {
      throw new MeshRpcError('forbidden', 'cold session workspace scope cannot be verified')
    }
    if (this.isArchived(request.sessionId)) {
      return promptResult(
        'rejected',
        'This session is archived; unarchive it on its machine before sending new prompts.',
      )
    }
    const key = `prompt:${request.requestId}`
    const keyArgs = argKey({
      sessionId: request.sessionId,
      ...(request.text === undefined ? {} : { text: request.text }),
      ...(request.content === undefined ? {} : { content: request.content }),
    })
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs) {
      return existing.result as AdapterPromptResult
    }
    if (!(await this.sessionExists(request.sessionId))) {
      const result = promptResult('rejected', 'The session no longer exists on this machine.')
      this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
      return result
    }
    this.commitCommand(key, {
      ...(existing ?? { argKey: keyArgs }),
      status: 'attempted',
      argKey: keyArgs,
    })
    const signal = AbortSignal.timeout(this.promptTimeoutMs())
    try {
      await controller.prompt(
        {
          requestId: request.requestId,
          sessionId: request.sessionId,
          mode: 'queue',
          content,
        },
        signal,
      )
    } catch (error) {
      if (errorCode(error) === 'session/not-found') {
        const result = promptResult('rejected', 'The session no longer exists on this machine.')
        this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
        return result
      }
      if (errorCode(error) === 'session/attachment-invalid') {
        const result = promptResult('rejected', messageOf(error).slice(0, 1000))
        this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
        return result
      }
      throw error
    }
    const session = sessions.get(request.sessionId)
    if (session === undefined) throw new Error('the admitted session detached before its flush')
    if (!(await sessions.flush(session))) throw new Error('the session flush did not commit')
    const result = promptResult('delivered')
    this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
    return result
  }

  /** Stop the observed turn once per requestId; the controller keeps the queued inbox. */
  async stopRun(caller: AdapterCaller, request: AdapterStopRequest): Promise<AdapterStopResult> {
    await this.authorizeCall(caller, 'stop', scopeOf(request))
    const parsed = parseStopRequest(request)
    const controller = this.options.controller
    if (controller === undefined) {
      return { stopped: false, notice: 'The session service is unavailable.' }
    }
    const key = `stop:${parsed.requestId}`
    const keyArgs = argKey({ sessionId: parsed.sessionId })
    const live = this.options.sessions?.get(parsed.sessionId)
    if (live !== undefined) this.assertCwdAllowed(caller, live.header.cwd)
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs) {
      return existing.result as AdapterStopResult
    }
    const currentTurn = live === undefined ? undefined : openTurnOf(live.snapshotEvents())
    const retryRecord =
      existing?.status === 'attempted' && existing.argKey === keyArgs ? existing : undefined
    if (
      retryRecord !== undefined &&
      (retryRecord.turn === undefined || retryRecord.turn === null)
    ) {
      const result: AdapterStopResult = {
        stopped: false,
        notice: 'The earlier stop request observed no live turn.',
      }
      this.commitCommand(key, { status: 'done', argKey: keyArgs, turn: null, result })
      return result
    }
    if (retryRecord !== undefined && retryRecord.turn !== currentTurn) {
      const result: AdapterStopResult = {
        stopped: true,
        notice: 'Stop was already applied to the earlier turn.',
      }
      this.commitCommand(key, {
        status: 'done',
        argKey: keyArgs,
        turn: retryRecord.turn,
        result,
      })
      return result
    }
    const turn = retryRecord === undefined ? (currentTurn ?? null) : retryRecord.turn
    this.commitCommand(key, {
      status: 'attempted',
      argKey: keyArgs,
      turn,
    })
    let result: AdapterStopResult
    try {
      controller.cancel({ sessionId: parsed.sessionId })
      result = { stopped: true, notice: 'Stop requested for the current turn.' }
    } catch (error) {
      if (
        errorCode(error) === 'session/not-found' ||
        /not found|not attached/i.test(messageOf(error))
      ) {
        result = { stopped: false, notice: 'No live turn on this machine.' }
      } else {
        throw error
      }
    }
    this.commitCommand(key, {
      status: 'done',
      argKey: keyArgs,
      turn,
      result,
    })
    return result
  }

  /** Authorized, bounded read of one session's events for history views. */
  async readEvents(
    caller: AdapterCaller,
    request: AdapterEventsRequest,
  ): Promise<AdapterEventsResult> {
    await this.authorizeCall(caller, 'events', scopeOf(request))
    const parsed = parseEventsRequest(request)
    const max = this.maxEventRead()
    const limit = parsed.limit === undefined ? max : Math.min(parsed.limit, max)
    let events: readonly AdapterSessionEvent[]
    const live = this.options.sessions?.get(parsed.sessionId)
    if (live !== undefined) {
      this.assertCwdAllowed(caller, live.header.cwd)
      events = live.snapshotEvents()
    } else if (this.options.sessionQuery !== undefined) {
      let snapshot: AdapterColdSessionSnapshot
      try {
        snapshot = await this.options.sessionQuery.readSession(parsed.sessionId)
      } catch (error) {
        const code = errorCode(error)
        if (
          code === 'session/not-found' ||
          code === 'SESSION_QUERY_SESSION_NOT_FOUND' ||
          /not found/i.test(messageOf(error))
        ) {
          throw new MeshRpcError(
            'session-not-found',
            'The session is not available on this machine.',
          )
        }
        throw new MeshRpcError(code ?? 'connector-error', messageOf(error))
      }
      this.assertColdCwdAllowed(caller, snapshot.session.cwd)
      events = snapshot.events
    } else {
      throw new MeshRpcError('session-not-found', 'The session is not available on this machine.')
    }
    const afterSeq = parsed.afterSeq
    let selected: readonly AdapterSessionEvent[]
    let truncated: boolean
    if (afterSeq !== undefined) {
      const remaining = events.filter((event) => event.seq > afterSeq)
      selected = remaining.slice(0, limit)
      truncated = remaining.length > selected.length
    } else {
      truncated = events.length > limit
      selected = truncated ? events.slice(events.length - limit) : events
    }
    return { sessionId: parsed.sessionId, events: selected, truncated }
  }

  /** Versioned RPC entry point for node operations. */
  async handle(caller: AdapterCaller, method: string, params?: unknown): Promise<unknown> {
    const operation = operationOfMethod(method)
    if (operation === undefined) {
      await this.assertCaller(caller)
      throw new MeshRpcError('unknown-method', `unknown node adapter method: ${method}`)
    }
    const p = isRecord(params) ? params : {}
    try {
      switch (operation) {
        case 'status':
          return await this.status(caller)
        case 'title':
          if (typeof p.sessionId === 'string' && p.sessionId.length > 0) {
            return await this.sessionTitle(caller, p.sessionId)
          }
          await this.authorizeCall(caller, 'title')
          return {}
        case 'list':
          return { sessions: await this.listSessions(caller) }
        case 'create':
          return await this.create(caller, p as unknown as AdapterCreateRequest)
        case 'prompt':
          return await this.prompt(caller, p as unknown as AdapterPromptRequest)
        case 'stop':
          return await this.stopRun(caller, p as unknown as AdapterStopRequest)
        case 'events':
          return await this.readEvents(caller, p as unknown as AdapterEventsRequest)
      }
    } catch (error) {
      if (error instanceof MeshRpcError) throw error
      throw new MeshRpcError(errorCode(error) ?? 'connector-error', messageOf(error))
    }
  }
}
