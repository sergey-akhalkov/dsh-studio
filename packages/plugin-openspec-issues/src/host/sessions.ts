export interface SessionEvent {
  readonly seq: number
  readonly type: string
  readonly data?: unknown
}

export interface SessionPromptResult {
  readonly outcome: 'accepted' | 'refused' | 'unknown'
  readonly cursor?: number
  readonly code?: string
}

export interface SessionDriver {
  ensure(input: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly agentPreset: string
    readonly nodeId?: string
  }): Promise<{ readonly sessionId: string }>
  exists(sessionId: string, nodeId?: string): Promise<boolean>
  prompt(
    sessionId: string,
    requestId: string,
    text: string,
    nodeId?: string,
  ): Promise<SessionPromptResult>
  /** Throws when history availability cannot be established; [] proves there are no events. */
  events(sessionId: string, afterSeq: number, nodeId?: string): Promise<readonly SessionEvent[]>
}

export class SessionHistoryUnavailableError extends Error {
  constructor(message = 'session history is unavailable') {
    super(message)
    this.name = 'SessionHistoryUnavailableError'
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function promptCompletion(
  events: readonly SessionEvent[],
  requestId: string,
  afterSeq: number,
): { readonly found: boolean; readonly completed: boolean; readonly turn?: number } {
  let currentTurn: number | undefined
  let promptTurn: number | undefined
  let promptSeq: number | undefined
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    const data = recordOf(event.data)
    if (event.type === 'turn/start' && typeof data?.turn === 'number') {
      currentTurn = data.turn
      continue
    }
    if (
      promptTurn === undefined &&
      event.seq > afterSeq &&
      event.type === 'user/message' &&
      recordOf(data?.source)?.rpcId === requestId &&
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
      data?.turn === promptTurn &&
      event.seq > promptSeq
    ) {
      return { found: true, completed: true, turn: promptTurn }
    }
  }
  return promptTurn === undefined
    ? { found: false, completed: false }
    : { found: true, completed: false, turn: promptTurn }
}
