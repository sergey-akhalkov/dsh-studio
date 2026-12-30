/** Active elected Hub: single Telegram poller, replicated state driver and outbox sender. */

import { randomUUID } from 'node:crypto'
import { MeshRpcError } from '@dsh-studio/mesh-core'
import {
  formatOwnerQuote,
  formatTelegramHtml,
  isParseEntitiesError,
  splitFormattedHtml,
  stripTelegramHtml,
  trimFormattedHtml,
} from '../format.js'
import { MAX_OUTBOUND_FILE_BYTES, sanitizeFileName } from '../media.js'
import type { BridgeLogger } from '../surfaces.js'
import {
  type InlineKeyboard,
  type TelegramCallbackQuery,
  type TelegramChatMember,
  TelegramError,
  type TelegramFileUpload,
  type TelegramMessage,
  type TelegramUpdate,
} from '../telegram-client.js'
import type { EventRecoveryStore } from './event-recovery.js'
import {
  actionToken,
  classifyHubCallback,
  classifyHubMessage,
  findInteraction,
  type HubCallbackAction,
  type HubMessageAction,
  type MachineView,
  renderInboxPanel,
  renderInteractionOutcome,
  renderMachinesPanel,
  renderNewMachines,
  renderNewPresets,
  renderNewWorkspaces,
  renderSessionsPanel,
} from './hub-router.js'
import { DRAFT_KEY, describeAnswer, renderInteractionCard } from './model.js'
import {
  type ConnectorEvent,
  type ConnectorMedia,
  type ConnectorPromptResult,
  type ConnectorStatus,
  type HubAction,
  type HubAttention,
  type HubCommand,
  type HubFileShareResult,
  type HubOutboxItem,
  type HubState,
  type HubTopic,
  type InteractionDecision,
  type InteractionReport,
  type InteractionView,
  interactionKey,
  type MeshSessionRow,
  type NewDraft,
  type StoredInteraction,
  type StoredOutboxItem,
  sessionDisplayTitle,
  sessionFallbackTitle,
  sessionTitleOf,
  topicKey,
} from './protocol.js'

const MAX_TEXT = 3900
const SILENT_TURN_TEXT = '✅ Turn completed without assistant text.'
const SILENT_TURN_NOTICE_INTERVAL_MS = 30_000
const OWNER_PROMPT_SEEN_REACTION = '👀'
const OWNER_PROMPT_DONE_REACTION = '👍'
const OWNER_PROMPT_FAILED_REACTION = '🤔'

/** Raised when this process no longer owns a valid leader lease. */
export class LeaderFencedError extends Error {
  constructor(message = 'the Hub lost its leader lease') {
    super(message)
    this.name = 'LeaderFencedError'
  }
}

/** Raised when a topic creation previously had an unknown outcome and must not be retried blindly. */
export class TopicCreationPendingError extends Error {
  constructor(
    message = 'the topic creation outcome is unknown; reconciliation is required before retrying',
  ) {
    super(message)
    this.name = 'TopicCreationPendingError'
  }
}

/** Minimal leader-lease surface supplied by the consensus runtime. */
export interface HubLeadership {
  isActiveLeader(): boolean
  /** Current fencing lease; a changed epoch or term invalidates earlier I/O. */
  activeLease(): { readonly term: number; readonly epoch: number } | undefined
  term(): number
  /** Capability emergency mode for disclosure and notification retry semantics. */
  emergency?(): boolean
  /** Emergency ownership may retry notifications whose outcome is unknown. */
  retryUnknownOutbox?(): boolean
  ownerNodeId?(): string | null
  returning?(): boolean
  /** Called after this lease token has recovered stale outbox claims. */
  onLeaseRecovered?(): void
}

/** Commit a deterministic Hub command through Raft. */
export interface HubProposer {
  propose(command: HubCommand): Promise<unknown>
}

/** Authenticated peer RPC; calls to the local node are routed in-process by the runtime. */
export interface HubPeers {
  call<T>(
    nodeId: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
  nodeIds(): readonly string[]
  readonly localNodeId: string
}

/** Narrow Telegram client surface used by the Hub. */
export interface HubTelegram {
  getMe(): Promise<{ readonly id: number; readonly username?: string }>
  getChatMemberCount(chatId: number): Promise<number>
  getChatMember(chatId: number, userId: number): Promise<TelegramChatMember>
  getUpdates(
    offset: number | undefined,
    timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]>
  sendMessage(
    chatId: number,
    text: string,
    options?: {
      readonly threadId?: number
      readonly replyMarkup?: InlineKeyboard | null
      readonly parseMode?: 'HTML'
    },
  ): Promise<TelegramMessage>
  sendFile?(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage>
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options?: { readonly replyMarkup?: InlineKeyboard | null },
  ): Promise<boolean>
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>
  sendChatAction?(chatId: number, threadId?: number): Promise<boolean>
  pinChatMessage?(
    chatId: number,
    messageId: number,
    disableNotification?: boolean,
  ): Promise<boolean>
  unpinChatMessage?(chatId: number, messageId?: number): Promise<boolean>
  setMessageReaction?(chatId: number, messageId: number, emoji: string | null): Promise<boolean>
  createForumTopic(chatId: number, name: string): Promise<{ readonly message_thread_id: number }>
  editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean>
}

/** Hub configuration shared by every candidate through the replicated state. */
export interface HubOptions {
  readonly nodeId: string
  readonly ownerId: number
  readonly chatId: number
  readonly pollTimeoutSec?: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly logger?: BridgeLogger
  readonly state: HubStateView
  readonly leadership: HubLeadership
  readonly proposer: HubProposer
  readonly peers: HubPeers
  readonly telegram: HubTelegram
  readonly recovery?: EventRecoveryStore
  /** Automatic LAN cluster enrollment; absent when only static membership is available. */
  readonly cluster?: {
    add(nodeId: string): Promise<string>
  }
}

export interface HubStateView {
  readonly state: HubState
}

interface RetryState {
  readonly attempts: number
  readonly nextAt: number
}

interface PendingFileShare {
  readonly sessionId: string
  readonly title?: string
  readonly name: string
  readonly mimeType?: string
  readonly caption?: string
  readonly totalChunks: number
  readonly totalBytes: number
  readonly threadId: number
  readonly chunks: (Buffer | undefined)[]
  lastActivityAt: number
}

const MAX_FILE_SHARE_CHUNKS = 200
const MAX_FILE_SHARE_RAW_CHUNK = 512 * 1024
const PENDING_FILE_SHARE_TTL_MS = 5 * 60_000
const MAX_PENDING_FILE_SHARES = 8
const MAX_PENDING_FILE_SHARE_BYTES = 128 * 1024 * 1024

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error)
    return String((error as { message?: unknown }).message)
  return 'unknown error'
}

function isTransient(error: unknown): boolean {
  if (error instanceof LeaderFencedError) return false
  const code = errorCode(error) ?? ''
  return /network|timeout|aborted|server|unavailable|temporar|transport|connector-error|not-leader|no-leader|not-ready|gateway\/(internal|unavailable)/i.test(
    `${code} ${messageOf(error)}`,
  )
}

function shortError(error: unknown): string {
  return messageOf(error)
    .replace(/https?:\/\/\S+/g, '[url]')
    .slice(0, 200)
}

function safeThread(update: TelegramUpdate): number | undefined {
  return update.message?.message_thread_id ?? update.callback_query?.message?.message_thread_id
}

function safeChat(update: TelegramUpdate): number | undefined {
  return update.message?.chat.id ?? update.callback_query?.message?.chat.id
}

function requestBase(update: TelegramUpdate, prefix: string): string {
  const messageId =
    update.message?.message_id ?? update.callback_query?.message?.message_id ?? update.update_id
  const chatId = Math.abs(safeChat(update) ?? 0)
  return `${prefix}-${chatId}-${messageId}-${update.update_id}`
}

/** The Hub runs on every candidate but only does I/O and commits while its lease is Active. */
export class Hub {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly pollTimeoutSec: number
  private running = false
  private stopping = false
  private botId: number | undefined
  private botUsername: string | undefined
  private verifiedAudienceTerm: number | undefined
  private verifiedAudienceAt = 0
  private recoveredToken: string | undefined
  private botCheckedTerm: number | undefined
  private readonly retries = new Map<number, RetryState>()
  private readonly topicCreations = new Map<string, Promise<HubTopic>>()
  private readonly activePolls = new Set<AbortController>()
  private readonly offeredCandidates = new Set<string>()
  // Completed outbox ids are never re-enqueued; each Hub process needs a fresh offer id.
  private readonly offerStream = randomUUID()
  private readonly acceptedTurnEnds = new Map<string, number>()
  private readonly notifiedTurnEnds = new Map<string, number>()
  private readonly ownerPromptMessages = new Map<string, number[]>()
  private readonly pendingFileShares = new Map<string, PendingFileShare>()
  private silentBacklogPruned = false
  private topicTitlesRefreshing = false
  private lastTopicTitleRefreshAt = 0
  private currentLeaseToken: string | undefined
  private conflictUntil: number | undefined
  private lastConflictAt: number | undefined
  private lastRecoveryError: string | undefined

  constructor(private readonly options: HubOptions) {
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.pollTimeoutSec = Math.min(10, Math.max(1, options.pollTimeoutSec ?? 5))
  }

  private get state(): HubState {
    return this.options.state.state
  }

  private get term(): number {
    return this.options.leadership.term()
  }

  private active(): boolean {
    return this.options.leadership.isActiveLeader()
  }

  private retryUnknownOutbox(): boolean {
    return this.options.leadership.retryUnknownOutbox?.() === true
  }

  private recordRecoveryError(error: unknown): void {
    this.lastRecoveryError = shortError(error)
    this.options.logger?.warn(`telegram mesh hub recovery: ${this.lastRecoveryError}`)
  }

  private currentLease(): { readonly term: number; readonly epoch: number } | undefined {
    return this.options.leadership.activeLease()
  }

  private trackLeaseChange(): void {
    const lease = this.active() ? this.currentLease() : undefined
    const token = lease === undefined ? undefined : `${lease.term}:${lease.epoch}`
    if (token === this.currentLeaseToken) return
    this.currentLeaseToken = token
    if (this.pendingFileShares.size > 0) this.pendingFileShares.clear()
  }

  /** Observable Telegram conflict backoff state. */
  conflictState(): {
    readonly active: boolean
    readonly lastConflictAt?: number
    readonly retryAt?: number
  } {
    const now = this.now()
    return {
      active: this.conflictUntil !== undefined && now < this.conflictUntil,
      ...(this.lastConflictAt === undefined ? {} : { lastConflictAt: this.lastConflictAt }),
      ...(this.conflictUntil === undefined ? {} : { retryAt: this.conflictUntil }),
    }
  }

  /** Diagnostics including emergency mode, ownership and recovery state. */
  status(): {
    readonly nodeId: string
    readonly active: boolean
    readonly emergency: boolean
    readonly ownerNodeId: string | null
    readonly returning: boolean
    readonly conflict: ReturnType<Hub['conflictState']>
    readonly recoveryError?: string
  } {
    return {
      nodeId: this.options.nodeId,
      active: this.active(),
      emergency: this.options.leadership.emergency?.() === true,
      ownerNodeId: this.options.leadership.ownerNodeId?.() ?? this.options.nodeId,
      returning: this.options.leadership.returning?.() === true,
      conflict: this.conflictState(),
      ...(this.lastRecoveryError === undefined ? {} : { recoveryError: this.lastRecoveryError }),
    }
  }

  private assertActive(): string {
    if (!this.active()) throw new LeaderFencedError()
    const lease = this.options.leadership.activeLease()
    if (lease === undefined) throw new LeaderFencedError()
    return `${lease.term}:${lease.epoch}`
  }

  /** Run one Telegram call only with a valid lease before AND after it. */
  private async gated<T>(call: () => Promise<T>): Promise<T> {
    const before = this.assertActive()
    const result = await call()
    const after = this.assertActive()
    if (before !== after)
      throw new LeaderFencedError('the leader lease changed during Telegram I/O')
    return result
  }

