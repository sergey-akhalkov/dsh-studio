import {
  type SessionDriver,
  type SessionEvent,
  SessionHistoryUnavailableError,
  type SessionPromptResult,
} from './sessions.js'

interface ControllerLike {
  create(request: Record<string, unknown>): Promise<unknown>
  prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<{ accepted?: boolean }>
}

interface LiveSessionLike {
  snapshotEvents?(): readonly SessionEvent[]
}

interface SessionsLike {
  get?(sessionId: string): LiveSessionLike | undefined
}

interface SessionQueryLike {
  readSession?(sessionId: string): Promise<{ events?: readonly SessionEvent[] }>
}

/** Native DSH session bridge; it does not introduce a second model runtime. */
export class HostSessionDriver implements SessionDriver {
  readonly #get: (name: string) => unknown
  readonly #assertCurrent: (() => void) | undefined

  constructor(get: (name: string) => unknown, assertCurrent?: () => void) {
    this.#get = get
    this.#assertCurrent = assertCurrent
  }

  #check(): void {
    this.#assertCurrent?.()
  }

  #controller(): ControllerLike | undefined {
    return this.#get('sessionController') as ControllerLike | undefined
  }

  #live(): SessionsLike | undefined {
    return this.#get('sessions') as SessionsLike | undefined
  }

  #query(): SessionQueryLike | undefined {
    return this.#get('sessionQuery') as SessionQueryLike | undefined
  }

  async exists(sessionId: string): Promise<boolean> {
    this.#check()
    if (this.#live()?.get?.(sessionId) !== undefined) {
      this.#check()
      return true
    }
    const query = this.#query()
    if (query?.readSession === undefined) {
      this.#check()
      return false
    }
    let found: boolean
    try {
      await query.readSession(sessionId)
      found = true
    } catch {
      found = false
    }
    this.#check()
    return found
  }

  async ensure(input: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly agentPreset: string
    readonly nodeId?: string
  }): Promise<{ readonly sessionId: string }> {
    this.#check()
    if (await this.exists(input.sessionId)) {
      this.#check()
      return { sessionId: input.sessionId }
    }
    this.#check()
    const controller = this.#controller()
    if (controller?.create === undefined) throw new Error('session controller is unavailable')
    this.#check()
    const created = await controller.create({
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      agentPreset: input.agentPreset,
    })
    this.#check()
    const actual =
      typeof created === 'string'
        ? created
        : typeof created === 'object' &&
            created !== null &&
            typeof (created as { sessionId?: unknown }).sessionId === 'string'
          ? (created as { sessionId: string }).sessionId
          : undefined
    if (actual !== input.sessionId)
      throw new Error('session controller did not adopt the reserved session id')
    this.#check()
    return { sessionId: actual }
  }

  async events(
    sessionId: string,
    _afterSeq?: number,
    _nodeId?: string,
  ): Promise<readonly SessionEvent[]> {
    this.#check()
    const live = this.#live()?.get?.(sessionId)
    if (live?.snapshotEvents !== undefined) {
      const events = live.snapshotEvents()
      this.#check()
      return events
    }
    const query = this.#query()
    if (query?.readSession === undefined) {
      this.#check()
      throw new SessionHistoryUnavailableError()
    }
    let result: { events?: readonly SessionEvent[] } | undefined
    try {
      result = await query.readSession(sessionId)
    } catch {
      this.#check()
      throw new SessionHistoryUnavailableError()
    }
    if (result === undefined || result === null) {
      this.#check()
      throw new SessionHistoryUnavailableError()
    }
    const events = result.events ?? []
    this.#check()
    return events
  }

  async prompt(
    sessionId: string,
    requestId: string,
    text: string,
    _nodeId?: string,
  ): Promise<SessionPromptResult> {
    this.#check()
    const controller = this.#controller()
    if (controller?.prompt === undefined) {
      this.#check()
      return { outcome: 'refused', code: 'session-service-unavailable' }
    }
    let cursor = 0
    try {
      const before = await this.events(sessionId)
      this.#check()
      cursor = before.reduce((max, event) => Math.max(max, event.seq), 0)
    } catch (error) {
      if (!(error instanceof SessionHistoryUnavailableError)) throw error
      this.#check()
      cursor = 0
    }
    this.#check()
    let result: { accepted?: boolean }
    try {
      result = await controller.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text }],
        },
        AbortSignal.timeout(170_000),
      )
    } catch {
      this.#check()
      return { outcome: 'unknown', cursor, code: 'delivery-unknown' }
    }
    this.#check()
    const response: SessionPromptResult =
      result.accepted === true
        ? { outcome: 'accepted', cursor }
        : { outcome: 'refused', cursor, code: 'prompt-refused' }
    this.#check()
    return response
  }
}
