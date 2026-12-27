/** Connector half running on every DSH Host: local authority plus a durable event queue. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  type ApprovalOutcomeLike,
  type ApprovalRequestLike,
  type AskUserQuestionAnswerLike,
  type AskUserQuestionRequestLike,
  assistantTextMessageOf,
  assistantTextMessageOfTurn,
  type BridgeLogger,
  isRootSession,
  openTurnOf,
  ownerPromptMessageOf,
  type SessionControllerLike,
  type SessionEventLike,
  type SessionLike,
  type SessionsLike,
  type SessionTitleLike,
  turnEndOf,
} from '../surfaces.js'
import { ConnectorInteractions, type HubRpc } from './connector-interactions.js'
import type {
  ConnectorCreateRequest,
  ConnectorCreateResult,
  ConnectorEvent,
  ConnectorPromptResult,
  ConnectorStatus,
  ConnectorStopResult,
  MeshSessionRow,
  MeshWorkspace,
} from './protocol.js'
import { sessionDisplayTitle, sessionTitleOf } from './protocol.js'
import { MeshRpcError } from './raft-transport.js'

interface ColdSnapshot {
  readonly session: {
    readonly id?: string
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly isSeeded?: boolean
    readonly parentSession?: string
  }
  readonly events: readonly SessionEventLike[]
}

/** Cold-session reader supplied by the installed DSH session-query service. */
export interface ConnectorSessionQuery {
  readSession(sessionId: string): Promise<ColdSnapshot>
  readTitle?(sessionId: string): Promise<{ readonly title: string } | undefined>
}

/** Workspace/archive surface used by a Connector. */
export interface ConnectorWorkspaceRegistry {
  readonly archivedSessionIds: readonly string[]
  list?(): readonly { readonly id: string; readonly title: string; readonly path?: string }[]
}

/** Agent-preset registry surface used by a Connector. */
export interface ConnectorPresetRegistry {
  list(): Promise<readonly { readonly id: string; readonly broken?: string }[]>
}

interface CommandRecord {
  readonly status: 'attempted' | 'done'
  readonly argKey: string
  readonly sessionId?: string
  readonly turn?: number | null
  readonly result?: unknown
}

interface ConnectorStoreShape {
  readonly schema: 1
  events: ConnectorEvent[]
  commands: Record<string, CommandRecord>
}

const MAX_EVENTS = 2000
const MAX_COMMANDS = 500

function emptyStore(): ConnectorStoreShape {
  return { schema: 1, events: [], commands: {} }
}

function loadStore(path: string): ConnectorStoreShape {
  try {
    if (!existsSync(path)) return emptyStore()
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<ConnectorStoreShape>
    if (
      value.schema !== 1 ||
      !Array.isArray(value.events) ||
      typeof value.commands !== 'object' ||
      value.commands === null
    ) {
      return emptyStore()
    }
    return { schema: 1, events: [...value.events], commands: { ...value.commands } }
  } catch {
    return emptyStore()
  }
}

function saveStore(path: string, store: ConnectorStoreShape): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function argKey(value: unknown): string {
  return JSON.stringify(value)
}

