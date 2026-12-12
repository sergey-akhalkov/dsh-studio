import { describe, expect, it } from 'vitest'
import {
  AttentionEngine,
  type AttentionFacts,
  BURST_WINDOW_MS,
  FINISH_DEBOUNCE_MS,
  type SessionObservation,
} from '../src/client/engine.ts'

const T0 = 1_000_000

function facts(over: Partial<AttentionFacts> = {}): AttentionFacts {
  return {
    enabled: true,
    sound: true,
    system: true,
    notificationPermission: 'granted',
    hasNotification: true,
    audioUnlocked: true,
    hasAudio: true,
    focused: false,
    conversationPanel: true,
    visibleSessionId: undefined,
    ...over,
  }
}

function root(
  id: string,
  running: boolean,
  extra: Partial<SessionObservation> = {},
): SessionObservation {
  return { id, running, ...extra }
}

function harness(base: Partial<AttentionFacts> = {}): {
  engine: AttentionEngine
  at: (time: number) => void
  observe: (rows: readonly SessionObservation[], live?: Partial<AttentionFacts>) => unknown[]
  flush: (live?: Partial<AttentionFacts>) => unknown[]
} {
  let now = T0
  const engine = new AttentionEngine(() => now)
  const liveFacts = (live: Partial<AttentionFacts>): AttentionFacts => facts({ ...base, ...live })
  return {
    engine,
    at: (time) => {
      now = time
    },
    observe: (rows, live = {}) => engine.observe(rows, liveFacts(live)),
    flush: (live = {}) => engine.flush(liveFacts(live)),
  }
}

describe('finished edge', () => {
  it('signals a stop after exactly 2000 ms of quiet and 5000 ms of grouping', () => {
    const h = harness()
    h.at(T0)
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.at(T0 + 1000)
    expect(h.observe([root('s1', false)])).toEqual([])
    h.at(T0 + 1000 + 1999)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: [], count: 0 })
    h.at(T0 + 1000 + 2000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: ['s1'], count: 1 })
    h.at(T0 + 1000 + 2000 + 4999)
    expect(h.flush()).toEqual([])
    h.at(T0 + 1000 + 2000 + 5000)
    const events = h.flush()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'finished',
      sessionIds: ['s1'],
      channels: { system: true, sound: false },
    })
  })

  it('creates no edge from a first snapshot that is already stopped', () => {
    const h = harness()
    expect(h.observe([root('s1', false)])).toEqual([])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('counts a turn already running at the first observation as long', () => {
    const h = harness()
    h.at(T0)
    h.observe([root('s1', true)])
    h.at(T0 + 2000)
    h.observe([root('s1', false)])
    h.at(T0 + 2000 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    const events = h.flush()
    expect(events[0]).toMatchObject({
      kind: 'finished',
      channels: { system: true, sound: true },
    })
  })

  it('invalidates a pending signal when the turn restarts inside the window', () => {
    const h = harness()
    h.observe([root('s1', false)])
    h.at(T0 + 100)
    h.observe([root('s1', true)])
    h.at(T0 + 500)
    h.observe([root('s1', false)])
    h.at(T0 + 1000)
    const restarted = h.observe([root('s1', true)])
    expect(restarted).toEqual([])
    // The first stop's deadline passes during the resumed turn: no signal.
    h.at(T0 + 500 + 2000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)

    h.at(T0 + 3000)
    const stoppedAgain = h.observe([root('s1', false)])
    expect(stoppedAgain).toEqual([])

    h.at(T0 + 3000 + 1999)
    expect(h.flush()).toEqual([])
    h.at(T0 + 3000 + 2000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: ['s1'], count: 1 })
    h.at(T0 + 3000 + 2000 + 4999)
    expect(h.flush()).toEqual([])
    h.at(T0 + 3000 + 2000 + 5000)
    const events = h.flush()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'finished', sessionIds: ['s1'] })
  })
})