  private async propose(command: HubCommand): Promise<void> {
    const before = this.assertActive()
    await this.options.proposer.propose(command)
    const after = this.assertActive()
    if (before !== after)
      throw new LeaderFencedError('the leader lease changed while committing state')
  }

  /** Start the poll/work loops; the process may be a follower for any time. */
  start(): void {
    if (this.running) return
    this.running = true
    this.stopping = false
    void this.pollLoop()
    void this.workLoop()
  }

  /** Fence all in-flight Telegram requests and stop the loops. */
  stop(): void {
    this.stopping = true
    this.running = false
    this.pendingFileShares.clear()
    for (const controller of this.activePolls)
      controller.abort(new LeaderFencedError('hub stopped'))
    this.activePolls.clear()
  }

  private async pollLoop(): Promise<void> {
    let backoff = 0
    while (this.running && !this.stopping) {
      if (!this.active()) {
        await this.sleep(120)
        continue
      }
      if (this.conflictUntil !== undefined && this.now() < this.conflictUntil) {
        await this.sleep(Math.min(1000, Math.max(10, this.conflictUntil - this.now())))
        continue
      }
      const controller = new AbortController()
      this.activePolls.add(controller)
      const leaseWatch = setInterval(() => {
        if (!this.active()) controller.abort(new LeaderFencedError())
      }, 40)
      leaseWatch.unref?.()
      try {
        const pollLease = this.assertActive()
        await this.ensureBotIdentity()
        const offset = this.state.telegramFetchOffset
        const updates = await this.options.telegram.getUpdates(
          offset,
          this.pollTimeoutSec,
          controller.signal,
        )
        if (updates.length === 0) {
          backoff = 0
          this.conflictUntil = undefined
          continue
        }
        if (this.assertActive() !== pollLease) throw new LeaderFencedError()
        const nextOffset = Math.max(...updates.map((update) => update.update_id)) + 1
        await this.propose({ type: 'tg.receive', updates, nextOffset })
        backoff = 0
        this.conflictUntil = undefined
      } catch (error) {
        if (error instanceof LeaderFencedError || !this.active()) {
          clearInterval(leaseWatch)
          this.activePolls.delete(controller)
          activePollsCleanup(this.activePolls, controller)
          if (!this.stopping) await this.sleep(120)
          continue
        }
        if (error instanceof TelegramError && error.code === 'unauthorized') {
          this.options.logger?.warn('telegram mesh hub: bot token rejected; polling paused')
          backoff = Math.min(30_000, backoff === 0 ? 5_000 : backoff * 2)
        } else if (error instanceof TelegramError && error.code === 'rate-limited') {
          backoff = error.retryAfterMs ?? 5_000
        } else if (error instanceof TelegramError && error.code === 'conflict') {
          this.options.logger?.warn('telegram mesh hub: another consumer polls this bot; waiting')
          backoff = Math.max(2_000, backoff * 2 || 2_000)
          this.lastConflictAt = this.now()
          this.conflictUntil = this.now() + backoff
        } else {
          backoff = Math.min(10_000, backoff === 0 ? 500 : backoff * 2)
        }
        await this.sleep(backoff)
      } finally {
        clearInterval(leaseWatch)
        this.activePolls.delete(controller)
      }
    }
  }

  private async workLoop(): Promise<void> {
    while (this.running && !this.stopping) {
      let worked = false
      this.trackLeaseChange()
      if (this.pendingFileShares.size > 0) this.prunePendingFileShares()
      try {
        if (this.active()) {
          this.assertActive()
          await this.recoverNewTerm()
          if (!this.topicTitlesRefreshing && this.now() - this.lastTopicTitleRefreshAt >= 30_000) {
            this.lastTopicTitleRefreshAt = this.now()
            this.topicTitlesRefreshing = true
            void this.syncTopicTitles()
              .catch((error: unknown) => {
                if (!(error instanceof LeaderFencedError)) {
                  this.options.logger?.warn(
                    `telegram mesh hub: could not refresh topic titles: ${shortError(error)}`,
                  )
                }
              })
              .finally(() => {
                this.topicTitlesRefreshing = false
              })
          }
          if (!this.silentBacklogPruned) {
            await this.discardSilentTurnBacklog()
            this.silentBacklogPruned = true
          }
          const ready = await this.prepareAudience()
          if (ready) await this.expireInteractions()
          if (await this.processOneUpdate()) worked = true
          if (ready && (await this.processOneEvent())) worked = true
          if (ready && (await this.flushOneOutbox())) worked = true
        }
      } catch (error) {
        if (!(error instanceof LeaderFencedError)) {
          this.options.logger?.warn(`telegram mesh hub work failed: ${shortError(error)}`)
        }
      }
      await this.sleep(worked ? 15 : 120)
    }
  }

  private async recoverNewTerm(): Promise<void> {
    this.assertActive()
    const lease = this.options.leadership.activeLease()
    if (lease === undefined) throw new LeaderFencedError()
    const token = `${lease.term}:${lease.epoch}`
    if (this.recoveredToken === token) return
    this.pendingFileShares.clear()
    this.trackLeaseChange()
    const retryUnknown = this.retryUnknownOutbox()
    const staleSending = this.state.outbox.filter(
      (item) =>
        item.status === 'sending' &&
        (item.claimedBy !== this.options.nodeId ||
          item.claimedTerm !== lease.term ||
          item.claimedEpoch !== lease.epoch),
    )
    await this.propose({
      type: 'outbox.recover',
      nodeId: this.options.nodeId,
      term: lease.term,
      epoch: lease.epoch,
      ...(retryUnknown ? { retryUnknown: true } : {}),
    })
    if (!retryUnknown) {
      for (const item of staleSending)
        this.recordOutboxSettlement(item, 'unknown', undefined, lease)
    }
    this.recoveredToken = token
    this.retries.clear()
    this.options.leadership.onLeaseRecovered?.()
  }

  private async ensureBotIdentity(): Promise<{ id: number; username?: string }> {
    if (this.botCheckedTerm === this.term && this.botId !== undefined) {
      return {
        id: this.botId,
        ...(this.botUsername === undefined ? {} : { username: this.botUsername }),
      }
    }
    const me = await this.gated(() => this.options.telegram.getMe())
    this.botId = me.id
    this.botUsername = me.username
    this.botCheckedTerm = this.term
    return me
  }

