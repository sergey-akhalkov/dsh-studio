import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installRemoteSessionBridge,
  RemoteSessionBridge,
} from '../../src/client/remote-session-bridge.js'
import type { HostRuntime } from '../../src/client/state.js'
import { Store } from '../../src/client/state.js'

function encode(prefix: string, nodeId: string, value: string): string {
  const payload = btoa(JSON.stringify([nodeId, value]))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/u, '')
  return `${prefix}${payload}`
}

const encodedWorkspace = encode('rw-', 'pc-b', 'ws-b')
const encodedSession = encode('ra-', 'pc-b', 's-1')
const encodedBlank = encode('ra-', 'pc-b', 's-blank')
const encodedEnvironment = encode('re-', 'pc-b', 'env-b')

interface ActionCall {
  readonly action: string
  readonly requestId: string
  readonly [key: string]: unknown
}

function makeHarness(
  options: { readonly accessors?: boolean; readonly prototypeEvents?: boolean } = {},
) {
  let localSnapshot = {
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
  const listListeners = new Set<() => void>()
  const list = {
    getSnapshot: () => localSnapshot,
    subscribe: (listener: () => void) => {
      listListeners.add(listener)
      return () => listListeners.delete(listener)
    },
    set: (next: typeof localSnapshot) => {
      localSnapshot = next
      for (const listener of [...listListeners]) listener()
    },
  }
  const manager = {
    resolveTarget: (target: unknown) => {
      if (typeof target === 'string') return target
      throw new Error('unknown target')
    },
    get: (_id: string) => {
      throw new Error('not materialized')
    },
    drop: async () => undefined,
    refreshProjections: async () => undefined,
  }
  const retainReleases: {
    readonly target: unknown
    readonly release: ReturnType<typeof vi.fn>
    readonly ctx: { readonly retainedScope: string }
  }[] = []
  const native = {
    list,
    manager,
    retain: vi.fn((target: unknown, _options?: unknown) => {
      if (typeof target === 'string' && target.startsWith('ra-')) {
        const ctx = { retainedScope: target }
        const release = vi.fn()
        retainReleases.push({ target, release, ctx })
        return { binding: { ctx }, release }
      }
      return {}
    }),
    retainInfo: () => ({
      getSnapshot: () => ({ retainedBy: {} }),
      subscribe: () => () => undefined,
    }),
  }

  const catalog = {
    loaded: true,
    local: {
      nodeId: 'pc-a',
      clusterId: 'cluster-1',
      profileId: 'default',
      instanceId: 'default',
      workspaces: [],
      sessions: [],
      subagents: [],
      generatedAt: 50,
    },
    peers: [
      {
        nodeId: 'pc-b',
        label: 'NEURO',
        reachable: true,
        lastContact: 90,
        catalog: {
          nodeId: 'pc-b',
          hostName: 'NEURO',
          clusterId: 'cluster-1',
          profileId: 'default',
          instanceId: 'default',
          workspaces: [
            {
              id: 'ws-b',
              title: 'Remote Work',
              path: '/remote/work',
              defaultEnvironmentId: 'env-b',
              environment: {
                id: 'env-b',
                resources: [{ kind: 'dir', path: '/remote/work' }],
              },
              sessionIds: ['s-1', 's-blank'],
            },
          ],
          environments: [{ id: 'env-b', resources: [{ kind: 'dir', path: '/remote/work' }] }],
          presets: [{ id: 'standard', name: 'Standard' }],
          models: [{ provider: 'deepseek', id: 'remote-chat', name: 'Remote Chat' }],
          capabilities: {
            create: true,
            prompt: true,
            steer: true,
            stop: true,
            rename: true,
            fork: true,
            archive: true,
            unarchive: true,
            pin: true,
            unpin: true,
            reorder: true,
            search: true,
            queue: true,
            steerQueue: true,
            selectModel: true,
            command: true,
            attachment: true,
            workspaceMutation: false,
          },
          sessions: [
            {
              nodeId: 'pc-b',
              profileId: 'default',
              instanceId: 'default',
              sessionId: 's-1',
              title: 'Remote task',
              workspaceId: 'ws-b',
              running: false,
              archived: false,
              status: 'completed',
              cwd: '/remote/work',
              attention: false,
              attentionCount: 0,
              blank: false,
            },
            {
              nodeId: 'pc-b',
              profileId: 'default',
              instanceId: 'default',
              sessionId: 's-blank',
              title: 'New session',
              workspaceId: 'ws-b',
              running: false,
              archived: false,
              status: 'completed',
              cwd: '/remote/work',
              attention: false,
              attentionCount: 0,
              blank: true,
            },
          ],
          subagents: [],
          generatedAt: 90,
        },
      },
    ],
  }

  const workspaceSnapshot = {
    items: [
      {
        workspaceId: 'local-ws',
        title: 'Local',
        path: '/local/work',
        defaultEnvironmentId: 'local-env',
        sessionIds: ['local-1'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const environmentSnapshot = [
    {
      environmentId: 'local-env',
      resources: [{ kind: 'dir', path: '/local/work' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]
  const workspaceListeners = new Set<() => void>()
  const workspaces = {
    list: {
      getSnapshot: () => workspaceSnapshot,
      subscribe: (listener: () => void) => {
        workspaceListeners.add(listener)
        return () => workspaceListeners.delete(listener)
      },
    },
    environments: {
      getSnapshot: () => environmentSnapshot,
      subscribe: (listener: () => void) => {
        workspaceListeners.add(listener)
        return () => workspaceListeners.delete(listener)
      },
    },
    checkResources: vi.fn(async () => true),
  }

  const calls: ActionCall[] = []
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.endsWith('/action')) throw new Error(`unexpected fetch ${url}`)
    const body = JSON.parse(String(init?.body ?? '{}')) as ActionCall
    calls.push(body)
    const accepted = (result?: unknown) => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        outcome: {
          requestId: body.requestId,
          sessionId: String(body.sessionId ?? ''),
          outcome: 'accepted',
          ...(result === undefined ? {} : { result }),
        },
      }),
    })
    const refused = (code: string, message = code) => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        outcome: {
          requestId: body.requestId,
          sessionId: String(body.sessionId ?? ''),
          outcome: 'refused',
          code,
          message,
        },
      }),
    })
    switch (body.action) {
      case 'create':
        return accepted({ sessionId: body.sessionId ?? 'new-session-1' })
      case 'fork':
        return accepted({ sessionId: 'fork-1' })
      case 'rename':
        return accepted({ title: String(body.title ?? ''), seq: 9 })
      case 'selectModel':
        return accepted({
          selected: {
            provider: body.provider,
            model: body.model,
            ...(body.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: body.reasoningEffort }),
          },
        })
      case 'selectPreset':
        return accepted(body.agentPreset)
      case 'presetComposed':
        return accepted('standard')
      case 'presetLabel':
        return accepted({ id: 'standard', name: 'Standard' })
      case 'archive':
      case 'unarchive':
      case 'pin':
      case 'unpin':
      case 'reorder':
      case 'updateQueue':
      case 'resumeQueue':
      case 'command':
        return accepted({ ok: true })
      case 'stop':
      case 'attachment':
        return accepted({ accepted: true })
      case 'search':
        return accepted({
          items: [
            {
              sessionId: 's-1',
              title: 'Remote task',
              field: 'title',
              snippet: 'Remote',
              highlights: [],
            },
          ],
          done: { type: 'done', hasMore: false, available: true, complete: true },
        })
      case 'upload':
        return accepted({
          receiptId: 'file-receipt-1',
          file: { name: String(body.name ?? 'file') },
        })
      case 'uploadImage':
        return accepted({
          receiptId: 'image-receipt-1',
          image: { mediaType: String(body.mediaType ?? '') },
        })
      default:
        return refused('unsupported-action')
    }
  })
  vi.stubGlobal('fetch', fetchMock)

  const remoteEventTargets: unknown[] = []
  const remote = {
    $on: vi.fn((_event: unknown, _listener: unknown) => () => undefined),
    session: {
      create: vi.fn(async (request: Record<string, unknown>) => ({
        ok: true,
        value: { sessionId: request.sessionId ?? 'local-new' },
      })),
      rename: vi.fn(async (_request: unknown) => ({ ok: true, value: { title: 'local', seq: 1 } })),
      selectModel: vi.fn(async (_request: unknown) => ({ ok: true, value: { selected: {} } })),
      fork: vi.fn(async (_request: unknown) => ({ ok: true, value: { sessionId: 'local-fork' } })),
      attachments: vi.fn(),
      searchStream: (..._args: unknown[]) =>
        (async function* () {
          yield {
            type: 'matches',
            items: [
              {
                sessionId: 'local-1',
                title: 'Local session',
                field: 'title',
                snippet: 'Local',
                highlights: [],
              },
            ],
          }
          yield { type: 'done', hasMore: false, available: true, complete: true }
        })(),
    },
    workspace: {
      follow: vi.fn((..._args: unknown[]) =>
        (async function* () {
          yield {
            type: 'baseline',
            items: [],
            environments: [],
            archivedSessionIds: [],
            pinnedSessionIds: [],
          }
        })(),
      ),
      create: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { workspace: {}, created: true },
      })),
      rename: vi.fn(async (_request: unknown) => ({ ok: true, value: { workspace: {} } })),
      delete: vi.fn(async (_request: unknown) => ({ ok: true, value: { deleted: true } })),
      insertBefore: vi.fn(async (_request: unknown) => ({ ok: true, value: { workspaceIds: [] } })),
      archiveSession: vi.fn(async (request: { sessionId: string }) => ({
        ok: true,
        value: { archivedSessionIds: [request.sessionId] },
      })),
      unarchiveSession: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { archivedSessionIds: [] },
      })),
      pinSession: vi.fn(async (request: { sessionId: string }) => ({
        ok: true,
        value: { pinnedSessionIds: [request.sessionId] },
      })),
      unpinSession: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { pinnedSessionIds: [] },
      })),
      insertSessionBefore: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { workspace: {} },
      })),
      archiveAllSessions: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { archivedSessionIds: [], newlyArchivedSessionIds: [] },
      })),
      checkResources: vi.fn(async (_request: unknown) => ({
        ok: true,
        value: { unavailable: [] },
      })),
    },
    agentPresets: {
      list: vi.fn(async () => ({
        ok: true,
        value: { presets: [{ id: 'local', name: 'Local' }] },
      })),
      select: vi.fn(async (_sessionId: string, _preset: string) => ({ ok: true, value: 'local' })),
      composed: vi.fn(async (_sessionId: string) => ({ ok: true, value: 'local' })),
      label: vi.fn(async (_sessionId: string) => ({ ok: true, value: null })),
    },
    models: {
      catalog: vi.fn(async () => ({
        ok: true,
        value: {
          default: { provider: 'local', model: 'local-model' },
          routableProviders: ['local'],
          groups: [
            {
              id: 'local',
              name: 'Local',
              models: [{ id: 'local-model', name: 'Local Model' }],
            },
          ],
          failures: [],
        },
      })),
    },
  }
  if (options.prototypeEvents === true) {
    const ownOn = remote.$on
    const prototype: Record<string, unknown> = Object.create(Object.getPrototypeOf(remote))
    prototype.$on = vi.fn(function (this: unknown, event: unknown, listener: unknown): () => void {
      remoteEventTargets.push(this)
      return (ownOn as (event: unknown, listener: unknown) => () => void)(event, listener)
    })
    Object.setPrototypeOf(remote, prototype)
    delete (remote as unknown as Record<string, unknown>).$on
  }
  if (options.accessors === true) {
    for (const namespace of [remote.session, remote.workspace]) {
      for (const [key, value] of Object.entries(namespace)) {
        Object.defineProperty(namespace, key, {
          configurable: true,
          enumerable: true,
          get: () => value,
        })
      }
    }
  }

  const host = {
    state: new Store({ loaded: true, configured: true, localNodeId: 'pc-a' }),
    catalog: new Store(catalog),
    refresh: vi.fn(async () => undefined),
    start: () => undefined,
    stop: () => undefined,
  } as unknown as HostRuntime & {
    state: Store<Record<string, unknown>>
    catalog: Store<Record<string, unknown>>
  }
  const conversationBlocks = { set: vi.fn() }
  const fileUpload = {
    upload: vi.fn(async (..._args: unknown[]) => ({
      ok: true,
      value: { receiptId: 'local', file: {} },
    })),
    uploadImage: vi.fn(async (..._args: unknown[]) => ({
      ok: true,
      value: { receiptId: 'local', image: {} },
    })),
  }
  const remoteAccess = {
    source: vi.fn((_kind: string, _id: string, _action: string) => ({
      getSnapshot: () => true,
      subscribe: () => () => undefined,
    })),
  }
  const scope = {
    get: (name: string) =>
      name.startsWith('remote:')
        ? remote[name.slice('remote:'.length) as keyof typeof remote]
        : name === 'conversation'
          ? { blocks: conversationBlocks }
          : name === 'fileUpload'
            ? fileUpload
            : name === 'remoteAccess'
              ? remoteAccess
              : name === 'workspaces'
                ? {
                    list: workspaces.list,
                    environments: workspaces.environments,
                    checkResources: workspaces.checkResources,
                  }
                : {
                    sessions: native,
                    remote,
                  }[name as 'sessions' | 'remote'],
    effect: () => () => undefined,
  }
  const spies = {
    sessionCreate: remote.session.create,
    sessionRename: remote.session.rename,
    workspaceFollow: remote.workspace.follow,
    workspaceCreate: remote.workspace.create,
    workspaceRename: remote.workspace.rename,
    workspaceDelete: remote.workspace.delete,
    workspaceArchive: remote.workspace.archiveSession,
    workspaceCheck: remote.workspace.checkResources,
    fileUploadUpload: fileUpload.upload,
  }
  const bridge = new RemoteSessionBridge(native, host, scope)
  return {
    bridge,
    host,
    list,
    native,
    retainReleases,
    manager,
    conversationBlocks,
    fileUpload,
    remoteAccess,
    workspaces,
    remote,
    remoteEventTargets,
    calls,
    fetchMock,
    spies,
    setPeerReachable: (reachable: boolean) => {
      const snapshot = host.catalog.getSnapshot() as unknown as typeof catalog
      host.catalog.set({
        ...snapshot,
        peers: snapshot.peers.map((peer) => ({ ...peer, reachable })),
      } as never)
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('native remote actions and workspaces bridge', () => {
  it('keeps the caller context when wrapping remote event subscriptions', () => {
    const h = makeHarness({ prototypeEvents: true })
    try {
      const caller = { tag: 'caller' }
      const dispose = h.remote.$on.call(caller, 'approval/request', () => undefined)
      expect(h.remoteEventTargets).toEqual([caller])
      dispose()
    } finally {
      h.bridge.dispose()
    }
  })

  it('merges remote workspaces, environments, blank sessions and cloud cue into native sources', () => {
    const h = makeHarness()
    try {
      const snapshot = h.workspaces.list.getSnapshot() as {
        items: { workspaceId: string; title: string; sessionIds: string[]; path: string }[]
      }
      expect(snapshot.items.map((item) => item.workspaceId)).toEqual(['local-ws', encodedWorkspace])
      const remoteWorkspace = snapshot.items.find((item) => item.workspaceId === encodedWorkspace)
      expect(remoteWorkspace).toMatchObject({
        title: '☁ Remote Work · NEURO',
        path: '/remote/work',
        sessionIds: [encodedSession, encodedBlank],
      })
      const environments = h.workspaces.environments.getSnapshot() as {
        environmentId: string
      }[]
      expect(environments.map((env) => env.environmentId)).toContain(encodedEnvironment)
      const list = h.list.getSnapshot()
      expect(list.ids).toContain(encodedSession)
      expect(list.ids).toContain(encodedBlank)
      const byId = list.byId as Record<string, Record<string, unknown>>
      expect(byId[encodedSession]).toMatchObject({
        displayTitle: 'Remote task',
        cwd: '/remote/work',
        blank: false,
        workspaceId: encodedWorkspace,
      })
      expect(byId[encodedBlank]).toMatchObject({
        blank: true,
        cwd: '/remote/work',
      })
      // Local source remains intact.
      expect(list.byId['local-1']).toMatchObject({ displayTitle: 'Local session' })
    } finally {
      h.bridge.dispose()
    }
  })

  it('keeps local workspace follow as a synchronous async iterable after wrapping the namespace', async () => {
    const h = makeHarness()
    try {
      const stream = h.remote.workspace.follow({}) as AsyncIterable<unknown>
      expect(typeof (stream as { then?: unknown }).then).not.toBe('function')
      expect(typeof stream[Symbol.asyncIterator]).toBe('function')
      const frames: unknown[] = []
      for await (const frame of stream) frames.push(frame)
      expect(frames).toEqual([
        {
          type: 'baseline',
          items: [],
          environments: [],
          archivedSessionIds: [],
          pinnedSessionIds: [],
        },
      ])
      expect(h.spies.workspaceFollow).toHaveBeenCalledWith({})
    } finally {
      h.bridge.dispose()
    }
  })

  it('blocks the native composer while the owning PC is offline and clears the block on return', () => {
    const h = makeHarness()
    try {
      const id = h.bridge.openTarget({ nodeId: 'pc-b', sessionId: 's-1', title: 'Remote task' })
      h.manager.get(id)
      h.setPeerReachable(false)
      expect(h.conversationBlocks.set).toHaveBeenLastCalledWith(id, {
        reason: 'Remote PC is offline; history is read-only. Reconnect to continue.',
      })
      h.setPeerReachable(true)
      expect(h.conversationBlocks.set).toHaveBeenLastCalledWith(id, undefined)
      const session = h.manager.get(id) as unknown as {
        getSnapshot(): { readonly running: boolean }
      }
      expect(session.getSnapshot().running).toBe(false)
    } finally {
      h.bridge.dispose()
    }
  })

  it('routes file and image uploads for remote sessions to the owning Host and keeps local uploads', async () => {
    const h = makeHarness()
    try {
      const id = h.bridge.openTarget({ nodeId: 'pc-b', sessionId: 's-1', title: 'Remote task' })
      const uploaded = (await h.fileUpload.upload(id, new Uint8Array([1, 2, 3]), 'note.txt')) as {
        ok: boolean
        value: { receiptId: string }
      }
      expect(uploaded).toEqual({
        ok: true,
        value: { receiptId: 'file-receipt-1', file: { name: 'note.txt' } },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'upload',
        node: 'pc-b',
        sessionId: 's-1',
        data: 'AQID',
        name: 'note.txt',
      })
      const image = (await h.fileUpload.uploadImage(
        id,
        new Blob([new Uint8Array([4, 5])], { type: 'image/png' }),
        'image/png',
        'shot.png',
      )) as { ok: boolean; value: { receiptId: string } }
      expect(image).toEqual({
        ok: true,
        value: { receiptId: 'image-receipt-1', image: { mediaType: 'image/png' } },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'uploadImage',
        node: 'pc-b',
        sessionId: 's-1',
        data: 'BAU=',
        mediaType: 'image/png',
        name: 'shot.png',
      })
      await h.fileUpload.upload('local-session', new Uint8Array([1]), 'local.txt')
      expect(h.spies.fileUploadUpload).toHaveBeenCalledWith(
        'local-session',
        new Uint8Array([1]),
        'local.txt',
      )
    } finally {
      h.bridge.dispose()
    }
  })

  it('reuses the request id for native action retries after an unknown outcome', async () => {
    const h = makeHarness()
    try {
      h.fetchMock.mockImplementationOnce(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as ActionCall
        h.calls.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            outcome: {
              requestId: body.requestId,
              sessionId: 's-1',
              outcome: 'unknown',
              code: 'delivery-unknown',
              message: 'fork timed out',
            },
          }),
        }
      })
      const first = await h.remote.session.fork({ sessionId: encodedSession, atSeq: 2 })
      expect(first).toMatchObject({ ok: false, error: { code: 'delivery-unknown' } })
      const firstCall = h.calls.at(-1)
      const second = await h.remote.session.fork({ sessionId: encodedSession, atSeq: 2 })
      expect(second).toMatchObject({
        ok: true,
        value: { sessionId: encode('ra-', 'pc-b', 'fork-1') },
      })
      const secondCall = h.calls.at(-1)
      expect(secondCall?.requestId).toBe(firstCall?.requestId)
      await h.remote.session.fork({ sessionId: encodedSession, atSeq: 2 })
      expect(h.calls.at(-1)?.requestId).not.toBe(firstCall?.requestId)

      const id = h.bridge.openTarget({ nodeId: 'pc-b', sessionId: 's-1', title: 'Remote task' })
      const session = h.manager.get(id) as unknown as {
        command(line: string): Promise<unknown>
      }
      await session.command('/compact')
      expect(h.calls.at(-1)).toMatchObject({ action: 'command', sessionId: 's-1' })

      h.fetchMock.mockImplementationOnce(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as ActionCall
        h.calls.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            outcome: {
              requestId: body.requestId,
              sessionId: 's-1',
              outcome: 'unknown',
              code: 'delivery-unknown',
              message: 'stop timed out',
            },
          }),
        }
      })
      const cancelSession = h.manager.get(id) as unknown as {
        cancel(): Promise<{ ok: boolean; error?: { code: string } }>
      }
      await expect(cancelSession.cancel()).resolves.toMatchObject({
        ok: false,
        error: { code: 'delivery-unknown' },
      })
      const firstStopCall = h.calls.at(-1)
      await expect(cancelSession.cancel()).resolves.toMatchObject({ ok: true })
      const retriedStopCall = h.calls.at(-1)
      expect(retriedStopCall).toMatchObject({ action: 'stop', sessionId: 's-1' })
      expect(retriedStopCall?.requestId).toBe(firstStopCall?.requestId)
    } finally {
      h.bridge.dispose()
    }
  })

  it('does not stack source or namespace wrappers when the service proxy identity changes', () => {
    const h = makeHarness()
    try {
      const sync = (h.bridge as unknown as { syncNativeAdapters(): void }).syncNativeAdapters
      sync.call(h.bridge)
      sync.call(h.bridge)
      const first = h.workspaces.list.getSnapshot()
      const second = h.workspaces.list.getSnapshot()
      expect(second).toBe(first)
      const same = h.workspaces.environments.getSnapshot()
      expect(h.workspaces.environments.getSnapshot()).toBe(same)
      expect(h.calls).toHaveLength(0)
    } finally {
      h.bridge.dispose()
    }
  })

  it('replaces getter-only Typert namespace accessors and restores them on dispose', async () => {
    const h = makeHarness({ accessors: true })
    try {
      const created = (await h.remote.session.create({
        workspaceId: encodedWorkspace,
      })) as { ok: boolean; value: { sessionId: string } }
      expect(created).toEqual({
        ok: true,
        value: { sessionId: encode('ra-', 'pc-b', 'new-session-1') },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'create',
        node: 'pc-b',
        workspaceId: 'ws-b',
      })
      const stream = h.remote.workspace.follow({}) as AsyncIterable<unknown>
      expect(typeof stream[Symbol.asyncIterator]).toBe('function')
      const refused = (await h.remote.workspace.rename({
        workspaceId: encodedWorkspace,
        title: 'x',
      })) as { ok: boolean; error?: { code: string } }
      expect(refused).toMatchObject({
        ok: false,
        error: { code: 'workspace/remote-workspace-readonly' },
      })
    } finally {
      h.bridge.dispose()
    }
    expect(Object.getOwnPropertyDescriptor(h.remote.session, 'create')?.get).toBeTypeOf('function')
  })

  it('routes native create, blank reuse, fork, model and preset calls to the owning Host only', async () => {
    const h = makeHarness()
    try {
      const created = (await h.remote.session.create({
        workspaceId: encodedWorkspace,
      })) as { ok: boolean; value: { sessionId: string } }
      expect(created).toEqual({
        ok: true,
        value: { sessionId: encode('ra-', 'pc-b', 'new-session-1') },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'create',
        workspaceId: 'ws-b',
        node: 'pc-b',
      })
      expect(h.calls.at(-1)?.sessionId).toBeUndefined()

      const reused = (await h.remote.session.create({
        workspaceId: encodedWorkspace,
        sessionId: encodedBlank,
        agentPreset: 'standard',
      })) as { ok: boolean; value: { sessionId: string } }
      expect(reused).toEqual({ ok: true, value: { sessionId: encodedBlank } })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'create',
        workspaceId: 'ws-b',
        sessionId: 's-blank',
        agentPreset: 'standard',
      })

      const forked = await h.remote.session.fork({ sessionId: encodedSession, atSeq: 3 })
      expect(forked).toEqual({
        ok: true,
        value: { sessionId: encode('ra-', 'pc-b', 'fork-1') },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'fork',
        node: 'pc-b',
        sessionId: 's-1',
        atSeq: 3,
      })

      const model = await h.remote.session.selectModel({
        sessionId: encodedSession,
        provider: 'deepseek',
        model: 'remote-chat',
        reasoningEffort: 'high',
      })
      expect(model).toMatchObject({
        ok: true,
        value: {
          selected: { provider: 'deepseek', model: 'remote-chat', reasoningEffort: 'high' },
        },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'selectModel',
        sessionId: 's-1',
        provider: 'deepseek',
        model: 'remote-chat',
      })

      const selected = await h.remote.agentPresets.select(encodedSession, 'standard')
      expect(selected).toEqual({ ok: true, value: 'standard' })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'selectPreset',
        sessionId: 's-1',
        agentPreset: 'standard',
      })
      const composed = await h.remote.agentPresets.composed(encodedSession)
      expect(composed).toEqual({ ok: true, value: 'standard' })
      const label = await h.remote.agentPresets.label(encodedSession)
      expect(label).toEqual({ ok: true, value: { id: 'standard', name: 'Standard' } })

      // Local ids still take the original transport.
      await h.remote.session.create({ workspaceId: 'local-ws', cwd: '/local/work' })
      expect(h.spies.sessionCreate).toHaveBeenCalledWith({
        workspaceId: 'local-ws',
        cwd: '/local/work',
      })
      await h.remote.session.rename({ sessionId: 'local-1', title: 'Local' })
      expect(h.spies.sessionRename).toHaveBeenCalledWith({ sessionId: 'local-1', title: 'Local' })
      expect(h.calls.some((call) => call.sessionId === 'local-1')).toBe(false)
      await h.remote.workspace.create({ path: '/local/new' })
      expect(h.spies.workspaceCreate).toHaveBeenCalledWith({ path: '/local/new' })

      const roster = await h.remote.agentPresets.list()
      expect(roster.value.presets.map((preset: { id: string }) => preset.id)).toEqual(['local'])
      const catalog = await h.remote.models.catalog()
      expect(catalog.value.groups.map((group: { id: string }) => group.id)).toEqual(['local'])
      expect(catalog.value?.groups[0]?.models).toHaveLength(1)
      h.native.retain(encodedSession, { source: 'mainView' })
      expect(h.bridge.active.getSnapshot()).toMatchObject({
        nodeId: 'pc-b',
        sessionId: 's-1',
      })
      const remoteRoster = await h.remote.agentPresets.list()
      expect(remoteRoster.value.presets.map((preset: { id: string }) => preset.id)).toEqual([
        'standard',
      ])
      const remoteCatalog = await h.remote.models.catalog()
      expect(remoteCatalog.value.groups.map((group: { id: string }) => group.id)).toEqual([
        'deepseek',
      ])
      expect(remoteCatalog.value.groups[0]?.models[0]).toMatchObject({
        id: 'remote-chat',
        name: 'Remote Chat',
      })
      h.native.retain('local-1', { source: 'mainView' })
      expect(h.bridge.active.getSnapshot()).toBeNull()
    } finally {
      h.bridge.dispose()
    }
  })

  it('routes archive, unarchive, pin, unpin, reorder and search while refusing manual remote workspace mutations', async () => {
    const h = makeHarness()
    try {
      const archived = (await h.remote.workspace.archiveSession({
        sessionId: encodedSession,
      })) as { ok: boolean; value: { archivedSessionIds: string[] } }
      expect(archived.ok).toBe(true)
      expect(archived.value.archivedSessionIds).toContain(encodedSession)
      expect(h.calls.at(-1)).toMatchObject({ action: 'archive', sessionId: 's-1' })
      expect(h.spies.workspaceArchive).not.toHaveBeenCalled()
      const merged = h.workspaces.list.getSnapshot() as { archivedSessionIds: string[] }
      expect(merged.archivedSessionIds).toContain(encodedSession)

      await h.remote.workspace.unarchiveSession({ sessionId: encodedSession })
      expect(h.calls.at(-1)).toMatchObject({ action: 'unarchive', sessionId: 's-1' })
      const unarchived = h.workspaces.list.getSnapshot() as { archivedSessionIds: string[] }
      expect(unarchived.archivedSessionIds).not.toContain(encodedSession)

      const pinned = (await h.remote.workspace.pinSession({
        sessionId: encodedSession,
      })) as { ok: boolean; value: { pinnedSessionIds: string[] } }
      expect(pinned.value.pinnedSessionIds).toContain(encodedSession)
      expect(h.calls.at(-1)).toMatchObject({ action: 'pin', sessionId: 's-1' })
      await h.remote.workspace.unpinSession({ sessionId: encodedSession })
      expect(h.calls.at(-1)).toMatchObject({ action: 'unpin', sessionId: 's-1' })

      const reordered = (await h.remote.workspace.insertSessionBefore({
        workspaceId: encodedWorkspace,
        sessionId: encodedSession,
        beforeSessionId: encodedBlank,
      })) as { ok: boolean; value: { workspace: { workspaceId: string } } }
      expect(reordered).toMatchObject({
        ok: true,
        value: { workspace: { workspaceId: encodedWorkspace } },
      })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'reorder',
        workspaceId: 'ws-b',
        sessionId: 's-1',
        beforeSessionId: 's-blank',
      })

      // Remote workspace mutations never reach the local workspace controller.
      const rename = (await h.remote.workspace.rename({
        workspaceId: encodedWorkspace,
        title: 'Hacked',
      })) as { ok: boolean; error?: { code: string } }
      expect(rename).toMatchObject({
        ok: false,
        error: { code: 'workspace/remote-workspace-readonly' },
      })
      const del = await h.remote.workspace.delete({ workspaceId: encodedWorkspace })
      expect(del).toMatchObject({ ok: false })
      const add = await h.remote.workspace.create({ path: '/remote/work' })
      expect(add).toMatchObject({
        ok: false,
        error: { code: 'workspace/remote-workspace-readonly' },
      })
      expect(h.spies.workspaceRename).not.toHaveBeenCalled()
      expect(h.spies.workspaceDelete).not.toHaveBeenCalled()
      expect(h.spies.workspaceCreate).not.toHaveBeenCalled()

      const checked = await h.remote.workspace.checkResources({
        resources: [{ kind: 'dir', path: '/remote/work' }],
      })
      expect(checked).toEqual({ ok: true, value: { unavailable: [] } })
      expect(h.spies.workspaceCheck).not.toHaveBeenCalled()

      const items: unknown[] = []
      let done: unknown
      for await (const frame of h.remote.session.searchStream(
        { query: 'remote' },
        new AbortController().signal,
      ) as AsyncIterable<Record<string, unknown>>) {
        if (frame.type === 'matches' && Array.isArray(frame.items)) items.push(...frame.items)
        else if (frame.type === 'done') done = frame
      }
      expect(items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sessionId: 'local-1' }),
          expect.objectContaining({ sessionId: encodedSession, nodeId: 'pc-b' }),
        ]),
      )
      expect(items).toHaveLength(2)
      expect(done).toMatchObject({ type: 'done', available: true, complete: true })
      expect(h.calls.at(-1)).toMatchObject({
        action: 'search',
        query: 'remote',
        node: 'pc-b',
      })
    } finally {
      h.bridge.dispose()
    }
  })

  it('falls back without claiming unsupported native services and keeps local calls during an offline peer', async () => {
    const h = makeHarness()
    try {
      h.setPeerReachable(false)
      const snapshot = h.workspaces.list.getSnapshot() as {
        items: { workspaceId: string }[]
      }
      // Cached catalog still gives a read-only view of the offline PC.
      expect(snapshot.items.map((item) => item.workspaceId)).toContain(encodedWorkspace)

      // A refused action maps to a RemoteResult failure without touching local transport.
      h.fetchMock.mockImplementationOnce(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          outcome: {
            requestId: 'x',
            sessionId: 's-1',
            outcome: 'refused',
            code: 'node-offline',
            message: 'node pc-b is offline',
          },
        }),
      }))
      const renamed = await h.remote.session.rename({
        sessionId: encodedSession,
        title: 'No',
      })
      expect(renamed).toMatchObject({
        ok: false,
        error: { code: 'node-offline', message: 'node pc-b is offline' },
      })
      expect(h.spies.sessionRename).not.toHaveBeenCalled()

      const native = await import('node:fs')
      expect(native.existsSync).toBeTypeOf('function')
      expect(
        installRemoteSessionBridge({ get: () => ({}), effect: () => () => undefined }, h.host),
      ).toBeNull()
    } finally {
      h.bridge.dispose()
    }
  })

  it('surfaces remote approval pending interactions through the native waterfall', async () => {
    const h = makeHarness()
    try {
      const seen: {
        readonly request: Record<string, unknown>
        readonly owner: unknown
        readonly finish: (value: unknown) => void
      }[] = []
      const listener = vi.fn(async function (
        this: unknown,
        request: Record<string, unknown>,
        _next: () => Promise<unknown>,
      ) {
        return await new Promise<unknown>((resolve) => {
          seen.push({ request, owner: this, finish: resolve })
          const signal = request.signal as AbortSignal | undefined
          signal?.addEventListener('abort', () => resolve('rejected'))
        })
      })
      const disposeListener = h.remote.$on('approval/request', listener)
      const decisions: Record<string, unknown>[] = []
      h.fetchMock.mockImplementation((async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.endsWith('/decision')) throw new Error(`unexpected fetch ${url}`)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        decisions.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            interaction: {
              id: 'approval-1',
              kind: 'approval',
              sessionId: 's-1',
              requestId: 'approval-1',
              createdAt: 1,
              status: 'answered',
            },
          }),
        }
      }) as never)
      const id = h.bridge.openTarget({ nodeId: 'pc-a', sessionId: 's-1', title: 'Remote task' })
      const target = { nodeId: 'pc-a', sessionId: 's-1' }
      h.bridge.capturePendingInteractions(target, [
        {
          id: 'approval-1',
          kind: 'approval',
          sessionId: 's-1',
          requestId: 'approval-1',
          toolName: 'shell',
          callId: 'call-1',
          reason: 'Run the command?',
          createdAt: 1,
          status: 'pending',
        },
      ])
      await vi.waitFor(() => expect(seen).toHaveLength(1))
      expect(seen[0]?.request).toMatchObject({
        toolName: 'shell',
        callId: 'call-1',
        reason: 'Run the command?',
      })
      expect(seen[0]?.request.signal).toBeInstanceOf(AbortSignal)
      expect((seen[0]?.owner as { retainedScope?: string })?.retainedScope).toBe(id)
      seen[0]?.finish('allowed-once')
      await vi.waitFor(() => expect(decisions).toHaveLength(1))
      expect(decisions[0]).toMatchObject({
        node: 'local',
        interactionId: 'approval-1',
        value: 'allowed-once',
      })
      const retained = h.retainReleases.filter((entry) => entry.ctx.retainedScope === id)
      expect(retained.length).toBeGreaterThan(0)
      await vi.waitFor(() => expect(retained.at(-1)?.release).toHaveBeenCalled())

      h.bridge.capturePendingInteractions(target, [
        {
          id: 'approval-2',
          kind: 'approval',
          sessionId: 's-1',
          requestId: 'approval-2',
          toolName: 'edit',
          createdAt: 2,
          status: 'pending',
        },
      ])
      await vi.waitFor(() => expect(seen).toHaveLength(2))
      const signal = seen[1]?.request.signal as AbortSignal
      h.bridge.capturePendingInteractions(target, [])
      await vi.waitFor(() => expect(signal.aborted).toBe(true))
      expect(decisions).toHaveLength(1)
      disposeListener()
    } finally {
      h.bridge.dispose()
    }
  })

  it('surfaces remote question pending interactions through the native waterfall', async () => {
    const h = makeHarness()
    try {
      const seen: {
        readonly request: Record<string, unknown>
        readonly owner: unknown
        readonly finish: (value: unknown) => void
      }[] = []
      const listener = vi.fn(async function (
        this: unknown,
        request: Record<string, unknown>,
        _next: () => Promise<unknown>,
      ) {
        return await new Promise<unknown>((resolve) => {
          seen.push({ request, owner: this, finish: resolve })
        })
      })
      h.remote.$on('user-questions/request', listener)
      const decisions: Record<string, unknown>[] = []
      h.fetchMock.mockImplementation((async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.endsWith('/decision')) throw new Error(`unexpected fetch ${url}`)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        decisions.push(body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            interaction: {
              id: 'question-1',
              kind: 'question',
              sessionId: 's-1',
              requestId: 'question-1',
              createdAt: 1,
              status: 'answered',
            },
          }),
        }
      }) as never)
      const id = h.bridge.openTarget({ nodeId: 'pc-a', sessionId: 's-1', title: 'Remote task' })
      const questions = [
        {
          id: 'q1',
          question: 'Continue?',
          options: [{ label: 'Yes' }, { label: 'No' }],
        },
      ]
      h.bridge.capturePendingInteractions({ nodeId: 'pc-a', sessionId: 's-1' }, [
        {
          id: 'question-1',
          kind: 'question',
          sessionId: 's-1',
          requestId: 'question-1',
          questions,
          callId: 'call-q',
          wait: { callId: 'call-q', timed: true },
          timeout: { id: 'timeout-1' },
          createdAt: 1,
          status: 'pending',
        },
      ])
      await vi.waitFor(() => expect(seen).toHaveLength(1))
      expect(seen[0]?.request).toMatchObject({
        questions,
        wait: { callId: 'call-q' },
        timeout: { id: 'timeout-1' },
      })
      expect(seen[0]?.request.wait).not.toHaveProperty('timed')
      expect((seen[0]?.owner as { retainedScope?: string })?.retainedScope).toBe(id)
      const answer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
      seen[0]?.finish(answer)
      await vi.waitFor(() => expect(decisions).toHaveLength(1))
      expect(decisions[0]).toMatchObject({
        node: 'local',
        interactionId: 'question-1',
        value: answer,
      })
    } finally {
      h.bridge.dispose()
    }
  })

  it('refuses actions the owning PC does not advertise before sending them', async () => {
    const h = makeHarness()
    try {
      const snapshot = h.host.catalog.getSnapshot() as unknown as {
        peers: {
          nodeId: string
          catalog: { capabilities: Record<string, boolean> } & Record<string, unknown>
        }[] &
          Record<string, unknown>[]
      }
      const peer = snapshot.peers[0]
      if (peer === undefined) throw new Error('missing peer fixture')
      const next = {
        ...snapshot,
        peers: [
          {
            ...peer,
            catalog: {
              ...peer.catalog,
              capabilities: {
                ...peer.catalog.capabilities,
                fork: false,
                prompt: false,
                upload: false,
              },
            },
          },
        ],
      }
      h.host.catalog.set(next as never)
      await expect(
        h.remote.session.fork({ sessionId: encodedSession, atSeq: 2 }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'capability-unavailable', message: expect.stringContaining('fork') },
      })
      const uploaded = (await h.fileUpload.upload(
        encodedSession,
        new Uint8Array([1]),
        'note.txt',
      )) as { ok: boolean; error?: { code: string; message: string } }
      expect(uploaded).toMatchObject({
        ok: false,
        error: { code: 'capability-unavailable' },
      })
      const id = h.bridge.openTarget({ nodeId: 'pc-b', sessionId: 's-1', title: 'Remote task' })
      const session = h.manager.get(id) as unknown as {
        prompt(
          content: unknown[],
          mode: string,
        ): Promise<{
          ok: boolean
          error?: { code: string; message: string }
        }>
      }
      await expect(
        session.prompt([{ type: 'text', text: 'hello' }], 'queue'),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'capability-unavailable' },
      })
      expect(h.calls).toHaveLength(0)
      await expect(
        h.remote.session.rename({ sessionId: encodedSession, title: 'Still supported' }),
      ).resolves.toMatchObject({ ok: true })
      expect(h.calls).toHaveLength(1)
      expect(h.calls[0]).toMatchObject({ action: 'rename', sessionId: 's-1' })
    } finally {
      h.bridge.dispose()
    }
  })

  it('answers remote workspace access from the owning PC catalog and keeps local answers', () => {
    const h = makeHarness()
    try {
      const remoteCreate = h.remoteAccess.source(
        'workspace',
        encodedWorkspace,
        'session/create',
      ) as {
        getSnapshot(): boolean
      }
      expect(remoteCreate.getSnapshot()).toBe(true)
      h.setPeerReachable(false)
      expect(remoteCreate.getSnapshot()).toBe(false)
      const local = h.remoteAccess.source('workspace', 'local-ws', 'session/create') as {
        getSnapshot(): boolean
      }
      expect(local.getSnapshot()).toBe(true)
      expect(
        (
          h.remoteAccess.source('workspace', encodedWorkspace, 'workspace/delete') as {
            getSnapshot(): boolean
          }
        ).getSnapshot(),
      ).toBe(false)
    } finally {
      h.bridge.dispose()
    }
  })
})
