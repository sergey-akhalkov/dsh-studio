/** Wire and state-machine types shared by LAN connectors and the elected Hub. */
import type { InlineKeyboard, TelegramUpdate } from '../telegram-client.js'

/** Workspace a machine can use for a new session. */
export interface MeshWorkspace {
  readonly id: string
  readonly title: string
  readonly path?: string
}

/** Connector capabilities shown by the Hub pickers. */
export interface ConnectorStatus {
  readonly nodeId: string
  readonly label: string
  readonly workspaces: readonly MeshWorkspace[]
  readonly presets: readonly string[]
}

/** Root session row returned by a Connector. */
export interface MeshSessionRow {
  readonly sessionId: string
  readonly title: string
  readonly running: boolean
  readonly archived: boolean
  readonly cwd?: string
}

/** Durable event emitted by a machine for the Hub. */
export type ConnectorEventKind =
  | 'assistant'
  | 'prompt'
  | 'error'
  | 'turn-end'
  | 'session-created'
  | 'session-archived'

/** One connector-originated event; `id` is stable across retries and failover. */
export interface ConnectorEvent {
  readonly id: string
  readonly nodeId: string
  readonly kind: ConnectorEventKind
  readonly sessionId: string
  readonly seq: number
  readonly title?: string
  readonly text?: string
  readonly turn?: number
  readonly notify?: boolean
  /** Final assistant text of a turn whose earlier messages were streamed or suppressed. */
  readonly final?: { readonly seq: number; readonly text: string }
  readonly createdAt: number
}

/** One option of a relayed user question. */
export interface MeshQuestionOption {
  readonly label: string
  readonly description?: string
}

/** One relayed user question. */
export interface MeshQuestion {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options: readonly MeshQuestionOption[]
  readonly multiSelect: boolean
  readonly approvalIntent: boolean
}

/** Payload for one interactive request that remains authoritative on its node. */
export type InteractionPayload =
  | {
      readonly kind: 'question'
      readonly questions: readonly MeshQuestion[]
    }
  | {
      readonly kind: 'approval'
      readonly toolName: string
      readonly reason?: string
    }

/** Answer selected by the owner; mirrors the DSH question answer shape. */
export interface MeshQuestionAnswer {
  readonly answers: readonly {
    readonly id: string
    readonly selected: readonly string[]
    readonly custom?: string
  }[]
}

/** Outcome returned to a waiting node. */
export type InteractionDecision =
  | { readonly kind: 'question'; readonly answer: MeshQuestionAnswer }
  | {
      readonly kind: 'approval'
      readonly outcome: 'allowed-once' | 'rejected'
    }

/** Node-to-Hub report of an open interactive request. */
export interface InteractionReport {
  readonly nodeId: string
  readonly sessionId: string
  readonly title?: string
  readonly callRef: string
  readonly copyId: string
  readonly payload: InteractionPayload
  readonly createdAt: number
  readonly expiresAt: number
}

/** Current Hub view of an interaction, returned to its owning node. */
export interface InteractionView {
  readonly state: 'open' | 'answered' | 'expired' | 'closed'
  readonly decision?: InteractionDecision
  readonly copyId: string
}

/** Parameters for creating one root session on a selected machine. */
export interface ConnectorCreateRequest {
  readonly requestId: string
  readonly workspaceId?: string
  readonly cwd?: string
  readonly agentPreset?: string
}

/** Result of creating a root session. */
export interface ConnectorCreateResult {
  readonly sessionId: string
}

/** One Telegram media payload downloaded and admitted by the session's Connector. */
export interface ConnectorMedia {
  readonly kind: 'voice' | 'attachment'
  readonly fileId: string
  readonly fileName?: string
  readonly mimeType?: string
  readonly fileSize?: number
  readonly duration?: number
  readonly caption?: string
}

