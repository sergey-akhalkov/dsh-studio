import { afterEach, describe, expect, it } from 'vitest'
import {
  Hub,
  type HubLeadership,
  type HubPeers,
  type HubProposer,
  type HubTelegram,
} from '../src/host/mesh/hub.js'
import { applyHubCommand, HubStateMachine } from '../src/host/mesh/model.js'
import {
  type ConnectorEvent,
  type ConnectorMedia,
  type ConnectorStatus,
  emptyHubState,
  type HubCommand,
  type HubState,
  type InteractionReport,
  interactionKey,
} from '../src/host/mesh/protocol.js'
import {
  type InlineKeyboard,
  TelegramError,
  type TelegramFileUpload,
  type TelegramMessage,
  type TelegramUpdate,
} from '../src/host/telegram-client.js'

const OWNER = 7
const BOT = 99
const CHAT = -1001

class FakeLeadership implements HubLeadership {
  active = true
  currentTerm = 1
  epoch = 1
  isActiveLeader(): boolean {
    return this.active
  }
  activeLease(): { term: number; epoch: number } | undefined {
    return this.active ? { term: this.currentTerm, epoch: this.epoch } : undefined
  }
  term(): number {
    return this.currentTerm
  }
}

class FakeProposer implements HubProposer {
  readonly commands: HubCommand[] = []
  constructor(
    readonly machine: HubStateMachine,
    readonly leadership: FakeLeadership,
  ) {}
  async propose(command: HubCommand): Promise<void> {
    if (!this.leadership.active)
      throw Object.assign(new Error('not leader'), { code: 'not-leader' })
    this.machine.apply(0, this.leadership.currentTerm, command)
    this.commands.push(command)
  }
}

class FakeTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly calls: string[] = []
  readonly sent: {
    text: string
    threadId?: number
    replyMarkup?: InlineKeyboard | null
    messageId: number
    parseMode?: 'HTML'
  }[] = []
  readonly edits: { messageId: number; text: string; replyMarkup?: InlineKeyboard | null }[] = []
  readonly offsets: (number | undefined)[] = []
  readonly topics: string[] = []
  readonly topicEdits: { threadId: number; name: string }[] = []
  readonly answers: (string | undefined)[] = []
  readonly typing: { chatId: number; threadId?: number }[] = []
  readonly pins: { chatId: number; messageId: number }[] = []
  readonly unpins: { chatId: number; messageId?: number }[] = []
  readonly reactions: { messageId: number; emoji: string | null }[] = []
  readonly files: { chatId: number; file: TelegramFileUpload; messageId: number }[] = []
  nextMessageId = 500
  nextThreadId = 100
  private waiters: (() => void)[] = []

  queue(update: TelegramUpdate): void {
    this.updates.push(update)
    for (const wake of this.waiters.splice(0)) wake()
  }
  async getMe(): Promise<{ id: number; username?: string }> {
    this.calls.push('getMe')
    return { id: BOT, username: 'dsh_mesh_bot' }
  }
  async getChatMemberCount(chatId: number): Promise<number> {
    this.calls.push('getChatMemberCount')
    expect(chatId).toBe(CHAT)
    return 2
  }
  async getChatMember(
    _chatId: number,
    userId: number,
  ): Promise<{ status: string; user: { id: number } }> {
    this.calls.push('getChatMember')
    return { status: userId === BOT ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(
    offset: number | undefined,
    _timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    this.calls.push('getUpdates')
    this.offsets.push(offset)
    if (this.updates.length > 0) return this.updates.splice(0)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 15)
      const wake = (): void => {
        clearTimeout(timer)
        resolve()
      }
      this.waiters.push(wake)
      const abort = (): void => {
        clearTimeout(timer)
        reject(Object.assign(new Error('poll aborted'), { code: 'aborted' }))
      }
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
    })
    return this.updates.splice(0)
  }
  async sendMessage(
    chatId: number,
    text: string,
    options: {
      readonly threadId?: number
      readonly replyMarkup?: InlineKeyboard | null
      readonly parseMode?: 'HTML'
    } = {},
  ): Promise<TelegramMessage> {
    this.calls.push('sendMessage')
    expect(chatId).toBe(CHAT)
    const messageId = this.nextMessageId++
    this.sent.push({
      text,
      messageId,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
      ...(options.parseMode === undefined ? {} : { parseMode: options.parseMode }),
    })
    return {
      message_id: messageId,
      chat: { id: CHAT },
      ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
    }
  }
  async sendFile(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage> {
    this.calls.push('sendFile')
    expect(chatId).toBe(CHAT)
    const messageId = this.nextMessageId++
    this.files.push({ chatId, file, messageId })
    return { message_id: messageId, chat: { id: CHAT } }
  }
  async editMessageText(
    _chatId: number,
    messageId: number,
    text: string,
    options: { readonly replyMarkup?: InlineKeyboard | null } = {},
  ): Promise<boolean> {
    this.calls.push('editMessageText')
    this.edits.push({
      messageId,
      text,
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
    })
    return true
  }
  async answerCallbackQuery(_id: string, text?: string): Promise<boolean> {
    this.calls.push('answerCallbackQuery')
    this.answers.push(text)
    return true
  }
  async sendChatAction(chatId: number, threadId?: number): Promise<boolean> {
    this.calls.push('sendChatAction')
    this.typing.push({
      chatId,
      ...(threadId === undefined ? {} : { threadId }),
    })
    return true
  }
  async pinChatMessage(chatId: number, messageId: number): Promise<boolean> {
    this.calls.push('pinChatMessage')
    this.pins.push({ chatId, messageId })
    return true
  }
  async unpinChatMessage(chatId: number, messageId?: number): Promise<boolean> {
    this.calls.push('unpinChatMessage')
    this.unpins.push({
      chatId,
      ...(messageId === undefined ? {} : { messageId }),
    })
    return true
  }
  async setMessageReaction(
    chatId: number,
    messageId: number,
    emoji: string | null,
  ): Promise<boolean> {
    void chatId
    this.calls.push('setMessageReaction')
    this.reactions.push({ messageId, emoji })
    return true
  }
  async createForumTopic(_chatId: number, name: string): Promise<{ message_thread_id: number }> {
    this.calls.push('createForumTopic')
    this.topics.push(name)
    return { message_thread_id: this.nextThreadId++ }
  }
  async editForumTopic(_chatId: number, threadId: number, name: string): Promise<boolean> {
    this.calls.push('editForumTopic')
    this.topicEdits.push({ threadId, name })
    return true
  }
}

