import { describe, expect, it } from 'vitest'
import { BOT_COMMANDS } from '../src/host/bridge.js'
import { classifyMessage, SERVED_COMMANDS } from '../src/host/router.js'
import { TelegramError, type TelegramUpdate } from '../src/host/telegram-client.js'
import { createHarness, FakeSession, messageUpdate, quietLogger } from './support/fakes.js'

describe('telegram command menu', () => {
  it('publishes the served menu once after the audience verifies', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    expect(harness.telegram.publishedCommands).toHaveLength(1)
    expect(harness.telegram.publishedCommands[0]?.chatId).toBe(harness.chatId)
    expect(harness.telegram.publishedCommands[0]?.commands).toEqual(BOT_COMMANDS)
    await harness.bridge.verifyAudience()
    expect(harness.telegram.publishedCommands).toHaveLength(1)
  })

  it('publishes nothing before a binding is verified', async () => {
    const unbound = createHarness({ bind: false })
    await unbound.bridge.start()
    expect(unbound.telegram.publishedCommands).toHaveLength(0)
    const foreign = createHarness({ boundChatId: -200 })
    await foreign.bridge.start()
    expect(foreign.telegram.publishedCommands).toHaveLength(0)
  })

  it('publishes nothing while the audience composition check fails', async () => {
    const harness = createHarness()
    harness.telegram.memberCount = 3
    await harness.bridge.start()
    expect(harness.telegram.publishedCommands).toHaveLength(0)
    expect(harness.state.isDeliveryEnabled()).toBe(false)
  })

  it('maps served commands and routes other slash-led text to the text path', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    await harness.topics.ensure('session-a', 'Menu')
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
    const context = {
      ownerId: harness.ownerId,
      chatId: harness.chatId,
      boundChatId: harness.chatId,
      botId: harness.botId,
      botUsername: 'test_bot',
      topics: harness.topics.records(),
    }
    const action = (text: string, thread?: number) => {
      const update = messageUpdate(1, {
        text,
        ...(thread === undefined ? {} : { threadId: thread }),
      })
      if (update.message === undefined) throw new Error('messageUpdate produced no message')
      return classifyMessage(update.message, context)
    }

    expect([...SERVED_COMMANDS]).toEqual(['start', 'sessions', 'stop', 'new'])
    expect(BOT_COMMANDS.map((entry) => entry.command)).toEqual([...SERVED_COMMANDS])
    expect(action('/start').kind).toBe('start')
    expect(action('/sessions').kind).toBe('sessions')
    expect(action('/stop', threadId).kind).toBe('stop')
    expect(action('/new Build the parser').kind).toBe('new')
    // A multi-line /new idea keeps its separate parser path.
    expect(action('/new Build\nwith tests').kind).toBe('new')
    // A name outside the registry is ordinary text: prompt in a topic, panel in General.
    expect(action('/api returns 404', threadId)).toMatchObject({
      kind: 'prompt',
      sessionId: 'session-a',
      threadId,
      text: '/api returns 404',
    })
    expect(action('/api returns 404').kind).toBe('panel')
    // A dispatch alias with no menu entry is text too, never a command.
    expect(action('/list', threadId)).toMatchObject({ kind: 'prompt', text: '/list' })
    expect(action('/list').kind).toBe('panel')
  })

  it('waits for the retry deadline after a rate-limited publication', async () => {
    const harness = createHarness()
    harness.clock.time = 1000
    harness.telegram.setMyCommandsErrors.push(
      new TelegramError('rate-limited', 'setMyCommands: rate limited', 5000),
    )
    await harness.bridge.start()
    expect(harness.telegram.publishedCommands).toHaveLength(0)
    harness.clock.time = 2000
    await harness.bridge.verifyAudience()
    expect(harness.telegram.publishedCommands).toHaveLength(0)
    harness.clock.time = 7000
    await harness.bridge.verifyAudience()
    expect(harness.telegram.publishedCommands).toHaveLength(1)
  })

  it('keeps polling while the publication is held and warns once when it is rejected', async () => {
    const warnings: string[] = []
    const events: string[] = []
    const harness = createHarness({
      startPolling: true,
      logger: { ...quietLogger, warn: (message) => warnings.push(message) },
    })
    const publish = harness.telegram.setMyCommands.bind(harness.telegram)
    let attempts = 0
    let rejectPublication: ((error: Error) => void) | undefined
    let resolveSecondPoll: ((updates: TelegramUpdate[]) => void) | undefined
    harness.telegram.setMyCommands = (commands, chatId) => {
      attempts += 1
      events.push(`setMyCommands#${String(attempts)}`)
      if (attempts === 1) {
        return new Promise<boolean>((_resolve, reject) => {
          rejectPublication = reject
        })
      }
      return publish(commands, chatId)
    }
    harness.telegram.getUpdates = () => {
      harness.telegram.pollAttempts += 1
      events.push(`getUpdates#${String(harness.telegram.pollAttempts)}`)
      if (harness.telegram.pollAttempts === 1) return Promise.resolve([])
      if (harness.telegram.pollAttempts === 2) {
        return new Promise<TelegramUpdate[]>((resolve) => {
          resolveSecondPoll = resolve
        })
      }
      return new Promise<never>(() => {})
    }

    await harness.bridge.start()
    await waitUntil(() => harness.telegram.pollAttempts >= 2)
    // The first poll finished while the publication was still held; the second began too.
    expect(events).toEqual(['setMyCommands#1', 'getUpdates#1', 'getUpdates#2'])
    expect(harness.telegram.publishedCommands).toHaveLength(0)
    expect(harness.state.isDeliveryEnabled()).toBe(true)

    rejectPublication?.(new TelegramError('server', 'setMyCommands: 500'))
    events.push('rejected')
    await waitUntil(() => warnings.length > 0)
    expect(warnings.filter((line) => line.includes('command menu not published'))).toHaveLength(1)
    expect(harness.state.isDeliveryEnabled()).toBe(true)

    resolveSecondPoll?.([])
    await waitUntil(() => harness.telegram.pollAttempts >= 3)
    await harness.bridge.verifyAudience()
    expect(harness.telegram.publishedCommands).toHaveLength(1)
    expect(events).toEqual([
      'setMyCommands#1',
      'getUpdates#1',
      'getUpdates#2',
      'rejected',
      'getUpdates#3',
      'setMyCommands#2',
    ])
    expect(warnings.filter((line) => line.includes('command menu not published'))).toHaveLength(1)
    harness.bridge.stop()
  })
})

/** Poll a synchronous predicate across event-loop turns. */
async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate() && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