/** One chunk of an outgoing file sent from a Connector to the active Hub. */
export interface HubFileShareChunk {
  readonly transferId: string
  readonly sessionId: string
  readonly name: string
  readonly mimeType?: string
  readonly caption?: string
  readonly index: number
  readonly totalChunks: number
  readonly totalBytes: number
  readonly data: string
}

/** Hub receipt for a file-share chunk; the final chunk carries the Telegram message id. */
export interface HubFileShareResult {
  readonly done: boolean
  readonly messageId?: number
}

/** Result of a prompt admission. */
export interface ConnectorPromptResult {
  readonly accepted: true
  readonly outcome: 'delivered' | 'rejected' | 'unavailable'
  readonly notice?: string
}

/** Result of a stop request. */
export interface ConnectorStopResult {
  readonly stopped: boolean
  readonly notice?: string
}

/** Result of a connector-side question answer. */
export type ConnectorQuestionResult =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly notice: string }

/** RPC methods served by a Connector on every machine. */
export const CONNECTOR_METHODS = [
  'connector.status',
  'connector.list',
  'connector.create',
  'connector.prompt',
  'connector.stop',
] as const

/** RPC methods served by the active Hub. */
export const HUB_METHODS = [
  'hub.events',
  'hub.fileShare',
  'hub.interactionReport',
  'hub.interactionPoll',
  'hub.interactionClose',
  'hub.heartbeat',
] as const

/** One callback action stored in replicated Hub state. */
export type HubAction =
  | { readonly kind: 'select-session'; readonly nodeId: string; readonly sessionId: string }
  | { readonly kind: 'new-machine'; readonly nodeId: string }
  | { readonly kind: 'cluster-add'; readonly nodeId: string }
  | { readonly kind: 'new-workspace'; readonly nodeId: string; readonly workspaceId?: string }
  | {
      readonly kind: 'new-preset'
      readonly nodeId: string
      readonly workspaceId?: string
      readonly agentPreset?: string
    }
  | {
      readonly kind: 'page'
      readonly offset: number
      readonly scope: 'sessions' | 'machines' | 'inbox'
    }

/** Replicated draft of the `/new` wizard. */
export interface NewDraft {
  readonly id: string
  readonly stage: 'machine' | 'workspace' | 'preset' | 'idea' | 'creating'
  readonly nodeId?: string
  readonly workspaceId?: string
  readonly agentPreset?: string
  readonly requestId?: string
  readonly sessionId?: string
  readonly updatedAt: number
}

/** Outbox item replicated before a Telegram send or edit. */
export interface HubOutboxItem {
  readonly id: string
  readonly kind: 'send' | 'edit'
  readonly chatId: number
  readonly threadId?: number
  readonly messageId?: number
  readonly text: string
  /** Pre-rendered Telegram HTML for assistant text and quoted owner prompts. */
  readonly format?: 'html'
  readonly replyMarkup?: InlineKeyboard
  readonly purpose: 'message' | 'card' | 'card-outcome' | 'panel' | 'notice'
  readonly interactionKey?: string
  /** Durable event and part identifiers used for delivery receipts. */
  readonly eventId?: string
  readonly partId?: string
  /** Rejection notices intentionally answer inside a superseded topic. */
  readonly allowSuperseded?: boolean
  readonly priority: number
  readonly createdAt: number
  readonly notBefore?: number
}

/** Delivery state of one outbox item. */
export type HubOutboxStatus = 'pending' | 'sending' | 'sent' | 'unknown' | 'failed'

/** Stored outbox item including its delivery state. */
export interface StoredOutboxItem extends HubOutboxItem {
  readonly status: HubOutboxStatus
  readonly claimedBy?: string
  readonly claimedTerm?: number
  readonly claimedEpoch?: number
  readonly error?: string
  readonly attempts: number
}

