import { describe, expect, it } from 'vitest'
import { BOT_COMMANDS } from '../src/host/bridge.js'
import { classifyMessage, SERVED_COMMANDS } from '../src/host/router.js'
import { TelegramError } from '../src/host/telegram-client.js'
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

  it('maps every served command name to its router action', async () => {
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
      return classifyMessage(update.message, context).kind
    }

    expect([...SERVED_COMMANDS]).toEqual(['start', 'sessions', 'stop', 'new'])
    expect(BOT_COMMANDS.map((entry) => entry.command)).toEqual([...SERVED_COMMANDS])
    expect(action('/start')).toBe('start')
    expect(action('/sessions')).toBe('sessions')
    expect(action('/stop', threadId)).toBe('stop')
    expect(action('/new Build the parser')).toBe('new')
  })

  it('retries a plain publication failure on the next verification', async () => {
    const warnings: string[] = []
    const harness = createHarness({
      logger: { ...quietLogger, warn: (message) => warnings.push(message) },
    })
    harness.telegram.setMyCommandsErrors.push(new TelegramError('server', 'setMyCommands: 500'))
    await harness.bridge.start()
    expect(harness.telegram.publishedCommands).toHaveLength(0)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('command menu not published')
    await harness.bridge.verifyAudience()
    expect(harness.telegram.publishedCommands).toHaveLength(1)
    expect(warnings).toHaveLength(1)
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

  it('does not delay the first poll while the publication is held', async () => {
    const harness = createHarness({ startPolling: true })
    let release: ((value: boolean) => void) | undefined
    harness.telegram.setMyCommands = () =>
      new Promise<boolean>((resolve) => {
        release = resolve
      })
    // The real getUpdates long-poll holds the loop; an instantly resolved fake poll
    // would spin the loop in microtasks and starve this test's timers.
    harness.telegram.getUpdates = () => {
      harness.telegram.pollAttempts += 1
      return new Promise<never>(() => {})
    }
    await harness.bridge.start()
    const start = Date.now()
    while (harness.telegram.pollAttempts === 0 && Date.now() - start < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(harness.telegram.pollAttempts).toBeGreaterThan(0)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    release?.(true)
    harness.bridge.stop()
  })
})