  /** Verify private two-member audience; transient failures keep delivery closed. */
  private async verifyAudience(): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      const me = await this.ensureBotIdentity()
      const count = await this.gated(() =>
        this.options.telegram.getChatMemberCount(this.options.chatId),
      )
      if (count !== 2)
        return {
          ok: false,
          reason: `group must contain exactly the owner and the bot (currently ${count})`,
        }
      const owner = await this.gated(() =>
        this.options.telegram.getChatMember(this.options.chatId, this.options.ownerId),
      )
      if (!['member', 'administrator', 'creator'].includes(owner.status)) {
        return { ok: false, reason: 'owner is not a member of the configured group' }
      }
      const bot = await this.gated(() =>
        this.options.telegram.getChatMember(this.options.chatId, me.id),
      )
      if (bot.status !== 'administrator' && bot.status !== 'creator') {
        return { ok: false, reason: 'bot is not an administrator of the group' }
      }
      return { ok: true }
    } catch (error) {
      if (error instanceof LeaderFencedError) throw error
      return { ok: false, reason: shortError(error) }
    }
  }

  private async prepareAudience(): Promise<boolean> {
    if (
      this.state.boundChatId !== this.options.chatId ||
      this.state.boundOwnerId !== this.options.ownerId
    )
      return false
    if (this.verifiedAudienceTerm === this.term && this.now() - this.verifiedAudienceAt < 60_000)
      return true
    const checked = await this.verifyAudience()
    if (!checked.ok) {
      this.options.logger?.warn(`telegram mesh hub: delivery gated: ${checked.reason}`)
      return false
    }
    this.verifiedAudienceTerm = this.term
    this.verifiedAudienceAt = this.now()
    return true
  }

  private async sendDirect(text: string, threadId?: number): Promise<void> {
    if (!this.active()) return
    await this.gated(() =>
      this.options.telegram.sendMessage(this.options.chatId, text.slice(0, 4096), {
        ...(threadId === undefined ? {} : { threadId }),
      }),
    ).catch(() => undefined)
  }

  private async answerCallback(id: string, text?: string): Promise<void> {
    if (!this.active()) return
    await this.gated(() => this.options.telegram.answerCallbackQuery(id, text)).catch(
      () => undefined,
    )
  }

  private async connectorCall<T>(
    nodeId: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number },
  ): Promise<T> {
    return await this.options.peers.call<T>(nodeId, method, params, options)
  }

  /** Fetch peer status and sessions concurrently; offline machines remain visible as offline. */
  private async machineViews(includeSessions: boolean): Promise<MachineView[]> {
    const ids = this.options.peers.nodeIds()
    const results = await Promise.allSettled(
      ids.map(async (nodeId) => {
        const status = await withTimeout(
          this.connectorCall<ConnectorStatus>(nodeId, 'connector.status', {}),
          2500,
        )
        let sessions: readonly MeshSessionRow[] | undefined
        if (includeSessions) {
          const listed = await withTimeout(
            this.connectorCall<{ sessions: readonly MeshSessionRow[] }>(
              nodeId,
              'connector.list',
              {},
            ),
            3500,
          )
          sessions = listed.sessions
        }
        return {
          nodeId,
          label: status.label || nodeId,
          online: true,
          status,
          ...(sessions === undefined ? {} : { sessions }),
        } satisfies MachineView
      }),
    )
    return ids.map((nodeId, index) => {
      const result = results[index]
      if (result?.status === 'fulfilled') return result.value
      const reason = result?.status === 'rejected' ? shortError(result.reason) : 'unavailable'
      return { nodeId, label: nodeId, online: false, error: reason }
    })
  }

  private async enqueue(items: readonly HubOutboxItem[]): Promise<void> {
    if (items.length === 0) return
    this.recordOutboxParts(items)
    await this.propose({ type: 'outbox.enqueue', items })
  }

  private recordOutboxParts(items: readonly HubOutboxItem[]): void {
    const recovery = this.options.recovery
    if (recovery === undefined) return
    for (const item of items) {
      if (item.eventId === undefined || item.partId === undefined) continue
      try {
        recovery.recordPart({
          partId: item.partId,
          eventId: item.eventId,
          state: 'pending',
          updatedAt: this.now(),
        })
      } catch (error) {
        this.recordRecoveryError(error)
      }
    }
  }

  private allowTurnEnd(kind: 'accepted' | 'notified', key: string): boolean {
    const marks = kind === 'accepted' ? this.acceptedTurnEnds : this.notifiedTurnEnds
    const now = this.now()
    const previous = marks.get(key)
    if (previous !== undefined && now - previous < SILENT_TURN_NOTICE_INTERVAL_MS) return false
    marks.set(key, now)
    return true
  }

  private async discardSilentTurnBacklog(): Promise<void> {
    const notices = this.state.outbox.filter(
      (item) => item.kind === 'send' && item.text === SILENT_TURN_TEXT,
    )
    if (notices.length <= 1) return
    const latest = notices.reduce((keep, item) => (item.createdAt > keep.createdAt ? item : keep))
    const ids = notices.filter((item) => item.id !== latest.id).map((item) => item.id)
    if (ids.length > 0) await this.propose({ type: 'outbox.discard', ids })
  }

  /**
   * Show newly discovered PCs to the owner as buttons. Only the active, bound Hub
   * offers a candidate, and each candidate is offered once per leadership process.
   */
  async offerClusterCandidates(
    candidates: readonly { readonly nodeId: string; readonly label: string }[],
  ): Promise<readonly string[]> {
    if (!this.active() || this.state.boundChatId !== this.options.chatId) return []
    const members = new Set(this.options.peers.nodeIds())
    const seen = new Set<string>()
    const fresh = candidates.filter((candidate) => {
      if (
        candidate.nodeId === this.options.nodeId ||
        members.has(candidate.nodeId) ||
        this.offeredCandidates.has(candidate.nodeId) ||
        seen.has(candidate.nodeId)
      ) {
        return false
      }
      seen.add(candidate.nodeId)
      return true
    })
    if (fresh.length === 0) return []
    const actions: Record<string, HubAction> = {}
    const rows: { readonly text: string; readonly callback_data: string }[][] = []
    for (const candidate of fresh) {
      const action: HubAction = { kind: 'cluster-add', nodeId: candidate.nodeId }
      const token = actionToken(action)
      actions[token] = action
      rows.push([
        {
          text: `➕ ${candidate.label.slice(0, 40)}`,
          callback_data: `act:${token}`,
        },
      ])
    }
    await this.registerActions(actions)
    const lines = [
      '🖥 Found PCs with the Telegram plugin on the LAN:',
      ...fresh.map((candidate) => `• ${candidate.label} (${candidate.nodeId})`),
      '',
      'Select the PCs to add to this cluster.',
    ]
    await this.enqueueMessage(
      `cluster-offer:${fresh
        .map((candidate) => candidate.nodeId)
        .sort()
        .join(',')}:${this.offerStream}`,
      lines.join('\n'),
      { priority: 0, replyMarkup: rows },
    )
    for (const candidate of fresh) this.offeredCandidates.add(candidate.nodeId)
    return fresh.map((candidate) => candidate.nodeId)
  }

  private messageItem(
    id: string,
    text: string,
    options: {
      readonly threadId?: number
      readonly replyMarkup?: InlineKeyboard
      readonly priority?: number
      readonly purpose?: HubOutboxItem['purpose']
      readonly interactionKey?: string
      readonly format?: HubOutboxItem['format']
      readonly eventId?: string
      readonly partId?: string
      readonly allowSuperseded?: boolean
    } = {},
  ): HubOutboxItem {
    return {
      id,
      kind: 'send',
      chatId: this.options.chatId,
      text,
      purpose: options.purpose ?? 'message',
      priority: options.priority ?? 1,
      createdAt: this.now(),
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
      ...(options.interactionKey === undefined ? {} : { interactionKey: options.interactionKey }),
      ...(options.format === undefined ? {} : { format: options.format }),
      ...(options.eventId === undefined ? {} : { eventId: options.eventId }),
      ...(options.partId === undefined ? {} : { partId: options.partId }),
      ...(options.allowSuperseded === true ? { allowSuperseded: true } : {}),
    }
  }

  private async enqueueMessage(
    id: string,
    text: string,
    options: Parameters<Hub['messageItem']>[2] = {},
  ): Promise<void> {
    if (this.state.boundChatId !== this.options.chatId) return
    await this.enqueue([this.messageItem(id, text, options)])
  }

  private async registerActions(actions: Readonly<Record<string, HubAction>>): Promise<void> {
    if (Object.keys(actions).length === 0) return
    await this.propose({ type: 'actions.register', actions })
  }

  private async updateTopicTitle(topic: HubTopic, title: string): Promise<HubTopic> {
    const current = this.state.topics[topicKey(topic.nodeId, topic.sessionId)] ?? topic
    const threadId = current.threadId
    if (threadId === undefined || current.title === title) return current
    try {
      await this.gated(() =>
        this.options.telegram.editForumTopic(
          this.options.chatId,
          threadId,
          topicName(current.nodeId, title),
        ),
      )
    } catch (error) {
      if (error instanceof LeaderFencedError) throw error
      return current
    }
    const key = topicKey(topic.nodeId, topic.sessionId)
    await this.propose({
      type: 'topic.patch',
      nodeId: current.nodeId,
      sessionId: current.sessionId,
      title,
    })
    const updated: HubTopic = { ...(this.state.topics[key] ?? current), title }
    return updated
  }

  private async syncTopicTitles(): Promise<void> {
    const topics = Object.values(this.state.topics).filter((topic) => topic.threadId !== undefined)
    if (topics.length === 0) return
    for (const topic of topics) {
      const oldFallback = `Session ${topic.sessionId.slice(0, 8)}`
      if (sessionTitleOf(topic.title) === undefined || topic.title === oldFallback) {
        await this.updateTopicTitle(topic, sessionFallbackTitle(topic.sessionId))
      }
    }
    for (const topic of topics) {
      try {
        const resolved = await withTimeout(
          this.connectorCall<{ readonly title?: string }>(topic.nodeId, 'connector.title', {
            sessionId: topic.sessionId,
          }),
          3000,
        )
        const actual = sessionTitleOf(resolved.title)
        const current = this.state.topics[topicKey(topic.nodeId, topic.sessionId)]
        if (actual !== undefined && current !== undefined && actual !== current.title) {
          await this.updateTopicTitle(current, actual)
        }
      } catch {}
    }
  }

  private topicByThread(threadId: number): HubTopic | undefined {
    return Object.values(this.state.topics).find(
      (topic) => topic.threadId === threadId && topic.state !== 'superseded',
    )
  }

  private threadOf(topic: HubTopic): number {
    if (topic.threadId === undefined)
      throw new Error(`topic ${topic.nodeId}:${topic.sessionId} is not bound to a thread`)
    return topic.threadId
  }

  private async pinTopicMessage(topic: HubTopic, messageId: number): Promise<void> {
    const telegram = this.options.telegram
    const pin = telegram.pinChatMessage
    if (pin === undefined) return
    const current = this.state.topics[topicKey(topic.nodeId, topic.sessionId)] ?? topic
    if (current.pinnedMessageId === messageId) return
    try {
      const pinned = await this.gated(() =>
        pin.call(telegram, this.options.chatId, messageId, true),
      )
      if (!pinned) return
      const previous = current.pinnedMessageId
      const unpin = telegram.unpinChatMessage
      if (previous !== undefined && previous !== messageId && unpin !== undefined) {
        await this.gated(() => unpin.call(telegram, this.options.chatId, previous)).catch(
          (error: unknown) => {
            if (error instanceof LeaderFencedError) throw error
          },
        )
      }
      await this.propose({
        type: 'topic.patch',
        nodeId: current.nodeId,
        sessionId: current.sessionId,
        pinnedMessageId: messageId,
      })
    } catch (error) {
      if (error instanceof LeaderFencedError) throw error
      this.options.logger?.warn(
        `telegram mesh hub: could not pin the owner message: ${shortError(error)}`,
      )
    }
  }

  private async setOwnerReaction(messageId: number, emoji: string | null): Promise<void> {
    const telegram = this.options.telegram
    const react = telegram.setMessageReaction
    if (react === undefined) return
    try {
      await this.gated(() => react.call(telegram, this.options.chatId, messageId, emoji))
    } catch (error) {
      if (error instanceof LeaderFencedError) throw error
      this.options.logger?.warn(
        `telegram mesh hub: could not update the prompt reaction: ${shortError(error)}`,
      )
    }
  }

  private async settleOwnerPrompt(key: string, emoji: string): Promise<void> {
    const queue = this.ownerPromptMessages.get(key)
    if (queue === undefined || queue.length === 0) return
    const messageId = queue.shift()
    if (queue.length === 0) this.ownerPromptMessages.delete(key)
    if (messageId !== undefined) await this.setOwnerReaction(messageId, emoji)
  }

  private async ensureTopic(nodeId: string, sessionId: string, title?: string): Promise<HubTopic> {
    const key = topicKey(nodeId, sessionId)
    const normalized = sessionTitleOf(title)
    const existing = this.state.topics[key]
    if (existing?.threadId !== undefined) {
      if (normalized !== undefined && normalized !== existing.title) {
        return await this.updateTopicTitle(existing, normalized)
      }
      return existing
    }
    if (existing !== undefined && (existing.state === 'creating' || existing.state === 'unknown')) {
      throw new TopicCreationPendingError(
        `topic creation for ${nodeId}:${sessionId} has an unknown outcome; not retrying blindly`,
      )
    }
    const pending = this.topicCreations.get(key)
    if (pending !== undefined) return await pending
    const creation = (async () => {
      this.assertActive()
      const displayTitle = sessionDisplayTitle(sessionId, title)
      const labelTitle = topicName(nodeId, displayTitle)
      const marker: HubTopic = {
        nodeId,
        sessionId,
        title: displayTitle,
        createdAt: this.now(),
        state: 'creating',
        creationRequestId: `${this.options.nodeId}:${nodeId}:${sessionId}:${randomUUID()}`,
      }
      await this.propose({ type: 'topic.bind', topic: marker })
      const afterMarker = this.state.topics[key]
      if (afterMarker?.threadId !== undefined) return afterMarker
      let created: { readonly message_thread_id: number }
      try {
        created = await this.gated(() =>
          this.options.telegram.createForumTopic(this.options.chatId, labelTitle),
        )
      } catch (error) {
        if (error instanceof LeaderFencedError) throw error
        const unknown = error instanceof TelegramError && error.code === 'unknown-creation'
        if (unknown) {
          await this.propose({
            type: 'topic.bind',
            topic: { ...marker, state: 'unknown' },
          }).catch((persistError: unknown) => {
            this.options.logger?.warn(
              `telegram mesh hub: could not persist unknown topic creation: ${shortError(persistError)}`,
            )
          })
        } else {
          await this.propose({ type: 'topic.abandon', nodeId, sessionId }).catch(
            (persistError: unknown) => {
              this.options.logger?.warn(
                `telegram mesh hub: could not clear failed topic creation: ${shortError(persistError)}`,
              )
            },
          )
        }
        throw error
      }
      this.assertActive()
      const topic: HubTopic = {
        nodeId,
        sessionId,
        threadId: created.message_thread_id,
        title: displayTitle,
        createdAt: this.now(),
        state: 'active',
      }
      await this.propose({ type: 'topic.bind', topic })
      const resolved = this.state.topics[key]
      return resolved?.threadId !== undefined ? resolved : topic
    })()
    this.topicCreations.set(key, creation)
    try {
      return await creation
    } finally {
      if (this.topicCreations.get(key) === creation) this.topicCreations.delete(key)
    }
  }

  private helperContext() {
    const bound =
      this.state.boundChatId === this.options.chatId &&
      this.state.boundOwnerId === this.options.ownerId
    return {
      ownerId: this.options.ownerId,
      chatId: this.options.chatId,
      ...(bound ? { boundChatId: this.state.boundChatId } : {}),
      ...(bound ? { boundOwnerId: this.state.boundOwnerId } : {}),
      ...(this.botId === undefined ? {} : { botId: this.botId }),
      ...(this.botUsername === undefined ? {} : { botUsername: this.botUsername }),
      state: this.state,
    }
  }

  private classifyUpdate(
    update: TelegramUpdate,
  ): HubMessageAction | HubCallbackAction | { kind: 'membership' } | { kind: 'none' } {
    if (update.message !== undefined)
      return classifyHubMessage(update.message, this.helperContext())
    if (update.callback_query !== undefined)
      return classifyHubCallback(update.callback_query, this.helperContext())
    if (update.chat_member !== undefined || update.my_chat_member !== undefined)
      return { kind: 'membership' }
    return { kind: 'none' }
  }

  private targetOf(update: TelegramUpdate): string | undefined {
    const action = this.classifyUpdate(update)
    if (
      'nodeId' in action &&
      'sessionId' in action &&
      action.nodeId !== undefined &&
      action.sessionId !== undefined
    ) {
      return `${action.nodeId}:${action.sessionId}`
    }
    if ('kind' in action && action.kind === 'reply') return undefined
    const thread = safeThread(update)
    return thread === undefined ? undefined : `thread:${thread}`
  }

  /** Process one pending update; returns false when none is ready. */
  private async processOneUpdate(): Promise<boolean> {
    if (!this.active()) return false
    const readyAudience = this.verifiedAudienceTerm === this.term
    const pending = [...this.state.pendingUpdates].sort((a, b) => a.update_id - b.update_id)
    if (pending.length === 0) return false
    const blocked = new Set<string>()
    const now = this.now()
    for (const update of pending) {
      this.assertActive()
      const target = this.targetOf(update)
      if (target !== undefined && blocked.has(target)) continue
      const action = this.classifyUpdate(update)
      if (
        action.kind !== 'start' &&
        action.kind !== 'membership' &&
        action.kind !== 'ignore' &&
        action.kind !== 'unknown' &&
        !readyAudience
      ) {
        continue
      }
      const retry = this.retries.get(update.update_id)
      if (retry !== undefined && retry.nextAt > now) {
        if (target !== undefined) blocked.add(target)
        continue
      }
      try {
        await this.processUpdate(update, action)
        await this.propose({ type: 'tg.consume', updateIds: [update.update_id] })
        this.retries.delete(update.update_id)
        return true
      } catch (error) {
        if (error instanceof LeaderFencedError) throw error
        const attempts = (retry?.attempts ?? 0) + 1
        if (!isTransient(error) || attempts >= 3) {
          if (
            this.state.drafts[DRAFT_KEY]?.stage === 'creating' &&
            (action.kind === 'new' || action.kind === 'general-text')
          ) {
            await this.setDraft(undefined).catch(() => undefined)
          }
          await this.failUpdate(update, error).catch(() => undefined)
          await this.propose({ type: 'tg.consume', updateIds: [update.update_id] })
          this.retries.delete(update.update_id)
          return true
        }
        this.retries.set(update.update_id, {
          attempts,
          nextAt: this.now() + 500 * 2 ** (attempts - 1),
        })
        if (target !== undefined) blocked.add(target)
        this.options.logger?.warn(
          `telegram mesh hub deferred update ${update.update_id}: ${shortError(error)}`,
        )
      }
    }
    return false
  }

  private async failUpdate(update: TelegramUpdate, error: unknown): Promise<void> {
    if (!this.active() || this.state.boundChatId !== this.options.chatId) return
    const chatId = safeChat(update)
    if (chatId !== this.options.chatId) return
    const thread = safeThread(update)
    await this.enqueueMessage(
      `failure:${update.update_id}`,
      `⚠️ Could not complete this request: ${shortError(error)}. Nothing was silently queued.`,
      { priority: 0, ...(thread === undefined ? {} : { threadId: thread }) },
    )
  }

  private async processUpdate(
    update: TelegramUpdate,
    action: HubMessageAction | HubCallbackAction | { kind: 'membership' } | { kind: 'none' },
  ): Promise<void> {
    this.assertActive()
    if (update.callback_query !== undefined) {
      const query = update.callback_query
      const callback = action as HubCallbackAction
      const pendingClusterAdd =
        callback.kind === 'act' && this.state.actions[callback.token]?.kind === 'cluster-add'
      if (!pendingClusterAdd) await this.answerCallback(query.id)
      await this.processCallback(query, update.update_id, callback)
      return
    }
    if (update.chat_member !== undefined || update.my_chat_member !== undefined) {
      await this.processMembership(update)
      return
    }
    const message = update.message
    if (message === undefined) return
    const typed = action as HubMessageAction
    switch (typed.kind) {
      case 'ignore':
        return
      case 'unsupported':
        if (this.state.boundChatId === this.options.chatId) {
          await this.enqueueMessage(
            `unsupported:${update.update_id}`,
            'Only text, media in a session topic, and inline buttons are supported by this Hub.',
            {
              priority: 1,
              ...(message.message_thread_id === undefined
                ? {}
                : { threadId: message.message_thread_id }),
            },
          )
        }
        return
      case 'start':
        return await this.handleStart(update)
      case 'machines':
        return await this.sendMachinesPanel(update.update_id)
      case 'sessions':
        return await this.sendSessionsPanel(update.update_id, message.message_thread_id)
      case 'inbox':
        return await this.sendInboxPanel(update.update_id, message.message_thread_id)
      case 'new':
        return await this.handleNew(update, typed)
      case 'prompt':
        return await this.handlePrompt(update, typed.nodeId, typed.sessionId, typed.text)
      case 'media':
        return await this.handleMedia(update, typed.nodeId, typed.sessionId, typed.media)
      case 'stop':
        return await this.handleStop(update, typed.nodeId, typed.sessionId, typed.threadId)
      case 'verbosity':
        return await this.handleVerbosity(update, typed)
      case 'reply':
        return await this.handleReply(update, typed.callRef, typed.copyId, typed.text)
      case 'general-text':
        return await this.handleGeneralText(update, typed.text)
      case 'superseded': {
        await this.enqueueMessage(
          `superseded:${update.update_id}`,
          typed.authoritativeThreadId === undefined
            ? '⚠️ This topic was superseded during partition reconciliation and is no longer authoritative. No prompt was admitted.'
            : `⚠️ This topic was superseded during partition reconciliation. Continue in the authoritative topic (thread ${typed.authoritativeThreadId}); no prompt was admitted here.`,
          {
            priority: 0,
            threadId: typed.threadId,
            purpose: 'notice',
            allowSuperseded: true,
          },
        )
        return
      }
    }
  }

  private async handleStart(update: TelegramUpdate): Promise<void> {
    const checked = await this.verifyAudience()
    if (!checked.ok) {
      await this.sendDirect(
        `Delivery is gated: ${checked.reason}. Fix the private group and send /start again.`,
      )
      return
    }
    this.verifiedAudienceTerm = this.term
    this.verifiedAudienceAt = this.now()
    if (
      this.state.boundChatId !== this.options.chatId ||
      this.state.boundOwnerId !== this.options.ownerId
    ) {
      await this.propose({
        type: 'hub.bind',
        chatId: this.options.chatId,
        ownerId: this.options.ownerId,
      })
    }
    await this.enqueueMessage(
      `welcome:${update.update_id}`,
      '✅ Hub connected to Telegram. Send /machines, /sessions or /new. Use /inbox for items that need attention.',
      { priority: 0 },
    )
  }

  private async processMembership(update: TelegramUpdate): Promise<void> {
    if (this.state.boundChatId !== this.options.chatId) return
    const event = update.chat_member ?? update.my_chat_member
    if (event === undefined || event.chat.id !== this.options.chatId) return
    const member = event.new_chat_member
    const activeStatus =
      ['member', 'administrator', 'creator', 'restricted'].includes(member.status) &&
      member.is_member !== false
    const isBot = this.botId !== undefined && member.user.id === this.botId
    const isOwner = member.user.id === this.options.ownerId
    let revoke = false
    let reason = ''
    if (update.my_chat_member !== undefined) {
      if (member.status !== 'administrator' && member.status !== 'creator') {
        revoke = true
        reason = 'bot lost administrator rights'
      }
    } else if (!isBot && !isOwner && activeStatus) {
      revoke = true
      reason = 'another member joined the private group'
    } else if (isOwner && !activeStatus) {
      revoke = true
      reason = 'owner left the group'
    }
    if (!revoke) return
    await this.sendDirect(
      `Delivery suspended: ${reason}. Fix the group, then send /start again.`,
    ).catch(() => undefined)
    this.verifiedAudienceTerm = undefined
    this.verifiedAudienceAt = 0
    await this.propose({ type: 'hub.unbind' })
  }

  private async sendMachinesPanel(updateId: number): Promise<void> {
    const machines = await this.machineViews(false)
    const panel = renderMachinesPanel(machines)
    await this.enqueueMessage(`machines:${updateId}`, panel.text, {
      priority: 0,
      replyMarkup: panel.keyboard,
    })
  }

  private async sendSessionsPanel(updateId: number, threadId?: number, offset = 0): Promise<void> {
    const machines = await this.machineViews(true)
    const panel = renderSessionsPanel(machines, offset)
    await this.registerActions(panel.actions)
    await this.enqueueMessage(`sessions:${updateId}`, panel.text, {
      priority: 0,
      replyMarkup: panel.keyboard,
      ...(threadId === undefined ? {} : { threadId }),
    })
  }

  private async sendInboxPanel(updateId: number, threadId?: number, offset = 0): Promise<void> {
    const panel = renderInboxPanel(this.state, offset)
    await this.enqueueMessage(`inbox:${updateId}`, panel.text, {
      priority: 0,
      replyMarkup: panel.keyboard,
      ...(threadId === undefined ? {} : { threadId }),
    })
  }

  private async setDraft(draft?: NewDraft): Promise<void> {
    await this.propose(
      draft === undefined
        ? { type: 'draft.set', key: DRAFT_KEY }
        : { type: 'draft.set', key: DRAFT_KEY, draft },
    )
  }

  private async sendNewWorkspaces(updateId: number, nodeId: string): Promise<void> {
    const status = await this.connectorCall<ConnectorStatus>(nodeId, 'connector.status', {})
    const panel = renderNewWorkspaces(status)
    await this.registerActions(panel.actions)
    await this.enqueueMessage(`new-workspaces:${updateId}`, panel.text, {
      priority: 0,
      replyMarkup: panel.keyboard,
    })
  }

  private async handleNew(
    update: TelegramUpdate,
    action: Extract<HubMessageAction, { kind: 'new' }>,
  ): Promise<void> {
    const now = this.now()
    if (action.targetNode !== undefined && action.idea !== '') {
      await this.completeCreation(
        {
          id: `quick:${update.update_id}`,
          stage: 'creating',
          nodeId: action.targetNode,
          requestId: requestBase(update, 'mesh-new'),
          updatedAt: now,
        },
        action.idea,
      )
      return
    }
    if (action.targetNode === undefined && action.idea !== '') {
      await this.completeCreation(
        {
          id: `quick:${update.update_id}`,
          stage: 'creating',
          nodeId: this.options.nodeId,
          requestId: requestBase(update, 'mesh-new'),
          updatedAt: now,
        },
        action.idea,
      )
      return
    }
    if (action.targetNode !== undefined) {
      await this.setDraft({
        id: DRAFT_KEY,
        stage: 'workspace',
        nodeId: action.targetNode,
        updatedAt: now,
      })
      await this.sendNewWorkspaces(update.update_id, action.targetNode)
      return
    }
    const machines = await this.machineViews(false)
    const panel = renderNewMachines(machines)
    if (panel.keyboard.length === 0) {
      await this.enqueueMessage(`new-empty:${update.update_id}`, panel.text, { priority: 0 })
      return
    }
    await this.setDraft({ id: DRAFT_KEY, stage: 'machine', updatedAt: now })
    await this.registerActions(panel.actions)
    await this.enqueueMessage(`new-machines:${update.update_id}`, panel.text, {
      priority: 0,
      replyMarkup: panel.keyboard,
    })
  }

  private async handleGeneralText(update: TelegramUpdate, text: string): Promise<void> {
    const draft = this.state.drafts[DRAFT_KEY]
    if (draft?.stage === 'idea' || draft?.stage === 'creating') {
      let activeDraft = draft
      if (draft.stage === 'idea') {
        activeDraft = {
          ...draft,
          stage: 'creating',
          requestId: draft.requestId ?? requestBase(update, 'mesh-new'),
          updatedAt: this.now(),
        }
        await this.setDraft(activeDraft)
      }
      await this.completeCreation(activeDraft, text)
      return
    }
    const message = update.message
    if (message?.chat.id !== this.options.chatId) return
    await this.sendSessionsPanel(update.update_id, message.message_thread_id)
  }

  private async completeCreation(draft: NewDraft, idea: string): Promise<void> {
    if (draft.nodeId === undefined || draft.requestId === undefined)
      throw new Error('the new-session draft is incomplete')
    const requestId = draft.requestId
    let created: { sessionId: string }
    try {
      created = await this.connectorCall<{ sessionId: string }>(draft.nodeId, 'connector.create', {
        requestId,
        ...(draft.workspaceId === undefined ? {} : { workspaceId: draft.workspaceId }),
        ...(draft.agentPreset === undefined ? {} : { agentPreset: draft.agentPreset }),
      })
    } catch (error) {
      if (!isTransient(error)) await this.setDraft(undefined).catch(() => undefined)
      throw error
    }
    const topic = await this.ensureTopic(
      draft.nodeId,
      created.sessionId,
      `New session on ${draft.nodeId}`,
    )
    const result = await this.connectorCall<ConnectorPromptResult>(
      draft.nodeId,
      'connector.prompt',
      {
        requestId: `${requestId}:idea`,
        sessionId: created.sessionId,
        text: idea,
      },
    )
    await this.setDraft(undefined)
    const text =
      result.outcome === 'delivered'
        ? `✅ Session created on ${draft.nodeId} and idea queued.`
        : `⚠️ Session created on ${draft.nodeId}, but the idea was not queued: ${result.notice ?? result.outcome}`
    await this.enqueueMessage(`created:${requestId}`, text, {
      priority: 0,
      threadId: topic.threadId,
    })
  }

  private async handlePrompt(
    update: TelegramUpdate,
    nodeId: string,
    sessionId: string,
    text: string,
  ): Promise<void> {
    await this.deliverPrompt(update, nodeId, sessionId, { text })
  }

  private async handleMedia(
    update: TelegramUpdate,
    nodeId: string,
    sessionId: string,
    media: ConnectorMedia,
  ): Promise<void> {
    await this.deliverPrompt(update, nodeId, sessionId, { media })
  }

  private async deliverPrompt(
    update: TelegramUpdate,
    nodeId: string,
    sessionId: string,
    payload: { readonly text?: string; readonly media?: ConnectorMedia },
  ): Promise<void> {
    const result = await this.connectorCall<ConnectorPromptResult>(
      nodeId,
      'connector.prompt',
      {
        requestId: requestBase(update, 'mesh-prompt'),
        sessionId,
        ...payload,
      },
      payload.media === undefined ? undefined : { timeoutMs: 180_000 },
    )
    const messageId = update.message?.message_id
    if (messageId !== undefined) {
      if (result.outcome === 'delivered') {
        const key = `${nodeId}:${sessionId}`
        const queue = this.ownerPromptMessages.get(key) ?? []
        queue.push(messageId)
        this.ownerPromptMessages.set(key, queue)
        const topic = this.state.topics[topicKey(nodeId, sessionId)]
        if (topic !== undefined) await this.pinTopicMessage(topic, messageId)
        await this.setOwnerReaction(messageId, OWNER_PROMPT_SEEN_REACTION)
      } else {
        await this.setOwnerReaction(messageId, OWNER_PROMPT_FAILED_REACTION)
      }
    }
    if (result.notice !== undefined) {
      await this.enqueueMessage(`prompt-notice:${update.update_id}`, `⚠️ ${result.notice}`, {
        priority: 0,
        ...(safeThread(update) === undefined ? {} : { threadId: safeThread(update) }),
      })
    }
  }

  private async handleStop(
    update: TelegramUpdate,
    nodeId: string,
    sessionId: string,
    threadId: number,
  ): Promise<void> {
    const result = await this.connectorCall<{ stopped: boolean; notice?: string }>(
      nodeId,
      'connector.stop',
      {
        requestId: requestBase(update, 'mesh-stop'),
        sessionId,
      },
    )
    await this.enqueueMessage(
      `stop:${update.update_id}`,
      result.notice ?? (result.stopped ? 'Stop requested.' : 'Nothing to stop.'),
      {
        priority: 0,
        threadId,
      },
    )
  }

  private async handleVerbosity(
    update: TelegramUpdate,
    action: Extract<HubMessageAction, { kind: 'verbosity' }>,
  ): Promise<void> {
    const topic = this.state.topics[topicKey(action.nodeId, action.sessionId)]
    if (topic === undefined) return
    await this.propose({
      type: 'topic.patch',
      nodeId: action.nodeId,
      sessionId: action.sessionId,
      verbose: action.verbose,
    })
    const text = action.verbose
      ? '🔊 Verbose streaming enabled for this topic. Assistant messages and GUI prompt echoes will arrive as they occur. Send /quiet to return to completion-only delivery.'
      : '🔇 Quiet mode enabled for this topic. Only turn completions, questions, approvals, errors, and command replies will arrive. Send /verbose to stream every message.'
    await this.enqueueMessage(`verbosity:${update.update_id}`, text, {
      priority: 0,
      threadId: action.threadId,
    })
  }

  private prunePendingFileShares(): void {
    const cutoff = this.now() - PENDING_FILE_SHARE_TTL_MS
    for (const [key, share] of this.pendingFileShares) {
      if (share.lastActivityAt < cutoff) this.pendingFileShares.delete(key)
    }
  }

  /** Assemble one chunked outgoing file on the active Hub and deliver it through the lease gate. */
  private async receiveFileShare(
    from: string,
    p: Record<string, unknown>,
  ): Promise<HubFileShareResult> {
    if (
      this.state.boundChatId !== this.options.chatId ||
      this.state.boundOwnerId !== this.options.ownerId ||
      !(await this.prepareAudience())
    ) {
      throw new MeshRpcError('not-ready', 'Hub is not bound or the audience is not verified')
    }
    this.prunePendingFileShares()
    const transferId = p.transferId
    const sessionId = p.sessionId
    const index = p.index
    const totalChunks = p.totalChunks
    const totalBytes = p.totalBytes
    if (
      typeof transferId !== 'string' ||
      !/^[A-Za-z0-9._-]{8,80}$/.test(transferId) ||
      typeof sessionId !== 'string' ||
      sessionId.length === 0 ||
      sessionId.length > 200 ||
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      typeof totalChunks !== 'number' ||
      !Number.isSafeInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > MAX_FILE_SHARE_CHUNKS ||
      typeof totalBytes !== 'number' ||
      !Number.isSafeInteger(totalBytes) ||
      totalBytes < 0 ||
      totalBytes > MAX_OUTBOUND_FILE_BYTES ||
      index < 0 ||
      index >= totalChunks
    ) {
      throw new MeshRpcError('bad-request', 'invalid file transfer metadata')
    }
    const name = sanitizeFileName(typeof p.name === 'string' ? p.name : '', '')
    if (name === '') throw new MeshRpcError('bad-request', 'invalid file name')
    const mimeType =
      p.mimeType === undefined
        ? undefined
        : typeof p.mimeType === 'string' && p.mimeType.length <= 120
          ? p.mimeType
          : undefined
    if (p.mimeType !== undefined && mimeType === undefined) {
      throw new MeshRpcError('bad-request', 'invalid file media type')
    }
    const caption =
      p.caption === undefined
        ? undefined
        : typeof p.caption === 'string' && [...p.caption].length <= 1024
          ? p.caption
          : undefined
    if (p.caption !== undefined && caption === undefined) {
      throw new MeshRpcError('bad-request', 'invalid file caption')
    }
    if (typeof p.data !== 'string') throw new MeshRpcError('bad-request', 'missing file chunk')
    const bytes = Buffer.from(p.data, 'base64')
    if (bytes.byteLength > MAX_FILE_SHARE_RAW_CHUNK || bytes.toString('base64') !== p.data) {
      throw new MeshRpcError('bad-request', 'invalid file chunk encoding')
    }
    const key = `${from}\u0000${transferId}`
    let share = this.pendingFileShares.get(key)
    if (share === undefined) {
      if (index !== 0) throw new MeshRpcError('bad-request', 'file transfer has no beginning')
      let pendingBytes = 0
      for (const pending of this.pendingFileShares.values()) pendingBytes += pending.totalBytes
      if (
        this.pendingFileShares.size >= MAX_PENDING_FILE_SHARES ||
        pendingBytes + totalBytes > MAX_PENDING_FILE_SHARE_BYTES
      ) {
        throw new MeshRpcError('not-ready', 'too many pending file transfers')
      }
      const existingTopic = this.state.topics[topicKey(from, sessionId)]
      let threadId: number
      if (existingTopic?.threadId !== undefined) {
        threadId = existingTopic.threadId
      } else {
        let rows: readonly MeshSessionRow[]
        try {
          const listed = await withTimeout(
            this.connectorCall<{ readonly sessions: readonly MeshSessionRow[] }>(
              from,
              'connector.list',
              {},
              { timeoutMs: 3500 },
            ),
            5000,
          )
          rows = listed.sessions
        } catch (error) {
          throw new MeshRpcError(
            'not-ready',
            `cannot verify the session on ${from}: ${shortError(error)}`,
          )
        }
        const row = rows.find((item) => item.sessionId === sessionId)
        if (row === undefined || row.archived) {
          throw new MeshRpcError(
            'bad-request',
            'file sharing requires a live root session on its machine',
          )
        }
        const topic = await this.ensureTopic(from, sessionId, row.title)
        threadId = this.threadOf(topic)
      }
      share = {
        sessionId,
        name,
        ...(mimeType === undefined ? {} : { mimeType }),
        ...(caption === undefined ? {} : { caption }),
        totalChunks,
        totalBytes,
        threadId,
        chunks: new Array<Buffer | undefined>(totalChunks).fill(undefined),
        lastActivityAt: this.now(),
      }
      this.pendingFileShares.set(key, share)
    } else if (
      share.sessionId !== sessionId ||
      share.name !== name ||
      share.totalChunks !== totalChunks ||
      share.totalBytes !== totalBytes ||
      share.mimeType !== mimeType ||
      share.caption !== caption
    ) {
      throw new MeshRpcError('bad-request', 'file transfer metadata changed')
    }
    if (share.chunks[index] !== undefined) {
      throw new MeshRpcError('bad-request', 'duplicate file chunk')
    }
    const received = share.chunks.reduce((sum, chunk) => sum + (chunk?.byteLength ?? 0), 0)
    if (received + bytes.byteLength > share.totalBytes) {
      throw new MeshRpcError('bad-request', 'file chunks exceed the declared size')
    }
    share.chunks[index] = bytes
    share.lastActivityAt = this.now()
    if (share.chunks.some((chunk) => chunk === undefined)) return { done: false }
    if (received + bytes.byteLength !== share.totalBytes) {
      this.pendingFileShares.delete(key)
      throw new MeshRpcError('bad-request', 'file chunks do not match the declared size')
    }
    this.pendingFileShares.delete(key)
    const sendFile = this.options.telegram.sendFile
    if (sendFile === undefined) {
      throw new MeshRpcError('not-ready', 'this Telegram client cannot upload files')
    }
    const message = await this.gated(() =>
      sendFile.call(this.options.telegram, this.options.chatId, {
        name: share.name,
        bytes: Buffer.concat(share.chunks as Buffer[]),
        ...(share.mimeType === undefined ? {} : { mimeType: share.mimeType }),
        ...(share.caption === undefined ? {} : { caption: share.caption }),
        threadId: share.threadId,
      }),
    )
    return { done: true, messageId: message.message_id }
  }

  private async handleReply(
    update: TelegramUpdate,
    callRef: string,
    copyId: string,
    text: string,
  ): Promise<void> {
    const found = findInteraction(this.state, callRef)
    if (found === undefined || !this.assertInteractionCopy(found.interaction, copyId)) {
      await this.enqueueMessage(`stale:${update.update_id}`, 'This question is no longer active.', {
        priority: 0,
        ...(safeThread(update) === undefined ? {} : { threadId: safeThread(update) }),
      })
      return
    }
    const interaction = found.interaction
    if (interaction.state !== 'open') {
      await this.enqueueMessage(`closed:${update.update_id}`, 'This question is already closed.', {
        priority: 0,
        threadId: interaction.threadId,
      })
      return
    }
    if (this.now() > interaction.expiresAt) {
      await this.propose({
        type: 'interaction.close',
        nodeId: interaction.nodeId,
        callRef,
        state: 'expired',
        outcomeText: 'Expired without an answer.',
      })
      return
    }
    if (
      interaction.payload.kind !== 'question' ||
      interaction.payload.questions.some((question) => question.approvalIntent) ||
      interaction.payload.questions.length !== 1 ||
      interaction.payload.questions[0]?.multiSelect === true
    ) {
      await this.enqueueMessage(
        `refused:${update.update_id}`,
        'Use the buttons on this card. Free text is accepted only for one ordinary single-select question.',
        {
          priority: 0,
          threadId: interaction.threadId,
        },
      )
      return
    }
    const question = interaction.payload.questions[0]
    if (question === undefined) return
    if (text.trim() === '') return
    const decision: InteractionDecision = {
      kind: 'question',
      answer: { answers: [{ id: question.id, selected: [], custom: text.trim() }] },
    }
    await this.propose({
      type: 'interaction.decide',
      nodeId: interaction.nodeId,
      callRef,
      decision,
      outcomeText: `Answered: ${text.trim().slice(0, 500)}`,
    })
  }

  private assertInteractionCopy(interaction: StoredInteraction, copyId: string): boolean {
    return interaction.currentCopyId === copyId
  }

  private async processCallback(
    query: TelegramCallbackQuery,
    updateId: number,
    action: HubCallbackAction,
  ): Promise<void> {
    const threadId = query.message?.message_thread_id
    switch (action.kind) {
      case 'act': {
        const target = this.state.actions[action.token]
        if (target === undefined) {
          await this.sendDirect('This button is no longer active.')
          return
        }
        await this.runAction(updateId, target, query)
        return
      }
      case 'page':
        if (action.scope === 'sessions')
          await this.sendSessionsPanel(updateId, threadId, action.offset)
        else if (action.scope === 'machines') {
          const machines = await this.machineViews(false)
          const panel = renderMachinesPanel(machines)
          await this.enqueueMessage(`machines:${updateId}`, panel.text, {
            priority: 0,
            replyMarkup: panel.keyboard,
          })
        } else await this.sendInboxPanel(updateId, threadId, action.offset)
        return
      case 'question':
      case 'question-done':
      case 'approval':
        await this.processInteractionCallback(updateId, action)
        return
      case 'unknown':
        return
    }
  }

  private async runAction(
    updateId: number,
    target: HubAction,
    query: TelegramCallbackQuery,
  ): Promise<void> {
    const threadId = query.message?.message_thread_id
    switch (target.kind) {
      case 'select-session': {
        const session = await this.sessionRow(target.nodeId, target.sessionId)
        const topic = await this.ensureTopic(target.nodeId, target.sessionId, session?.title)
        await this.enqueueMessage(
          `linked:${updateId}`,
          `🔗 ${session?.archived ? 'Archived session — read-only' : 'Session linked'}: ${sessionDisplayTitle(target.sessionId, session?.title)}\nSend text in this topic to continue it.`,
          { priority: 0, threadId: topic.threadId },
        )
        return
      }
      case 'new-machine': {
        const status = await this.connectorCall<ConnectorStatus>(
          target.nodeId,
          'connector.status',
          {},
        )
        await this.setDraft({
          id: DRAFT_KEY,
          stage: 'workspace',
          nodeId: target.nodeId,
          updatedAt: this.now(),
        })
        const panel = renderNewWorkspaces(status)
        await this.registerActions(panel.actions)
        await this.enqueueMessage(`new-workspaces:${updateId}`, panel.text, {
          priority: 0,
          replyMarkup: panel.keyboard,
        })
        return
      }
      case 'cluster-add': {
        if (this.options.cluster === undefined) {
          await this.answerCallback(query.id)
          await this.enqueueMessage(
            `cluster-add:${updateId}`,
            'Automatic cluster enrollment is not available on this node.',
            { priority: 0, threadId },
          )
          return
        }
        await this.answerCallback(query.id, `Adding ${target.nodeId}…`)
        const card = query.message
        const clicked = `act:${actionToken(target)}`
        const originalRows = card?.reply_markup?.inline_keyboard ?? []
        const remainingRows = originalRows
          .map((row) => row.filter((button) => button.callback_data !== clicked))
          .filter((row) => row.length > 0)
        const heading =
          card?.text?.split('\n\n')[0] ?? 'Found PCs with the Telegram plugin on the LAN:'
        if (card !== undefined) {
          try {
            await this.gated(() =>
              this.options.telegram.editMessageText(
                this.options.chatId,
                card.message_id,
                `${heading}\n\n⏳ Adding ${target.nodeId} to the cluster…`,
                { replyMarkup: remainingRows },
              ),
            )
          } catch (error) {
            if (error instanceof LeaderFencedError) throw error
            this.options.logger?.warn(
              `telegram mesh hub: could not show cluster-add progress: ${shortError(error)}`,
            )
          }
        }
        let added = false
        let result: string
        try {
          result = await this.options.cluster.add(target.nodeId)
          added = true
        } catch (error) {
          if (error instanceof LeaderFencedError) throw error
          this.offeredCandidates.delete(target.nodeId)
          result = `Could not add ${target.nodeId}: ${shortError(error)}`
        }
        const markup = added ? remainingRows : originalRows
        const text = added
          ? markup.length > 0
            ? `${heading}\n\n✅ ${result}`
            : `✅ ${result}`
          : `${heading}\n\n⚠️ ${result}`
        if (card === undefined) {
          await this.enqueueMessage(`cluster-add:${updateId}`, text, { priority: 0, threadId })
          return
        }
        await this.enqueue([
          {
            id: `cluster-add:${updateId}:result`,
            kind: 'edit',
            chatId: this.options.chatId,
            messageId: card.message_id,
            ...(threadId === undefined ? {} : { threadId }),
            text,
            replyMarkup: markup,
            purpose: 'notice',
            priority: 0,
            createdAt: this.now(),
          },
        ])
        return
      }
      case 'new-workspace': {
        const status = await this.connectorCall<ConnectorStatus>(
          target.nodeId,
          'connector.status',
          {},
        )
        await this.setDraft({
          id: DRAFT_KEY,
          stage: 'preset',
          nodeId: target.nodeId,
          ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
          updatedAt: this.now(),
        })
        const panel = renderNewPresets(status, target.workspaceId)
        await this.registerActions(panel.actions)
        await this.enqueueMessage(`new-presets:${updateId}`, panel.text, {
          priority: 0,
          replyMarkup: panel.keyboard,
        })
        return
      }
      case 'new-preset': {
        await this.setDraft({
          id: DRAFT_KEY,
          stage: 'idea',
          nodeId: target.nodeId,
          ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
          ...(target.agentPreset === undefined ? {} : { agentPreset: target.agentPreset }),
          updatedAt: this.now(),
        })
        await this.enqueueMessage(
          `new-idea:${updateId}`,
          `✍️ Send the idea for the new session on ${target.nodeId} as your next message in this chat.`,
          { priority: 0 },
        )
        return
      }
      case 'page':
        if (target.scope === 'sessions')
          await this.sendSessionsPanel(updateId, threadId, target.offset)
        else await this.sendInboxPanel(updateId, threadId, target.offset)
        return
    }
  }

  private async sessionRow(nodeId: string, sessionId: string): Promise<MeshSessionRow | undefined> {
    try {
      const listed = await withTimeout(
        this.connectorCall<{ sessions: readonly MeshSessionRow[] }>(nodeId, 'connector.list', {}),
        3000,
      )
      return listed.sessions.find((session) => session.sessionId === sessionId)
    } catch {
      return undefined
    }
  }

  private async processInteractionCallback(
    updateId: number,
    action: Exclude<HubCallbackAction, { kind: 'act' } | { kind: 'page' } | { kind: 'unknown' }>,
  ): Promise<void> {
    const found = findInteraction(this.state, action.callRef)
    if (found === undefined) {
      await this.sendDirect('This question is no longer available.')
      return
    }
    const interaction = found.interaction
    if (!this.assertInteractionCopy(interaction, action.copyId)) {
      await this.sendDirect('This button is from an older copy of the question.')
      return
    }
    if (interaction.state !== 'open') {
      await this.sendDirect(
        interaction.state === 'answered'
          ? 'This question is already answered.'
          : 'This question is no longer active.',
      )
      return
    }
    if (this.now() > interaction.expiresAt) {
      await this.propose({
        type: 'interaction.close',
        nodeId: interaction.nodeId,
        callRef: interaction.callRef,
        state: 'expired',
        outcomeText: 'Expired without an answer.',
      })
      return
    }
    if (action.kind === 'approval') {
      if (interaction.payload.kind !== 'approval') {
        await this.sendDirect('This button does not match the request type.')
        return
      }
      const decision: InteractionDecision = {
        kind: 'approval',
        outcome: action.decision === 'allow' ? 'allowed-once' : 'rejected',
      }
      await this.propose({
        type: 'interaction.decide',
        nodeId: interaction.nodeId,
        callRef: interaction.callRef,
        decision,
        outcomeText: action.decision === 'allow' ? 'Allowed once' : 'Rejected',
      })
      return
    }
    if (interaction.payload.kind !== 'question') {
      await this.sendDirect('This button does not match the request type.')
      return
    }
    if (action.kind === 'question') {
      const question = interaction.payload.questions[action.questionIndex]
      const option = question?.options[action.optionIndex]
      if (question === undefined || option === undefined) return
      await this.propose({
        type: 'interaction.selection',
        nodeId: interaction.nodeId,
        callRef: interaction.callRef,
        copyId: action.copyId,
        questionIndex: action.questionIndex,
        optionIndex: action.optionIndex,
      })
      const updated = this.state.interactions[found.key]
      if (updated?.state === 'open') {
        if (updated.messageId !== undefined) {
          const card = renderInteractionCard(updated)
          const item: HubOutboxItem = {
            id: `card-edit:${updateId}`,
            kind: 'edit',
            chatId: this.options.chatId,
            messageId: updated.messageId,
            ...(updated.threadId === undefined ? {} : { threadId: updated.threadId }),
            text: card.text,
            replyMarkup: card.replyMarkup,
            purpose: 'card',
            interactionKey: found.key,
            priority: 0,
            createdAt: this.now(),
          }
          await this.enqueue([item])
        }
      }
      return
    }
    // Done for a multi-select or multi-question form.
    const current = this.state.interactions[found.key]
    if (current?.payload.kind === 'question') {
      const missing = current.payload.questions.some(
        (_question, index) => (current.selections[String(index)]?.length ?? 0) === 0,
      )
      if (missing) {
        await this.sendDirect('Select an answer for every question first.')
        return
      }
    }
    await this.propose({
      type: 'interaction.done',
      nodeId: interaction.nodeId,
      callRef: interaction.callRef,
      copyId: action.copyId,
    })
  }

  private async processOneEvent(): Promise<boolean> {
    if (!this.active()) return false
    const event = this.state.pendingEvents[0]
    if (event === undefined) return false
    const recovery = this.options.recovery
    if (recovery !== undefined) {
      try {
        if (recovery.isResolved(event.id)) {
          await this.propose({ type: 'events.consume', ids: [event.id] })
          return true
        }
      } catch (error) {
        this.recordRecoveryError(error)
      }
    }
    await this.deliverEvent(event)
    const hasQueuedWork = this.state.outbox.some((item) => item.eventId === event.id)
    if (recovery !== undefined && !hasQueuedWork) {
      try {
        recovery.recordEventReceipt(event.id, 'terminal', {
          ownerNodeId: this.options.nodeId,
        })
      } catch (error) {
        this.recordRecoveryError(error)
      }
    }
    await this.propose({ type: 'events.consume', ids: [event.id] })
    return true
  }

  private async enqueueAssistantText(
    event: ConnectorEvent,
    seq: number,
    text: string,
  ): Promise<void> {
    if (text.trim() === '') return
    const topic = await this.ensureTopic(event.nodeId, event.sessionId, event.title)
    const assistantEventId = `${event.nodeId}:${event.sessionId}:seq:${seq}:assistant`
    const parts = splitFormattedHtml(formatTelegramHtml(text), MAX_TEXT)
    await this.enqueue(
      parts.map((part, index) => {
        const partId = `message:${assistantEventId}:${index}`
        return this.messageItem(partId, part, {
          threadId: this.threadOf(topic),
          priority: 2,
          format: 'html',
          eventId: event.id,
          partId,
        })
      }),
    )
  }

  private async syncQuietTopicTitle(event: ConnectorEvent): Promise<void> {
    const existing = this.state.topics[topicKey(event.nodeId, event.sessionId)]
    const title = sessionTitleOf(event.title)
    if (existing !== undefined && title !== undefined && title !== existing.title) {
      await this.updateTopicTitle(existing, title)
    }
  }

  private assistantIdentityKnown(nodeId: string, sessionId: string, seq: number): boolean {
    const prefix = `message:${nodeId}:${sessionId}:seq:${seq}:assistant:`
    return (
      this.state.outbox.some((item) => item.id.startsWith(prefix)) ||
      this.state.completedOutboxIds.some((id) => id.startsWith(prefix))
    )
  }

  private async deliverEvent(event: ConnectorEvent): Promise<void> {
    switch (event.kind) {
      case 'session-created': {
        await this.ensureTopic(event.nodeId, event.sessionId, event.title)
        return
      }
      case 'session-archived': {
        const topic = this.state.topics[topicKey(event.nodeId, event.sessionId)]
        if (topic?.threadId !== undefined)
          await this.enqueue([
            this.messageItem(
              `archived:${event.id}`,
              '📦 Session archived on its machine. New messages will not be admitted.',
              {
                threadId: this.threadOf(topic),
                priority: 1,
                eventId: event.id,
                partId: `archived:${event.id}`,
              },
            ),
          ])
        return
      }
      case 'assistant': {
        const topic = this.state.topics[topicKey(event.nodeId, event.sessionId)]
        if (topic?.verbose !== true) {
          await this.syncQuietTopicTitle(event)
          return
        }
        await this.enqueueAssistantText(event, event.seq, event.text ?? '')
        return
      }
      case 'prompt': {
        if ((event.text ?? '').trim() === '') return
        const current = this.state.topics[topicKey(event.nodeId, event.sessionId)]
        if (current?.verbose !== true) {
          await this.syncQuietTopicTitle(event)
          return
        }
        const topic = await this.ensureTopic(event.nodeId, event.sessionId, event.title)
        const text = trimFormattedHtml(formatOwnerQuote(event.text ?? ''), MAX_TEXT, '…')
        await this.enqueue([
          this.messageItem(`prompt:${event.id}`, text, {
            threadId: this.threadOf(topic),
            priority: 2,
            format: 'html',
            eventId: event.id,
            partId: `prompt:${event.id}`,
          }),
        ])
        return
      }
      case 'error': {
        const topic = await this.ensureTopic(event.nodeId, event.sessionId, event.title)
        const text = `⚠️ Session error: ${(event.text ?? 'unknown error').slice(0, 1500)}`
        const attention: HubAttention = {
          id: `event:${event.id}`,
          kind: 'error',
          nodeId: event.nodeId,
          sessionId: event.sessionId,
          text: text.slice(0, 500),
          createdAt: event.createdAt,
        }
        await this.propose({ type: 'attention.add', item: attention })
        await this.enqueue([
          this.messageItem(`error:${event.id}`, text, {
            threadId: this.threadOf(topic),
            priority: 1,
            eventId: event.id,
            partId: `error:${event.id}`,
          }),
        ])
        await this.settleOwnerPrompt(
          `${event.nodeId}:${event.sessionId}`,
          OWNER_PROMPT_FAILED_REACTION,
        )
        return
      }
      case 'turn-end': {
        const key = `${event.nodeId}:${event.sessionId}`
        await this.settleOwnerPrompt(key, OWNER_PROMPT_DONE_REACTION)
        if (event.notify === false) {
          const final = event.final
          if (final !== undefined && final.text.trim() !== '') {
            if (!this.assistantIdentityKnown(event.nodeId, event.sessionId, final.seq)) {
              await this.enqueueAssistantText(event, final.seq, final.text)
            }
            return
          }
        }
        const topic = await this.ensureTopic(event.nodeId, event.sessionId, event.title)
        const pending = this.state.outbox.some(
          (item) =>
            item.text === SILENT_TURN_TEXT &&
            item.id.startsWith(`done:${event.nodeId}:${event.sessionId}:turn:`),
        )
        const allowed = this.allowTurnEnd('notified', key)
        if (pending || !allowed) return
        await this.enqueue([
          this.messageItem(`done:${event.id}`, SILENT_TURN_TEXT, {
            threadId: this.threadOf(topic),
            priority: 1,
            eventId: event.id,
            partId: `done:${event.id}`,
          }),
        ])
        return
      }
    }
  }

  private async expireInteractions(): Promise<void> {
    const now = this.now()
    for (const interaction of Object.values(this.state.interactions)) {
      if (interaction.state !== 'open' || now <= interaction.expiresAt) continue
      const text =
        interaction.payload.kind === 'approval'
          ? 'Approval expired without an answer; failed closed.'
          : 'Question expired without an answer.'
      await this.propose({
        type: 'interaction.close',
        nodeId: interaction.nodeId,
        callRef: interaction.callRef,
        state: 'expired',
        outcomeText: text,
      })
      return
    }
  }

  private resolveOutboxMessageId(item: StoredOutboxItem): number | undefined {
    if (item.messageId !== undefined) return item.messageId
    if (item.interactionKey === undefined) return undefined
    return this.state.interactions[item.interactionKey]?.messageId
  }

  private staleDestination(
    item: StoredOutboxItem,
    key: StoredInteraction | undefined,
  ): { readonly threadId: number; readonly convertToSend: boolean } | 'blocked' | undefined {
    if (item.allowSuperseded === true) return undefined
    const threads = new Set<number>()
    if (item.threadId !== undefined) threads.add(item.threadId)
    if (key?.threadId !== undefined) threads.add(key.threadId)
    for (const threadId of threads) {
      const superseded = (this.state.supersededTopics ?? []).find(
        (topic) => topic.threadId === threadId,
      )
      if (superseded === undefined) continue
      const authoritative = this.state.topics[topicKey(superseded.nodeId, superseded.sessionId)]
      if (authoritative?.threadId === undefined) return 'blocked'
      return {
        threadId: authoritative.threadId,
        convertToSend: item.kind === 'edit',
      }
    }
    return undefined
  }

  private async redirectSupersededOutbox(
    item: StoredOutboxItem,
    key: StoredInteraction | undefined,
    lease?: { readonly term: number; readonly epoch: number },
  ): Promise<boolean> {
    const stale = this.staleDestination(item, key)
    if (stale === undefined) return false
    if (stale === 'blocked') {
      await this.propose({
        type: 'outbox.settle',
        id: item.id,
        status: 'failed',
        error: 'destination topic was superseded without an authoritative binding',
      })
      this.recordOutboxSettlement(item, 'failed', undefined, lease)
      return true
    }
    await this.propose({
      type: 'outbox.retarget',
      id: item.id,
      threadId: stale.threadId,
      ...(stale.convertToSend ? { convertToSend: true } : {}),
    })
    return true
  }

  /** Claim and execute at most one pending outbox item while the lease is valid. */
  private async flushOneOutbox(): Promise<boolean> {
    if (!this.active()) return false
    this.assertActive()
    const lease = this.options.leadership.activeLease()
    if (lease === undefined) return false
    const now = this.now()
    const candidates = this.state.outbox
      .filter(
        (item) =>
          item.status === 'pending' && (item.notBefore === undefined || item.notBefore <= now),
      )
      .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)
    for (const item of candidates) {
      const messageId = this.resolveOutboxMessageId(item)
      const key =
        item.interactionKey === undefined ? undefined : this.state.interactions[item.interactionKey]
      if (await this.redirectSupersededOutbox(item, key, lease)) return true
      if (item.kind === 'edit' && messageId === undefined) {
        const cardStillQueued =
          item.interactionKey !== undefined &&
          this.state.outbox.some(
            (entry) =>
              entry.id !== item.id &&
              entry.purpose === 'card' &&
              entry.interactionKey === item.interactionKey &&
              (entry.status === 'pending' || entry.status === 'sending'),
          )
        if (cardStillQueued) continue
        await this.propose({
          type: 'outbox.settle',
          id: item.id,
          status: 'unknown',
          error: 'the original card message id is unknown',
        })
        this.recordOutboxSettlement(item, 'unknown', undefined, lease)
        if (item.purpose === 'card-outcome' && key !== undefined && key.threadId !== undefined) {
          await this.enqueueMessage(
            `outcome-notice:${key.callRef}:${key.state}`,
            `ℹ️ ${key.outcomeText ?? 'Request closed.'}`,
            { threadId: key.threadId, priority: 0, purpose: 'notice' },
          )
        }
        return true
      }
      const text =
        item.purpose === 'card-outcome' && key !== undefined
          ? renderInteractionOutcome(key).text
          : item.text
      const markup =
        item.purpose === 'card-outcome'
          ? null
          : item.replyMarkup !== undefined
            ? item.replyMarkup
            : undefined
      await this.propose({
        type: 'outbox.claim',
        id: item.id,
        nodeId: this.options.nodeId,
        term: lease.term,
        epoch: lease.epoch,
      })
      const claimed = this.state.outbox.find((entry) => entry.id === item.id)
      if (
        claimed?.status !== 'sending' ||
        claimed.claimedBy !== this.options.nodeId ||
        claimed.claimedTerm !== lease.term ||
        claimed.claimedEpoch !== lease.epoch
      ) {
        return false
      }
      const claimedKey =
        claimed.interactionKey === undefined
          ? undefined
          : this.state.interactions[claimed.interactionKey]
      if (await this.redirectSupersededOutbox(claimed, claimedKey, lease)) return true
      try {
        if (item.kind === 'send') {
          const held = this.state.outbox.find((entry) => entry.id === item.id) ?? item
          const heldKey =
            held.interactionKey === undefined
              ? undefined
              : this.state.interactions[held.interactionKey]
          if (await this.redirectSupersededOutbox(held, heldKey, lease)) return true
          const options = {
            ...(held.threadId === undefined ? {} : { threadId: held.threadId }),
            ...(markup === undefined ? {} : { replyMarkup: markup }),
          }
          let message: TelegramMessage
          if (item.format === 'html') {
            try {
              message = await this.gated(() =>
                this.options.telegram.sendMessage(this.options.chatId, text, {
                  ...options,
                  parseMode: 'HTML' as const,
                }),
              )
            } catch (error) {
              if (!isParseEntitiesError(error)) throw error
              message = await this.gated(() =>
                this.options.telegram.sendMessage(
                  this.options.chatId,
                  stripTelegramHtml(text).slice(0, 4096),
                  options,
                ),
              )
            }
          } else {
            message = await this.gated(() =>
              this.options.telegram.sendMessage(this.options.chatId, text.slice(0, 4096), options),
            )
          }
          await this.propose({
            type: 'outbox.settle',
            id: item.id,
            status: 'sent',
            messageId: message.message_id,
          })
          this.recordOutboxSettlement(item, 'sent', message.message_id, lease)
          if (held.id.startsWith('prompt:') && held.threadId !== undefined) {
            const topic = this.topicByThread(held.threadId)
            if (topic !== undefined) await this.pinTopicMessage(topic, message.message_id)
          }
        } else {
          if (messageId === undefined) continue
          const held = this.state.outbox.find((entry) => entry.id === item.id) ?? item
          const heldKey =
            held.interactionKey === undefined
              ? undefined
              : this.state.interactions[held.interactionKey]
          if (await this.redirectSupersededOutbox(held, heldKey, lease)) return true
          await this.gated(() =>
            this.options.telegram.editMessageText(
              this.options.chatId,
              messageId,
              text.slice(0, 4096),
              {
                ...(markup === undefined ? {} : { replyMarkup: markup }),
              },
            ),
          )
          await this.propose({ type: 'outbox.settle', id: item.id, status: 'sent' })
          this.recordOutboxSettlement(item, 'sent', undefined, lease)
        }
      } catch (error) {
        if (error instanceof LeaderFencedError || !this.active()) throw new LeaderFencedError()
        if (error instanceof TelegramError && error.code === 'rate-limited') {
          await this.propose({
            type: 'outbox.settle',
            id: item.id,
            status: 'pending',
            notBefore: this.now() + (error.retryAfterMs ?? 5_000),
          })
        } else if (
          error instanceof TelegramError &&
          ['network', 'server', 'aborted', 'timeout'].includes(error.code)
        ) {
          if (this.retryUnknownOutbox()) {
            await this.propose({
              type: 'attention.add',
              item: {
                id: `delivery:${item.id}`,
                kind: 'unknown',
                nodeId: this.options.nodeId,
                text: 'Delivery outcome unknown; retry scheduled (duplicate possible)',
                createdAt: this.now(),
              },
            })
            await this.propose({
              type: 'outbox.settle',
              id: item.id,
              status: 'pending',
              notBefore: this.now() + Math.min(30_000, 250 * 2 ** Math.min(item.attempts, 7)),
            })
          } else {
            await this.propose({
              type: 'outbox.settle',
              id: item.id,
              status: 'unknown',
              error: shortError(error),
            })
            this.recordOutboxSettlement(item, 'unknown', undefined, lease)
          }
        } else {
          await this.propose({
            type: 'outbox.settle',
            id: item.id,
            status: 'failed',
            error: shortError(error),
          })
          this.recordOutboxSettlement(item, 'failed', undefined, lease)
        }
      }
      return true
    }
    return false
  }

  private recordOutboxSettlement(
    item: StoredOutboxItem,
    status: 'sent' | 'unknown' | 'failed',
    messageId: number | undefined,
    lease?: { readonly term: number; readonly epoch: number },
  ): void {
    const recovery = this.options.recovery
    if (recovery === undefined || item.eventId === undefined) return
    const partId = item.partId ?? item.id
    const partState =
      status === 'sent'
        ? ('sent' as const)
        : status === 'failed'
          ? ('failed' as const)
          : ('unknown' as const)
    const outcome =
      status === 'sent'
        ? ('delivered' as const)
        : status === 'failed'
          ? ('failed' as const)
          : ('terminal' as const)
    try {
      recovery.recordPart({
        partId,
        eventId: item.eventId,
        state: partState,
        updatedAt: this.now(),
        ...(messageId === undefined ? {} : { messageId }),
      })
      recovery.recordReceipt({
        receiptId: `receipt:${partId}`,
        eventId: item.eventId,
        partId,
        ownerNodeId: this.options.nodeId,
        outcome,
        confirmedAt: this.now(),
        ...(messageId === undefined ? {} : { messageId }),
        ...(lease === undefined ? {} : { term: lease.term, epoch: lease.epoch }),
      })
      const remaining = this.state.outbox.some((entry) => entry.eventId === item.eventId)
      if (remaining) return
      const parts = recovery.partsForEvent(item.eventId)
      const missingPart = parts.some((part) => !recovery.hasReceipt(`receipt:${part.partId}`))
      if (missingPart) return
      recovery.recordReceipt({
        receiptId: `receipt:${item.eventId}`,
        eventId: item.eventId,
        ownerNodeId: this.options.nodeId,
        outcome,
        confirmedAt: this.now(),
        ...(lease === undefined ? {} : { term: lease.term, epoch: lease.epoch }),
      })
    } catch (error) {
      this.recordRecoveryError(error)
    }
  }

  private async interactionView(interaction: StoredInteraction): Promise<InteractionView> {
    return {
      state: interaction.state,
      copyId: interaction.currentCopyId,
      ...(interaction.decision === undefined ? {} : { decision: interaction.decision }),
    }
  }

  /**
   * Offers durable event copies from the recovery store to the active Hub.
   * Only locally persisted copies are admitted; resolved events are skipped.
   */
  async ingestRecoveredEvents(events: readonly ConnectorEvent[]): Promise<readonly string[]> {
    if (!this.active() || events.length === 0) return []
    const recovery = this.options.recovery
    if (recovery === undefined) return []
    const known = new Set([
      ...this.state.seenEventIds,
      ...this.state.pendingEvents.map((event) => event.id),
    ])
    const kept: ConnectorEvent[] = []
    const turnSeen = new Set<string>()
    for (const event of events) {
      if (typeof event.id !== 'string' || event.id === '' || known.has(event.id)) continue
      if (!recovery.hasEvent(event.id) || recovery.isResolved(event.id)) continue
      if (event.kind === 'turn-end' && event.notify !== false) {
        const key = `${event.nodeId}:${event.sessionId}`
        if (turnSeen.has(key)) continue
        turnSeen.add(key)
        if (!this.allowTurnEnd('accepted', key)) continue
      }
      known.add(event.id)
      kept.push(event)
    }
    if (kept.length === 0) return []
    await this.propose({ type: 'events.ingest', events: kept })
    return kept.map((event) => event.id)
  }

  /** RPC dispatch for connector-to-Hub calls; every call is authenticated by the transport's `from` id. */
  async handleRpc(from: string, method: string, params: unknown): Promise<unknown> {
    if (!this.active())
      throw new MeshRpcError(
        'not-leader',
        `not the active Hub; current owner is ${this.options.leadership.ownerNodeId?.() ?? 'unknown'}`,
      )
    this.assertActive()
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'hub.events': {
        if (p.nodeId !== from)
          throw new MeshRpcError(
            'forbidden',
            'connector event nodeId does not match authenticated peer',
          )
        const events = Array.isArray(p.events) ? (p.events as ConnectorEvent[]) : []
        for (const event of events) {
          if (event.nodeId !== from)
            throw new MeshRpcError('forbidden', 'event nodeId does not match authenticated peer')
        }
        if (this.options.recovery !== undefined) {
          try {
            this.options.recovery.mergeEvents(events, from, from)
          } catch (error) {
            this.recordRecoveryError(error)
          }
        }
        const turnSeen = new Set<string>()
        const kept = events.filter((event) => {
          // Completion receipts settle reactions and must never be suppressed by
          // the silent-notification anti-flood window.
          if (event.kind !== 'turn-end' || event.notify === false) return true
          const key = `${event.nodeId}:${event.sessionId}`
          if (turnSeen.has(key)) return false
          turnSeen.add(key)
          return this.allowTurnEnd('accepted', key)
        })
        await this.propose({ type: 'events.ingest', events: kept })
        return { accepted: events.map((event) => event.id) }
      }
      case 'hub.fileShare':
        try {
          return await this.receiveFileShare(from, p)
        } catch (error) {
          if (error instanceof LeaderFencedError) {
            throw new MeshRpcError('not-leader', error.message)
          }
          throw error
        }
      case 'hub.heartbeat':
        return { ok: true, nodeId: this.options.nodeId, term: this.term }
      case 'hub.typing': {
        if (p.nodeId !== from)
          throw new MeshRpcError('forbidden', 'typing nodeId does not match authenticated peer')
        if (typeof p.sessionId !== 'string' || p.sessionId.length === 0) return { shown: false }
        const topic = this.state.topics[topicKey(from, p.sessionId)]
        if (topic?.threadId === undefined) return { shown: false }
        const telegram = this.options.telegram
        const sendChatAction = telegram.sendChatAction
        if (sendChatAction === undefined) return { shown: false }
        const shown = await this.gated(() =>
          sendChatAction.call(telegram, this.options.chatId, this.threadOf(topic)),
        )
        return { shown }
      }
      case 'hub.interactionReport': {
        if (this.state.boundChatId !== this.options.chatId || !(await this.prepareAudience())) {
          throw new MeshRpcError('not-ready', 'Hub is not bound or audience is not verified')
        }
        const report = validateReport(p.report, from)
        const title =
          typeof p.title === 'string' && p.title.trim() !== '' ? p.title.trim() : undefined
        const topic = await this.ensureTopic(from, report.sessionId, title)
        const key = interactionKey(from, report.callRef)
        if (this.state.interactions[key] === undefined) {
          await this.propose({
            type: 'interaction.report',
            report,
            threadId: this.threadOf(topic),
            ...(title === undefined ? {} : { title }),
          })
        }
        const current = this.state.interactions[key]
        if (current === undefined) throw new Error('interaction report was not applied')
        return await this.interactionView(current)
      }
      case 'hub.interactionPoll': {
        const nodeId = p.nodeId
        const callRef = p.callRef
        if (nodeId !== from || typeof callRef !== 'string')
          throw new MeshRpcError('forbidden', 'interaction identity mismatch')
        const interaction = this.state.interactions[interactionKey(from, callRef)]
        if (interaction === undefined) throw new MeshRpcError('not-found', 'interaction not found')
        if (interaction.state === 'open' && this.now() > interaction.expiresAt) {
          await this.propose({
            type: 'interaction.close',
            nodeId: from,
            callRef,
            state: 'expired',
            outcomeText:
              interaction.payload.kind === 'approval'
                ? 'Approval expired; failed closed.'
                : 'Question expired without an answer.',
          })
        }
        return await this.interactionView(
          this.state.interactions[interactionKey(from, callRef)] ?? interaction,
        )
      }
      case 'hub.interactionClose': {
        const nodeId = p.nodeId
        const callRef = p.callRef
        const state = p.state === 'expired' ? 'expired' : 'closed'
        const outcomeText =
          typeof p.outcomeText === 'string' ? p.outcomeText : 'Closed without an answer.'
        if (nodeId !== from || typeof callRef !== 'string')
          throw new MeshRpcError('forbidden', 'interaction identity mismatch')
        const key = interactionKey(from, callRef)
        const interaction = this.state.interactions[key]
        if (interaction === undefined) throw new MeshRpcError('not-found', 'interaction not found')
        if (interaction.state === 'open')
          await this.propose({
            type: 'interaction.close',
            nodeId: from,
            callRef,
            state,
            outcomeText,
          })
        return await this.interactionView(this.state.interactions[key] ?? interaction)
      }
      default:
        throw new MeshRpcError('unknown-method', `unknown Hub method: ${method}`)
    }
  }
}