/** Replicated interaction record. */
export interface StoredInteraction {
  readonly key: string
  readonly callRef: string
  readonly copyId: string
  readonly nodeId: string
  readonly sessionId: string
  readonly title?: string
  readonly payload: InteractionPayload
  readonly state: 'open' | 'answered' | 'expired' | 'closed'
  readonly decision?: InteractionDecision
  readonly copyIds: readonly string[]
  readonly currentCopyId: string
  readonly selections: Readonly<Record<string, readonly string[]>>
  readonly messageId?: number
  readonly threadId?: number
  readonly createdAt: number
  readonly expiresAt: number
  readonly outcomeText?: string
}

/** Inbox attention item for `/inbox`. */
export interface HubAttention {
  readonly id: string
  readonly kind: 'question' | 'approval' | 'error' | 'unknown'
  readonly nodeId: string
  readonly sessionId?: string
  readonly text: string
  readonly createdAt: number
  readonly resolved?: boolean
}

/** Topic mapping keyed by machine and local session. */
export interface HubTopic {
  readonly nodeId: string
  readonly sessionId: string
  readonly threadId?: number
  readonly title: string
  readonly createdAt: number
  readonly pinnedMessageId?: number
  /** Stream every assistant message and GUI prompt echo; absent or false is completion-only. */
  readonly verbose?: boolean
  /** Persisted creation/pipeline state; absent on committed Raft bindings means active. */
  readonly state?: 'creating' | 'active' | 'unknown' | 'superseded'
  readonly creationRequestId?: string
  /** Emergency journal provenance used for deterministic partition reconciliation. */
  readonly originNodeId?: string
  readonly originPriority?: number
  readonly originSeq?: number
  readonly originCommandId?: string
  /** True once the binding was committed to Raft (or came from a committed base state). */
  readonly committed?: boolean
  /** Groups emergency candidates replayed in one reconciliation batch. */
  readonly reconciliationId?: string
  readonly supersededByThreadId?: number
}

/** Complete replicated Hub state; every mutation is a deterministic command. */
export interface HubState {
  readonly schema: 1
  readonly boundChatId?: number
  readonly boundOwnerId?: number
  readonly telegramFetchOffset?: number
  readonly pendingUpdates: readonly import('../telegram-client.js').TelegramUpdate[]
  readonly consumedUpdateIds: readonly number[]
  readonly pendingEvents: readonly ConnectorEvent[]
  readonly seenEventIds: readonly string[]
  readonly topics: Readonly<Record<string, HubTopic>>
  /** Duplicate partition topics retained as non-authoritative recovery records. */
  readonly supersededTopics: readonly HubTopic[]
  readonly interactions: Readonly<Record<string, StoredInteraction>>
  readonly actions: Readonly<Record<string, HubAction>>
  readonly outbox: readonly StoredOutboxItem[]
  readonly completedOutboxIds: readonly string[]
  readonly attention: readonly HubAttention[]
  readonly drafts: Readonly<Record<string, NewDraft>>
}

/** Initial empty replicated state. */
export function emptyHubState(): HubState {
  return {
    schema: 1,
    pendingUpdates: [],
    consumedUpdateIds: [],
    pendingEvents: [],
    seenEventIds: [],
    topics: {},
    supersededTopics: [],
    interactions: {},
    actions: {},
    outbox: [],
    completedOutboxIds: [],
    attention: [],
    drafts: {},
  }
}

/** Stable topic key. */
export function topicKey(nodeId: string, sessionId: string): string {
  return `${nodeId}\u0000${sessionId}`
}

/** Trim a session title; blank titles are treated as absent. */
export function sessionTitleOf(title: string | undefined): string | undefined {
  const clean = title?.replace(/\s+/g, ' ').trim()
  return clean === undefined || clean === '' ? undefined : clean
}

/** Short readable suffix without the opaque `session-` UUID prefix. */
export function shortSessionId(sessionId: string): string {
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  return bare.slice(0, 8) || 'unknown'
}

/** Human-readable fallback when DSH has not produced a session title yet. */
export function sessionFallbackTitle(sessionId: string): string {
  return `Session ${shortSessionId(sessionId)}`
}