describe('root sessions only', () => {
  it('does not signal a projected child row', () => {
    const h = harness()
    h.observe([root('child', true, { parentId: 'parent', origin: 'subagent' })])
    h.observe([root('child', false, { parentId: 'parent', origin: 'subagent' })])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('treats a seeded fork without lineage as a root', () => {
    const h = harness()
    h.observe([root('fork', true)])
    h.observe([root('fork', false)])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([expect.objectContaining({ kind: 'finished', sessionIds: ['fork'] })])
  })
})

describe('pending interactions', () => {
  it('signals a matching key once and closes it when the interaction disappears', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    const interaction = { key: 'a', kind: 'approval' }
    const opened = h.observe([root('s1', true, { pendingInteraction: interaction })])
    expect(opened).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        sessionId: 's1',
        key: 'a',
        channels: { system: true, sound: true },
      }),
    ])
    expect(h.engine.trace().count).toBe(1)
    expect(h.observe([root('s1', true, { pendingInteraction: interaction })])).toEqual([])
    const closed = h.observe([root('s1', true)])
    expect(closed).toEqual([{ kind: 'waiting-closed', sessionId: 's1', key: 'a' }])
    expect(h.engine.trace().count).toBe(0)
  })

  it('replaces approval A with question B and keeps one notice for B', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    h.observe([root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } })])
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
    ])
    expect(events).toEqual([
      { kind: 'waiting-closed', sessionId: 's1', key: 'a' },
      expect.objectContaining({ kind: 'waiting', key: 'b', interactionKind: 'question' }),
    ])
    expect(h.engine.trace()).toEqual({ sessions: ['s1'], count: 1 })
  })

  it('keeps a waiting trace after viewing and clears it when answered', () => {
    const h = harness()
    h.observe([root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } })])
    const viewing = {
      focused: true,
      conversationPanel: true,
      visibleSessionId: 's1',
    }
    expect(h.observe([root('s1', true, { pendingInteraction: { key: 'a' } })], viewing)).toEqual([])
    expect(h.engine.trace().count).toBe(1)
    h.observe([root('s1', true)], viewing)
    expect(h.engine.trace().count).toBe(0)
  })

  it('stays silent for a waiting interaction in the session the owner is viewing', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 's1' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
    ])
    expect(events).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('uses only the OS channel for an unfocused waiting interaction', () => {
    const h = harness()
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'question' } }),
    ])
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        channels: { system: true, sound: true },
      }),
    ])
  })

  it('drops the system channel and keeps the sound when permission is denied', () => {
    const h = harness({ notificationPermission: 'denied' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
    ])
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        channels: { system: false, sound: true },
      }),
    ])
  })
})

describe('channel precedence', () => {
  it('stays silent when the focused client shows the finished conversation', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 's1' })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('posts for a focused client on another session and keeps a short finish silent', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 'other' })
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { system: true, sound: false },
      }),
    ])
  })

  it('posts when the focused client shows another panel and keeps a short finish silent', () => {
    const h = harness({ focused: true, conversationPanel: false, visibleSessionId: 's1' })
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { system: true, sound: false },
      }),
    ])
  })

  it('drops the system channel when permission is unset and stays silent when locked', () => {
    const h = harness({
      notificationPermission: 'default',
      audioUnlocked: false,
    })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { system: false, sound: false },
      }),
    ])
    expect(h.engine.trace().count).toBe(1)
  })

  it('drops the system channel when permission is denied', () => {
    const h = harness({ notificationPermission: 'denied' })
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { system: false, sound: false },
      }),
    ])
  })
})

describe('bursts and the rate limit', () => {
  it('coalesces several short finished turns into one summary without a sound', () => {
    const h = harness()
    const ids = ['a', 'b', 'c']
    const stopped = ids.map((id) => root(id, false))
    h.observe(stopped)
    h.observe(ids.map((id) => root(id, true)))
    h.observe(stopped)
    h.at(T0 + 1999)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
    h.at(T0 + 2000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: ['a', 'b', 'c'], count: 3 })
    h.at(T0 + 2000 + 4999)
    expect(h.flush()).toEqual([])
    h.at(T0 + 2000 + 5000)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        sessionIds: ['a', 'b', 'c'],
        channels: { system: true, sound: false },
      }),
    ])
  })

  it('treats 15000 ms as a short turn and 15001 ms as long', () => {
    for (const [duration, sound] of [
      [15_000, false],
      [15_001, true],
    ] as const) {
      const h = harness()
      h.observe([root('s1', false)])
      h.observe([root('s1', true)])
      h.at(T0 + duration)
      h.observe([root('s1', false)])
      h.at(T0 + duration + 2000 + 5000)
      expect(h.flush()).toEqual([
        expect.objectContaining({
          kind: 'finished',
          sessionIds: ['s1'],
          channels: { system: true, sound },
        }),
      ])
    }
  })

  it('keeps a long turn long when the same session finishes again short in the group', () => {
    const h = harness()
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.at(T0 + 16_000)
    h.observe([root('s1', false)])
    h.at(T0 + 18_000)
    expect(h.flush()).toEqual([])
    h.at(T0 + 19_000)
    h.observe([root('s1', true)])
    h.at(T0 + 20_000)
    h.observe([root('s1', false)])
    h.at(T0 + 22_000)
    expect(h.flush()).toEqual([])
    h.at(T0 + 23_000)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        sessionIds: ['s1'],
        channels: { system: true, sound: true },
      }),
    ])
  })

  it('plays one sound for a burst with one long turn', () => {
    const h = harness()
    h.observe([root('long', true), root('short', false)])
    h.observe([root('long', true), root('short', true)])
    h.observe([root('long', false), root('short', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        sessionIds: ['long', 'short'],
        channels: { system: true, sound: true },
      }),
    ])
  })

  it('plays one sound for a mixed burst of a short finish and two approvals', () => {
    const h = harness()
    const finished = root('s1', false)
    h.observe([finished])
    h.observe([root('s1', true)])
    h.observe([finished])
    const events = [
      ...h.observe([
        finished,
        root('s2', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
        root('s3', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
      ]),
    ]
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    events.push(...h.flush())
    expect(events.filter((event) => (event as { kind: string }).kind === 'waiting')).toHaveLength(2)
    expect(events.filter((event) => (event as { kind: string }).kind === 'finished')).toHaveLength(
      1,
    )
    expect(
      events.filter((event) => (event as { channels: { sound: boolean } }).channels.sound === true),
    ).toHaveLength(1)
  })

  it('rate-limits a second waiting sound', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
      root('s2', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
    ])
    expect(
      events.map((event) => (event as { channels: { sound: boolean } }).channels.sound),
    ).toEqual([true, false])
  })

  it('shares the sound rate limit with a failed-post claim', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    const events = h.observe([root('s1', true, { pendingInteraction: { key: 'a' } })])
    expect((events[0] as { channels: { sound: boolean } }).channels.sound).toBe(true)
    expect(h.engine.claimSound(true)).toBe(false)
    h.at(T0 + 5000)
    expect(h.engine.claimSound(false)).toBe(false)
    expect(h.engine.claimSound(true)).toBe(true)
  })
})

