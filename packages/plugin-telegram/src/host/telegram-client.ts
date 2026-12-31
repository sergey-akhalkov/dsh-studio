/**
 * Outbound-only Telegram Bot API client over `fetch`. It opens no listener and
 * never places the token in a message, error, or log.
 */
import { isAnimationUpload } from './media.js'

/** Stable client failure classes the bridge reacts to. */
export type TelegramErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad-request'
  | 'thread-not-found'
  | 'conflict'
  | 'rate-limited'
  | 'server'
  | 'network'
  | 'aborted'
  | 'suspended'
  | 'unknown-creation'

/** One classified Telegram failure. Messages never carry the bot token. */
export class TelegramError extends Error {
  override readonly name: string = 'TelegramError'

  constructor(
    readonly code: TelegramErrorCode,
    message: string,
    readonly retryAfterMs?: number,
    readonly status?: number,
  ) {
    super(message)
  }
}

/** Minimal Telegram user. */
export interface TelegramUser {
  readonly id: number
  readonly is_bot?: boolean
  readonly username?: string
  readonly first_name?: string
}

/** Minimal Telegram chat. */
export interface TelegramChat {
  readonly id: number
  readonly type?: string
  readonly title?: string
  readonly is_forum?: boolean
}

/** One downloadable Telegram file or media payload. */
export interface TelegramFile {
  readonly file_id: string
  readonly file_unique_id?: string
  readonly file_size?: number
  readonly file_path?: string
  readonly mime_type?: string
  readonly file_name?: string
  readonly duration?: number
}

/** One size of a Telegram photo. */
export interface TelegramPhotoSize {
  readonly file_id: string
  readonly file_unique_id?: string
  readonly width?: number
  readonly height?: number
  readonly file_size?: number
}

/** Minimal Telegram message. */
export interface TelegramMessage {
  readonly message_id: number
  readonly date?: number
  readonly chat: TelegramChat
  readonly from?: TelegramUser
  readonly text?: string
  readonly caption?: string
  readonly voice?: TelegramFile
  readonly audio?: TelegramFile
  readonly document?: TelegramFile
  readonly animation?: TelegramFile
  readonly video?: TelegramFile
  readonly video_note?: TelegramFile
  readonly photo?: readonly TelegramPhotoSize[]
  readonly message_thread_id?: number
  readonly is_topic_message?: boolean
  readonly reply_to_message?: TelegramMessage
  readonly forum_topic_created?: { readonly name: string }
  readonly reply_markup?: { readonly inline_keyboard?: InlineKeyboard }
}

/** One inline keyboard button. */
export interface InlineKeyboardButton {
  readonly text: string
  readonly callback_data: string
}

/** One inline keyboard: rows of buttons. */
export type InlineKeyboard = readonly (readonly InlineKeyboardButton[])[]

/** One bot command published to Telegram's command menu. */
export interface TelegramBotCommand {
  readonly command: string
  readonly description: string
}

/** Minimal callback query. */
export interface TelegramCallbackQuery {
  readonly id: string
  readonly from: TelegramUser
  readonly message?: TelegramMessage
  readonly data?: string
}

/** One chat member. */
export interface TelegramChatMember {
  readonly status: string
  /** Telegram sets this on restricted members; false means "not in the chat". */
  readonly is_member?: boolean
  readonly user: TelegramUser
}

/** One membership update. */
export interface TelegramChatMemberUpdated {
  readonly chat: TelegramChat
  readonly from: TelegramUser
  readonly date: number
  readonly old_chat_member: TelegramChatMember
  readonly new_chat_member: TelegramChatMember
}

/** One update page item. */
export interface TelegramUpdate {
  readonly update_id: number
  readonly message?: TelegramMessage
  readonly edited_message?: TelegramMessage
  readonly callback_query?: TelegramCallbackQuery
  readonly chat_member?: TelegramChatMemberUpdated
  readonly my_chat_member?: TelegramChatMemberUpdated
  /** A membership payload the client could not read; delivery must close. */
  readonly malformed_membership?: true
}

/** One `getUpdates` page at most; a full page that stalls is a monitoring risk. */
export const UPDATE_PAGE_LIMIT = 100

/** The update kinds polling asks for; membership events are required for the audience gate. */
export const ALLOWED_UPDATES = [
  'message',
  'callback_query',
  'chat_member',
  'my_chat_member',
] as const

/** Telegram Bot API refuses `getFile` and file downloads above this size. */
export const TELEGRAM_DOWNLOAD_LIMIT_BYTES = 20 * 1024 * 1024