/** Resolve a display label without ever showing the bare `session-` prefix. */
export function sessionDisplayTitle(sessionId: string, title?: string): string {
  return sessionTitleOf(title) ?? sessionFallbackTitle(sessionId)
}

/** Titles that may still be replaced by DSH once a real title exists. */
export function isProvisionalSessionTitle(sessionId: string, title: string): boolean {
  const clean = sessionTitleOf(title)
  return (
    clean === undefined ||
    clean.startsWith('New session') ||
    clean === sessionFallbackTitle(sessionId) ||
    clean === `Session ${sessionId.slice(0, 8)}`
  )
}

/** Stable interaction key. */
export function interactionKey(nodeId: string, callRef: string): string {
  return `${nodeId}\u0000${callRef}`
}

/** One deterministic state-machine command committed through Raft. */
export type HubCommand =
  | {
      readonly type: 'tg.receive'
      readonly updates: readonly TelegramUpdate[]
      readonly nextOffset: number
    }
  | { readonly type: 'tg.consume'; readonly updateIds: readonly number[] }
  | { readonly type: 'events.ingest'; readonly events: readonly ConnectorEvent[] }
  | { readonly type: 'events.consume'; readonly ids: readonly string[] }
  | { readonly type: 'hub.bind'; readonly chatId: number; readonly ownerId: number }
  | { readonly type: 'hub.unbind' }
  | { readonly type: 'topic.bind'; readonly topic: HubTopic }
  | {
      readonly type: 'topic.patch'
      readonly nodeId: string
      readonly sessionId: string
      readonly title?: string
      readonly verbose?: boolean
      readonly pinnedMessageId?: number
    }
  | { readonly type: 'topic.abandon'; readonly nodeId: string; readonly sessionId: string }
  | { readonly type: 'actions.register'; readonly actions: Readonly<Record<string, HubAction>> }
  | { readonly type: 'outbox.enqueue'; readonly items: readonly HubOutboxItem[] }
  | { readonly type: 'outbox.discard'; readonly ids: readonly string[] }
  | {
      readonly type: 'outbox.retarget'
      readonly id: string
      readonly threadId: number
      readonly convertToSend?: boolean
    }
  | {
      readonly type: 'outbox.claim'
      readonly id: string
      readonly nodeId: string
      readonly term: number
      readonly epoch: number
    }
  | {
      readonly type: 'outbox.settle'
      readonly id: string
      readonly status: 'sent' | 'unknown' | 'failed' | 'pending'
      readonly messageId?: number
      readonly error?: string
      readonly notBefore?: number
    }
  | {
      readonly type: 'outbox.recover'
      readonly nodeId: string
      readonly term: number
      readonly epoch: number
      /** Emergency ownership retries notifications with an unknown outcome. */
      readonly retryUnknown?: boolean
    }
  | { readonly type: 'attention.add'; readonly item: HubAttention }
  | { readonly type: 'attention.resolve'; readonly id: string }
  | {
      readonly type: 'interaction.report'
      readonly report: InteractionReport
      readonly threadId?: number
      readonly title?: string
    }
  | {
      readonly type: 'interaction.decide'
      readonly nodeId: string
      readonly callRef: string
      readonly decision: InteractionDecision
      readonly outcomeText: string
    }
  | {
      readonly type: 'interaction.close'
      readonly nodeId: string
      readonly callRef: string
      readonly state: 'closed' | 'expired'
      readonly outcomeText: string
    }
  | {
      readonly type: 'interaction.selection'
      readonly nodeId: string
      readonly callRef: string
      readonly copyId: string
      readonly questionIndex: number
      readonly optionIndex: number
    }
  | {
      readonly type: 'interaction.done'
      readonly nodeId: string
      readonly callRef: string
      readonly copyId: string
    }
  | { readonly type: 'draft.set'; readonly key: string; readonly draft?: NewDraft }
