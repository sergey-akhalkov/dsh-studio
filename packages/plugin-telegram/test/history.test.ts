import { describe, expect, it } from 'vitest'
import { HistorySource, historyOf } from '../src/host/history.js'
import {
  assistant,
  event,
  FakeSession,
  FakeSessionQuery,
  FakeSessions,
  questionReply,
  userPrompt,
} from './support/fakes.js'

describe('session history resolver', () => {
  it('reads a live snapshot before the cold log and keeps only eligible text', async () => {
    const sessions = new FakeSessions()
    const sessionQuery = new FakeSessionQuery()
    sessions.add(
      new FakeSession('session-a', {
        events: [
          userPrompt('first question', 1),
          assistant(1, '**answer**', 2),
          event('tool/result', { message: { toolCallId: 'call-1' } }, 3),
          event('reasoning', { text: 'hidden chain' }, 4),
          userPrompt('bridge prompt', 5, { rpcId: 'telegram-900-0-1' }),
          userPrompt('/start', 6, { kind: 'command', rpcId: 'command-1' }),
          questionReply('call-1', 7),
          assistant(2, 'last answer', 8),
        ],
      }),
    )
    sessionQuery.add(new FakeSession('session-a', { events: [assistant(1, 'cold only', 1)] }))
    const history = new HistorySource({ sessions, sessionQuery })
    await expect(history.read('session-a')).resolves.toEqual({
      cutoff: 9,
      messages: [
        { kind: 'prompt', seq: 1, text: 'first question' },
        { kind: 'assistant', seq: 2, text: '**answer**' },
        { kind: 'assistant', seq: 8, text: 'last answer' },
      ],
    })
  })

  it('reads a cold stored log and warns once when no query service exists', async () => {
    const sessionQuery = new FakeSessionQuery()
    sessionQuery.add(
      new FakeSession('cold', {
        events: [userPrompt('cold question', 2), assistant(1, 'cold answer', 3)],
      }),
    )
    const history = new HistorySource({ sessions: new FakeSessions(), sessionQuery })
    await expect(history.read('cold')).resolves.toEqual({
      cutoff: 4,
      messages: [
        { kind: 'prompt', seq: 2, text: 'cold question' },
        { kind: 'assistant', seq: 3, text: 'cold answer' },
      ],
    })

    const warnings: string[] = []
    const missing = new HistorySource({
      sessions: new FakeSessions(),
      warn: (message) => warnings.push(message),
    })
    await expect(missing.read('cold')).resolves.toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('no session query service')
  })

  it('warns once and returns undefined when the cold read fails', async () => {
    const sessionQuery = new FakeSessionQuery()
    sessionQuery.inspectSession = () => Promise.reject(new Error('stored log is gone'))
    const warnings: string[] = []
    const history = new HistorySource({
      sessions: new FakeSessions(),
      sessionQuery,
      warn: (message) => warnings.push(message),
    })
    await expect(history.read('cold')).resolves.toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('history read failed')
  })

  it('returns only messages below the exclusive cutoff', () => {
    const session = new FakeSession('session-a', {
      events: [userPrompt('before', 1), assistant(1, 'also before', 2), userPrompt('at cutoff', 3)],
    })
    expect(historyOf(session.snapshotEvents(), 3).messages.map((message) => message.seq)).toEqual([
      1, 2,
    ])
    expect(historyOf([], undefined)).toEqual({ cutoff: 0, messages: [] })
  })
})