describe('delivery-time recheck', () => {
  it('drops a session viewed before the burst fires', () => {
    const h = harness()
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    expect(h.engine.trace().count).toBe(1)
    h.engine.markViewed('s1')
    expect(h.engine.trace().count).toBe(0)
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([])
  })

  it('drops a completion that was viewed when the owner leaves the chat', () => {
    const h = harness()
    const viewingA = { focused: true, conversationPanel: true, visibleSessionId: 'a' }
    h.observe([root('a', true)], viewingA)
    h.observe([root('a', false)], viewingA)
    h.at(T0 + 500)
    h.observe([root('a', false)], {
      focused: true,
      conversationPanel: true,
      visibleSessionId: 'b',
    })
    h.at(T0 + 2000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: [], count: 0 })
    h.at(T0 + 7000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('counts a viewed session that finishes again once in one group', () => {
    const h = harness()
    const stopped = [root('a', false), root('b', false)]
    h.observe([root('a', true), root('b', true)])
    h.at(T0 + 1000)
    h.observe(stopped)
    h.at(T0 + 3000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(2)
    h.at(T0 + 3100)
    h.observe(stopped, { focused: true, conversationPanel: true, visibleSessionId: 'a' })
    expect(h.engine.trace().count).toBe(1)
    h.observe([root('a', true), root('b', false)], { focused: false })
    h.at(T0 + 4000)
    h.observe(stopped)
    h.at(T0 + 6000)
    expect(h.flush()).toEqual([])
    h.at(T0 + 8000)
    const events = h.flush()
    expect(events).toHaveLength(1)
    expect((events[0] as { sessionIds: readonly string[] }).sessionIds).toHaveLength(2)
    expect(h.engine.trace().count).toBe(2)
  })

  it('keeps a session opened and left again out of the burst', () => {
    const h = harness()
    const stopped = [root('a', false), root('b', false)]
    h.observe([root('a', true), root('b', true)])
    h.observe(stopped)
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    h.observe(stopped, { focused: true, conversationPanel: true, visibleSessionId: 'a' })
    h.observe([...stopped, root('c', false)], {
      focused: true,
      conversationPanel: true,
      visibleSessionId: 'c',
    })
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([expect.objectContaining({ kind: 'finished', sessionIds: ['b'] })])
  })

  it('delivers nothing when the master switch is disabled before the burst fires', () => {
    const h = harness()
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    h.observe([root('s1', false)], { enabled: false })
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush({ enabled: false })).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('suppresses every channel while the master switch is off', () => {
    const h = harness()
    const events = h.observe([root('s1', true, { pendingInteraction: { key: 'a' } })], {
      enabled: false,
    })
    expect(events).toEqual([])
    h.observe([root('s1', false)], { enabled: false })
    h.at(T0 + 60_000)
    expect(h.flush({ enabled: false })).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })
})
