import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installRemoteSessionBridge,
  RemoteSessionBridge,
} from '../../src/client/remote-session-bridge.js'
import type { HostRuntime } from '../../src/client/state.js'
import { Store } from '../../src/client/state.js'
import type { HistoryEvent } from '../../src/client/types.js'
import {
  NATIVE_COMPACTION_FIXTURE,
  NATIVE_CONVERSATION_FIXTURE,
} from '../fixtures/native-conversation-rc1.js'

interface SessionView {
  openState: string
  openError: { code: string; message: string } | null
  pendingSubmissions: readonly { requestId: string }[]
  hasMore: boolean
  loadingOlder: boolean
  historyLoadStatus: string
  running: boolean
  blank: boolean
}

interface SessionFaceView {
  open(): Promise<void>
  getSnapshot(): SessionView
  subscribe(listener: () => void): () => void
  eventSource: {
    getSnapshot(): {
      entries: readonly { type: string; event: HistoryEvent & { time: number } }[]
      hasMore: boolean
      change: { kind: string; entries?: readonly unknown[]; attemptId?: string }
    }
    replace(entries: readonly unknown[], hasMore: boolean): void
    settleAssistant(attemptId: string, entry?: unknown): void
  }
  projections: {
    faceOf(key: string): { getSnapshot(): unknown; subscribe(listener: () => void): () => void }
  }
  loadOlder(options?: { deferConsumption?: boolean }): Promise<void>
  consumeOlder(): boolean
  pollNow(immediate?: boolean): Promise<void>
  beginSubmission(input: Record<string, unknown>): { requestId: string; abandon(): void }
  prompt(
    content: readonly unknown[],
    mode: string,
    signal?: AbortSignal,
    requestId?: string,
  ): Promise<{ ok: boolean }>
}

function fakeNativeSessions(): {
  native: unknown
  getList: () => Record<string, unknown>
  manager: {
    resolveTarget(target: unknown): string
    get(id: string): SessionFaceView
    drop(id: string, expected: unknown): Promise<void>
  }
} {
  let snapshot: Record<string, unknown> = {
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
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (next: Record<string, unknown>) => {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
  const manager = {
    resolveTarget: (target: unknown): string => {
      if (typeof target === 'string') return target
      throw new Error('unknown session')
    },
    get: (_id: string): SessionFaceView => {
      throw new Error('not materialized')
    },
    drop: async (): Promise<void> => {},
    refreshProjections: async (): Promise<void> => {},
  }
  return {
    native: {
      list: store,
      manager,
      retainInfo: () => ({
        getSnapshot: () => ({ retainedBy: {} }),
        subscribe: () => () => {},
      }),
    },
    getList: () => snapshot,
    manager,
  }
}

function catalogHost(): HostRuntime & {
  state: Store<Record<string, unknown>>
  catalog: Store<Record<string, unknown>>
} {
  return {
    state: new Store({ loaded: true, configured: true }),
    catalog: new Store({
      loaded: true,
      local: {
        nodeId: 'pc-b',
        clusterId: 'cluster-1',
        profileId: 'default',
        instanceId: 'default',
        workspaces: [],
        sessions: [],
        subagents: [],
        generatedAt: 1,
      },
      peers: [],
    }),
    refresh: async () => {},
    start: () => {},
    stop: () => {},
  } as unknown as HostRuntime & {
    state: Store<Record<string, unknown>>
    catalog: Store<Record<string, unknown>>
  }
}

function result(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    result: {
      nodeId: 'pc-b',
      sessionId: 'native-1',
      title: 'Remote title',
      hasOlder: false,
      session: {
        nodeId: 'pc-b',
        sessionId: 'native-1',
        title: 'Remote title',
        running: false,
        archived: false,
        status: 'completed',
        cwd: '/remote/work',
        attention: false,
        attentionCount: 0,
      },
      history: [],
      cursor: 0,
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
      projections: {
        asOfSeq: 8,
        values: {
          title: 'Remote title',
          workingDirectory: '/remote/work',
          sessionListMetadata: { blank: false, lastPromptAt: 1_008 },
          inbox: { 'next-turn': [] },
          subagentCatalog: [],
        },
      },
      pendingInteractions: [],
      subagents: [],
      ...overrides,
    },
  }
}

function sessionFetch(responses: unknown[]) {
  return vi.fn(async (input: string | URL) => {
    const url = String(input)
    if (url.includes('/session-ui')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          snapshot: {
            available: true,
            state: {
              directory: '/remote/work',
              checkout: {
                state: 'ready',
                checkout: {
                  root: '/remote/work',
                  branch: 'main',
                  linked: false,
                  commit: 'abc1234',
                },
              },
              repository: null,
              readiness: null,
              changeRequests: [],
              worktree: { created: null, missing: null, restoration: null },
              local: null,
            },
          },
        }),
      }
    }
    if (url.includes('/prompt')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          outcome: {
            requestId: 'native-request',
            sessionId: 'native-1',
            outcome: 'accepted',
          },
        }),
      }
    }
    const next = responses.shift() ?? result({ history: [] })
    return { ok: true, status: 200, json: async () => next }
  })
}