function sessionIdFor(requestId: string): string {
  const hex = createHash('sha256').update(`telegram-mesh:${requestId}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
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

/** Connector options supplied by the mesh plugin entry. */
export interface ConnectorOptions {
  readonly nodeId: string
  readonly label?: string
  readonly statePath: string
  readonly hub: HubRpc
  readonly controller?: SessionControllerLike | undefined
  readonly sessions?: SessionsLike | undefined
  readonly sessionTitle?: SessionTitleLike | undefined
  readonly sessionQuery?: ConnectorSessionQuery | undefined
  readonly workspaceRegistry?: ConnectorWorkspaceRegistry | undefined
  readonly agentPresets?: ConnectorPresetRegistry | undefined
  readonly questionTtlMs?: number
  readonly approvalWaitMs?: number
  readonly now?: () => number
  readonly logger?: BridgeLogger
  readonly interactions?: ConnectorInteractions
}

/** Every machine runs this service; it never calls Telegram and never decides a relayed prompt itself. */
export class Connector {
  readonly nodeId: string
  readonly label: string
  readonly interactions: ConnectorInteractions
  private store: ConnectorStoreShape
  private readonly silentTurnNotices = new Map<string, number>()
  private readonly activeTurns = new Set<string>()
  private readonly typingSentAt = new Map<string, number>()
  private readonly typingInFlight = new Set<string>()
  private ticking = false
  private stopped = false

  constructor(private readonly options: ConnectorOptions) {
    this.nodeId = options.nodeId
    this.label = options.label ?? options.nodeId
    this.store = loadStore(options.statePath)
    this.interactions =
      options.interactions ??
      new ConnectorInteractions({
        hub: options.hub,
        nodeId: options.nodeId,
        questionTtlMs: options.questionTtlMs ?? 900_000,
        approvalWaitMs: options.approvalWaitMs ?? 120_000,
        ...(options.now === undefined ? {} : { now: options.now }),
        titleFor: (sessionId) => this.titleOf(sessionId),
      })
  }

  private save(): void {
    const keys = Object.keys(this.store.commands)
    if (keys.length > MAX_COMMANDS) {
      for (const key of keys.slice(0, keys.length - MAX_COMMANDS)) delete this.store.commands[key]
    }
    if (this.store.events.length > MAX_EVENTS)
      this.store.events = this.store.events.slice(-MAX_EVENTS)
    try {
      saveStore(this.options.statePath, this.store)
    } catch (error) {
      this.options.logger?.warn(`telegram mesh connector state write failed: ${messageOf(error)}`)
    }
  }

  /** A command whose ledger record was not persisted must not run. */
  private saveCommand(): void {
    saveStore(this.options.statePath, this.store)
    const keys = Object.keys(this.store.commands)
    if (keys.length > MAX_COMMANDS) {
      for (const key of keys.slice(0, keys.length - MAX_COMMANDS)) delete this.store.commands[key]
    }
  }

  /** Stage one command record; roll the in-memory change back when its durable write fails. */
  private commitCommand(key: string, record: CommandRecord): void {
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

  /** Current local capabilities advertised to the Hub picker. */
  status(): ConnectorStatus {
    let workspaces: MeshWorkspace[] = []
    try {
      workspaces = (this.options.workspaceRegistry?.list?.() ?? []).map((workspace) => ({
        id: workspace.id,
        title: workspace.title,
        ...(workspace.path === undefined ? {} : { path: workspace.path }),
      }))
    } catch (error) {
      this.options.logger?.warn(`telegram mesh workspace listing failed: ${messageOf(error)}`)
    }
    return { nodeId: this.nodeId, label: this.label, workspaces, presets: [] }
  }

  /** Async capabilities include the preset roster when the Host exposes it. */
  async statusAsync(): Promise<ConnectorStatus> {
    const base = this.status()
    if (this.options.agentPresets === undefined) return base
    try {
      const presets = await this.options.agentPresets.list()
      return {
        ...base,
        presets: presets.filter((preset) => preset.broken === undefined).map((preset) => preset.id),
      }
    } catch (error) {
      this.options.logger?.warn(`telegram mesh preset listing failed: ${messageOf(error)}`)
      return base
    }
  }

  private titleOf(sessionId: string): string | undefined {
    const live = this.options.sessions?.get(sessionId)
    if (live === undefined) return undefined
    return sessionTitleOf(this.options.sessionTitle?.get(live)?.title)
  }

  /** Resolve one session title without walking every cold session in the workspace. */
  async sessionTitle(sessionId: string): Promise<{ readonly title?: string }> {
    const liveTitle = this.titleOf(sessionId)
    if (liveTitle !== undefined) return { title: liveTitle }
    if (this.options.sessionQuery?.readTitle !== undefined) {
      try {
        const title = sessionTitleOf((await this.options.sessionQuery.readTitle(sessionId))?.title)
        if (title !== undefined) return { title }
      } catch {
        // An unreadable cold title falls back to the caller's short session label.
      }
    }
    return {}
  }

  private coldSession(sessionId: string, snapshot: ColdSnapshot): SessionLike {
    return {
      id: sessionId,
      header: {
        ...(snapshot.session.origin === undefined ? {} : { origin: snapshot.session.origin }),
        ...(snapshot.session.isSeeded === undefined ? {} : { isSeeded: snapshot.session.isSeeded }),
        ...(snapshot.session.parentSession === undefined
          ? {}
          : { parentSession: snapshot.session.parentSession }),
      },
      snapshotEvents: () => snapshot.events,
    }
  }

  /** List local root sessions, including cold persisted sessions through the real DSH query API. */
  async listSessions(): Promise<readonly MeshSessionRow[]> {
    const controller = this.options.controller
    if (controller === undefined) return []
    const listed = await controller.list({})
    const archived = new Set(this.options.workspaceRegistry?.archivedSessionIds ?? [])
    const rows: MeshSessionRow[] = []
    for (const item of listed.items) {
      if (item.origin === 'subagent' || item.parentSessionId !== undefined) continue
      const live = this.options.sessions?.get(item.sessionId)
      let title: string | undefined
      let cwd: string | undefined
      if (live !== undefined) {
        if (!isRootSession(live)) continue
        title = this.options.sessionTitle?.get(live)?.title
      } else if (this.options.sessionQuery !== undefined) {
        const query = this.options.sessionQuery
        let snapshot: ColdSnapshot
        try {
          snapshot = await query.readSession(item.sessionId)
        } catch (error) {
          this.options.logger?.warn(
            `telegram mesh cold session read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`,
          )
          // Without positive header evidence a cold fork must not be published as root.
          continue
        }
        const session = this.coldSession(item.sessionId, snapshot)
        if (!isRootSession(session)) continue
        if (query.readTitle !== undefined) {
          try {
            title = (await query.readTitle(item.sessionId))?.title
          } catch (error) {
            this.options.logger?.warn(
              `telegram mesh cold title read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`,
            )
          }
        } else {
          title = this.options.sessionTitle?.get(session)?.title
        }
      } else {
        continue
      }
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

  private async sessionExists(sessionId: string): Promise<boolean> {
    if (this.options.sessions?.get(sessionId) !== undefined) return true
    try {
      const listed = await this.options.controller?.list({})
      return listed?.items.some((item) => item.sessionId === sessionId) === true
    } catch {
      return false
    }
  }

  /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
  async create(request: ConnectorCreateRequest): Promise<ConnectorCreateResult> {
    const controller = this.options.controller
    if (controller?.create === undefined)
      throw new Error('sessionController.create is unavailable on this machine')
    if (request.workspaceId !== undefined && request.cwd !== undefined)
      throw new Error('choose workspaceId or cwd, not both')
    const key = `create:${request.requestId}`
    const keyArgs = argKey({
      workspaceId: request.workspaceId,
      cwd: request.cwd,
      agentPreset: request.agentPreset,
    })
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs)
      return existing.result as ConnectorCreateResult
    let sessionId = existing?.argKey === keyArgs ? existing.sessionId : undefined
    if (sessionId === undefined) {
      sessionId = sessionIdFor(request.requestId)
      this.commitCommand(key, { status: 'attempted', argKey: keyArgs, sessionId })
    }
    if (existing?.status === 'attempted' && (await this.sessionExists(sessionId))) {
      const result = { sessionId }
      this.commitCommand(key, { status: 'done', argKey: keyArgs, sessionId, result })
      return result
    }
    const created = await controller.create({
      sessionId,
      ...(request.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }),
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
    })
    const result = { sessionId: created.sessionId }
    this.commitCommand(key, {
      status: 'done',
      argKey: keyArgs,
      sessionId: result.sessionId,
      result,
    })
    return result
  }

  /** Admit one text prompt to a local session, requiring a true durable flush. */
  async prompt(request: {
    readonly requestId: string
    readonly sessionId: string
    readonly text: string
  }): Promise<ConnectorPromptResult> {
    const controller = this.options.controller
    const sessions = this.options.sessions
    if (controller === undefined || sessions === undefined) {
      return { accepted: true, outcome: 'unavailable', notice: 'The session service is not ready.' }
    }
    if (request.text.trim() === '' || [...request.text].length > 4096) {
      return {
        accepted: true,
        outcome: 'rejected',
        notice: 'The prompt must contain 1–4096 characters.',
      }
    }
    if (this.options.workspaceRegistry?.archivedSessionIds.includes(request.sessionId) === true) {
      return {
        accepted: true,
        outcome: 'rejected',
        notice: 'This session is archived; unarchive it on its machine before sending new prompts.',
      }
    }
    const key = `prompt:${request.requestId}`
    const keyArgs = argKey({ sessionId: request.sessionId, text: request.text })
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs)
      return existing.result as ConnectorPromptResult
    if (!(await this.sessionExists(request.sessionId))) {
      const result: ConnectorPromptResult = {
        accepted: true,
        outcome: 'rejected',
        notice: 'The session no longer exists on this machine.',
      }
      this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
      return result
    }
    this.commitCommand(key, {
      ...(existing ?? { argKey: keyArgs }),
      status: 'attempted',
      argKey: keyArgs,
    })
    const abort = new AbortController()
    try {
      await controller.prompt(
        {
          requestId: request.requestId,
          sessionId: request.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: request.text }],
        },
        abort.signal,
      )
    } catch (error) {
      if (errorCode(error) === 'session/not-found') {
        const result: ConnectorPromptResult = {
          accepted: true,
          outcome: 'rejected',
          notice: 'The session no longer exists on this machine.',
        }
        this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
        return result
      }
      throw error
    }
    const session = sessions.get(request.sessionId)
    if (session === undefined) throw new Error('the admitted session detached before its flush')
    if (!(await sessions.flush(session))) throw new Error('the session flush did not commit')
    const result: ConnectorPromptResult = { accepted: true, outcome: 'delivered' }
    this.commitCommand(key, { status: 'done', argKey: keyArgs, result })
    return result
  }

  /** Stop the current turn once per requestId; the DSH controller keeps the queued inbox. */
  async stopRun(request: {
    readonly requestId: string
    readonly sessionId: string
  }): Promise<ConnectorStopResult> {
    const controller = this.options.controller
    if (controller === undefined)
      return { stopped: false, notice: 'The session service is unavailable.' }
    const key = `stop:${request.requestId}`
    const keyArgs = argKey({ sessionId: request.sessionId })
    const existing = this.store.commands[key]
    if (existing?.status === 'done' && existing.argKey === keyArgs)
      return existing.result as ConnectorStopResult
    const live = this.options.sessions?.get(request.sessionId)
    const currentTurn = live === undefined ? undefined : openTurnOf(live.snapshotEvents())
    const retryRecord =
      existing?.status === 'attempted' && existing.argKey === keyArgs ? existing : undefined
    if (
      retryRecord !== undefined &&
      (retryRecord.turn === undefined || retryRecord.turn === null)
    ) {
      const result: ConnectorStopResult = {
        stopped: false,
        notice: 'The earlier stop request observed no live turn.',
      }
      this.commitCommand(key, { status: 'done', argKey: keyArgs, turn: null, result })
      return result
    }
    if (retryRecord !== undefined && retryRecord.turn !== currentTurn) {
      const result: ConnectorStopResult = {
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
    let result: ConnectorStopResult
    try {
      controller.cancel({ sessionId: request.sessionId })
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

  private enqueue(event: ConnectorEvent): void {
    if (this.store.events.some((item) => item.id === event.id)) return
    this.store.events.push(event)
    this.save()
  }

  /** Capture root-session assistant output, errors, empty-turn completions and creation notices. */
  observeEvent(session: SessionLike, event: SessionEventLike): void {
    if (this.stopped || !isRootSession(session)) return
    if (event.type === 'turn/end') this.activeTurns.delete(session.id)
    else if (event.type === 'turn/start' || openTurnOf(session.snapshotEvents()) !== undefined)
      this.activeTurns.add(session.id)
    const title = sessionTitleOf(this.options.sessionTitle?.get(session)?.title)
    const prompt = ownerPromptMessageOf(event, 'mesh-')
    if (prompt !== undefined) {
      if (!this.options.workspaceRegistry?.archivedSessionIds.includes(session.id)) {
        this.enqueue({
          id: `${this.nodeId}:${session.id}:seq:${event.seq}:prompt`,
          nodeId: this.nodeId,
          kind: 'prompt',
          sessionId: session.id,
          seq: event.seq,
          text: prompt.text,
          ...(title === undefined ? {} : { title }),
          createdAt: event.time,
        })
      }
      return
    }
    const assistant = assistantTextMessageOf(event)
    if (assistant !== undefined) {
      this.enqueue({
        id: `${this.nodeId}:${session.id}:seq:${event.seq}:assistant`,
        nodeId: this.nodeId,
        kind: 'assistant',
        sessionId: session.id,
        seq: event.seq,
        text: assistant.text,
        turn: assistant.turn,
        ...(title === undefined ? {} : { title }),
        createdAt: event.time,
      })
      return
    }
    const end = turnEndOf(event)
    if (end !== undefined) {
      if (end.kind === 'error') {
        this.enqueue({
          id: `${this.nodeId}:${session.id}:turn:${end.turn}:error:${event.seq}`,
          nodeId: this.nodeId,
          kind: 'error',
          sessionId: session.id,
          seq: event.seq,
          text: end.errorText ?? 'Session error',
          turn: end.turn,
          ...(title === undefined ? {} : { title }),
          createdAt: event.time,
        })
      } else if (assistantTextMessageOfTurn(session.snapshotEvents(), end.turn) !== undefined) {
        this.enqueue({
          id: `${this.nodeId}:${session.id}:turn:${end.turn}:done`,
          nodeId: this.nodeId,
          kind: 'turn-end',
          sessionId: session.id,
          seq: event.seq,
          text: 'Turn completed.',
          turn: end.turn,
          notify: false,
          ...(title === undefined ? {} : { title }),
          createdAt: event.time,
        })
      } else {
        const now = this.options.now?.() ?? Date.now()
        const previous = this.silentTurnNotices.get(session.id)
        if (previous === undefined || now - previous >= 30_000) {
          this.silentTurnNotices.set(session.id, now)
          this.enqueue({
            id: `${this.nodeId}:${session.id}:turn:${end.turn}:done`,
            nodeId: this.nodeId,
            kind: 'turn-end',
            sessionId: session.id,
            seq: event.seq,
            text: 'Turn completed.',
            turn: end.turn,
            ...(title === undefined ? {} : { title }),
            createdAt: event.time,
          })
        }
      }
    }
  }

  /** Announce a newly created root session once; restored sessions are not re-announced. */
  sessionStarted(session: SessionLike): void {
    if (this.stopped || !isRootSession(session)) return
    if (session.snapshotEvents().some((event) => event.type === 'session/end-seed')) return
    const title = sessionTitleOf(this.options.sessionTitle?.get(session)?.title)
    this.enqueue({
      id: `${this.nodeId}:${session.id}:created`,
      nodeId: this.nodeId,
      kind: 'session-created',
      sessionId: session.id,
      seq: 0,
      ...(title === undefined ? {} : { title }),
      createdAt: this.options.now?.() ?? Date.now(),
    })
  }

  /** Mark a topic archived for its mapping without touching local data. */
  sessionArchived(sessionId: string): void {
    if (this.stopped) return
    this.enqueue({
      id: `${this.nodeId}:${sessionId}:archived`,
      nodeId: this.nodeId,
      kind: 'session-archived',
      sessionId,
      seq: 0,
      createdAt: this.options.now?.() ?? Date.now(),
    })
  }

  /** Flush events and interaction updates to the active Hub. */
  async tick(): Promise<void> {
    if (this.stopped || this.ticking) return
    this.ticking = true
    try {
      this.pushTyping()
      await this.interactions.sync()
      if (this.store.events.length === 0) return
      const batch = this.store.events.slice(0, 50)
      const response = await this.options.hub.call<{ readonly accepted: readonly string[] }>(
        'hub.events',
        {
          nodeId: this.nodeId,
          events: batch,
        },
      )
      const accepted = new Set(response.accepted)
      if (accepted.size > 0) {
        this.store.events = this.store.events.filter((event) => !accepted.has(event.id))
        this.save()
      }
    } catch {
      // No active Hub or a leader change: the durable local queue retries on the next tick.
    } finally {
      this.ticking = false
    }
  }

  private pushTyping(): void {
    if (this.stopped || this.options.controller === undefined) return
    const now = this.options.now?.() ?? Date.now()
    for (const sessionId of this.activeTurns) {
      if (this.typingInFlight.has(sessionId)) continue
      const previous = this.typingSentAt.get(sessionId)
      if (previous !== undefined && now - previous < 4000) continue
      this.typingSentAt.set(sessionId, now)
      this.typingInFlight.add(sessionId)
      void this.options.hub
        .call('hub.typing', { nodeId: this.nodeId, sessionId })
        .catch(() => undefined)
        .finally(() => this.typingInFlight.delete(sessionId))
    }
  }

  onQuestion(
    request: AskUserQuestionRequestLike,
    next: () => Promise<AskUserQuestionAnswerLike>,
  ): Promise<AskUserQuestionAnswerLike> {
    return this.interactions.onQuestion(request, next)
  }

  onApproval(
    request: ApprovalRequestLike,
    next: () => Promise<ApprovalOutcomeLike>,
  ): Promise<ApprovalOutcomeLike> {
    return this.interactions.onApproval(request, next)
  }

  /** RPC entry point for local connector operations. */
  async handle(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>
    try {
      switch (method) {
        case 'connector.status':
          return await this.statusAsync()
        case 'connector.title':
          return typeof p.sessionId === 'string' && p.sessionId.length > 0
            ? await this.sessionTitle(p.sessionId)
            : {}
        case 'connector.list':
          return { sessions: await this.listSessions() }
        case 'connector.create':
          return await this.create(p as unknown as ConnectorCreateRequest)
        case 'connector.prompt':
          return await this.prompt(
            p as unknown as { requestId: string; sessionId: string; text: string },
          )
        case 'connector.stop':
          return await this.stopRun(p as unknown as { requestId: string; sessionId: string })
        default:
          throw new MeshRpcError('unknown-method', `unknown connector method: ${method}`)
      }
    } catch (error) {
      if (error instanceof MeshRpcError) throw error
      throw new MeshRpcError(errorCode(error) ?? 'connector-error', messageOf(error))
    }
  }

  stop(): void {
    this.stopped = true
    this.interactions.stop()
  }
}
