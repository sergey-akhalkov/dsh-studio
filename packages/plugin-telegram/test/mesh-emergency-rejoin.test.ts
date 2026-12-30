import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ActiveQuorumLeader, TELEGRAM_HUB_CAPABILITY } from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type HubCapabilityExchangePayload,
  HubCapabilityManager,
} from '../src/host/mesh/capability.js'
import { EmergencyJournal, OverlayHubStateMachine } from '../src/host/mesh/emergency-journal.js'
import { Hub, type HubPeers, type HubTelegram } from '../src/host/mesh/hub.js'
import { applyHubCommand } from '../src/host/mesh/model.js'
import {
  type ConnectorEvent,
  type ConnectorStatus,
  emptyHubState,
  type HubState,
  type InteractionReport,
  interactionKey,
  type MeshSessionRow,
  topicKey,
} from '../src/host/mesh/protocol.js'
import {
  type InlineKeyboard,
  TelegramError,
  type TelegramFileUpload,
  type TelegramMessage,
  type TelegramUpdate,
} from '../src/host/telegram-client.js'

const CHAT = -1001
const OWNER = 7
const BOT = 99

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-emergency-rejoin-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakeClock(startMono = 0, startWall = 10_000) {
  let mono = startMono
  let wall = startWall
  return {
    nowMono: () => mono,
    nowWall: () => wall,
    advance(ms: number) {
      mono += ms
      wall += ms
    },
  }
}

function logger() {
  return { info() {}, warn() {}, debug() {}, error() {} }
}

function boundState(): HubState {
  return applyHubCommand(emptyHubState(), { type: 'hub.bind', chatId: CHAT, ownerId: OWNER })
}

function withTopic(
  state: HubState,
  options: { verbose?: boolean; threadId?: number } = {},
): HubState {
  return applyHubCommand(state, {
    type: 'topic.bind',
    topic: {
      nodeId: 'desk',
      sessionId: 's1',
      threadId: options.threadId ?? 55,
      title: 'Desk task',
      createdAt: 1,
      state: 'active',
      ...(options.verbose === undefined ? {} : { verbose: options.verbose }),
    },
  })
}

class RejoinTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: {
    text: string
    threadId?: number
    messageId: number
    replyMarkup?: InlineKeyboard | null
    parseMode?: 'HTML'
  }[] = []
  readonly edits: { messageId: number; text: string }[] = []
  readonly files: { threadId?: number; messageId: number; file: TelegramFileUpload }[] = []
  readonly topics: string[] = []
  createTopicCalls = 0
  createTopicError: Error | undefined
  failSendAfterRecordOnce = false
  conflictOnce = false
  getUpdatesCalls = 0
  private nextMessageId = 500
  private nextThreadId = 300

  queue(update: TelegramUpdate): void {
    this.updates.push(update)
  }
  async getMe() {
    return { id: BOT, username: 'dsh_mesh_bot' }
  }
  async getChatMemberCount() {
    return 2
  }
  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === BOT ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(_offset?: number, _timeout?: number, signal?: AbortSignal) {
    this.getUpdatesCalls += 1
    if (this.conflictOnce) {
      this.conflictOnce = false
      throw new TelegramError(
        'conflict',
        'Conflict: terminated by other getUpdates',
        undefined,
        409,
      )
    }
    if (this.updates.length > 0) return this.updates.splice(0)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10)
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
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
    const messageId = this.nextMessageId++
    this.sent.push({
      text,
      messageId,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
      ...(options.parseMode === undefined ? {} : { parseMode: options.parseMode }),
    })
    if (this.failSendAfterRecordOnce) {
      this.failSendAfterRecordOnce = false
      throw new TelegramError('network', 'lost response')
    }
    return { message_id: messageId, chat: { id: chatId } }
  }
  async sendFile(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage> {
    const messageId = this.nextMessageId++
    this.files.push({
      messageId,
      file,
      ...(file.threadId === undefined ? {} : { threadId: file.threadId }),
    })
    return { message_id: messageId, chat: { id: chatId } }
  }
  async editMessageText(_chatId: number, messageId: number, text: string): Promise<boolean> {
    this.edits.push({ messageId, text })
    return true
  }
  async answerCallbackQuery(): Promise<boolean> {
    return true
  }
  async createForumTopic(_chatId: number, name: string): Promise<{ message_thread_id: number }> {
    this.createTopicCalls += 1
    if (this.createTopicError !== undefined) throw this.createTopicError
    this.topics.push(name)
    return { message_thread_id: this.nextThreadId++ }
  }
  async editForumTopic(): Promise<boolean> {
    return true
  }
}

