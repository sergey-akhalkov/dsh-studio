import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteSessionBridge } from '../../src/client/remote-session-bridge.js'
import type { HostRuntime } from '../../src/client/state.js'
import { Store } from '../../src/client/state.js'

interface ListState {
  ids: string[]
  byId: Record<string, Record<string, unknown>>
  phase: string
  projectionsBySession: Record<string, unknown>
}

function catalogHost(): HostRuntime {
  return {
    state: new Store({ loaded: true, configured: true }),
    catalog: new Store({
      loaded: true,
      local: {
        nodeId: 'node-pc',
        clusterId: 'cluster-1',
        profileId: 'default',
        instanceId: 'default',
        workspaces: [],
        sessions: [
          {
            nodeId: 'node-pc',
            clusterId: 'cluster-1',
            profileId: 'default',
            instanceId: 'default',
            sessionId: 'sess-1',
            title: 'Catalog title',
            running: false,
            archived: false,
            status: 'active',
            cwd: '/work',
            attention: false,
            attentionCount: 0,
          },
        ],
        subagents: [],
        generatedAt: 1,
      },
      peers: [],
    }),
    refresh: async () => {},
    start: () => {},
    stop: () => {},
  }
}

function fakeNativeSessions(): {
  native: unknown
  getList: () => ListState
  setRetention: (id: string, retainedBy: Record<string, number>) => void
} {
  let snapshot: ListState = {
    ids: ['local-1'],
    byId: {
      'local-1': {
        id: 'local-1',
        displayTitle: 'Local session',
        running: false,
        blank: false,
        retainedBy: {},
        updatedAt: 1,
      },
    },
    phase: 'ready',
    projectionsBySession: {},
  }
  const listeners = new Set<() => void>()
  const retainers = new Map<string, { retainedBy: Record<string, number> }>()
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (next: ListState) => {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
  const manager = {
    resolveTarget: (target: unknown): string => {
      if (typeof target === 'string') return target
      throw new Error('unknown session')
    },
    get: (_id: string): never => {
      throw new Error('not materialized')
    },
    drop: async (): Promise<void> => {},
    refreshProjections: async (): Promise<void> => {},
  }
  return {
    native: {
      list: store,
      manager,
      retainInfo: (id: string) => ({
        getSnapshot: () => retainers.get(id) ?? { retainedBy: {} },
        subscribe: () => () => {},
      }),
    },
    getList: () => snapshot,
    setRetention: (id, retainedBy) => {
      retainers.set(id, { retainedBy })
      store.set(store.getSnapshot())
    },
  }
}

function sessionResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    result: {
      nodeId: 'node-pc',
      sessionId: 'sess-1',
      title: 'Remote title',
      hasOlder: false,
      session: {
        nodeId: 'node-pc',
        sessionId: 'sess-1',
        title: 'Remote title',
        running: false,
        archived: false,
        status: 'active',
        cwd: '/work',
        attention: false,
        attentionCount: 0,
      },
      history: [
        { seq: 5, type: 'user/message', time: 10, surfaceOp: 'append', data: {} },
        { seq: 6, type: 'assistant/message', time: 11, surfaceOp: 'append', data: {} },
      ],
      cursor: 6,
      truncated: false,
      reset: false,
      capabilities: {
        prompt: true,
        stop: true,
        history: true,
        fork: false,
        archive: false,
        attachments: false,
      },
      pendingInteractions: [],
      subagents: [],
      ...overrides,
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('RemoteSessionBridge', () => {
  it('merges opened remote rows with native retention and streams history', async () => {
    const responses = [
      sessionResponse({ hasOlder: true, truncated: true }),
      sessionResponse({
        history: [
          { seq: 3, type: 'user/message', time: 1, surfaceOp: 'append', data: {} },
          { seq: 4, type: 'assistant/message', time: 2, surfaceOp: 'append', data: {} },
        ],
        hasOlder: false,
        truncated: false,
      }),
      sessionResponse({ history: [], cursor: 6 }),
    ]
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/prompt')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ outcome: { requestId: 'x', outcome: 'accepted' } }),
        }
      }
      const next = responses.shift() ?? sessionResponse({ history: [] })
      return { ok: true, status: 200, json: async () => next }
    })
    vi.stubGlobal('fetch', fetchMock)
    const host = catalogHost()
    const fake = fakeNativeSessions()
    const bridge = new RemoteSessionBridge(fake.native, host)
    const target = { nodeId: 'node-pc', sessionId: 'sess-1', title: 'Catalog title' }
    const id = bridge.openTarget(target)
    expect(bridge.isRemoteSessionId(id)).toBe(true)
    expect(bridge.targetOf(id)).toMatchObject({ nodeId: 'node-pc', sessionId: 'sess-1' })

    const manager = (
      fake.native as {
        manager: { resolveTarget: (t: unknown) => string; get: (id: string) => unknown }
      }
    ).manager
    expect(manager.resolveTarget(id)).toBe(id)
    fake.setRetention(id, { mainView: 1 })
    const list = fake.getList()
    expect(list.ids).toEqual(['local-1', id])
    expect(list.byId[id]).toMatchObject({
      id,
      title: 'Catalog title',
      displayTitle: 'Catalog title',
      cwd: '/work',
      retainedBy: { mainView: 1 },
    })

    const session = manager.get(id) as {
      open: () => Promise<void>
      getSnapshot: () => { openState: string; hasMore: boolean; cwd?: string; running: boolean }
      eventSource: {
        getSnapshot: () => { entries: { event: { seq: number; type: string } }[]; hasMore: boolean }
      }
      subscribe: (listener: () => void) => () => void
      loadOlder: () => Promise<void>
      consumeOlder: () => boolean
      beginSubmission: (input: Record<string, unknown>) => { requestId: string }
      prompt: (
        content: unknown[],
        mode: string,
        signal?: unknown,
        requestId?: string,
      ) => Promise<{ ok: boolean }>
      handleDirectory: (cwd?: string) => void
    }
    await session.open()
    expect(session.getSnapshot()).toMatchObject({
      openState: 'open',
      running: false,
      cwd: '/work',
    })
    expect(session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual([
      5, 6,
    ])
    expect(fake.getList().byId[id]?.title).toBe('Remote title')

    await session.loadOlder()
    expect(session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual([
      3, 4, 5, 6,
    ])
    expect(session.consumeOlder()).toBe(true)

    const accepted = vi.fn()
    const handle = session.beginSubmission({
      mode: 'queue',
      text: 'hello',
      attachments: [],
      onAccept: accepted,
    })
    const result = await session.prompt(
      [{ type: 'text', text: 'hello' }],
      'queue',
      undefined,
      handle.requestId,
    )
    expect(result.ok).toBe(true)
    expect(accepted).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/prompt'))).toBe(true)

    const disposeSession = (
      manager as unknown as { drop: (id: string, expected: unknown) => Promise<void> }
    ).drop
    await disposeSession(id, session)
    bridge.dispose()
  })
})