/** Telegram Bot API refuses one uploaded document above this size. */
export const TELEGRAM_UPLOAD_LIMIT_BYTES = 50 * 1024 * 1024

/** File metadata returned by `getFile`. */
export interface TelegramFileInfo {
  readonly file_id: string
  readonly file_unique_id?: string
  readonly file_size?: number
  readonly file_path?: string
}

/** One local file uploaded to Telegram. */
export interface TelegramFileUpload {
  readonly name: string
  readonly bytes: Uint8Array
  readonly mimeType?: string
  readonly caption?: string
  readonly threadId?: number
}

/** Client options; `fetchImpl` and `baseUrl` exist for the local fake server test. */
export interface TelegramClientOptions {
  readonly token: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly requestTimeoutMs?: number
}

/** Message options shared by send and edit. */
export interface SendOptions {
  readonly threadId?: number
  readonly replyMarkup?: InlineKeyboard | null
  readonly replyToMessageId?: number
  /** Parse the text as Telegram HTML entities. */
  readonly parseMode?: 'HTML'
}

interface TelegramEnvelope {
  readonly ok: boolean
  readonly result?: unknown
  readonly description?: string
  readonly error_code?: number
  readonly parameters?: { readonly retry_after?: number }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether the membership payload of one update is readable; an absent payload is fine. */
function isMembershipPayloadValid(update: Record<string, unknown>): boolean {
  const membership = update.chat_member !== undefined ? update.chat_member : update.my_chat_member
  if (membership === undefined) return true
  if (!isRecord(membership)) return false
  const chat = membership.chat
  const member = membership.new_chat_member
  if (!isRecord(chat) || typeof chat.id !== 'number' || !Number.isSafeInteger(chat.id)) {
    return false
  }
  if (!isRecord(member) || typeof member.status !== 'string') return false
  const user = member.user
  return (
    isRecord(user) && typeof user.id === 'number' && Number.isSafeInteger(user.id) && user.id > 0
  )
}

/** Stable request-timeout classification without leaking the request URL. */
function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

/** The disabled link-preview object required on every session-text send and edit. */
export const LINK_PREVIEW_DISABLED = { is_disabled: true } as const

/** A missing receipt cannot prove delivery; classify it as an unknown outcome. */
function requireReceipt(result: unknown, method: string, chatId: number): void {
  if (
    !isRecord(result) ||
    typeof result.message_id !== 'number' ||
    !Number.isSafeInteger(result.message_id) ||
    result.message_id <= 0 ||
    !isRecord(result.chat) ||
    typeof result.chat.id !== 'number' ||
    !Number.isSafeInteger(result.chat.id) ||
    result.chat.id !== chatId
  ) {
    throw new TelegramError('network', `${method}: no valid receipt`)
  }
}

/** One Bot API client. */
export class TelegramClient {
  private readonly token: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly requestTimeoutMs: number
  /** Called with Telegram's retry_after so the shared queue pauses too. */
  onRateLimited?: (retryAfterMs: number) => void