class RejoinPeers implements HubPeers {
  readonly localNodeId = 'desk'
  readonly calls: { nodeId: string; method: string; params: unknown }[] = []
  readonly prompts: { nodeId: string; sessionId: string; text: string; requestId: string }[] = []
  readonly creates: { nodeId: string; requestId: string }[] = []
  readonly stops: { nodeId: string; sessionId: string; requestId: string }[] = []
  offline = new Set<string>()
  promptOutcome: 'delivered' | 'rejected' = 'delivered'
  nodeIds(): readonly string[] {
    return ['desk', 'laptop']
  }
  async call<T>(nodeId: string, method: string, params: unknown): Promise<T> {
    this.calls.push({ nodeId, method, params })
    if (this.offline.has(nodeId))
      throw Object.assign(new Error(`${nodeId} offline`), { code: 'network' })
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'connector.status':
        return {
          nodeId,
          label: nodeId === 'desk' ? 'Desk' : 'Laptop',
          workspaces: [{ id: 'w1', title: 'Project' }],
          presets: ['standard'],
        } satisfies ConnectorStatus as T
      case 'connector.list':
        return {
          sessions: [
            {
              sessionId: 's1',
              title: 'Desk task',
              running: false,
              archived: false,
            },
          ] satisfies MeshSessionRow[],
        } as T
      case 'connector.title':
        return { title: 'Desk task' } as T
      case 'connector.create': {
        const requestId = String(p.requestId)
        this.creates.push({ nodeId, requestId })
        return { sessionId: `created-${this.creates.length}` } as T
      }
      case 'connector.prompt': {
        const requestId = String(p.requestId)
        const sessionId = String(p.sessionId)
        this.prompts.push({
          nodeId,
          sessionId,
          requestId,
          text: typeof p.text === 'string' ? p.text : '',
        })
        return { accepted: true, outcome: this.promptOutcome } as T
      }
      case 'connector.stop': {
        this.stops.push({
          nodeId,
          sessionId: String(p.sessionId),
          requestId: String(p.requestId),
        })
        return { stopped: true, notice: 'Stop requested.' } as T
      }
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function messageUpdate(
  updateId: number,
  text: string,
  threadId?: number,
  extra: Partial<TelegramMessage> = {},
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: CHAT, type: 'supergroup' },
      from: { id: OWNER },
      text,
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
      ...extra,
    },
  }
}

function callbackUpdate(
  updateId: number,
  data: string,
  card: { messageId: number; threadId?: number },
): TelegramUpdate {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: OWNER },
      data,
      message: {
        message_id: card.messageId,
        chat: { id: CHAT, type: 'supergroup' },
        ...(card.threadId === undefined ? {} : { message_thread_id: card.threadId }),
      },
    },
  }
}

function makeRig(options: {
  readonly baseState?: HubState
  readonly stateDir?: string
  readonly clock?: ReturnType<typeof fakeClock>
  readonly activeLeader?: () => ActiveQuorumLeader | null
  readonly timeoutMs?: number
  readonly lastSeenWall?: number
  readonly exchange?: {
    exchange(
      peer: string,
      payload: HubCapabilityExchangePayload,
    ): Promise<HubCapabilityExchangePayload>
  }
  readonly syncFromOwner?: (ownerNodeId: string) => Promise<void>
  readonly journal?: EmergencyJournal
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}) {
  const stateDir = options.stateDir ?? tempDir()
  const clock = options.clock ?? fakeClock()
  const journal = options.journal ?? new EmergencyJournal({ stateDir, nodeId: 'desk' })
  const baseRef = { state: options.baseState ?? emptyHubState() }
  const manager = new HubCapabilityManager({
    localNodeId: 'desk',
    initialVoters: ['desk', 'laptop'],
    timeoutMs: options.timeoutMs ?? 100,
    stateDir,
    journal,
    baseState: () => baseRef.state,
    activeLeader: options.activeLeader ?? (() => null),
    refreshIntervalMs: 0,
    nowMono: clock.nowMono,
    nowWall: clock.nowWall,
    ...(options.lastSeenWall === undefined ? {} : { lastSeenWall: options.lastSeenWall }),
    ...(options.exchange === undefined ? {} : { exchange: options.exchange }),
    ...(options.syncFromOwner === undefined ? {} : { syncFromOwner: options.syncFromOwner }),
    logger: logger(),
  })
  const overlay = new OverlayHubStateMachine(journal, () => baseRef.state)
  const peers = new RejoinPeers()
  const telegram = new RejoinTelegram()
  const hub = new Hub({
    nodeId: 'desk',
    ownerId: OWNER,
    chatId: CHAT,
    pollTimeoutSec: 1,
    now: options.now,
    sleep:
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 8)))),
    state: overlay,
    leadership: manager.leadership(),
    proposer: manager.proposer(),
    peers,
    telegram,
    logger: logger(),
  })
  cleanups.push(() => hub.stop())
  return { stateDir, clock, journal, baseRef, manager, overlay, peers, telegram, hub }
}