function activePollsCleanup(set: Set<AbortController>, controller: AbortController): void {
  set.delete(controller)
}

function topicName(nodeId: string, title: string): string {
  const text = `${shortNode(nodeId)} · ${title.replace(/\s+/g, ' ').trim()}`.slice(0, 120)
  return text.length === 0 ? 'Session' : text
}

function shortNode(nodeId: string): string {
  return nodeId.length > 14 ? `${nodeId.slice(0, 12)}…` : nodeId
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('RPC timed out'), { code: 'timeout' })),
          ms,
        )
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function validateReport(value: unknown, from: string): InteractionReport {
  if (typeof value !== 'object' || value === null)
    throw new MeshRpcError('bad-request', 'missing interaction report')
  const r = value as Record<string, unknown>
  if (r.nodeId !== from || typeof r.sessionId !== 'string' || r.sessionId === '')
    throw new MeshRpcError('bad-request', 'bad interaction identity')
  if (
    typeof r.callRef !== 'string' ||
    !/^[0-9a-f]{16}$/.test(r.callRef) ||
    typeof r.copyId !== 'string' ||
    !/^[0-9a-f]{6}$/.test(r.copyId)
  ) {
    throw new MeshRpcError('bad-request', 'bad interaction marker')
  }
  if (
    typeof r.createdAt !== 'number' ||
    typeof r.expiresAt !== 'number' ||
    r.expiresAt <= r.createdAt
  )
    throw new MeshRpcError('bad-request', 'bad interaction deadline')
  const payload = r.payload
  if (typeof payload !== 'object' || payload === null)
    throw new MeshRpcError('bad-request', 'bad interaction payload')
  const kind = (payload as { kind?: unknown }).kind
  if (kind !== 'approval' && kind !== 'question')
    throw new MeshRpcError('bad-request', 'bad interaction kind')
  const report = value as InteractionReport
  return report
}

/** Describe one decision for Telegram final text. */
export function hubOutcomeText(decision: InteractionDecision): string {
  return decision.kind === 'approval'
    ? decision.outcome === 'allowed-once'
      ? 'Allowed once'
      : 'Rejected'
    : `Answered: ${describeAnswer(decision.answer)}`
}