  constructor(options: TelegramClientOptions) {
    this.token = options.token
    this.baseUrl = (options.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000
  }

  private async request<T>(
    method: string,
    init: RequestInit,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs ?? this.requestTimeoutMs)
    const composed = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/bot${this.token}/${method}`, {
        method: 'POST',
        ...init,
        signal: composed,
      })
    } catch (error) {
      if (signal?.aborted) throw new TelegramError('aborted', `${method}: request aborted`)
      if (isTimeout(error)) throw new TelegramError('network', `${method}: request timed out`)
      throw new TelegramError('network', `${method}: request failed`)
    }
    let payload: TelegramEnvelope | undefined
    try {
      const parsed: unknown = await response.json()
      if (isRecord(parsed)) payload = parsed as unknown as TelegramEnvelope
    } catch {
      payload = undefined
    }
    if (payload?.ok === true) return payload.result as T
    const rawDescription =
      payload !== undefined && typeof payload.description === 'string'
        ? payload.description
        : `HTTP ${String(response.status)}`
    // An upstream description can echo the request URL; never let it carry the token.
    const description = rawDescription.replaceAll(this.token, '<redacted>')
    const status = payload?.error_code ?? response.status
    const retryAfter = payload?.parameters?.retry_after
    if (status === 401)
      throw new TelegramError('unauthorized', `${method}: unauthorized`, undefined, status)
    if (status === 403)
      throw new TelegramError('forbidden', `${method}: ${description}`, undefined, status)
    if (status === 409)
      throw new TelegramError('conflict', `${method}: ${description}`, undefined, status)
    if (status === 429) {
      const seconds = typeof retryAfter === 'number' ? retryAfter : 1
      const retryAfterMs = Math.max(1, seconds) * 1000
      this.onRateLimited?.(retryAfterMs)
      throw new TelegramError('rate-limited', `${method}: rate limited`, retryAfterMs, status)
    }
    if (status >= 500)
      throw new TelegramError('server', `${method}: ${description}`, undefined, status)
    if (/message thread not found/i.test(description)) {
      throw new TelegramError(
        'thread-not-found',
        `${method}: message thread not found`,
        undefined,
        status,
      )
    }
    if (status >= 400)
      throw new TelegramError('bad-request', `${method}: ${description}`, undefined, status)
    throw new TelegramError('network', `${method}: unexpected response`, undefined, status)
  }

  private async call<T>(
    method: string,
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    return await this.request<T>(
      method,
      {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      },
      signal,
      timeoutMs,
    )
  }

  /** Confirm the bot identity; the id keys the stored state. */
  async getMe(): Promise<{
    readonly id: number
    readonly is_bot: boolean
    readonly username?: string
  }> {
    const result = await this.call<unknown>('getMe', {})
    if (
      !isRecord(result) ||
      result.is_bot !== true ||
      typeof result.id !== 'number' ||
      !Number.isSafeInteger(result.id) ||
      result.id <= 0 ||
      (result.username !== undefined && typeof result.username !== 'string')
    ) {
      throw new TelegramError('bad-request', 'getMe: malformed bot identity')
    }
    return result as { readonly id: number; readonly is_bot: boolean; readonly username?: string }
  }

  /** Count the humans and bots in the served group. */
  async getChatMemberCount(chatId: number): Promise<number> {
    const result = await this.call<unknown>('getChatMemberCount', { chat_id: chatId })
    if (typeof result !== 'number' || !Number.isFinite(result) || result < 0) {
      throw new TelegramError('bad-request', 'getChatMemberCount: malformed result')
    }
    return result
  }

  /** Read one member, including the bot itself. */
  async getChatMember(chatId: number, userId: number): Promise<TelegramChatMember> {
    const result = await this.call<unknown>('getChatMember', {
      chat_id: chatId,
      user_id: userId,
    })
    if (!isRecord(result) || typeof result.status !== 'string') {
      throw new TelegramError('bad-request', 'getChatMember: malformed member')
    }
    return result as unknown as TelegramChatMember
  }

  /** Long-poll one update page with the stored offset. */
  async getUpdates(
    offset: number | undefined,
    timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    const result = await this.call<unknown>(
      'getUpdates',
      {
        ...(offset === undefined ? {} : { offset }),
        timeout: timeoutSec,
        limit: UPDATE_PAGE_LIMIT,
        allowed_updates: [...ALLOWED_UPDATES],
      },
      signal,
      (timeoutSec + 15) * 1000,
    )
    if (
      !Array.isArray(result) ||
      !result.every(
        (update) =>
          isRecord(update) &&
          typeof update.update_id === 'number' &&
          Number.isSafeInteger(update.update_id) &&
          update.update_id > 0,
      )
    ) {
      throw new TelegramError('bad-request', 'getUpdates: malformed update array')
    }
    // A malformed membership update is untrusted input; keep its id so the cursor
    // advances but drop the unreadable membership payload instead of poisoning the
    // page (bridge.ts would otherwise read a missing user id).
    return result.map((update) => {
      // An unreadable membership payload is a monitoring failure, not an update
      // to acknowledge: keep its id and mark it so the bridge closes delivery.
      if (!isMembershipPayloadValid(update)) {
        return { update_id: update.update_id, malformed_membership: true as const }
      }
      return update
    }) as TelegramUpdate[]
  }

  /** Send one new message; session-derived text always disables link previews. */
  async sendMessage(
    chatId: number,
    text: string,
    options: SendOptions = {},
  ): Promise<TelegramMessage> {
    const result = await this.call<unknown>('sendMessage', {
      chat_id: chatId,
      text,
      link_preview_options: LINK_PREVIEW_DISABLED,
      ...(options.parseMode === undefined ? {} : { parse_mode: options.parseMode }),
      ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
      ...(options.replyToMessageId === undefined
        ? {}
        : { reply_parameters: { message_id: options.replyToMessageId } }),
      ...(options.replyMarkup === undefined || options.replyMarkup === null
        ? {}
        : { reply_markup: { inline_keyboard: options.replyMarkup } }),
    })
    requireReceipt(result, 'sendMessage', chatId)
    return result as unknown as TelegramMessage
  }

  /** Look up a Telegram-hosted file and its temporary download path. */
  async getFile(fileId: string, signal?: AbortSignal): Promise<TelegramFileInfo> {
    const result = await this.call<unknown>('getFile', { file_id: fileId }, signal)
    if (
      !isRecord(result) ||
      typeof result.file_id !== 'string' ||
      result.file_id === '' ||
      (result.file_unique_id !== undefined && typeof result.file_unique_id !== 'string') ||
      (result.file_path !== undefined && typeof result.file_path !== 'string') ||
      (result.file_size !== undefined &&
        (typeof result.file_size !== 'number' ||
          !Number.isSafeInteger(result.file_size) ||
          result.file_size < 0))
    ) {
      throw new TelegramError('bad-request', 'getFile: malformed file')
    }
    return result as unknown as TelegramFileInfo
  }

  /**
   * Download one Telegram file body without placing the token in errors.
   * Paths come from `getFile`; each segment is encoded and traversal is refused.
   */
  async downloadFile(
    filePath: string,
    options: { readonly signal?: AbortSignal; readonly maxBytes?: number } = {},
  ): Promise<Uint8Array> {
    const maxBytes = options.maxBytes ?? TELEGRAM_DOWNLOAD_LIMIT_BYTES
    const segments = filePath.split('/')
    if (
      filePath === '' ||
      filePath.startsWith('/') ||
      segments.some((segment) => segment === '' || segment === '.' || segment === '..')
    ) {
      throw new TelegramError('bad-request', 'downloadFile: invalid file path')
    }
    const url = `${this.baseUrl}/file/bot${this.token}/${segments
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`
    const timeout = AbortSignal.timeout(120_000)
    const composed =
      options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    let response: Response
    try {
      response = await this.fetchImpl(url, { method: 'GET', signal: composed })
    } catch (error) {
      if (options.signal?.aborted) throw new TelegramError('aborted', 'downloadFile: aborted')
      if (isTimeout(error)) throw new TelegramError('network', 'downloadFile: timed out')
      throw new TelegramError('network', 'downloadFile: request failed')
    }
    if (!response.ok) {
      const text = (await response.text().catch(() => '')).slice(0, 1000)
      let description = `HTTP ${String(response.status)}`
      let retryAfter: number | undefined
      try {
        const parsed: unknown = JSON.parse(text)
        if (isRecord(parsed)) {
          if (typeof parsed.description === 'string') description = parsed.description
          const parameters = parsed.parameters
          if (isRecord(parameters) && typeof parameters.retry_after === 'number') {
            retryAfter = parameters.retry_after
          }
        }
      } catch {
        // A non-JSON error body is represented by its status only.
      }
      description = description.replaceAll(this.token, '<redacted>')
      if (response.status === 401)
        throw new TelegramError('unauthorized', 'downloadFile: unauthorized', undefined, 401)
      if (response.status === 403)
        throw new TelegramError('forbidden', `downloadFile: ${description}`, undefined, 403)
      if (response.status === 429) {
        const retryAfterMs = Math.max(1, retryAfter ?? 1) * 1000
        this.onRateLimited?.(retryAfterMs)
        throw new TelegramError('rate-limited', 'downloadFile: rate limited', retryAfterMs, 429)
      }
      if (response.status >= 500)
        throw new TelegramError(
          'server',
          `downloadFile: ${description}`,
          undefined,
          response.status,
        )
      throw new TelegramError(
        'bad-request',
        `downloadFile: ${description}`,
        undefined,
        response.status,
      )
    }
    const announced = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(announced) && announced > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new TelegramError('bad-request', 'downloadFile: file exceeds the size limit')
    }
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = response.body?.getReader()
    if (reader !== undefined) {
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value === undefined) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw new TelegramError('bad-request', 'downloadFile: file exceeds the size limit')
          }
          chunks.push(value)
        }
      } catch (error) {
        if (error instanceof TelegramError) throw error
        if (options.signal?.aborted) throw new TelegramError('aborted', 'downloadFile: aborted')
        if (isTimeout(error)) throw new TelegramError('network', 'downloadFile: timed out')
        throw new TelegramError('network', 'downloadFile: body read failed')
      } finally {
        reader.releaseLock()
      }
    }
    return Buffer.concat(chunks)
  }

  /** Send one local file as a Telegram animation (GIF or silent H.264 MP4) or document. */
  async sendFile(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage> {
    const form = new FormData()
    form.set('chat_id', String(chatId))
    if (file.threadId !== undefined) form.set('message_thread_id', String(file.threadId))
    if (file.caption !== undefined && file.caption !== '') {
      form.set('caption', file.caption.slice(0, 1024))
    }
    const animation = isAnimationUpload(file)
    const method = animation ? 'sendAnimation' : 'sendDocument'
    const field = animation ? 'animation' : 'document'
    form.set(
      field,
      new Blob([new Uint8Array(file.bytes)], { type: file.mimeType ?? 'application/octet-stream' }),
      file.name,
    )
    const result = await this.request<unknown>(method, { body: form }, undefined, 120_000)
    requireReceipt(result, method, chatId)
    return result as unknown as TelegramMessage
  }

  /** Edit one message quietly; a null keyboard removes the inline keyboard. */
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options: SendOptions = {},
  ): Promise<boolean> {
    return this.call<boolean | TelegramMessage>('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      link_preview_options: LINK_PREVIEW_DISABLED,
      ...(options.replyMarkup === undefined
        ? {}
        : { reply_markup: { inline_keyboard: options.replyMarkup ?? [] } }),
    }).then((result) => result === true || isRecord(result))
  }

  /** Delete one message (used for deduplicated failures). */
  deleteMessage(chatId: number, messageId: number): Promise<boolean> {
    return this.call<boolean>('deleteMessage', { chat_id: chatId, message_id: messageId })
  }

  /** Acknowledge a button press so the client stops its spinner. */
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    return this.call<boolean>('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text === undefined ? {} : { text }),
    })
  }

  /** Show the typing state while a turn runs. */
  sendChatAction(chatId: number, threadId?: number): Promise<boolean> {
    return this.call<boolean>('sendChatAction', {
      chat_id: chatId,
      action: 'typing',
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
    })
  }

  /** Pin one message in a topic without a notification sound. */
  pinChatMessage(chatId: number, messageId: number, disableNotification = true): Promise<boolean> {
    return this.call<boolean>('pinChatMessage', {
      chat_id: chatId,
      message_id: messageId,
      disable_notification: disableNotification,
    })
  }

  /** Unpin one bot-managed message; omitted message ids unpin everything. */
  unpinChatMessage(chatId: number, messageId?: number): Promise<boolean> {
    return this.call<boolean>('unpinChatMessage', {
      chat_id: chatId,
      ...(messageId === undefined ? {} : { message_id: messageId }),
    })
  }

  /** Replace the bot's reaction on one message (used as a read/processed marker). */
  setMessageReaction(chatId: number, messageId: number, emoji: string | null): Promise<boolean> {
    return this.call<boolean>('setMessageReaction', {
      chat_id: chatId,
      message_id: messageId,
      reaction: emoji === null ? [] : [{ type: 'emoji', emoji }],
    })
  }

  /**
   * Create a forum topic. A network or 5xx outcome is reported as
   * `unknown-creation`, because Telegram offers neither an idempotency key nor
   * a listing endpoint to tell whether the topic exists.
   */
  async createForumTopic(
    chatId: number,
    name: string,
  ): Promise<{ readonly message_thread_id: number; readonly name: string }> {
    let result: unknown
    try {
      result = await this.call<unknown>('createForumTopic', { chat_id: chatId, name })
    } catch (error) {
      if (error instanceof TelegramError) {
        if (error.code === 'network' || error.code === 'server' || error.code === 'aborted') {
          throw new TelegramError('unknown-creation', 'createForumTopic: outcome unknown')
        }
        throw error
      }
      throw new TelegramError('unknown-creation', 'createForumTopic: outcome unknown')
    }
    const threadId = isRecord(result) ? result.message_thread_id : undefined
    // A valid envelope without a usable thread id is as ambiguous as a lost response.
    if (typeof threadId !== 'number' || !Number.isSafeInteger(threadId) || threadId <= 0) {
      throw new TelegramError('unknown-creation', 'createForumTopic: no valid thread id')
    }
    return {
      message_thread_id: threadId,
      name: isRecord(result) && typeof result.name === 'string' ? result.name : name,
    }
  }

  /** Rename a forum topic; Telegram never notifies on an edit. */
  editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean> {
    return this.call<boolean>('editForumTopic', {
      chat_id: chatId,
      message_thread_id: threadId,
      name,
    })
  }

  /** Publish the bot command list for one chat; Telegram returns true. */
  async setMyCommands(commands: readonly TelegramBotCommand[], chatId: number): Promise<boolean> {
    const result = await this.call<unknown>('setMyCommands', {
      commands,
      scope: { type: 'chat', chat_id: chatId },
    })
    if (result !== true) throw new TelegramError('bad-request', 'setMyCommands: malformed result')
    return true
  }
}
