/**
 * The narrow DSH surfaces the Telegram mesh uses, declared structurally so the
 * plugin depends only on `@deepseek-ai/cordis` at type-check time.
 */

/** One text block as the session log carries it. */
export interface TextBlockLike {
  readonly type: 'text'
  readonly text: string
}

/** One inline image part accepted by the Host prompt endpoint. */
export interface ImageBlockLike {
  readonly type: 'image'
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  readonly data: string
  readonly name?: string
}

/** One staged file receipt part accepted by the Host prompt endpoint. */
export interface FileBlockLike {
  readonly type: 'file'
  readonly receiptId: string
}

/** One Host prompt content part the bridge can submit. */
export type PromptContentPartLike = TextBlockLike | ImageBlockLike | FileBlockLike

/** One session event enough for notification and routing decisions. */
export interface SessionEventLike {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

/** One live session as this plugin reads it. */
export interface SessionLike {
  readonly id: string
  readonly header: {
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly isSeeded?: boolean
    readonly parentSession?: string
    readonly cwd?: string
  }
  snapshotEvents(): readonly SessionEventLike[]
}

/** The stored header of one cold session log read by `session-query`. */
export interface ColdSessionHeaderLike {
  readonly id: string
  readonly origin?: 'subagent' | 'side' | 'rewind'
  readonly isSeeded?: boolean
  readonly parentSession?: string
}

/** One validated cold log snapshot as `session-query.readSession` returns it. */
export interface ColdSessionLogLike {
  readonly session: ColdSessionHeaderLike
  readonly events: readonly SessionEventLike[]
  readonly inheritedEventCount?: number
}

/** One live agent. */
export interface AgentLike {
  readonly id: string
  readonly session: SessionLike
  readonly status?: string
}

/** Durable session projections carried by the real list contract. */
export interface SessionProjectionsLike {
  readonly values?: {
    readonly userQuestions?: unknown
  }
}

/** One Session-list row (the real list contract names the fork parent). */
export interface SessionSummaryLike {
  readonly sessionId: string
  readonly origin?: 'subagent'
  /** A fork child names its parent; it is not a root session. */
  readonly parentSessionId?: string
  readonly running?: boolean
  readonly updatedAt?: number
  readonly projections?: SessionProjectionsLike
}

/** The creation request the pinned Host accepts; the bridge sends no requested id. */
export interface SessionCreateRequestLike {
  readonly workspaceId?: string
  readonly cwd?: string
  readonly sessionId?: string
  readonly agentPreset?: string
}

/** The Host's answer to a creation request: the only proof of the identity created. */
export interface SessionCreateValueLike {
  readonly sessionId: string
  readonly agentPreset?: string
}

/** The subset of the API session controller used here. */
export interface SessionControllerLike {
  list(request?: unknown): Promise<{ readonly items: readonly SessionSummaryLike[] }>
  prompt(
    request: {
      readonly requestId: string
      readonly sessionId: string
      readonly mode: 'queue' | 'steer'
      readonly content: readonly PromptContentPartLike[]
    },
    signal: AbortSignal,
  ): Promise<{ readonly accepted: true }>
  cancel(request: { readonly sessionId: string }): { readonly accepted: true }
  resolveAgent(
    sessionId: string,
  ): Promise<{ readonly agent: AgentLike } | { readonly error: unknown }>
  /** New-conversation entry; the pinned Host exposes it. */
  create?(request: SessionCreateRequestLike): Promise<SessionCreateValueLike>
}

/** The Host upload service that stages a file receipt for one Session prompt. */
export interface FileUploadsLike {
  uploadStream(request: {
    readonly sessionId: string
    readonly data: AsyncIterable<Uint8Array>
    readonly signal?: AbortSignal
    readonly name?: string
  }): Promise<{ readonly receiptId: string }>
}

/** One resolved speech provider request returned by `ctx.speechToText.resolve`. */
export interface SpeechSpecLike {
  readonly audio: Uint8Array
  readonly language: string
}

/** The built-in DSH speech service surface used for Telegram voice notes. */
export interface SpeechToTextLike {
  resolve(request: {
    readonly audio: Uint8Array
    readonly providerId?: string
    readonly language?: string
  }): SpeechSpecLike
  transcribe(spec: SpeechSpecLike, signal: AbortSignal): Promise<{ readonly text: string }>
}

/** The subset of the Session store used here. */
export interface SessionsLike {
  get(sessionId: string): SessionLike | undefined
  flush(session: SessionLike): Promise<boolean>
}

/** One question option. */
export interface QuestionOptionLike {
  readonly label: string
  readonly description?: string
}

/** The approval presentation intent a question may declare. */
export type QuestionIntentLike =
  | {
      readonly kind: 'plan-review'
      readonly approve: string
      readonly callId?: string
    }
  | {
      readonly kind: 'approval'
      readonly approve: string
      readonly reject: string
      readonly always?: string
      readonly subject?: { readonly name: string; readonly icon?: string }
      readonly display?: {
        readonly question: Readonly<Record<string, string>>
        readonly detail?: Readonly<Record<string, string>>
        readonly approve?: Readonly<Record<string, string>>
      }
    }

/** One question the model asks. */
export interface QuestionLike {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options?: readonly QuestionOptionLike[]
  readonly multiSelect?: boolean
  readonly intent?: QuestionIntentLike
}

/** One structured answer batch. */
export interface AskUserQuestionAnswerLike {
  readonly answers: readonly {
    readonly id: string
    readonly selected: readonly string[]
    readonly custom?: string
  }[]
}

/** The `user-questions/request` waterfall payload. */
export interface AskUserQuestionRequestLike {
  readonly questions: readonly QuestionLike[]
  readonly agent?: AgentLike
  readonly signal?: AbortSignal
  readonly wait?: unknown
}

/** The `approval/request` waterfall payload. */
export interface ApprovalRequestLike {
  readonly agent: AgentLike
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly displayReason?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
}

/** Closed approval outcomes. */
export type ApprovalOutcomeLike = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** The subset of the session-title service used here. */
export interface SessionTitleLike {
  get(session: SessionLike): { readonly title: string } | undefined
}

/** The subset of the workspace registry used for archive reconciliation. */
export interface WorkspaceRegistryLike {
  readonly archivedSessionIds: readonly string[]
}

/** The subset of the session-query service that reads a cold stored log. */
export interface SessionQueryLike {
  /** Read one complete logical session log without making it live. */
  readSession(sessionId: string): Promise<ColdSessionLogLike>
  /** Fold the latest log-backed title without attaching a live Session. */
  readTitle?(sessionId: string): Promise<{ readonly title: string } | undefined>
}

/** The logger facade the bridge writes through. */
export interface BridgeLogger {
  info(message: string): void
  warn(message: string): void
  debug(message: string): void
  error(message: string): void
}

/** One always-on system-prompt section registered by a plugin. */
export interface PromptSectionLike {
  readonly name: string
  readonly order: number
  readonly text: string
  readonly interpolate: boolean
}

/** Narrow system-prompt service surface used to advertise artifact sharing. */
export interface SystemPromptLike {
  section(section: PromptSectionLike): (() => void) | undefined
}

/** Narrow an unknown to a plain record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One parsed `turn/end` event. */
export interface TurnEndInfo {
  readonly turn: number
  readonly kind: string
  readonly errorText?: string
  readonly errorCode?: string
}

/** Read a `turn/end` event, or undefined for any other event. */
export function turnEndOf(event: SessionEventLike): TurnEndInfo | undefined {
  if (event.type !== 'turn/end' || !isRecord(event.data)) return undefined
  const turn = event.data.turn
  const reason = event.data.reason
  if (typeof turn !== 'number' || !isRecord(reason) || typeof reason.kind !== 'string') {
    return undefined
  }
  if (reason.kind !== 'error' || !isRecord(reason.error)) {
    return { turn, kind: reason.kind }
  }
  const message = reason.error.message
  const code = reason.error.code
  return {
    turn,
    kind: reason.kind,
    errorText: typeof message === 'string' ? message : undefined,
    errorCode: typeof code === 'string' ? code : undefined,
  }
}

/** One assistant message's text, parsed for per-message forwarding. */
export interface AssistantTextMessage {
  readonly turn: number
  readonly messageId: string
  /** The event sequence: a topic created here records it as the history cutoff. */
  readonly seq: number
  readonly text: string
}

/** Whether a content block is text with a string body; object bodies are ignored. */
function isTextBlock(block: unknown): block is TextBlockLike {
  return isRecord(block) && block.type === 'text' && typeof block.text === 'string'
}

/** Read one `assistant/message` event's text, or undefined when it carries none. */
export function assistantTextMessageOf(event: SessionEventLike): AssistantTextMessage | undefined {
  if (event.type !== 'assistant/message' || !isRecord(event.data)) return undefined
  const turn = event.data.turn
  const message = event.data.message
  if (typeof turn !== 'number' || !isRecord(message)) return undefined
  if (!Array.isArray(message.content)) return undefined
  const text = message.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join('\n')
    .trim()
  if (text === '') return undefined
  const id = message.id
  // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
  const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`
  return { turn, messageId, seq: event.seq, text }
}

/** Read the last assistant text message of one turn, or undefined when it has none. */
export function assistantTextMessageOfTurn(
  events: readonly SessionEventLike[],
  turn: number,
): AssistantTextMessage | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    const message = assistantTextMessageOf(event)
    if (message?.turn === turn) return message
  }
  return undefined
}

/** One direct owner prompt parsed from a `user/message` event. */
export interface OwnerPromptMessage {
  readonly messageId: string
  readonly seq: number
  readonly text: string
}

/**
 * Read one direct owner prompt: only a `user/message` whose source kind is
 * `user`, whose string text blocks join to non-empty text, and whose request
 * identity is outside the mesh's reserved namespace.
 */
export function ownerPromptMessageOf(
  event: SessionEventLike,
  reservedRequestPrefix: string,
): OwnerPromptMessage | undefined {
  if (event.type !== 'user/message' || !isRecord(event.data)) return undefined
  const data = event.data
  const source = data.source
  if (!isRecord(source) || source.kind !== 'user') return undefined
  const requestId = messageSourceRequestId(data)
  if (requestId?.startsWith(reservedRequestPrefix)) return undefined
  if (!Array.isArray(data.content)) return undefined
  const text = data.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join('\n')
    .trim()
  if (text === '') return undefined
  const id = data.id
  // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
  const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`
  return { messageId, seq: event.seq, text }
}

/** The highest turn that started and has not ended in a session log. */
export function openTurnOf(events: readonly SessionEventLike[]): number | undefined {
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

/** Whether a session is a root session (not a subagent child or fork child). */
export function isRootSession(session: SessionLike): boolean {
  return (
    session.header.origin !== 'subagent' &&
    session.header.isSeeded !== true &&
    session.header.parentSession === undefined
  )
}

/** Extract an error message without ever printing the request that produced it. */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return 'unknown error'
}

/** The RPC/request identity one session message carries (DSH writes `source.rpcId`). */
function messageSourceRequestId(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined
  const source = message.source
  if (!isRecord(source)) return undefined
  const id = source.rpcId ?? source.requestId
  return typeof id === 'string' ? id : undefined
}

/** DSH's terminal no-answerer sentinel for the question waterfall. */
export const NO_PROVIDER: Error & { readonly code: 'NO_PROVIDER' } = Object.assign(
  new Error('no question answerer remains'),
  // DSH restores waterfall failures only when the name and code are both present.
  { name: 'UserQuestionError', code: 'NO_PROVIDER' as const },
)