class FakePeers implements HubPeers {
  readonly localNodeId = 'desk'
  readonly calls: { nodeId: string; method: string; params: unknown }[] = []
  readonly statuses: Record<string, ConnectorStatus> = {
    desk: {
      nodeId: 'desk',
      label: 'Desk',
      workspaces: [{ id: 'w-desk', title: 'Desk project' }],
      presets: ['standard'],
    },
    laptop: {
      nodeId: 'laptop',
      label: 'Laptop',
      workspaces: [{ id: 'w-laptop', title: 'Laptop project' }],
      presets: ['chat'],
    },
  }
  readonly sessions = {
    desk: [{ sessionId: 's-desk', title: 'Desk task', running: false, archived: false }],
    laptop: [{ sessionId: 's-laptop', title: 'Laptop task', running: true, archived: false }],
  }
  readonly titles: Record<string, string> = {
    'desk:s-desk': 'Desk task',
    'laptop:s-laptop': 'Laptop task',
  }
  readonly prompts: {
    nodeId: string
    sessionId: string
    text: string
    requestId: string
    media?: ConnectorMedia
  }[] = []
  readonly creates: { nodeId: string; params: Record<string, unknown> }[] = []
  promptOutcome: 'delivered' | 'rejected' = 'delivered'
  offline = new Set<string>()
  nodeIds(): readonly string[] {
    return ['desk', 'laptop']
  }
  async call<T>(nodeId: string, method: string, params: unknown): Promise<T> {
    this.calls.push({ nodeId, method, params })
    if (this.offline.has(nodeId))
      throw Object.assign(new Error(`machine ${nodeId} is offline`), { code: 'network' })
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'connector.status':
        return this.statuses[nodeId] as T
      case 'connector.title': {
        const title = this.titles[`${nodeId}:${String(p.sessionId)}`]
        return (title === undefined ? {} : { title }) as T
      }
      case 'connector.list':
        return { sessions: this.sessions[nodeId as keyof typeof this.sessions] ?? [] } as T
      case 'connector.create':
        this.creates.push({ nodeId, params: p })
        return { sessionId: `created-${this.creates.length}` } as T
      case 'connector.prompt':
        this.prompts.push({
          nodeId,
          sessionId: String(p.sessionId),
          text: typeof p.text === 'string' ? p.text : '',
          requestId: String(p.requestId),
          ...(p.media === undefined ? {} : { media: p.media as ConnectorMedia }),
        })
        return { accepted: true, outcome: this.promptOutcome } as T
      case 'connector.stop':
        return { stopped: true, notice: 'Stop requested.' } as T
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop()
})

function messageUpdate(updateId: number, text: string, threadId?: number): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: CHAT, type: 'supergroup' },
      from: { id: OWNER },
      text,
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
    },
  }
}

function callbackUpdate(updateId: number, data: string, threadId?: number): TelegramUpdate {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: OWNER },
      data,
      message: {
        message_id: 1,
        chat: { id: CHAT, type: 'supergroup' },
        ...(threadId === undefined ? {} : { message_thread_id: threadId }),
      },
    },
  }
}

function cardCallbackUpdate(
  updateId: number,
  data: string,
  message: { messageId: number; text: string; replyMarkup: InlineKeyboard },
): TelegramUpdate {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: OWNER },
      data,
      message: {
        message_id: message.messageId,
        chat: { id: CHAT, type: 'supergroup' },
        text: message.text,
        reply_markup: { inline_keyboard: message.replyMarkup },
      },
    },
  }
}

function setup(
  options: {
    bound?: boolean
    topics?: HubState['topics']
    cluster?: { add(nodeId: string): Promise<string> }
  } = {},
) {
  let initial = emptyHubState()
  if (options.bound !== false)
    initial = applyHubCommand(initial, { type: 'hub.bind', chatId: CHAT, ownerId: OWNER })
  if (options.topics !== undefined) initial = { ...initial, topics: options.topics }
  const machine = new HubStateMachine(initial)
  const leadership = new FakeLeadership()
  const proposer = new FakeProposer(machine, leadership)
  const telegram = new FakeTelegram()
  const peers = new FakePeers()
  const hub = new Hub({
    nodeId: 'desk',
    ownerId: OWNER,
    chatId: CHAT,
    pollTimeoutSec: 1,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 8))),
    state: machine,
    leadership,
    proposer,
    peers,
    telegram,
    ...(options.cluster === undefined ? {} : { cluster: options.cluster }),
  })
  cleanups.push(() => hub.stop())
  return { hub, machine, leadership, proposer, telegram, peers }
}