function lastButtons(telegram: RejoinTelegram): { text: string; callback_data: string }[] {
  const last = telegram.sent.at(-1)
  return (
    last?.replyMarkup
      ?.flat()
      .filter(
        (button): button is { text: string; callback_data: string } => 'callback_data' in button,
      ) ?? []
  )
}

function questionReport(callRef: string): InteractionReport {
  const now = Date.now()
  return {
    nodeId: 'desk',
    sessionId: 's1',
    title: 'Desk task',
    callRef,
    copyId: 'abcdef',
    createdAt: now,
    expiresAt: now + 60_000,
    payload: {
      kind: 'question',
      questions: [
        {
          id: 'q1',
          question: 'Which colour?',
          options: [{ label: 'Red' }, { label: 'Blue' }],
          multiSelect: false,
          approvalIntent: false,
        },
      ],
    },
  }
}

describe('Telegram emergency Bridge behavior and returning Hub checks', () => {
  it('serves commands /new, /sessions, /stop, /inbox, /verbose and /quiet through the emergency journal', async () => {
    const rig = makeRig({ baseState: withTopic(boundState()) })
    rig.clock.advance(100)
    await rig.manager.refresh()
    expect(rig.manager.ownership().mode).toBe('emergency')
    rig.hub.start()
    rig.telegram.queue(messageUpdate(1, '/sessions'))
    rig.telegram.queue(messageUpdate(2, '/inbox'))
    rig.telegram.queue(messageUpdate(3, '/stop', 55))
    rig.telegram.queue(messageUpdate(4, '/verbose', 55))
    rig.telegram.queue(messageUpdate(5, '/quiet', 55))
    rig.telegram.queue(messageUpdate(6, '/new @desk Build the report'))
    await waitFor(() => rig.peers.prompts.some((prompt) => prompt.text === 'Build the report'))
    await waitFor(() =>
      rig.telegram.sent.some((entry) => entry.text.includes('Verbose streaming enabled')),
    )
    await waitFor(() =>
      rig.telegram.sent.some((entry) => entry.text.includes('Quiet mode enabled')),
    )
    expect(rig.telegram.sent.some((entry) => entry.text.includes('Sessions'))).toBe(true)
    expect(rig.telegram.sent.some((entry) => entry.text === '✅ Inbox is clear.')).toBe(true)
    expect(rig.telegram.sent.some((entry) => entry.text === 'Stop requested.')).toBe(true)
    expect(rig.peers.stops).toHaveLength(1)
    expect(rig.peers.stops[0]).toMatchObject({ nodeId: 'desk', sessionId: 's1' })
    expect(rig.peers.creates).toHaveLength(1)
    expect(rig.peers.creates[0]?.nodeId).toBe('desk')
    expect(
      rig.telegram.sent.some((entry) =>
        entry.text.includes('Session created on desk and idea queued'),
      ),
    ).toBe(true)
    expect(rig.overlay.state.topics[topicKey('desk', 's1')]?.verbose).toBe(false)
    expect(rig.overlay.state.topics[topicKey('desk', 'created-1')]?.threadId).toBeTypeOf('number')
    expect(rig.journal.totalCount).toBeGreaterThan(5)
    expect(rig.journal.status(rig.overlay.state).confirmedOffset).toBeGreaterThan(1)
  })

  it('resolves questions and approvals once, including a manual card reply, and polls the owning PC', async () => {
    const rig = makeRig({ baseState: withTopic(boundState()) })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.hub.start()
    const report = questionReport('0123456789abcdef')
    const view = await rig.hub.handleRpc('desk', 'hub.interactionReport', {
      report,
      title: 'Desk task',
    })
    expect(view).toMatchObject({ state: 'open' })
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('Which colour?')))
    const card = rig.telegram.sent.find((entry) => entry.text.includes('Which colour?'))!
    const buttons = lastButtons(rig.telegram)
    expect(buttons.length).toBe(2)
    rig.telegram.queue(callbackUpdate(10, buttons[1]!.callback_data, card))
    await waitFor(
      () =>
        rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.state ===
        'answered',
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
    // Duplicate button click is ignored and announces the already-answered state.
    rig.telegram.queue(callbackUpdate(11, buttons[0]!.callback_data, card))
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('already answered')))
    expect(
      rig.overlay.state.interactions[interactionKey('desk', report.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
    const polled = await rig.hub.handleRpc('desk', 'hub.interactionPoll', {
      nodeId: 'desk',
      callRef: report.callRef,
    })
    expect(polled).toMatchObject({ state: 'answered' })

    // Manual free-text reply to a single-select question card.
    const manualReport = questionReport('fedcba9876543210')
    await rig.hub.handleRpc('desk', 'hub.interactionReport', {
      report: manualReport,
      title: 'Desk task',
    })
    await waitFor(
      () => rig.telegram.sent.filter((entry) => entry.text.includes('Which colour?')).length === 2,
    )
    const manualCard = rig.telegram.sent
      .filter((entry) => entry.text.includes('Which colour?'))
      .at(-1)!
    rig.telegram.queue(
      messageUpdate(12, 'Custom answer', 55, {
        reply_to_message: {
          message_id: manualCard.messageId,
          chat: { id: CHAT, type: 'supergroup' },
          from: { id: BOT },
          text: manualCard.text,
          message_thread_id: 55,
        },
      }),
    )
    await waitFor(
      () =>
        rig.overlay.state.interactions[interactionKey('desk', manualReport.callRef)]?.state ===
        'answered',
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', manualReport.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: [], custom: 'Custom answer' }] },
    })
    rig.telegram.queue(
      messageUpdate(15, 'Second answer', 55, {
        reply_to_message: {
          message_id: manualCard.messageId,
          chat: { id: CHAT, type: 'supergroup' },
          from: { id: BOT },
          text: manualCard.text,
          message_thread_id: 55,
        },
      }),
    )
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('already closed')))
    expect(
      rig.overlay.state.interactions[interactionKey('desk', manualReport.callRef)]?.decision,
    ).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: [], custom: 'Custom answer' }] },
    })

    const approval: InteractionReport = {
      nodeId: 'desk',
      sessionId: 's1',
      title: 'Desk task',
      callRef: 'aaaabbbbccccdddd',
      copyId: 'abcdef',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      payload: { kind: 'approval', toolName: 'bash', reason: 'run tests' },
    }
    await rig.hub.handleRpc('desk', 'hub.interactionReport', {
      report: approval,
      title: 'Desk task',
    })
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('Approval required')))
    const approvalCard = rig.telegram.sent.find((entry) =>
      entry.text.includes('Approval required'),
    )!
    const approvalButtons = lastButtons(rig.telegram)
    const allow = approvalButtons.find((button) => button.text === 'Allow once')!
    rig.telegram.queue(callbackUpdate(13, allow.callback_data, approvalCard))
    await waitFor(
      () =>
        rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.state ===
        'answered',
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.decision,
    ).toEqual({ kind: 'approval', outcome: 'allowed-once' })
    const approvalAgain = lastButtons(rig.telegram).find((button) => button.text === 'Reject')
    rig.telegram.queue(
      callbackUpdate(14, approvalAgain?.callback_data ?? `${allow.callback_data}`, approvalCard),
    )
    await waitFor(
      () =>
        rig.telegram.sent.filter((entry) => entry.text.includes('already answered')).length >= 2,
    )
    expect(
      rig.overlay.state.interactions[interactionKey('desk', approval.callRef)]?.decision,
    ).toEqual({ kind: 'approval', outcome: 'allowed-once' })
  })

  it('delivers verbose notifications, prompt echoes, errors and retries an uncertain send with possible duplicate', async () => {
    const rig = makeRig({ baseState: withTopic(boundState(), { verbose: true }) })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.telegram.failSendAfterRecordOnce = true
    const assistant: ConnectorEvent = {
      id: 'desk:s1:seq:1:assistant',
      nodeId: 'desk',
      kind: 'assistant',
      sessionId: 's1',
      seq: 1,
      text: 'hello **world**',
      title: 'Desk task',
      createdAt: 1,
    }
    await rig.hub.handleRpc('desk', 'hub.events', { nodeId: 'desk', events: [assistant] })
    rig.hub.start()
    await waitFor(
      () => rig.telegram.sent.filter((entry) => entry.text.includes('hello')).length >= 2,
      4000,
    )
    expect(rig.overlay.state.outbox).toHaveLength(0)
    expect(
      rig.overlay.state.attention.some(
        (item) => item.id === 'delivery:message:desk:s1:seq:1:assistant:0',
      ),
    ).toBe(true)

    const echo: ConnectorEvent = {
      id: 'desk:s1:seq:2:prompt',
      nodeId: 'desk',
      kind: 'prompt',
      sessionId: 's1',
      seq: 2,
      text: 'from **GUI**',
      title: 'Desk task',
      createdAt: 2,
    }
    await rig.hub.handleRpc('desk', 'hub.events', { nodeId: 'desk', events: [echo] })
    await waitFor(() => rig.telegram.sent.some((entry) => entry.text.includes('You:')))
    expect(rig.telegram.sent.find((entry) => entry.text.includes('You:'))?.parseMode).toBe('HTML')

    const error: ConnectorEvent = {
      id: 'desk:s1:turn:1:error:3',
      nodeId: 'desk',
      kind: 'error',
      sessionId: 's1',
      seq: 3,
      text: 'boom',
      title: 'Desk task',
      createdAt: 3,
    }
    await rig.hub.handleRpc('desk', 'hub.events', { nodeId: 'desk', events: [error] })
    await waitFor(() =>
      rig.telegram.sent.some((entry) => entry.text.includes('Session error: boom')),
    )
    expect(
      rig.overlay.state.attention.some((item) => item.id === 'event:desk:s1:turn:1:error:3'),
    ).toBe(true)
    expect(
      rig.journal
        .allCommands()
        .some(
          (record) => record.command.type === 'outbox.settle' && record.command.status === 'sent',
        ),
    ).toBe(true)
  })

  it('persists creating/unknown topic state, reuses saved bindings and never falls back to General', async () => {
    const stateDir = tempDir()
    const rig = makeRig({ baseState: boundState(), stateDir })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.telegram.createTopicError = new TelegramError('unknown-creation', 'outcome unknown')
    const errorEvent: ConnectorEvent = {
      id: 'desk:s1:turn:1:error:1',
      nodeId: 'desk',
      kind: 'error',
      sessionId: 's1',
      seq: 1,
      text: 'boom',
      title: 'Desk task',
      createdAt: 1,
    }
    await rig.hub.handleRpc('desk', 'hub.events', { nodeId: 'desk', events: [errorEvent] })
    rig.hub.start()
    await waitFor(() => rig.overlay.state.topics[topicKey('desk', 's1')]?.state === 'unknown', 4000)
    expect(rig.overlay.state.topics[topicKey('desk', 's1')]?.threadId).toBeUndefined()
    expect(rig.telegram.createTopicCalls).toBe(1)
    expect(rig.telegram.sent).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(rig.telegram.createTopicCalls).toBe(1)
    expect(rig.telegram.sent).toEqual([])
    rig.hub.stop()

    const reloaded = makeRig({
      stateDir,
      journal: new EmergencyJournal({ stateDir, nodeId: 'desk' }),
      baseState: boundState(),
    })
    reloaded.clock.advance(100)
    await reloaded.manager.refresh()
    reloaded.hub.start()
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(reloaded.telegram.createTopicCalls).toBe(0)
    expect(reloaded.telegram.sent).toEqual([])
    expect(reloaded.overlay.state.topics[topicKey('desk', 's1')]?.state).toBe('unknown')

    const saved = makeRig({ baseState: withTopic(boundState()) })
    saved.clock.advance(100)
    await saved.manager.refresh()
    await saved.hub.handleRpc('desk', 'hub.events', {
      nodeId: 'desk',
      events: [{ ...errorEvent, id: 'desk:s1:turn:2:error:2', text: 'saved topic' }],
    })
    saved.hub.start()
    await waitFor(() => saved.telegram.sent.some((entry) => entry.text.includes('saved topic')))
    expect(saved.telegram.createTopicCalls).toBe(0)
    expect(saved.telegram.sent.find((entry) => entry.text.includes('saved topic'))?.threadId).toBe(
      55,
    )
  })

  it('reconciles partition duplicate topics deterministically and rejects superseded topics with a notice', async () => {
    const base = withTopic(boundState(), { threadId: 100 })
    const rig = makeRig({ baseState: base })
    rig.clock.advance(100)
    await rig.manager.refresh()
    await rig.manager.proposer().propose({
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 200,
        title: 'Duplicate partition topic',
        createdAt: 2,
        state: 'active',
      },
    })
    expect(rig.overlay.state.topics[topicKey('desk', 's1')]?.threadId).toBe(100)
    expect(rig.overlay.state.supersededTopics.some((topic) => topic.threadId === 200)).toBe(true)
    rig.hub.start()
    rig.telegram.queue(messageUpdate(1, 'not admitted', 200))
    rig.telegram.queue(messageUpdate(2, '/verbose', 200))
    rig.telegram.queue(messageUpdate(3, 'admitted', 100))
    await waitFor(() =>
      rig.telegram.sent.some(
        (entry) =>
          entry.threadId === 200 &&
          entry.text.includes('superseded') &&
          entry.text.includes('thread 100'),
      ),
    )
    await waitFor(() => rig.peers.prompts.some((prompt) => prompt.text === 'admitted'))
    expect(rig.peers.prompts.filter((prompt) => prompt.text === 'not admitted')).toEqual([])
    expect(rig.overlay.state.topics[topicKey('desk', 's1')]?.verbose).toBeUndefined()
    expect(rig.telegram.sent.some((entry) => entry.text.includes('not admitted'))).toBe(false)

    // Concurrent emergency journals select one binding by fixed priority then node id.
    const baseEmpty = boundState()
    const journalA = new EmergencyJournal({ stateDir: tempDir(), nodeId: 'desk' })
    const journalB = new EmergencyJournal({ stateDir: tempDir(), nodeId: 'studio' })
    const priority = (nodeId: string): number => ['studio', 'desk'].indexOf(nodeId)
    journalA.setTopicPriority(priority)
    journalB.setTopicPriority(priority)
    journalA.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 200,
          title: 'Desk partition topic',
          createdAt: 1,
          state: 'active',
        },
      },
      baseEmpty,
    )
    journalB.stage(
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 300,
          title: 'Studio partition topic',
          createdAt: 1,
          state: 'active',
        },
      },
      baseEmpty,
    )
    journalA.merge(journalB.allCommands(), baseEmpty)
    journalB.merge(journalA.allCommands(), baseEmpty)
    const stateA = journalA.stateFor(baseEmpty)
    const stateB = journalB.stateFor(baseEmpty)
    expect(stateA.topics[topicKey('desk', 's1')]?.threadId).toBe(300)
    expect(stateB.topics[topicKey('desk', 's1')]?.threadId).toBe(300)
    expect(stateA.supersededTopics.map((topic) => topic.threadId)).toEqual([200])
    expect(stateB.supersededTopics.map((topic) => topic.threadId)).toEqual([200])
    const committed = withTopic(boundState(), { threadId: 100 })
    const committedState = journalA.stateFor(committed)
    expect(committedState.topics[topicKey('desk', 's1')]?.threadId).toBe(100)
    expect(committedState.supersededTopics.map((topic) => topic.threadId).sort()).toEqual([
      200, 300,
    ])
  })

  it('accepts telegram_send_file under emergency ownership and fails cleanly on ownership loss without a partial file', async () => {
    let leader: ActiveQuorumLeader | null = null
    const rig = makeRig({
      baseState: withTopic(boundState()),
      activeLeader: () => leader,
    })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.hub.start()
    const accepted = await rig.hub.handleRpc('desk', 'hub.fileShare', {
      transferId: 'file-transfer-1',
      sessionId: 's1',
      name: 'demo.gif',
      mimeType: 'image/gif',
      index: 0,
      totalChunks: 1,
      totalBytes: 3,
      data: Buffer.from('abc').toString('base64'),
    })
    expect(accepted).toMatchObject({ done: true, messageId: expect.any(Number) })
    expect(rig.telegram.files).toHaveLength(1)
    expect(rig.telegram.files[0]?.threadId).toBe(55)

    const first = await rig.hub.handleRpc('desk', 'hub.fileShare', {
      transferId: 'file-transfer-2',
      sessionId: 's1',
      name: 'partial.pdf',
      index: 0,
      totalChunks: 2,
      totalBytes: 4,
      data: Buffer.from('ab').toString('base64'),
    })
    expect(first).toEqual({ done: false })
    expect(rig.telegram.files).toHaveLength(1)
    leader = { nodeId: 'laptop', term: 2, epoch: 1 }
    await rig.manager.refresh()
    expect(rig.manager.ownership()).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'laptop',
      servingAllowed: false,
    })
    await expect(
      rig.hub.handleRpc('desk', 'hub.fileShare', {
        transferId: 'file-transfer-2',
        sessionId: 's1',
        name: 'partial.pdf',
        index: 1,
        totalChunks: 2,
        totalBytes: 4,
        data: Buffer.from('cd').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'not-leader' })
    await waitFor(
      () =>
        (rig.hub as unknown as { pendingFileShares: Map<string, unknown> }).pendingFileShares
          .size === 0,
    )
    expect(rig.telegram.files).toHaveLength(1)
  })

  it('checks before polling on return and yields to a newer owner until reconciliation', async () => {
    const stateDir = tempDir()
    const clock = fakeClock(0, 10_000)
    const synced: string[] = []
    const peerPayload = (): HubCapabilityExchangePayload => ({
      nodeId: 'laptop',
      ownership: {
        capability: TELEGRAM_HUB_CAPABILITY,
        mode: 'emergency',
        ownerNodeId: 'laptop',
        localIsOwner: true,
        servingAllowed: true,
        generation: 2,
        term: null,
        epoch: null,
        emergency: true,
        emergencyEligible: true,
      },
      activeLeader: { nodeId: 'laptop', term: 1, epoch: 1 },
      returning: { required: false, checked: true },
    })
    const rig = makeRig({
      stateDir,
      clock,
      timeoutMs: 1000,
      lastSeenWall: 0,
      exchange: { exchange: async () => peerPayload() },
      syncFromOwner: async (owner) => {
        synced.push(owner)
      },
      baseState: boundState(),
    })
    expect(rig.manager.ownership()).toMatchObject({
      servingAllowed: false,
      reason: 'returning-check-required',
    })
    rig.hub.start()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rig.telegram.getUpdatesCalls).toBe(0)
    expect(rig.telegram.sent).toEqual([])
    await rig.manager.refresh()
    expect(rig.manager.ownership()).toMatchObject({
      mode: 'none',
      ownerNodeId: 'laptop',
      localIsOwner: false,
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })
    expect(synced).toContain('laptop')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(rig.telegram.getUpdatesCalls).toBe(0)
    expect(rig.telegram.sent).toEqual([])
    expect(rig.manager.leadership().isActiveLeader()).toBe(false)
  })

  it('lets a returning Hub act under configured rules when no newer Hub exists', async () => {
    const clock = fakeClock(0, 10_000)
    const rig = makeRig({ clock, timeoutMs: 1000, lastSeenWall: 0, baseState: boundState() })
    await rig.manager.refresh()
    expect(rig.manager.snapshot().returning).toMatchObject({ required: true, checked: true })
    expect(rig.manager.ownership()).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
      servingAllowed: false,
    })
    clock.advance(1000)
    await rig.manager.refresh()
    expect(rig.manager.ownership()).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'desk',
      servingAllowed: true,
    })
  })

  it('retargets reconciled outbox sends and converts edits into authoritative-topic sends', async () => {
    const report = questionReport('abcdabcdabcdabcd')
    let state = withTopic(boundState(), { threadId: 100 })
    state = applyHubCommand(state, {
      type: 'interaction.report',
      report,
      threadId: 200,
      title: 'Desk task',
    })
    state = applyHubCommand(state, {
      type: 'interaction.decide',
      nodeId: 'desk',
      callRef: report.callRef,
      decision: { kind: 'question', answer: { answers: [{ id: 'q1', selected: ['Red'] }] } },
      outcomeText: 'Answered: Red',
    })
    const key = interactionKey('desk', report.callRef)
    const supersededRecord = {
      nodeId: 'desk',
      sessionId: 's1',
      threadId: 200,
      title: 'Duplicate topic',
      createdAt: 2,
      state: 'superseded' as const,
      committed: false,
      supersededByThreadId: 100,
    }
    state = {
      ...state,
      topics: {
        ...state.topics,
        [topicKey('desk', 's1')]: {
          ...state.topics[topicKey('desk', 's1')]!,
          committed: true,
        },
      },
      supersededTopics: [supersededRecord],
      outbox: [
        ...state.outbox.map((item) => ({ ...item, threadId: 200 })),
        {
          id: 'stale-send',
          kind: 'send' as const,
          chatId: CHAT,
          threadId: 200,
          text: 'stale send',
          purpose: 'message' as const,
          priority: 1,
          createdAt: 1,
          status: 'pending' as const,
          attempts: 0,
        },
      ],
    }
    const rig = makeRig({ baseState: state })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.hub.start()
    await waitFor(
      () =>
        rig.telegram.sent.some((entry) => entry.text === 'stale send') &&
        rig.telegram.sent.some((entry) => entry.text.includes('Answered: Red')) &&
        rig.overlay.state.outbox.length === 0,
      4000,
    )
    expect(rig.telegram.sent.every((entry) => entry.threadId !== 200)).toBe(true)
    expect(rig.telegram.sent.find((entry) => entry.text === 'stale send')?.threadId).toBe(100)
    expect(rig.telegram.sent.find((entry) => entry.text.includes('Answered: Red'))?.threadId).toBe(
      100,
    )
    expect(rig.telegram.edits).toEqual([])
    expect(rig.overlay.state.interactions[key]?.threadId).toBe(100)

    // Reducer-level reconciliation also fixes outbox state when the committed binding arrives.
    let provisional = applyHubCommand(emptyHubState(), {
      type: 'hub.bind',
      chatId: CHAT,
      ownerId: OWNER,
    })
    provisional = applyHubCommand(
      provisional,
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 200,
          title: 'Duplicate',
          createdAt: 1,
          state: 'active',
          originNodeId: 'desk',
          originPriority: 1,
        },
      },
      { provisional: true },
    )
    provisional = applyHubCommand(
      provisional,
      {
        type: 'outbox.enqueue',
        items: [
          {
            id: 'model-send',
            kind: 'send',
            chatId: CHAT,
            threadId: 200,
            text: 'model pending',
            purpose: 'message',
            priority: 1,
            createdAt: 1,
          },
        ],
      },
      { provisional: true },
    )
    const reconciled = applyHubCommand(provisional, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 100,
        title: 'Committed',
        createdAt: 1,
        state: 'active',
      },
    })
    expect(reconciled.topics[topicKey('desk', 's1')]?.threadId).toBe(100)
    expect(reconciled.outbox.find((item) => item.id === 'model-send')?.threadId).toBe(100)
    expect(reconciled.supersededTopics.map((topic) => topic.threadId)).toEqual([200])
  })

  it('keeps a previously committed emergency binding ahead of a new higher-priority emergency period', () => {
    let base = boundState()
    base = applyHubCommand(base, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 100,
        title: 'Period one emergency topic',
        createdAt: 1,
        state: 'active',
        originNodeId: 'desk',
        originPriority: 1,
        originSeq: 1,
        originCommandId: 'desk:000000000001',
        reconciliationId: 'period-one',
      },
    })
    expect(base.topics[topicKey('desk', 's1')]).toMatchObject({
      threadId: 100,
      committed: true,
      originNodeId: 'desk',
    })
    const secondPeriod = applyHubCommand(base, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 200,
        title: 'Period two higher-priority emergency topic',
        createdAt: 2,
        state: 'active',
        originNodeId: 'studio',
        originPriority: 0,
        originSeq: 1,
        originCommandId: 'studio:000000000001',
        reconciliationId: 'period-two',
      },
    })
    expect(secondPeriod.topics[topicKey('desk', 's1')]?.threadId).toBe(100)
    expect(secondPeriod.supersededTopics.map((topic) => topic.threadId)).toEqual([200])

    const provisional = applyHubCommand(
      base,
      {
        type: 'topic.bind',
        topic: {
          nodeId: 'desk',
          sessionId: 's1',
          threadId: 400,
          title: 'Provisional period two',
          createdAt: 3,
          state: 'active',
          originNodeId: 'studio',
          originPriority: 0,
        },
      },
      { provisional: true },
    )
    expect(provisional.topics[topicKey('desk', 's1')]?.threadId).toBe(100)
    expect(provisional.supersededTopics.map((topic) => topic.threadId)).toEqual([400])

    // Candidates replayed in the same reconciliation batch still compete by priority.
    const sameBatch = applyHubCommand(base, {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 300,
        title: 'Same batch higher-priority candidate',
        createdAt: 4,
        state: 'active',
        originNodeId: 'studio',
        originPriority: 0,
        originSeq: 1,
        originCommandId: 'studio:000000000002',
        reconciliationId: 'period-one',
      },
    })
    expect(sameBatch.topics[topicKey('desk', 's1')]?.threadId).toBe(300)
    expect(sameBatch.supersededTopics.map((topic) => topic.threadId)).toEqual([100])
  })

  it('backs off on Telegram 409 Conflict without consuming updates and exposes the state', async () => {
    const sleepCalls: number[] = []
    const rig = makeRig({
      baseState: boundState(),
      sleep: (ms) => {
        sleepCalls.push(ms)
        return new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15)))
      },
    })
    rig.clock.advance(100)
    await rig.manager.refresh()
    rig.telegram.conflictOnce = true
    rig.hub.start()
    await waitFor(() => rig.hub.conflictState().active, 2000)
    expect(rig.telegram.getUpdatesCalls).toBe(1)
    expect(sleepCalls.some((ms) => ms >= 2000)).toBe(true)
    expect(rig.overlay.state.telegramFetchOffset).toBeUndefined()
    expect(rig.overlay.state.pendingUpdates).toEqual([])
    const status = rig.hub.status()
    expect(status).toMatchObject({ active: true, emergency: true, ownerNodeId: 'desk' })
    expect(status.conflict).toMatchObject({ active: true, lastConflictAt: expect.any(Number) })
    expect(rig.manager.status().disclosure).toContain('network partition')
    expect(rig.manager.status().disclosure).toContain('external arbiter')
    expect(rig.manager.status().disclosure.toLowerCase()).toContain('strict single-consumer')
  })
})
