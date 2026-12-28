import { describe, expect, it } from 'vitest'
import {
  actionToken,
  classifyHubCallback,
  classifyHubMessage,
  type MeshRoutingContext,
  parseHubCallback,
  renderSessionsPanel,
} from '../src/host/mesh/hub-router.js'
import { applyHubCommand } from '../src/host/mesh/model.js'
import { emptyHubState } from '../src/host/mesh/protocol.js'
import type { TelegramMessage } from '../src/host/telegram-client.js'

function context(state = emptyHubState()): MeshRoutingContext {
  return {
    ownerId: 7,
    chatId: -1001,
    boundChatId: -1001,
    boundOwnerId: 7,
    botId: 99,
    botUsername: 'dsh_mesh_bot',
    state,
  }
}

function message(text: string, threadId?: number, from = 7): TelegramMessage {
  return {
    message_id: 1,
    chat: { id: -1001, type: 'supergroup' },
    from: { id: from },
    text,
    ...(threadId === undefined ? {} : { message_thread_id: threadId }),
  }
}

const withTopic = applyHubCommand(emptyHubState(), {
  type: 'topic.bind',
  topic: { nodeId: 'desk', sessionId: 's-1', threadId: 55, title: 'Audit', createdAt: 1 },
})

describe('mesh Hub Telegram routing', () => {
  it('accepts only the configured owner in the configured chat', () => {
    expect(classifyHubMessage(message('/sessions', undefined, 8), context())).toEqual({
      kind: 'ignore',
    })
    expect(classifyHubMessage({ ...message('/sessions'), chat: { id: -9 } }, context())).toEqual({
      kind: 'ignore',
    })
    expect(classifyHubMessage(message('/sessions@other_bot'), context())).toEqual({
      kind: 'ignore',
    })
    expect(classifyHubMessage(message('/sessions@dsh_mesh_bot'), context())).toEqual({
      kind: 'sessions',
    })
  })

  it('requires binding before content commands but accepts /start for binding', () => {
    expect(
      classifyHubMessage(message('/start'), {
        ...context(),
        boundChatId: undefined,
        boundOwnerId: undefined,
      }),
    ).toEqual({ kind: 'start' })
    expect(
      classifyHubMessage(message('/sessions'), {
        ...context(),
        boundChatId: undefined,
        boundOwnerId: undefined,
      }),
    ).toEqual({ kind: 'ignore' })
  })

  it('parses quick creation, target-machine creation and the wizard entry', () => {
    expect(classifyHubMessage(message('/new fix the build'), context(withTopic))).toEqual({
      kind: 'new',
      idea: 'fix the build',
    })
    expect(classifyHubMessage(message('/new @desk fix the build'), context(withTopic))).toEqual({
      kind: 'new',
      idea: 'fix the build',
      targetNode: 'desk',
    })
    expect(classifyHubMessage(message('/new @desk'), context(withTopic))).toEqual({
      kind: 'new',
      idea: '',
      targetNode: 'desk',
    })
    expect(classifyHubMessage(message('/new', 55), context(withTopic))).toEqual({ kind: 'ignore' })
  })

  it('routes topic text and stop only to the linked machine and session', () => {
    expect(classifyHubMessage(message('continue', 55), context(withTopic))).toEqual({
      kind: 'prompt',
      nodeId: 'desk',
      sessionId: 's-1',
      threadId: 55,
      text: 'continue',
    })
    expect(classifyHubMessage(message('/stop', 55), context(withTopic))).toEqual({
      kind: 'stop',
      nodeId: 'desk',
      sessionId: 's-1',
      threadId: 55,
    })
    expect(classifyHubMessage(message('continue', 56), context(withTopic))).toEqual({
      kind: 'ignore',
    })
    expect(classifyHubMessage(message('continue'), context(withTopic))).toEqual({
      kind: 'general-text',
      text: 'continue',
    })
  })

  it('classifies /verbose and /quiet only in a session topic and never as prompts', () => {
    expect(classifyHubMessage(message('/verbose', 55), context(withTopic))).toEqual({
      kind: 'verbosity',
      nodeId: 'desk',
      sessionId: 's-1',
      threadId: 55,
      verbose: true,
    })
    expect(classifyHubMessage(message('/quiet@dsh_mesh_bot', 55), context(withTopic))).toEqual({
      kind: 'verbosity',
      nodeId: 'desk',
      sessionId: 's-1',
      threadId: 55,
      verbose: false,
    })
    expect(classifyHubMessage(message('/verbose'), context(withTopic))).toEqual({ kind: 'ignore' })
    expect(classifyHubMessage(message('/quiet', 56), context(withTopic))).toEqual({
      kind: 'ignore',
    })
    expect(classifyHubMessage(message('/verbose@other_bot', 55), context(withTopic))).toEqual({
      kind: 'ignore',
    })
  })

  it('recognizes a quoted card only when it comes from this bot in the same chat and thread', () => {
    const quoted: TelegramMessage = {
      message_id: 10,
      chat: { id: -1001 },
      from: { id: 99 },
      message_thread_id: 55,
      text: 'Question?\n\n[#0123456789abcdef.abcdef]',
    }
    expect(
      classifyHubMessage({ ...message('yes', 55), reply_to_message: quoted }, context(withTopic)),
    ).toEqual({
      kind: 'reply',
      callRef: '0123456789abcdef',
      copyId: 'abcdef',
      text: 'yes',
      threadId: 55,
    })
    expect(
      classifyHubMessage(
        { ...message('yes', 55), reply_to_message: { ...quoted, from: { id: 7 } } },
        context(withTopic),
      ),
    ).toEqual({
      kind: 'prompt',
      nodeId: 'desk',
      sessionId: 's-1',
      threadId: 55,
      text: 'yes',
    })
  })

  it('decodes callback actions and rejects foreign owners', () => {
    expect(parseHubCallback('mq:0123456789abcdef:abcdef:1:2')).toEqual({
      kind: 'question',
      callRef: '0123456789abcdef',
      copyId: 'abcdef',
      questionIndex: 1,
      optionIndex: 2,
    })
    expect(parseHubCallback('a:0123456789abcdef:abcdef:allow')).toEqual({
      kind: 'approval',
      callRef: '0123456789abcdef',
      copyId: 'abcdef',
      decision: 'allow',
    })
    expect(parseHubCallback('pg:sessions:16')).toEqual({
      kind: 'page',
      scope: 'sessions',
      offset: 16,
    })
    expect(parseHubCallback('other')).toEqual({ kind: 'unknown' })
    const query = {
      id: 'q',
      from: { id: 8 },
      data: 'pg:sessions:0',
      message: { message_id: 1, chat: { id: -1001 } },
    }
    expect(classifyHubCallback(query, context())).toEqual({ kind: 'unknown' })
    expect(classifyHubCallback({ ...query, from: { id: 7 } }, context())).toEqual({
      kind: 'page',
      scope: 'sessions',
      offset: 0,
    })
  })

  it('renders machine-grouped sessions with stable actions and pagination', () => {
    const sessions = Array.from({ length: 10 }, (_, index) => ({
      sessionId: `s-${index}`,
      title: `Task ${index}`,
      running: index === 0,
      archived: false,
    }))
    const panel = renderSessionsPanel(
      [
        { nodeId: 'desk', label: 'Desk', online: true, sessions },
        { nodeId: 'laptop', label: 'Laptop', online: false },
      ],
      0,
    )
    expect(panel.text).toContain('Desk — 10')
    expect(panel.text).toContain('Laptop — offline')
    expect(panel.keyboard).toHaveLength(9)
    const firstAction = { kind: 'select-session' as const, nodeId: 'desk', sessionId: 's-0' }
    expect(panel.actions[actionToken(firstAction)]).toEqual(firstAction)
    expect(panel.keyboard[0]?.[0]?.callback_data).toBe(`act:${actionToken(firstAction)}`)
  })
})