function openSession(fake: ReturnType<typeof fakeNativeSessions>, host: HostRuntime) {
  const bridge = new RemoteSessionBridge(fake.native, host)
  const encoded = bridge.openTarget({
    nodeId: 'pc-b',
    sessionId: 'native-1',
    clusterId: 'cluster-1',
    profileId: 'default',
    instanceId: 'default',
    title: 'Remote title',
  })
  return { bridge, encoded, session: fake.manager.get(encoded) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('native Conversation bridge contract (DSH 0.4.0-rc.1)', () => {
  it('renders full user/assistant/tool envelopes and preserves replacement metadata', async () => {
    vi.stubGlobal(
      'fetch',
      sessionFetch([result({ history: NATIVE_COMPACTION_FIXTURE, cursor: 9 })]),
    )
    const fake = fakeNativeSessions()
    const { bridge, session } = openSession(fake, catalogHost())
    await session.open()
    const entries = session.eventSource.getSnapshot().entries
    expect(entries).toHaveLength(NATIVE_COMPACTION_FIXTURE.length)
    for (const [index, event] of NATIVE_COMPACTION_FIXTURE.entries()) {
      expect(entries[index]?.event).toEqual(event)
    }
    const user = entries.find((entry) => entry.event.type === 'user/message')?.event as {
      surfaceOp?: unknown
      data?: { source?: { rpcId?: string } }
    }
    const assistant = entries.find((entry) => entry.event.type === 'assistant/message')?.event as {
      surfaceOp?: unknown
      data?: { message?: { content?: unknown[] } }
    }
    const toolResult = entries.find((entry) => entry.event.type === 'tool/result')?.event as {
      surfaceOp?: unknown
    }
    // The stock Chat matchers require these exact fields; rc94 dropped them and rendered only turn tails.
    expect(user.surfaceOp).toBe('append')
    expect(user.data?.source?.rpcId).toBe('req-1')
    expect(assistant.surfaceOp).toBe('append')
    expect(assistant.data?.message?.content).toHaveLength(3)
    expect(toolResult.surfaceOp).toBe('append')
    const replacement = entries.at(-1)?.event
    expect(replacement).toMatchObject({
      seq: 9,
      surfaceOp: { op: 'replace', startSeq: 2, endSeq: 7 },
      sourceEventSeqs: [2, 3, 5, 7],
    })
    bridge.dispose()
  })

  it('rejects malformed native envelopes instead of feeding corrupt events to Chat', async () => {
    vi.stubGlobal(
      'fetch',
      sessionFetch([
        result({
          history: [
            {
              seq: 0,
              type: 'user/message',
              time: 1,
              data: { id: 'bad' },
            },
          ],
        }),
      ]),
    )
    const fake = fakeNativeSessions()
    const { bridge, session } = openSession(fake, catalogHost())
    await session.open()
    expect(session.getSnapshot().openState).toBe('error')
    expect(session.getSnapshot().openError?.code).toBe('invalid-native-event')
    expect(session.eventSource.getSnapshot().entries).toEqual([])
    bridge.dispose()
  })

  it('seeds Host projections into the native projection store and session list', async () => {
    const responses = [
      result({ history: NATIVE_CONVERSATION_FIXTURE, cursor: 8 }),
      result({
        history: [],
        cursor: 8,
        projections: {
          asOfSeq: 9,
          values: {
            title: 'Renamed remotely',
            workingDirectory: '/remote/other',
            sessionListMetadata: { blank: false, lastPromptAt: 1_009 },
            inbox: { 'next-turn': [] },
            subagentCatalog: [{ id: 'child-1', label: 'Child', mode: 'continuable' }],
          },
        },
      }),
    ]
    vi.stubGlobal('fetch', sessionFetch(responses))
    const fake = fakeNativeSessions()
    const { bridge, encoded, session } = openSession(fake, catalogHost())
    await session.open()
    expect(session.projections.faceOf('title').getSnapshot()).toBe('Remote title')
    expect(session.projections.faceOf('workingDirectory').getSnapshot()).toBe('/remote/work')
    expect(session.projections.faceOf('sessionListMetadata').getSnapshot()).toEqual({
      blank: false,
      lastPromptAt: 1_008,
    })
    const list = fake.getList() as {
      byId: Record<string, { projectionValues?: Record<string, unknown> }>
      projectionsBySession: Record<string, { values: Record<string, unknown> }>
    }
    expect(list.byId[encoded]?.projectionValues).toMatchObject({
      workingDirectory: '/remote/work',
      inbox: { 'next-turn': [] },
    })
    expect(list.projectionsBySession[encoded]?.values).toMatchObject({
      subagentCatalog: [],
    })

    await session.pollNow(true)
    expect(session.projections.faceOf('title').getSnapshot()).toBe('Renamed remotely')
    const catalog = session.projections.faceOf('subagentCatalog').getSnapshot() as {
      readonly id: string
    }[]
    expect(catalog).toHaveLength(1)
    const childId = catalog[0]?.id
    expect(childId).toBeTypeOf('string')
    if (childId === undefined) throw new Error('missing remote child id')
    expect(childId).not.toBe('child-1')
    expect(bridge.isRemoteSessionId(childId)).toBe(true)
    expect(bridge.targetOf(childId)).toMatchObject({ nodeId: 'pc-b', sessionId: 'child-1' })
    expect(() => fake.manager.get('child-1')).toThrowError('not materialized')
    expect(fake.manager.get(childId)).toBeDefined()
    expect(
      (fake.getList() as typeof list).projectionsBySession[encoded]?.values.subagentCatalog,
    ).toMatchObject([{ id: childId }])
    expect((fake.getList() as typeof list).byId[encoded]?.projectionValues).toMatchObject({
      title: 'Renamed remotely',
    })
    bridge.dispose()
  })

  it('defers older-page publication until consumeOlder and discards a stale page', async () => {
    const responses = [
      result({ history: NATIVE_CONVERSATION_FIXTURE.slice(5), cursor: 8, hasOlder: true }),
      result({
        history: NATIVE_CONVERSATION_FIXTURE.slice(0, 5),
        cursor: 4,
        hasOlder: false,
      }),
      result({ history: NATIVE_CONVERSATION_FIXTURE.slice(5), cursor: 8, hasOlder: true }),
      result({
        history: NATIVE_CONVERSATION_FIXTURE.slice(0, 3),
        cursor: 2,
        hasOlder: false,
      }),
      result({ history: NATIVE_CONVERSATION_FIXTURE.slice(5), cursor: 8, reset: true }),
    ]
    vi.stubGlobal('fetch', sessionFetch(responses))
    const fake = fakeNativeSessions()
    const { bridge, session } = openSession(fake, catalogHost())
    await session.open()
    expect(session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual([
      5, 6, 7, 8,
    ])
    await session.loadOlder({ deferConsumption: true })
    expect(session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual([
      5, 6, 7, 8,
    ])
    expect(session.getSnapshot().historyLoadStatus).toBe('pendingConsumption')
    expect(session.getSnapshot().loadingOlder).toBe(false)
    expect(session.consumeOlder()).toBe(true)
    expect(session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ])
    expect(session.getSnapshot().historyLoadStatus).toBe('idle')

    // Prepare another older page, then replace the window before consumption: the prepared page is stale.
    const fresh = openSession(fake, catalogHost())
    await fresh.session.open()
    await fresh.session.loadOlder({ deferConsumption: true })
    await fresh.session.pollNow(true)
    expect(fresh.session.consumeOlder()).toBe(false)
    expect(fresh.session.eventSource.getSnapshot().entries.map((entry) => entry.event.seq)).toEqual(
      [5, 6, 7, 8],
    )
    bridge.dispose()
    fresh.bridge.dispose()
  })

  it('settles transient assistant rows with the durable assistant settlement entry', async () => {
    vi.stubGlobal(
      'fetch',
      sessionFetch([result({ history: NATIVE_CONVERSATION_FIXTURE, cursor: 8 })]),
    )
    const fake = fakeNativeSessions()
    const { bridge, session } = openSession(fake, catalogHost())
    await session.open()
    const eventSource = session.eventSource as unknown as {
      replace(entries: readonly unknown[], hasMore: boolean): void
      settleAssistant(attemptId: string, entry?: unknown): void
      getSnapshot(): { entries: readonly { type: string; event: HistoryEvent }[]; change: unknown }
    }
    const settlement = {
      type: 'event' as const,
      event: NATIVE_CONVERSATION_FIXTURE[3] as HistoryEvent,
    }
    eventSource.replace(
      [
        { type: 'event', event: NATIVE_CONVERSATION_FIXTURE[0] },
        {
          type: 'transient',
          event: {
            type: 'assistant/live-chunk',
            seq: 2.5,
            time: 1_002,
            data: { attemptId: 'attempt-1', turn: 1, step: 1, chunk: { type: 'text-delta' } },
          },
        },
      ],
      false,
    )
    eventSource.settleAssistant('attempt-1', settlement)
    const entries = eventSource.getSnapshot().entries
    expect(entries.some((entry) => entry.type === 'transient')).toBe(false)
    expect(entries.filter((entry) => entry.type === 'event' && entry.event.seq === 3)).toHaveLength(
      1,
    )
    expect(eventSource.getSnapshot().change).toMatchObject({
      kind: 'settle-assistant',
      attemptId: 'attempt-1',
    })
    bridge.dispose()
  })

  it('publishes a prompt echo only after acceptance and retires it when observed', async () => {
    const responses = [result({ history: NATIVE_CONVERSATION_FIXTURE.slice(0, 3), cursor: 2 })]
    vi.stubGlobal('fetch', sessionFetch(responses))
    const fake = fakeNativeSessions()
    const { bridge, session } = openSession(fake, catalogHost())
    await session.open()
    const accepted = vi.fn()
    const handle = session.beginSubmission({
      mode: 'queue',
      text: 'hello',
      attachments: [],
      onAccept: accepted,
    })
    expect(session.getSnapshot().pendingSubmissions).toEqual([])
    const prompt = await session.prompt(
      [{ type: 'text', text: 'hello' }],
      'queue',
      undefined,
      handle.requestId,
    )
    expect(prompt.ok).toBe(true)
    expect(accepted).toHaveBeenCalledOnce()
    expect(session.getSnapshot().pendingSubmissions.map((item) => item.requestId)).toEqual([
      handle.requestId,
    ])
    responses.push(
      result({
        history: [
          {
            ...NATIVE_CONVERSATION_FIXTURE[2],
            seq: 3,
            data: {
              ...(NATIVE_CONVERSATION_FIXTURE[2]?.data as Record<string, unknown>),
              source: { kind: 'user', rpcId: handle.requestId },
            },
          },
        ],
        cursor: 3,
      }),
    )
    await session.pollNow(true)
    expect(session.getSnapshot().pendingSubmissions).toEqual([])
    bridge.dispose()
  })

  it('routes remote Forge/worktree streams and workspace resource checks to the owning PC', async () => {
    const state = {
      loaded: true,
      configured: true,
      localNodeId: 'pc-a',
      admin: { owners: [] },
      cluster: { nodeId: 'pc-a' },
    }
    const host = catalogHost()
    host.state = new Store(state)
    host.catalog = new Store({
      loaded: true,
      local: {
        nodeId: 'pc-a',
        workspaces: [{ id: 'ws-local', title: 'local', path: '/local/work', sessionIds: [] }],
        sessions: [],
        subagents: [],
        generatedAt: 1,
      },
      peers: [
        {
          nodeId: 'pc-b',
          label: 'NEURO',
          reachable: true,
          lastContact: 1,
          catalog: {
            nodeId: 'pc-b',
            clusterId: 'cluster-1',
            profileId: 'default',
            instanceId: 'default',
            workspaces: [
              { id: 'ws-remote', title: 'remote', path: '/remote/work', sessionIds: ['native-1'] },
            ],
            sessions: [],
            subagents: [],
            generatedAt: 1,
          },
        },
      ],
    })
    const checkResources = vi.fn(async () => true)
    const workspacesService = { checkResources }
    const forgeFollow = vi.fn(async function* (_sessionId: string, _signal: AbortSignal) {
      yield { local: true }
    })
    const worktreeFollow = vi.fn(async function* (_sessionId: string, _signal: AbortSignal) {
      yield { local: true }
    })
    const forgePanel: Record<string, unknown> = {}
    const worktreeUi: Record<string, unknown> = {}
    for (const [namespace, methods] of [
      [
        forgePanel,
        [
          ['follow', forgeFollow],
          ['revisit', vi.fn(async () => ({ ok: true, value: null }))],
        ],
      ],
      [
        worktreeUi,
        [
          ['follow', worktreeFollow],
          ['revisit', vi.fn(async () => ({ ok: true, value: null }))],
        ],
      ],
    ] as const) {
      for (const [name, method] of methods) {
        Object.defineProperty(namespace, name, {
          configurable: true,
          enumerable: true,
          get: () => method,
        })
      }
    }
    const remote: Record<string, unknown> = {}
    for (const [name, namespace] of [
      ['forgePanel', forgePanel],
      ['worktreeUi', worktreeUi],
    ] as const) {
      Object.defineProperty(remote, name, {
        configurable: true,
        enumerable: true,
        get: () => namespace,
      })
    }
    const scope = {
      get: (name: string): unknown => {
        if (name === 'sessions') return fake.native
        if (name === 'remote') return remote
        if (name === 'workspaces') return workspacesService
        return undefined
      },
      effect: (callback: () => unknown) => callback(),
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/session-ui')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              snapshot: {
                available: true,
                state: {
                  directory: '/remote/work',
                  checkout: {
                    state: 'ready',
                    checkout: {
                      root: '/remote/work',
                      branch: 'main',
                      linked: false,
                      commit: 'abc1234',
                    },
                  },
                  repository: null,
                  readiness: null,
                  changeRequests: [],
                  worktree: { created: null, missing: null, restoration: null },
                  local: null,
                },
              },
            }),
          }
        }
        return { ok: true, status: 200, json: async () => result({ history: [] }) }
      }),
    )
    const fake = fakeNativeSessions()
    const bridge = installRemoteSessionBridge(scope, host)
    expect(bridge).not.toBeNull()
    if (bridge === null) throw new Error('expected the native bridge to install')
    const id = bridge.openTarget({
      nodeId: 'pc-b',
      sessionId: 'native-1',
      clusterId: 'cluster-1',
      profileId: 'default',
      instanceId: 'default',
    })
    expect(bridge.isRemoteSessionId(id)).toBe(true)
    // The Forge/worktree namespace objects are patched so their remote follow never reaches the local Host.
    const controller = new AbortController()
    const forgeNamespace = remote.forgePanel as {
      follow(sessionId: unknown, signal: AbortSignal): unknown
    }
    const stream = forgeNamespace.follow(id, controller.signal) as AsyncIterable<unknown> & {
      dispose?: () => void
    }
    const iterator = stream[Symbol.asyncIterator]()
    const first = await Promise.race([
      iterator.next(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 50)),
    ])
    controller.abort()
    stream.dispose?.()
    expect(forgeFollow).not.toHaveBeenCalled()
    expect(first).toHaveProperty('value')
    expect((first as { value?: unknown }).value).toMatchObject({
      checkout: { state: 'ready' },
    })

    const local = await (
      scope.get('workspaces') as { checkResources(resources: unknown[]): Promise<boolean> }
    ).checkResources([{ kind: 'dir', path: '/local/work' }])
    expect(local).toBe(true)
    expect(checkResources).toHaveBeenCalledTimes(1)
    await (
      scope.get('workspaces') as { checkResources(resources: unknown[]): Promise<boolean> }
    ).checkResources([{ kind: 'dir', path: '/remote/work' }])
    expect(checkResources).toHaveBeenCalledTimes(1)
    bridge.dispose()
  })
})