async function waitFor(condition: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function lastButtons(telegram: FakeTelegram): { text: string; callback_data: string }[] {
  const last = telegram.sent.at(-1)
  return (
    last?.replyMarkup
      ?.flat()
      .filter(
        (button): button is { text: string; callback_data: string } => 'callback_data' in button,
      ) ?? []
  )
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`)
  return value
}

describe('mesh Hub', () => {
  it('binds only after owner /start and real audience verification, then drains durable outbox', async () => {
    const { hub, machine, telegram } = setup({ bound: false })
    telegram.queue(messageUpdate(1, '/start'))
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Hub connected')))
    expect(machine.state.boundChatId).toBe(CHAT)
    expect(machine.state.boundOwnerId).toBe(OWNER)
    expect(machine.state.outbox).toHaveLength(0)
    expect(machine.state.telegramFetchOffset).toBe(2)
    expect(telegram.calls).toContain('getChatMemberCount')
    expect(telegram.offsets[0]).toBeUndefined()
    expect(telegram.offsets.some((offset) => offset === 2)).toBe(true)
    hub.stop()
  })

  it('does not accept content commands before binding', async () => {
    const { hub, machine, telegram } = setup({ bound: false })
    telegram.queue(messageUpdate(1, '/sessions'))
    hub.start()
    await waitFor(() => machine.state.consumedUpdateIds.includes(1))
    expect(telegram.sent).toHaveLength(0)
    expect(machine.state.boundChatId).toBeUndefined()
    hub.stop()
  })

  it('renders assistant Markdown as Telegram HTML and splits long messages', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
      'desk\u0000s-long': {
        nodeId: 'desk',
        sessionId: 's-long',
        threadId: 56,
        title: 'Long task',
        createdAt: 2,
        verbose: true,
      },
    }
    const { hub, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:event-markdown',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: '**bold** and [docs](https://example.com)',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:event-long',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-long',
          seq: 2,
          text: '**bold** '.repeat(900),
          title: 'Long task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('<b>bold</b> and')))
    const formatted = must(
      telegram.sent.find((entry) => entry.text.includes('<b>bold</b> and')),
      'formatted assistant',
    )
    expect(formatted.parseMode).toBe('HTML')
    expect(formatted.text).toBe('<b>bold</b> and <a href="https://example.com">docs</a>')
    expect(formatted.threadId).toBeTypeOf('number')
    await waitFor(
      () =>
        telegram.sent.filter(
          (entry) => entry.parseMode === 'HTML' && entry.threadId !== formatted.threadId,
        ).length > 1,
    )
    const parts = telegram.sent.filter(
      (entry) => entry.parseMode === 'HTML' && entry.threadId !== formatted.threadId,
    )
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) {
      expect(part.text).toContain('<b>bold</b>')
      expect(part.text).not.toContain('**')
    }
  })

  it('sends only the final assistant text on turn end in a quiet default topic', async () => {
    const { hub, machine, telegram } = setup()
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'Working on it',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:seq:2:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 2,
          text: '**Final** answer',
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 3,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 2, text: '**Final** answer' },
          title: 'Desk task',
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('<b>Final</b> answer')))
    expect(telegram.sent.some((entry) => entry.text.includes('Working on it'))).toBe(false)
    expect(
      telegram.sent.filter((entry) => entry.text.includes('<b>Final</b> answer')),
    ).toHaveLength(1)
    expect(telegram.topics).toHaveLength(1)
    expect(machine.state.topics['desk\u0000s-desk']?.verbose).toBeUndefined()
    hub.stop()
  })

  it('creates no topic for suppressed quiet assistant text', async () => {
    const { hub, machine, telegram } = setup()
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'Working only',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => machine.state.pendingEvents.length === 0)
    expect(telegram.topics).toHaveLength(0)
    expect(telegram.sent).toHaveLength(0)
    hub.stop()
  })

  it('suppresses direct GUI prompt echoes in a quiet topic', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:prompt',
          nodeId: 'desk',
          kind: 'prompt',
          sessionId: 's-desk',
          seq: 1,
          text: 'Check **this**',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:seq:2:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 2,
          text: 'Done',
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 3,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 2, text: 'Done' },
          title: 'Desk task',
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Done'))
    expect(telegram.sent.some((entry) => entry.text.includes('<blockquote>'))).toBe(false)
    await waitFor(() => machine.state.pendingEvents.length === 0)
    hub.stop()
  })

  it('falls back to a generic completion for a legacy silent turn-end', async () => {
    const { hub, telegram } = setup()
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 1,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() =>
      telegram.sent.some((entry) => entry.text.includes('Turn completed without assistant text')),
    )
    expect(
      telegram.sent.filter((entry) => entry.text.includes('Turn completed without assistant text')),
    ).toHaveLength(1)
    hub.stop()
  })

  it('does not resend an uncertain streamed assistant identity after a quiet turn end', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    let attempts = 0
    telegram.sendMessage = async () => {
      attempts += 1
      throw new TelegramError('network', 'lost response')
    }
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'uncertain',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => machine.state.attention.some((item) => item.kind === 'unknown'))
    expect(attempts).toBe(1)
    const topic = must(topics['desk\u0000s-desk'], 'desk topic')
    machine.apply(0, 1, { type: 'topic.bind', topic: { ...topic, verbose: false } })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 2,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: 'uncertain' },
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => machine.state.pendingEvents.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(attempts).toBe(1)
    expect(machine.state.completedOutboxIds).toContain('message:desk:s-desk:seq:1:assistant:0')
    hub.stop()
  })

  it('switches a topic to verbose streaming with /verbose and back to quiet with /quiet', async () => {
    const topics = {
      'laptop\u0000s-laptop': {
        nodeId: 'laptop',
        sessionId: 's-laptop',
        threadId: 77,
        title: 'Laptop task',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram, peers } = setup({ topics })
    telegram.queue(messageUpdate(1, '/verbose', 77))
    hub.start()
    await waitFor(() => machine.state.topics['laptop\u0000s-laptop']?.verbose === true)
    await waitFor(() =>
      telegram.sent.some((entry) => entry.threadId === 77 && entry.text.includes('Verbose')),
    )
    expect(peers.prompts).toHaveLength(0)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:3:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 3,
          title: 'Renamed task',
          text: 'Streaming now',
          turn: 1,
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Streaming now'))
    await waitFor(() => telegram.topicEdits.some((entry) => entry.name === 'laptop · Renamed task'))
    expect(machine.state.topics['laptop\u0000s-laptop']?.verbose).toBe(true)
    telegram.queue(messageUpdate(2, '/quiet', 77))
    await waitFor(() => machine.state.topics['laptop\u0000s-laptop']?.verbose === false)
    await waitFor(() =>
      telegram.sent.some((entry) => entry.threadId === 77 && entry.text.includes('Quiet mode')),
    )
    expect(peers.prompts).toHaveLength(0)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:turn:1:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 4,
          title: 'Renamed task',
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 3, text: 'Streaming now' },
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => machine.state.pendingEvents.length === 0)
    await waitFor(() => machine.state.outbox.length === 0)
    expect(telegram.sent.filter((entry) => entry.text === 'Streaming now')).toHaveLength(1)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:5:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 5,
          title: 'Renamed task',
          text: 'intermediate',
          turn: 2,
          createdAt: 4,
        } satisfies ConnectorEvent,
        {
          id: 'laptop:s-laptop:turn:2:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 6,
          title: 'Renamed task',
          text: 'Turn completed.',
          turn: 2,
          notify: false,
          final: { seq: 5, text: 'Only final' },
          createdAt: 5,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Only final'))
    expect(telegram.sent.some((entry) => entry.text === 'intermediate')).toBe(false)
    hub.stop()
  })

  it('renders connector owner prompts as quoted HTML before the reply', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
    }
    const { hub, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:prompt',
          nodeId: 'desk',
          kind: 'prompt',
          sessionId: 's-desk',
          seq: 1,
          text: 'Check **this** <now>',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:seq:2:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 2,
          text: '**Done**',
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('<b>Done</b>')))
    const quote = must(
      telegram.sent.find((entry) => entry.text.includes('<blockquote>')),
      'owner quote',
    )
    const reply = must(
      telegram.sent.find((entry) => entry.text.includes('<b>Done</b>')),
      'assistant reply',
    )
    expect(quote.parseMode).toBe('HTML')
    expect(quote.text).toBe('<blockquote>You: Check **this** &lt;now&gt;</blockquote>')
    expect(quote.threadId).toBe(reply.threadId)
    expect(telegram.sent.indexOf(quote)).toBeLessThan(telegram.sent.indexOf(reply))
  })

  it('falls back to plain text when Telegram rejects mesh HTML entities', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
    }
    const { hub, telegram } = setup({ topics })
    const original = telegram.sendMessage.bind(telegram)
    let rejected = 0
    telegram.sendMessage = async (chatId, text, options = {}) => {
      if (options.parseMode === 'HTML') {
        rejected += 1
        throw new TelegramError('bad-request', "Bad Request: can't parse entities: unsupported")
      }
      return original(chatId, text, options)
    }
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:event-fallback',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 3,
          text: '**bold** & <tag>',
          title: 'Desk task',
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'bold & <tag>'))
    expect(rejected).toBe(1)
    const fallback = must(
      telegram.sent.find((entry) => entry.text === 'bold & <tag>'),
      'plain fallback',
    )
    expect(fallback.parseMode).toBeUndefined()
  })

  it('lists root sessions from all machines with machine-grouped actions', async () => {
    const { hub, machine, telegram, peers } = setup()
    telegram.queue(messageUpdate(1, '/sessions'))
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.startsWith('Sessions')))
    const panel = must(
      telegram.sent.find((entry) => entry.text.startsWith('Sessions')),
      'sessions panel',
    )
    expect(panel.text).toContain('Desk — 1')
    expect(panel.text).toContain('Laptop — 1')
    expect(panel.replyMarkup?.flat().some((button) => button.text.includes('Laptop task'))).toBe(
      true,
    )
    expect(peers.calls.filter((call) => call.method === 'connector.list')).toHaveLength(2)
    expect(machine.state.outbox).toHaveLength(0)
    hub.stop()
  })

  it('creates a session on the selected machine through /new wizard and queues the idea', async () => {
    const { hub, machine, telegram, peers } = setup()
    telegram.queue(messageUpdate(1, '/new'))
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Choose a machine')))
    let buttons = lastButtons(telegram)
    const laptop = must(
      buttons.find((button) => button.text.includes('Laptop')),
      'laptop button',
    )
    telegram.queue(callbackUpdate(2, laptop.callback_data))
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Choose a project')))
    buttons = lastButtons(telegram)
    const workspace = must(
      buttons.find((button) => button.text.includes('Laptop project')),
      'laptop workspace button',
    )
    telegram.queue(callbackUpdate(3, workspace.callback_data))
    await waitFor(() =>
      telegram.sent.some((entry) => entry.text.includes('Choose an agent preset')),
    )
    buttons = lastButtons(telegram)
    const preset = must(
      buttons.find((button) => button.text.includes('chat')),
      'laptop preset button',
    )
    telegram.queue(callbackUpdate(4, preset.callback_data))
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Send the idea')))
    expect(machine.state.drafts.owner?.stage).toBe('idea')
    telegram.queue(messageUpdate(5, 'Fix the build on laptop'))
    await waitFor(() =>
      telegram.sent.some((entry) => entry.text.includes('Session created on laptop')),
    )
    expect(peers.creates).toEqual([
      {
        nodeId: 'laptop',
        params: { requestId: 'mesh-new-1001-5-5', workspaceId: 'w-laptop', agentPreset: 'chat' },
      },
    ])
    expect(peers.prompts).toEqual([
      {
        nodeId: 'laptop',
        sessionId: 'created-1',
        text: 'Fix the build on laptop',
        requestId: 'mesh-new-1001-5-5:idea',
      },
    ])
    expect(telegram.topics[0]).toContain('laptop')
    const createdMessage = must(
      telegram.sent.find((entry) => entry.text.includes('Session created on laptop')),
      'created confirmation',
    )
    expect(createdMessage.threadId).toBeTypeOf('number')
    expect(machine.state.drafts.owner).toBeUndefined()
    hub.stop()
  })

  it('routes a topic prompt once to the owning machine with a stable request id', async () => {
    const topics = {
      'laptop\u0000s-laptop': {
        nodeId: 'laptop',
        sessionId: 's-laptop',
        threadId: 77,
        title: 'Laptop task',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram, peers } = setup({ topics })
    telegram.queue(messageUpdate(1, 'Run the tests', 77))
    hub.start()
    await waitFor(() => peers.prompts.length === 1)
    expect(peers.prompts[0]).toEqual({
      nodeId: 'laptop',
      sessionId: 's-laptop',
      text: 'Run the tests',
      requestId: 'mesh-prompt-1001-1-1',
    })
    await waitFor(() => telegram.pins.length === 1)
    expect(telegram.pins[0]).toEqual({ chatId: CHAT, messageId: 1 })
    expect(telegram.reactions).toContainEqual({ messageId: 1, emoji: '👀' })
    expect(machine.state.topics['laptop\u0000s-laptop']?.pinnedMessageId).toBe(1)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:3:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 3,
          text: 'Done from laptop',
          turn: 1,
          createdAt: 2,
        },
        {
          id: 'laptop:s-laptop:turn:1:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 4,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 3, text: 'Done from laptop' },
          createdAt: 3,
        },
      ],
    })
    await waitFor(() => telegram.reactions.some((entry) => entry.emoji === '👍'))
    expect(telegram.sent.some((entry) => entry.text === 'Done from laptop')).toBe(true)
    expect(
      telegram.sent.some((entry) => entry.text.includes('Turn completed without assistant text')),
    ).toBe(false)
    telegram.queue(messageUpdate(3, 'Run them again', 77))
    await waitFor(() => telegram.pins.length === 2)
    expect(telegram.unpins).toContainEqual({ chatId: CHAT, messageId: 1 })
    expect(machine.state.topics['laptop\u0000s-laptop']?.pinnedMessageId).toBe(3)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:5:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 5,
          text: 'Done again',
          turn: 2,
          createdAt: 4,
        },
        {
          id: 'laptop:s-laptop:turn:2:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 6,
          text: 'Turn completed.',
          turn: 2,
          notify: false,
          final: { seq: 5, text: 'Done again' },
          createdAt: 5,
        },
      ],
    })
    await waitFor(() =>
      telegram.reactions.some((entry) => entry.messageId === 3 && entry.emoji === '👍'),
    )
    await waitFor(() => machine.state.pendingUpdates.length === 0)
    expect(peers.creates).toHaveLength(0)
    hub.stop()
  })

  it('renders a remote question card and returns the first button answer to its node', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    const report: InteractionReport = {
      nodeId: 'desk',
      sessionId: 's-desk',
      title: 'Desk task',
      callRef: '0123456789abcdef',
      copyId: 'abcdef',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      payload: {
        kind: 'question',
        questions: [
          {
            id: 'q1',
            question: 'Which branch?',
            options: [{ label: 'main' }, { label: 'feature' }],
            multiSelect: false,
            approvalIntent: false,
          },
        ],
      },
    }
    hub.start()
    await waitFor(() => machine.state.boundChatId === CHAT)
    const view = await hub.handleRpc('desk', 'hub.interactionReport', {
      report,
      title: 'Desk task',
    })
    expect(view).toMatchObject({ state: 'open', copyId: 'abcdef' })
    await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Which branch?')))
    const card = must(
      telegram.sent.find((entry) => entry.text.includes('Which branch?')),
      'question card',
    )
    expect(card.threadId).toBe(55)
    const option = must(
      card.replyMarkup?.flat().find((button) => button.text.includes('feature')),
      'feature button',
    )
    telegram.queue(callbackUpdate(1, option.callback_data, 55))
    await waitFor(
      () =>
        machine.state.interactions[interactionKey('desk', report.callRef)]?.state === 'answered',
    )
    await expect(
      hub.handleRpc('desk', 'hub.interactionPoll', { nodeId: 'desk', callRef: report.callRef }),
    ).resolves.toMatchObject({
      state: 'answered',
      decision: { kind: 'question', answer: { answers: [{ id: 'q1', selected: ['feature'] }] } },
    })
    await waitFor(() =>
      telegram.edits.some(
        (entry) => entry.text.includes('Answered: feature') && entry.replyMarkup === null,
      ),
    )
    hub.stop()
  })

  it('self-fences on lease loss: no further Telegram calls happen in flight or after it', async () => {
    const { hub, telegram, leadership, machine } = setup()
    hub.start()
    await waitFor(() => telegram.calls.filter((call) => call === 'getUpdates').length >= 1)
    await waitFor(() => machine.state.boundChatId === CHAT)
    leadership.active = false
    await new Promise((resolve) => setTimeout(resolve, 15))
    const callsAtFence = telegram.calls.length
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(telegram.calls.length).toBe(callsAtFence)
    expect(machine.state.outbox).toHaveLength(0)
    hub.stop()
  })

  it('records an outbox item with unknown outcome when Telegram loses the send response', async () => {
    const { hub, machine, telegram, leadership } = setup()
    telegram.sendMessage = async () => {
      throw new TelegramError('network', 'lost response')
    }
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:event-1',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'hello',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 2,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: 'hello' },
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => machine.state.attention.some((item) => item.kind === 'unknown'))
    expect(machine.state.outbox).toHaveLength(0)
    expect(telegram.calls.includes('createForumTopic')).toBe(true)
    leadership.active = false
    hub.stop()
  })

  it('recovers a sending item when the same node regains a new lease epoch in the same term', async () => {
    const { hub, machine, telegram, leadership, proposer } = setup()
    machine.apply(1, 1, {
      type: 'outbox.enqueue',
      items: [
        {
          id: 'sending-before-fence',
          kind: 'send',
          chatId: CHAT,
          text: 'hello',
          purpose: 'message',
          priority: 2,
          createdAt: 1,
        },
      ],
    })
    machine.apply(2, 1, {
      type: 'outbox.claim',
      id: 'sending-before-fence',
      nodeId: 'desk',
      term: 1,
      epoch: 1,
    })
    hub.start()
    await waitFor(() =>
      proposer.commands.some((command) => command.type === 'outbox.recover' && command.epoch === 1),
    )
    expect(machine.state.outbox.some((item) => item.id === 'sending-before-fence')).toBe(true)
    leadership.active = false
    await new Promise((resolve) => setTimeout(resolve, 30))
    leadership.epoch = 2
    leadership.active = true
    await waitFor(() =>
      machine.state.attention.some((item) => item.id === 'delivery:sending-before-fence'),
    )
    expect(machine.state.outbox.some((item) => item.id === 'sending-before-fence')).toBe(false)
    expect(telegram.calls).toContain('getUpdates')
    hub.stop()
  })

  it('posts a follow-up outcome notice when the original card message id is unknown', async () => {
    const { hub, machine, telegram } = setup()
    const callRef = '1111222233334444'
    const report: InteractionReport = {
      nodeId: 'desk',
      sessionId: 's-desk',
      title: 'Desk task',
      callRef,
      copyId: 'abcdef',
      createdAt: 1,
      expiresAt: 60_000,
      payload: {
        kind: 'question',
        questions: [
          {
            id: 'q1',
            question: 'Choose?',
            options: [{ label: 'A' }, { label: 'B' }],
            multiSelect: false,
            approvalIntent: false,
          },
        ],
      },
    }
    machine.apply(1, 1, { type: 'interaction.report', report, threadId: 55, title: 'Desk task' })
    machine.apply(2, 1, {
      type: 'outbox.claim',
      id: `card:${callRef}`,
      nodeId: 'desk',
      term: 1,
      epoch: 1,
    })
    machine.apply(3, 1, { type: 'outbox.recover', nodeId: 'desk', term: 2, epoch: 1 })
    machine.apply(4, 2, {
      type: 'interaction.decide',
      nodeId: 'desk',
      callRef,
      decision: { kind: 'question', answer: { answers: [{ id: 'q1', selected: ['A'] }] } },
      outcomeText: 'Answered: A',
    })
    expect(machine.state.interactions[interactionKey('desk', callRef)]?.messageId).toBeUndefined()
    hub.start()
    await waitFor(() =>
      telegram.sent.some((entry) => entry.threadId === 55 && entry.text.includes('Answered: A')),
    )
    expect(machine.state.outbox).toHaveLength(0)
    expect(
      machine.state.attention.some(
        (item) => item.kind === 'unknown' && item.id === `delivery:outcome:${callRef}`,
      ),
    ).toBe(true)
    hub.stop()
  })

  it('shows cluster-add progress and result on the offer card', async () => {
    const added: string[] = []
    const { hub, machine, telegram } = setup({
      cluster: {
        add: async (nodeId) => {
          added.push(nodeId)
          return `✅ ${nodeId} (${nodeId}) added to the cluster. Members: pc, ${nodeId}`
        },
      },
    })
    hub.start()
    await hub.offerClusterCandidates([
      { nodeId: 'neuro', label: 'neuro' },
      { nodeId: 'studio', label: 'Studio' },
    ])
    await waitFor(() => telegram.sent.length === 1)
    const offer = must(telegram.sent[0], 'offer')
    const keyboard = offer.replyMarkup ?? []
    const button = must(
      keyboard.flat().find((entry) => entry.text.includes('neuro')),
      'neuro button',
    )
    telegram.queue(
      cardCallbackUpdate(2, button.callback_data, {
        messageId: offer.messageId,
        text: offer.text,
        replyMarkup: keyboard,
      }),
    )
    await waitFor(() => telegram.edits.length >= 2 && machine.state.outbox.length === 0)
    expect(telegram.answers.at(-1)).toContain('Adding neuro')
    expect(telegram.edits[0]?.text).toContain('⏳ Adding neuro')
    expect(telegram.edits[0]?.replyMarkup?.flat().map((entry) => entry.text)).toEqual(['➕ Studio'])
    const result = telegram.edits.at(-1)
    expect(result?.messageId).toBe(offer.messageId)
    expect(result?.text).toContain('✅ neuro (neuro) added to the cluster')
    expect(result?.text).toContain('Found PCs')
    expect(result?.replyMarkup?.flat().map((entry) => entry.text)).toEqual(['➕ Studio'])
    expect(telegram.sent).toHaveLength(1)
    expect(added).toEqual(['neuro'])
    hub.stop()
  })

  it('shows cluster-add failure and restores the retry button', async () => {
    const { hub, machine, telegram } = setup({
      cluster: { add: async () => Promise.reject(new Error('learner did not catch up')) },
    })
    hub.start()
    await hub.offerClusterCandidates([{ nodeId: 'neuro', label: 'neuro' }])
    await waitFor(() => telegram.sent.length === 1)
    const offer = must(telegram.sent[0], 'offer')
    const keyboard = offer.replyMarkup ?? []
    const button = must(keyboard.flat()[0], 'neuro button')
    telegram.queue(
      cardCallbackUpdate(2, button.callback_data, {
        messageId: offer.messageId,
        text: offer.text,
        replyMarkup: keyboard,
      }),
    )
    await waitFor(() => telegram.edits.length >= 2 && machine.state.outbox.length === 0)
    expect(telegram.edits[0]?.replyMarkup?.flat()).toEqual([])
    const result = telegram.edits.at(-1)
    expect(result?.messageId).toBe(offer.messageId)
    expect(result?.text).toContain('⚠️ Could not add neuro: learner did not catch up')
    expect(result?.text).toContain('Found PCs')
    expect(result?.replyMarkup?.flat().map((entry) => entry.text)).toEqual(['➕ neuro'])
    expect(telegram.sent).toHaveLength(1)
    hub.stop()
  })

  it('drops duplicate silent-turn events at Hub intake', async () => {
    const { hub, machine } = setup()
    const events: ConnectorEvent[] = Array.from({ length: 50 }, (_, turn) => ({
      id: `neuro:s1:turn:${turn}:done`,
      nodeId: 'neuro',
      kind: 'turn-end',
      sessionId: 's1',
      seq: turn,
      text: 'Turn completed.',
      turn,
      createdAt: turn,
    }))
    const result = (await hub.handleRpc('neuro', 'hub.events', {
      nodeId: 'neuro',
      events,
    })) as { accepted: readonly string[] }
    expect(result.accepted).toHaveLength(50)
    expect(machine.state.pendingEvents).toHaveLength(1)
  })

  it('coalesces silent turns without starving outbox delivery', async () => {
    const { hub, machine, telegram } = setup()
    const silentText = '✅ Turn completed without assistant text.'
    const notices = [0, 1, 2].map((turn) => ({
      id: `done:neuro:s1:turn:${turn}:done`,
      kind: 'send' as const,
      chatId: CHAT,
      text: silentText,
      purpose: 'message' as const,
      priority: 1,
      createdAt: turn,
    }))
    machine.apply(1, 1, {
      type: 'outbox.enqueue',
      items: [
        ...notices,
        {
          id: 'real-answer',
          kind: 'send',
          chatId: CHAT,
          text: 'Real answer',
          purpose: 'message',
          priority: 0,
          createdAt: 4,
        },
      ],
    })
    const events: ConnectorEvent[] = Array.from({ length: 50 }, (_, index) => ({
      id: `neuro:s1:turn:${index + 10}:done`,
      nodeId: 'neuro',
      kind: 'turn-end',
      sessionId: 's1',
      seq: index + 10,
      text: 'Turn completed.',
      turn: index + 10,
      createdAt: index + 10,
    }))
    machine.apply(2, 1, { type: 'events.ingest', events })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Real answer'))
    expect(machine.state.pendingEvents.length).toBeGreaterThan(0)
    await waitFor(
      () => machine.state.pendingEvents.length === 0 && machine.state.outbox.length === 0,
    )
    expect(telegram.sent.filter((entry) => entry.text === 'Real answer')).toHaveLength(1)
    expect(telegram.sent.filter((entry) => entry.text === silentText)).toHaveLength(1)
    expect(machine.state.completedOutboxIds).toEqual(
      expect.arrayContaining(['done:neuro:s1:turn:0:done', 'done:neuro:s1:turn:1:done']),
    )
    expect(machine.state.attention).toHaveLength(0)
    hub.stop()
  })

  it('uses a readable fallback topic title and renames it when the real title arrives', async () => {
    const { hub, machine, telegram } = setup()
    const sessionId = 'session-8793d514-8bee-4c4d-ad1c-db7fb357b2cb'
    const first: ConnectorEvent = {
      id: `neuro:${sessionId}:seq:1:assistant`,
      nodeId: 'neuro',
      kind: 'assistant',
      sessionId,
      seq: 1,
      text: 'hello',
      createdAt: 1,
    }
    const firstEnd: ConnectorEvent = {
      id: `neuro:${sessionId}:turn:1:done`,
      nodeId: 'neuro',
      kind: 'turn-end',
      sessionId,
      seq: 2,
      text: 'Turn completed.',
      turn: 1,
      notify: false,
      final: { seq: 1, text: 'hello' },
      createdAt: 2,
    }
    await hub.handleRpc('neuro', 'hub.events', { nodeId: 'neuro', events: [first, firstEnd] })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'hello'))
    expect(telegram.topics[0]).toBe('neuro · Session 8793d514')
    expect(machine.state.topics[`neuro\u0000${sessionId}`]?.title).toBe('Session 8793d514')

    const second: ConnectorEvent = {
      id: `neuro:${sessionId}:seq:2:assistant`,
      nodeId: 'neuro',
      kind: 'assistant',
      sessionId,
      seq: 2,
      title: 'Real title',
      text: 'again',
      createdAt: 2,
    }
    const secondEnd: ConnectorEvent = {
      id: `neuro:${sessionId}:turn:2:done`,
      nodeId: 'neuro',
      kind: 'turn-end',
      sessionId,
      seq: 3,
      title: 'Real title',
      text: 'Turn completed.',
      turn: 2,
      notify: false,
      final: { seq: 2, text: 'again' },
      createdAt: 3,
    }
    await hub.handleRpc('neuro', 'hub.events', {
      nodeId: 'neuro',
      events: [second, secondEnd],
    })
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'again'))
    await waitFor(() => telegram.topicEdits.some((entry) => entry.name === 'neuro · Real title'))
    expect(machine.state.topics[`neuro\u0000${sessionId}`]?.title).toBe('Real title')
    hub.stop()
  })

  it('repairs an existing malformed fallback topic title', async () => {
    const sessionId = 'session-8793d514-8bee-4c4d-ad1c-db7fb357b2cb'
    const { hub, machine, telegram } = setup({
      topics: {
        [`neuro\u0000${sessionId}`]: {
          nodeId: 'neuro',
          sessionId,
          threadId: 77,
          title: 'Session session-',
          createdAt: 1,
        },
      },
    })
    hub.start()
    await waitFor(() =>
      telegram.topicEdits.some((entry) => entry.name === 'neuro · Session 8793d514'),
    )
    expect(
      telegram.topicEdits.find((entry) => entry.name === 'neuro · Session 8793d514')?.threadId,
    ).toBe(77)
    expect(machine.state.topics[`neuro\u0000${sessionId}`]?.title).toBe('Session 8793d514')
    hub.stop()
  })

  it('creates and links a new session topic without posting a General notice', async () => {
    const { hub, machine, telegram } = setup()
    const sessionId = 'session-8793d514-8bee-4c4d-ad1c-db7fb357b2cb'
    await hub.handleRpc('neuro', 'hub.events', {
      nodeId: 'neuro',
      events: [
        {
          id: `neuro:${sessionId}:created`,
          nodeId: 'neuro',
          kind: 'session-created',
          sessionId,
          seq: 0,
          createdAt: 1,
        },
      ],
    })
    hub.start()
    await waitFor(() => telegram.topics.length === 1)
    expect(telegram.topics[0]).toBe('neuro · Session 8793d514')
    expect(telegram.sent.filter((entry) => entry.text.includes('New session'))).toHaveLength(0)
    expect(machine.state.topics[`neuro\u0000${sessionId}`]?.threadId).toBeTypeOf('number')
    hub.stop()
  })

  it('shows typing only for a known session topic', async () => {
    const { hub, telegram } = setup({
      topics: {
        'desk\u0000s-desk': {
          nodeId: 'desk',
          sessionId: 's-desk',
          threadId: 55,
          title: 'Desk task',
          createdAt: 1,
        },
      },
    })
    await expect(
      hub.handleRpc('desk', 'hub.typing', { nodeId: 'desk', sessionId: 's-desk' }),
    ).resolves.toEqual({ shown: true })
    expect(telegram.typing).toEqual([{ chatId: CHAT, threadId: 55 }])
    await expect(
      hub.handleRpc('desk', 'hub.typing', { nodeId: 'desk', sessionId: 'missing' }),
    ).resolves.toEqual({ shown: false })
  })

  it('syncs the DSH title into the topic and follows later title changes', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Session 00cd967b',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram, peers } = setup({ topics })
    peers.titles['desk:s-desk'] = 'Плагин OneDev CLI на основе tod'
    hub.start()
    await waitFor(() =>
      telegram.topicEdits.some((entry) => entry.name === 'desk · Плагин OneDev CLI на основе tod'),
    )
    expect(machine.state.topics['desk\u0000s-desk']?.title).toBe('Плагин OneDev CLI на основе tod')
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:3:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 3,
          title: 'Новое имя сессии',
          text: 'updated',
          createdAt: 3,
        },
      ],
    })
    await waitFor(() =>
      telegram.topicEdits.some((entry) => entry.name === 'desk · Новое имя сессии'),
    )
    expect(machine.state.topics['desk\u0000s-desk']?.title).toBe('Новое имя сессии')
    hub.stop()
  })

  it('marks a rejected owner prompt with a friendly reaction', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
      },
    }
    const { hub, telegram, peers } = setup({ topics })
    peers.promptOutcome = 'rejected'
    telegram.queue(messageUpdate(1, 'Try this', 55))
    hub.start()
    await waitFor(() =>
      telegram.reactions.some((entry) => entry.messageId === 1 && entry.emoji === '🤔'),
    )
    expect(telegram.pins).toHaveLength(0)
    hub.stop()
  })

  it('routes a topic voice note to its connector for transcription and prompt admission', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 42,
        title: 'Desk task',
        createdAt: 1,
      },
    }
    const { hub, telegram, peers } = setup({ topics })
    telegram.queue({
      update_id: 15,
      message: {
        message_id: 15,
        chat: { id: CHAT, type: 'supergroup' },
        from: { id: OWNER },
        message_thread_id: 42,
        voice: { file_id: 'voice-1', mime_type: 'audio/ogg', duration: 2, file_size: 900 },
      },
    })
    hub.start()
    await waitFor(() => peers.prompts.some((prompt) => prompt.media?.fileId === 'voice-1'))
    const prompt = must(
      peers.prompts.find((entry) => entry.media?.fileId === 'voice-1'),
      'voice prompt',
    )
    expect(prompt).toMatchObject({
      nodeId: 'desk',
      sessionId: 's-desk',
      text: '',
      media: {
        kind: 'voice',
        fileId: 'voice-1',
        fileName: 'voice.ogg',
        mimeType: 'audio/ogg',
        duration: 2,
        fileSize: 900,
      },
    })
    expect(prompt.requestId).toContain('mesh-prompt')
    await waitFor(() =>
      telegram.reactions.some((entry) => entry.messageId === 15 && entry.emoji === '👀'),
    )
    hub.stop()
  })

  it('refuses media outside a session topic without calling a connector', async () => {
    const { hub, telegram, peers } = setup()
    telegram.queue({
      update_id: 16,
      message: {
        message_id: 16,
        chat: { id: CHAT, type: 'supergroup' },
        from: { id: OWNER },
        document: { file_id: 'doc-1', file_name: 'report.pdf', mime_type: 'application/pdf' },
      },
    })
    hub.start()
    await waitFor(() =>
      telegram.sent.some((entry) => entry.text.includes('media in a session topic')),
    )
    expect(peers.prompts).toHaveLength(0)
    hub.stop()
  })

  it('assembles chunked outgoing files and sends them through the lease-gated Telegram upload', async () => {
    const { hub, telegram, machine } = setup()
    const bytes = Buffer.from('GIF89a-preview-bytes')
    const base = {
      transferId: 'transfer-1',
      sessionId: 's-laptop',
      name: 'preview.gif',
      mimeType: 'image/gif',
      caption: 'Preview',
      totalChunks: 2,
      totalBytes: bytes.length,
    }
    await expect(
      hub.handleRpc('laptop', 'hub.fileShare', {
        ...base,
        index: 0,
        data: bytes.subarray(0, 5).toString('base64'),
      }),
    ).resolves.toEqual({ done: false })
    expect(telegram.files).toHaveLength(0)
    await expect(
      hub.handleRpc('laptop', 'hub.fileShare', {
        ...base,
        index: 1,
        data: bytes.subarray(5).toString('base64'),
      }),
    ).resolves.toEqual({ done: true, messageId: 500 })
    expect(telegram.files).toHaveLength(1)
    const sent = must(telegram.files[0], 'uploaded file')
    expect(sent.file).toMatchObject({
      name: 'preview.gif',
      mimeType: 'image/gif',
      caption: 'Preview',
    })
    expect(Buffer.from(sent.file.bytes).equals(bytes)).toBe(true)
    const topic = must(
      Object.values(machine.state.topics).find(
        (entry) => entry.nodeId === 'laptop' && entry.sessionId === 's-laptop',
      ),
      'laptop topic',
    )
    expect(sent.file.threadId).toBe(topic.threadId)
  })

  it('rejects malformed file-share chunks and unbound file uploads', async () => {
    const { hub, machine } = setup()
    const base = {
      transferId: 'transfer-bad',
      sessionId: 's-laptop',
      name: 'preview.gif',
      index: 0,
      totalChunks: 1,
      totalBytes: 3,
    }
    await expect(
      hub.handleRpc('laptop', 'hub.fileShare', { ...base, data: '!!!' }),
    ).rejects.toMatchObject({ code: 'bad-request' })
    await expect(
      hub.handleRpc('laptop', 'hub.fileShare', {
        ...base,
        totalBytes: 60 * 1024 * 1024,
        data: 'AAAA',
      }),
    ).rejects.toMatchObject({ code: 'bad-request' })
    await expect(
      hub.handleRpc('laptop', 'hub.fileShare', {
        ...base,
        transferId: 'transfer-unknown',
        sessionId: 'missing-session',
        data: Buffer.from('abc').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'bad-request' })
    expect(
      Object.values(machine.state.topics).some((topic) => topic.sessionId === 'missing-session'),
    ).toBe(false)
    const unbound = setup({ bound: false })
    await expect(
      unbound.hub.handleRpc('laptop', 'hub.fileShare', {
        ...base,
        data: Buffer.from('abc').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'not-ready' })
  })

  it('keeps the topic verbosity when a title update races with /verbose', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Old title',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram, peers } = setup({ topics })
    let releaseEdit!: () => void
    const editGate = new Promise<void>((resolve) => {
      releaseEdit = resolve
    })
    let editStarted!: () => void
    const started = new Promise<void>((resolve) => {
      editStarted = resolve
    })
    const originalEdit = telegram.editForumTopic.bind(telegram)
    telegram.editForumTopic = async (chatId, threadId, name) => {
      editStarted()
      await editGate
      return originalEdit(chatId, threadId, name)
    }
    peers.titles['desk:s-desk'] = 'New title'
    const sync = (hub as unknown as { syncTopicTitles(): Promise<void> }).syncTopicTitles()
    await started
    telegram.queue(messageUpdate(1, '/verbose', 55))
    hub.start()
    await waitFor(() => machine.state.topics['desk\u0000s-desk']?.verbose === true)
    releaseEdit()
    await sync
    const stored = machine.state.topics['desk\u0000s-desk']
    expect(stored?.title).toBe('New title')
    expect(stored?.verbose).toBe(true)
    expect(telegram.topicEdits.some((entry) => entry.name === 'desk · New title')).toBe(true)
    hub.stop()
  })

  it('emits atomic topic patches that survive both proposal apply orders', async () => {
    for (const order of ['forward', 'reverse'] as const) {
      const topics = {
        'desk\u0000s-desk': {
          nodeId: 'desk',
          sessionId: 's-desk',
          threadId: 55,
          title: 'Old title',
          createdAt: 1,
        },
      }
      const { hub, machine, telegram, peers, proposer } = setup({ topics })
      peers.titles['desk:s-desk'] = 'Old title'
      const original = proposer.propose.bind(proposer)
      const held: HubCommand[] = []
      proposer.propose = async (command) => {
        if (command.type === 'topic.patch') {
          held.push(command)
          return
        }
        return original(command)
      }
      telegram.queue(messageUpdate(1, '/verbose', 55))
      hub.start()
      await waitFor(() => held.length === 1)
      peers.titles['desk:s-desk'] = 'New title'
      await (hub as unknown as { syncTopicTitles(): Promise<void> }).syncTopicTitles()
      await waitFor(() => held.length === 2)
      hub.stop()
      expect(held.every((command) => command.type === 'topic.patch')).toBe(true)
      const ordered = order === 'forward' ? held : [...held].reverse()
      for (const command of ordered) machine.apply(0, 1, command)
      const stored = machine.state.topics['desk\u0000s-desk']
      expect(stored?.title).toBe('New title')
      expect(stored?.verbose).toBe(true)
    }
  })

  it('uses the fallback completion when final text is empty or whitespace', async () => {
    const { hub, machine, telegram } = setup()
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 1,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: '   ' },
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:turn:1:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 1,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: '' },
          title: 'Laptop task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(
      () =>
        telegram.sent.filter((entry) =>
          entry.text.includes('Turn completed without assistant text'),
        ).length === 2,
    )
    expect(telegram.topics).toHaveLength(2)
    await waitFor(() => machine.state.pendingEvents.length === 0)
    hub.stop()
  })

  it('delivers a quiet turn final text after /verbose when it was never streamed', async () => {
    const topics = {
      'laptop\u0000s-laptop': {
        nodeId: 'laptop',
        sessionId: 's-laptop',
        threadId: 77,
        title: 'Laptop task',
        createdAt: 1,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:3:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 3,
          text: 'Hidden final',
          title: 'Laptop task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => machine.state.pendingEvents.length === 0)
    expect(telegram.sent).toHaveLength(0)
    telegram.queue(messageUpdate(2, '/verbose', 77))
    await waitFor(() => machine.state.topics['laptop\u0000s-laptop']?.verbose === true)
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:turn:1:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 4,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 3, text: 'Hidden final' },
          title: 'Laptop task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Hidden final'))
    expect(telegram.sent.filter((entry) => entry.text === 'Hidden final')).toHaveLength(1)
    hub.stop()
  })

  it('does not resend a failed streamed assistant identity after a quiet turn end', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    let attempts = 0
    telegram.sendMessage = async () => {
      attempts += 1
      throw new TelegramError('forbidden', 'blocked')
    }
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'refused',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() =>
      machine.state.completedOutboxIds.some((id) =>
        id.startsWith('message:desk:s-desk:seq:1:assistant:'),
      ),
    )
    expect(attempts).toBe(1)
    const topic = must(topics['desk\u0000s-desk'], 'desk topic')
    machine.apply(0, 1, { type: 'topic.bind', topic: { ...topic, verbose: false } })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 2,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: 'refused' },
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    await waitFor(() => machine.state.pendingEvents.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(attempts).toBe(1)
    hub.stop()
  })

  it('keeps verbose and quiet topic modes independent', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
      'laptop\u0000s-laptop': {
        nodeId: 'laptop',
        sessionId: 's-laptop',
        threadId: 77,
        title: 'Laptop task',
        createdAt: 2,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'Verbose intermediate',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
      ],
    })
    await hub.handleRpc('laptop', 'hub.events', {
      nodeId: 'laptop',
      events: [
        {
          id: 'laptop:s-laptop:seq:1:assistant',
          nodeId: 'laptop',
          kind: 'assistant',
          sessionId: 's-laptop',
          seq: 1,
          text: 'Quiet intermediate',
          title: 'Laptop task',
          createdAt: 2,
        } satisfies ConnectorEvent,
        {
          id: 'laptop:s-laptop:turn:1:done',
          nodeId: 'laptop',
          kind: 'turn-end',
          sessionId: 's-laptop',
          seq: 2,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: 'Quiet final' },
          title: 'Laptop task',
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Verbose intermediate'))
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Quiet final'))
    expect(telegram.sent.some((entry) => entry.text === 'Quiet intermediate')).toBe(false)
    expect(telegram.sent.filter((entry) => entry.text === 'Verbose intermediate')).toHaveLength(1)
    expect(machine.state.topics['desk\u0000s-desk']?.verbose).toBe(true)
    expect(machine.state.topics['laptop\u0000s-laptop']?.verbose).toBeUndefined()
    hub.stop()
  })

  it('sends session errors and archive notices immediately in a quiet topic', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
      },
    }
    const { hub, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:turn:1:error:1',
          nodeId: 'desk',
          kind: 'error',
          sessionId: 's-desk',
          seq: 1,
          text: 'boom',
          turn: 1,
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:archived',
          nodeId: 'desk',
          kind: 'session-archived',
          sessionId: 's-desk',
          seq: 0,
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() =>
      telegram.sent.some((entry) => entry.threadId === 55 && entry.text.includes('boom')),
    )
    await waitFor(() =>
      telegram.sent.some((entry) => entry.threadId === 55 && entry.text.includes('archived')),
    )
    hub.stop()
  })

  it('forwards verbose assistant messages in order without a turn-end duplicate', async () => {
    const topics = {
      'desk\u0000s-desk': {
        nodeId: 'desk',
        sessionId: 's-desk',
        threadId: 55,
        title: 'Desk task',
        createdAt: 1,
        verbose: true,
      },
    }
    const { hub, machine, telegram } = setup({ topics })
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'First',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:seq:2:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 2,
          text: 'Second',
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 3,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 2, text: 'Second' },
          title: 'Desk task',
          createdAt: 3,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.some((entry) => entry.text === 'Second'))
    await waitFor(() => machine.state.pendingEvents.length === 0)
    await waitFor(() => machine.state.outbox.length === 0)
    expect(telegram.sent.map((entry) => entry.text)).toEqual(['First', 'Second'])
    hub.stop()
  })

  it('splits a quiet final completion into ordered HTML parts', async () => {
    const { hub, machine, telegram } = setup()
    const finalText = '**bold** '.repeat(900)
    await hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [
        {
          id: 'desk:s-desk:seq:1:assistant',
          nodeId: 'desk',
          kind: 'assistant',
          sessionId: 's-desk',
          seq: 1,
          text: 'progress',
          title: 'Desk task',
          createdAt: 1,
        } satisfies ConnectorEvent,
        {
          id: 'desk:s-desk:turn:1:done',
          nodeId: 'desk',
          kind: 'turn-end',
          sessionId: 's-desk',
          seq: 2,
          text: 'Turn completed.',
          turn: 1,
          notify: false,
          final: { seq: 1, text: finalText },
          title: 'Desk task',
          createdAt: 2,
        } satisfies ConnectorEvent,
      ],
    })
    hub.start()
    await waitFor(() => telegram.sent.filter((entry) => entry.parseMode === 'HTML').length > 1)
    await waitFor(() => machine.state.pendingEvents.length === 0)
    await waitFor(() => machine.state.outbox.length === 0)
    expect(telegram.sent.some((entry) => entry.text === 'progress')).toBe(false)
    const parts = telegram.sent.filter((entry) => entry.parseMode === 'HTML')
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) {
      expect(part.text).toContain('<b>bold</b>')
      expect(part.text).not.toContain('**')
      expect(part.threadId).toBe(parts[0]?.threadId)
    }
    hub.stop()
  })
})
