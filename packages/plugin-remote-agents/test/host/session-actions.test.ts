import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ReadModelError,
  type RemoteReadModelOptions,
  RemoteSessionReadModel,
} from '../../src/host/read-model.js'

interface Harness {
  readonly model: RemoteSessionReadModel
  readonly controller: Record<string, ReturnType<typeof vi.fn>>
  readonly registry: Record<string, unknown>
  readonly workspaces: {
    id: string
    title: string
    sessionIds: string[]
    defaultEnvironmentId?: string
  }[]
  readonly items: { sessionId: string; blank?: boolean; running?: boolean; origin?: 'subagent' }[]
  readonly sessions: Map<string, { id: string; header: Record<string, unknown>; events: unknown[] }>
  readonly createOptions: () => RemoteReadModelOptions
}

function makeHarness(overrides: Partial<RemoteReadModelOptions> = {}): Harness {
  const workspaces = [
    {
      id: 'ws-1',
      title: 'Work',
      defaultEnvironmentId: 'env-1',
      sessionIds: ['s-1', 's-blank'],
    },
  ]
  const items: Harness['items'] = [
    { sessionId: 's-1', running: false },
    { sessionId: 's-blank', blank: true },
    { sessionId: 'sub-1', origin: 'subagent' },
  ]
  const sessions = new Map<
    string,
    { id: string; header: Record<string, unknown>; events: unknown[] }
  >()
  const live = (id: string, events: unknown[] = []) => {
    const session = { id, header: {}, events, snapshotEvents: () => session.events }
    sessions.set(id, session)
    return session
  }
  live('s-1')
  live('s-blank')
  let createCount = 0
  const controller = {
    list: vi.fn(async () => ({ items })),
    prompt: vi.fn(async () => ({ accepted: true as const })),
    cancel: vi.fn(() => ({ accepted: true as const })),
    create: vi.fn(async (request: { sessionId?: string; workspaceId?: string }) => {
      createCount += 1
      const sessionId = request.sessionId ?? `created-${String(createCount)}`
      if (!items.some((item) => item.sessionId === sessionId)) {
        items.push({ sessionId, blank: true })
        workspaces[0]?.sessionIds.push(sessionId)
      }
      return { sessionId }
    }),
    rename: vi.fn(async ({ title }: { title: string }) => ({ title: title.trim(), seq: 7 })),
    fork: vi.fn(async () => ({ sessionId: 'fork-1' })),
    selectModel: vi.fn(async (request: unknown) => ({ selected: request })),
    updateQueue: vi.fn(async () => ({ accepted: true as const })),
    resumeQueue: vi.fn(async () => ({ accepted: true as const })),
    attachment: vi.fn(async ({ attachment }: { attachment: unknown }) => ({
      attachment,
      data: Buffer.from('image-bytes').toString('base64'),
    })),
    searchStream: vi.fn(async function* () {
      yield {
        type: 'matches',
        items: [
          { sessionId: 's-1', title: 'Work', field: 'title', snippet: 'Work', highlights: [] },
          { sessionId: 'sub-1', title: 'Sub', field: 'title', snippet: 'Sub', highlights: [] },
        ],
      }
      yield { type: 'done', hasMore: false, available: true, complete: true }
    }),
    resolveAgent: vi.fn(async (sessionId: string) => ({ agent: { id: sessionId } })),
  }
  const registry: Record<string, unknown> = {
    list: () => workspaces,
    archivedSessionIds: [],
    pinnedSessionIds: [],
    resolveBySession: (sessionId: string) =>
      workspaces.find((workspace) => workspace.sessionIds.includes(sessionId)),
    environments: {
      mainDirectory: (id: string) => (id === 'env-1' ? '/remote/work' : '/other'),
      get: (id: string) =>
        id === 'env-1' ? { id, resources: [{ kind: 'dir', path: '/remote/work' }] } : undefined,
    },
    archiveSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    pinSession: vi.fn(async () => undefined),
    unpinSession: vi.fn(async () => undefined),
    insertSessionBefore: vi.fn(async () => ({ id: 'ws-1' })),
  }
  const base: RemoteReadModelOptions = {
    nodeId: 'pc-a',
    controller: controller as never,
    sessions: { get: (id) => sessions.get(id) as never, flush: async () => true },
    workspaceRegistry: registry as never,
    agentPresets: {
      list: vi.fn(async () => [
        { id: 'standard', name: 'Standard', description: 'Default preset', isDefault: true },
        { id: 'broken', broken: 'invalid definition' },
      ]),
      select: vi.fn(async (_agent: unknown, id: string) => id),
      composed: vi.fn(async () => 'standard'),
      label: vi.fn(async () => ({ id: 'standard', name: 'Standard' })),
    } as never,
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [
        { provider: 'deepseek', id: 'chat', name: 'Chat', inputModalities: ['text', 'image'] },
      ],
    },
    sessionCommands: { execute: vi.fn(async () => ({ matched: true })) },
    ...overrides,
  }
  const model = new RemoteSessionReadModel(base)
  return { model, controller, registry, workspaces, items, sessions, createOptions: () => base }
}

function mockOf(h: Harness, name: string): ReturnType<typeof vi.fn> {
  const mock = h.controller[name]
  if (mock === undefined) throw new Error(`missing controller mock ${name}`)
  return mock
}

const tempDirs: string[] = []

function tempStatePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ra-session-actions-'))
  tempDirs.push(dir)
  return join(dir, 'state.json')
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('general remote session Host API', () => {
  it('advertises environments, presets, safe model descriptors, blank sessions and capabilities', async () => {
    const h = makeHarness()
    const catalog = await h.model.catalog()
    expect(catalog.workspaces[0]).toMatchObject({
      id: 'ws-1',
      defaultEnvironmentId: 'env-1',
      environment: { id: 'env-1', resources: [{ kind: 'dir', path: '/remote/work' }] },
    })
    expect(catalog.environments).toEqual([
      { id: 'env-1', resources: [{ kind: 'dir', path: '/remote/work' }] },
    ])
    expect(catalog.presets).toEqual([
      { id: 'standard', name: 'Standard', description: 'Default preset', isDefault: true },
      { id: 'broken', broken: 'invalid definition' },
    ])
    expect(catalog.models).toEqual([
      {
        provider: 'deepseek',
        id: 'chat',
        name: 'Chat',
        inputModalities: ['text', 'image'],
      },
    ])
    expect(catalog.sessions.find((row) => row.sessionId === 's-blank')?.blank).toBe(true)
    expect(catalog.sessions.find((row) => row.sessionId === 's-blank')?.running).toBe(false)
    expect(catalog.capabilities).toMatchObject({
      create: true,
      prompt: true,
      steer: true,
      rename: true,
      fork: true,
      archive: true,
      pin: true,
      reorder: true,
      search: true,
      queue: true,
      selectModel: true,
      command: true,
      attachment: true,
      workspaceMutation: false,
    })
  })

  it('creates ordinary sessions by workspace id only, reuses candidates and refuses manual cwd or workspace mutation', async () => {
    const h = makeHarness()
    await expect(
      h.model.action({
        action: 'create',
        requestId: 'create-cwd',
        workspaceId: 'ws-1',
        cwd: '/etc',
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(
      h.model.action({ action: 'create', requestId: 'create-missing', workspaceId: 'ws-x' }),
    ).resolves.toMatchObject({ outcome: 'refused', code: 'workspace-not-found' })

    const created = await h.model.action({
      action: 'create',
      requestId: 'create-1',
      workspaceId: 'ws-1',
      agentPreset: 'standard',
    })
    expect(created).toMatchObject({
      outcome: 'accepted',
      result: { sessionId: expect.any(String) },
    })
    const createdId = (created.result as { sessionId: string }).sessionId
    expect(createdId).toMatch(/^ra-/u)
    expect(h.controller.create).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      sessionId: createdId,
      agentPreset: 'standard',
    })

    await expect(
      h.model.action({
        action: 'create',
        requestId: 'create-1',
        workspaceId: 'ws-1',
        agentPreset: 'standard',
      }),
    ).resolves.toEqual(created)
    expect(h.controller.create).toHaveBeenCalledTimes(1)
    await expect(
      h.model.action({ action: 'create', requestId: 'create-1', workspaceId: 'ws-1' }),
    ).rejects.toMatchObject({ code: 'request-id-conflict' })

    const reused = await h.model.action({
      action: 'create',
      requestId: 'create-blank',
      workspaceId: 'ws-1',
      sessionId: 's-blank',
    })
    expect(reused).toMatchObject({ outcome: 'accepted', result: { sessionId: 's-blank' } })

    const restricted = makeHarness({
      allowedWorkspaceRoots: ['/remote/work'],
      allowedWorkspaceIds: [],
    })
    restricted.workspaces.push({
      id: 'ws-2',
      title: 'Other',
      sessionIds: [],
      defaultEnvironmentId: 'env-x',
    })
    await expect(
      restricted.model.action({
        action: 'create',
        requestId: 'create-forbidden',
        workspaceId: 'ws-2',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('persists attempts and done records, returns done across restart and reconciles an unknown create', async () => {
    const statePath = tempStatePath()
    const first = makeHarness({ statePath })
    const candidate = `ra-${(await import('node:crypto'))
      .createHash('sha256')
      .update('remote-agents:session:create-unknown')
      .digest('hex')
      .slice(0, 24)}`
    mockOf(first, 'create').mockImplementationOnce(async () => {
      first.items.push({ sessionId: candidate, blank: true })
      first.workspaces[0]?.sessionIds.push(candidate)
      throw Object.assign(new Error('create timed out'), { name: 'TimeoutError' })
    })
    await expect(
      first.model.action({ action: 'create', requestId: 'create-unknown', workspaceId: 'ws-1' }),
    ).resolves.toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    expect(first.controller.create).toHaveBeenCalledTimes(1)

    // A restarted Host reconciles by finding the candidate that the uncertain call created.
    const second = makeHarness({ statePath })
    second.items.push({ sessionId: candidate, blank: true })
    second.workspaces[0]?.sessionIds.push(candidate)
    await expect(
      second.model.action({ action: 'create', requestId: 'create-unknown', workspaceId: 'ws-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { sessionId: candidate } })
    expect(second.controller.create).not.toHaveBeenCalled()

    const third = makeHarness({ statePath })
    third.items.push({ sessionId: candidate, blank: true })
    third.workspaces[0]?.sessionIds.push(candidate)
    await expect(
      third.model.action({ action: 'create', requestId: 'create-unknown', workspaceId: 'ws-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { sessionId: candidate } })
  })

  it('executes rename, fork, model, queue, attachment, command, archive/pin/reorder and search actions idempotently', async () => {
    const h = makeHarness()
    await expect(
      h.model.action({
        action: 'rename',
        requestId: 'r-rename',
        sessionId: 's-1',
        title: '  New  ',
      }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { title: 'New', seq: 7 } })
    await expect(
      h.model.action({ action: 'fork', requestId: 'r-fork', sessionId: 's-1', atSeq: 4 }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { sessionId: 'fork-1' } })
    expect(h.controller.fork).toHaveBeenCalledWith({ sessionId: 's-1', atSeq: 4 })
    await expect(
      h.model.action({
        action: 'selectModel',
        requestId: 'r-model',
        sessionId: 's-1',
        provider: 'deepseek',
        model: 'chat',
        reasoningEffort: 'high',
      }),
    ).resolves.toMatchObject({
      outcome: 'accepted',
      result: {
        selected: {
          sessionId: 's-1',
          provider: 'deepseek',
          model: 'chat',
          reasoningEffort: 'high',
        },
      },
    })
    await expect(
      h.model.action({
        action: 'updateQueue',
        requestId: 'r-q1',
        sessionId: 's-1',
        itemId: 'm-1',
        queueAction: { kind: 'steer' },
      }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.controller.updateQueue).toHaveBeenCalledWith({
      sessionId: 's-1',
      itemId: 'm-1',
      action: { kind: 'steer' },
    })
    await expect(
      h.model.action({ action: 'resumeQueue', requestId: 'r-q2', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(
      h.model.action({
        action: 'attachment',
        requestId: 'r-att',
        sessionId: 's-1',
        attachment: { id: 'img-1' },
      }),
    ).resolves.toMatchObject({
      outcome: 'accepted',
      result: { attachment: { id: 'img-1' }, data: expect.any(String) },
    })
    await expect(
      h.model.action({
        action: 'command',
        requestId: 'r-cmd',
        sessionId: 's-1',
        line: '/compact',
      }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { matched: true } })
    await expect(
      h.model.action({ action: 'archive', requestId: 'r-arch', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.registry.archiveSession).toHaveBeenCalledWith('s-1', {})
    await expect(
      h.model.action({ action: 'unarchive', requestId: 'r-unarch', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(
      h.model.action({ action: 'pin', requestId: 'r-pin', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(
      h.model.action({ action: 'unpin', requestId: 'r-unpin', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(
      h.model.action({
        action: 'reorder',
        requestId: 'r-order',
        sessionId: 's-1',
        workspaceId: 'ws-1',
        beforeSessionId: 's-blank',
      }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.registry.insertSessionBefore).toHaveBeenCalledWith('ws-1', 's-1', 's-blank')
    await expect(
      h.model.action({
        action: 'search',
        requestId: 'r-search',
        query: 'work',
      }),
    ).resolves.toMatchObject({
      outcome: 'accepted',
      result: {
        items: [{ sessionId: 's-1' }, { sessionId: 'sub-1' }],
        done: { type: 'done', available: true },
      },
    })
    await expect(
      h.model.action({
        action: 'selectPreset',
        requestId: 'r-preset',
        sessionId: 's-1',
        agentPreset: 'standard',
      }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: 'standard' })
    await expect(
      h.model.action({ action: 'presetComposed', requestId: 'r-preset-c', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: 'standard' })
    await expect(
      h.model.action({ action: 'presetLabel', requestId: 'r-preset-l', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted', result: { id: 'standard' } })
  })

  it('refuses disallowed sessions, maps controller refusals and preserves unknown outcomes after restart', async () => {
    const restricted = makeHarness({
      allowedWorkspaceRoots: ['/elsewhere'],
      allowedWorkspaceIds: [],
    })
    await expect(
      restricted.model.action({ action: 'rename', requestId: 'x', sessionId: 's-1', title: 't' }),
    ).rejects.toBeInstanceOf(ReadModelError)
    const filtered = makeHarness({ allowedWorkspaceIds: ['ws-1'], allowedWorkspaceRoots: [] })
    await expect(
      filtered.model.action({ action: 'search', requestId: 'filtered-search', query: 'work' }),
    ).resolves.toMatchObject({
      outcome: 'accepted',
      result: { items: [{ sessionId: 's-1' }] },
    })

    const statePath = tempStatePath()
    const first = makeHarness({ statePath })
    mockOf(first, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('rename timed out'), { name: 'TimeoutError' }),
    )
    await expect(
      first.model.action({
        action: 'rename',
        requestId: 'r-unknown',
        sessionId: 's-1',
        title: 'X',
      }),
    ).resolves.toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    expect(first.controller.rename).toHaveBeenCalledTimes(1)

    const second = makeHarness({ statePath })
    await expect(
      second.model.action({
        action: 'rename',
        requestId: 'r-unknown',
        sessionId: 's-1',
        title: 'X',
      }),
    ).resolves.toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    expect(second.controller.rename).not.toHaveBeenCalled()

    mockOf(second, 'fork').mockRejectedValueOnce(new Error('fork refused'))
    await expect(
      second.model.action({ action: 'fork', requestId: 'r-refused', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'refused', code: 'fork-refused' })
  })

  it('routes prompt and stop through the persistent action record', async () => {
    const statePath = tempStatePath()
    const h = makeHarness({ statePath })
    await expect(h.model.prompt('s-1', 'hello', 'req-p')).resolves.toMatchObject({
      outcome: 'accepted',
    })
    await expect(
      h.model.action({
        action: 'prompt',
        requestId: 'req-steer',
        sessionId: 's-1',
        mode: 'steer',
        content: [{ type: 'text', text: 'redirect' }],
      }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.controller.prompt).toHaveBeenLastCalledWith(
      {
        requestId: 'req-steer',
        sessionId: 's-1',
        mode: 'steer',
        content: [{ type: 'text', text: 'redirect' }],
      },
      expect.any(AbortSignal),
    )
    await expect(h.model.stop('s-1', 'req-stop')).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.controller.cancel).toHaveBeenCalledWith({ sessionId: 's-1' })
  })

  it('coalesces concurrent identical creates and creates distinct candidates for distinct requests', async () => {
    const h = makeHarness()
    let release: ((value: { sessionId: string }) => void) | undefined
    mockOf(h, 'create').mockImplementationOnce(
      (request: { sessionId?: string }) =>
        new Promise<{ sessionId: string }>((resolve) => {
          release = resolve
          h.items.push({ sessionId: request.sessionId ?? 'x', blank: true })
        }),
    )
    const first = h.model.action({ action: 'create', requestId: 'same', workspaceId: 'ws-1' })
    const second = h.model.action({ action: 'create', requestId: 'same', workspaceId: 'ws-1' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release?.({ sessionId: 'same-result' })
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { outcome: 'accepted', result: { sessionId: 'same-result' } },
      { outcome: 'accepted', result: { sessionId: 'same-result' } },
    ])
    expect(mockOf(h, 'create')).toHaveBeenCalledTimes(1)
    await expect(
      h.model.action({ action: 'create', requestId: 'other', workspaceId: 'ws-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(mockOf(h, 'create')).toHaveBeenCalledTimes(2)
  })

  it('opens session history without model discovery and caches descriptors for the catalog', async () => {
    let modelCalls = 0
    const h = makeHarness({
      llm: {
        listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
        listModels: async () => {
          modelCalls += 1
          return [{ provider: 'deepseek', id: 'chat', name: 'Chat' }]
        },
      },
    })
    await expect(h.model.openSession('s-1')).resolves.toMatchObject({
      sessionId: 's-1',
      session: { sessionId: 's-1' },
    })
    expect(modelCalls).toBe(0)
    await expect(h.model.catalog()).resolves.toMatchObject({
      models: [{ provider: 'deepseek', id: 'chat', name: 'Chat' }],
    })
    expect(modelCalls).toBe(1)
    await h.model.catalog()
    await h.model.openSession('s-1')
    expect(modelCalls).toBe(1)
  })

  it('stages file and image uploads on the owning Host with request-id idempotence', async () => {
    const uploads: { sessionId: string; name?: string; bytes: number }[] = []
    const images: { sessionId: string; name?: string; mediaType: string; bytes: number }[] = []
    const h = makeHarness({
      fileUploads: {
        uploadStream: async (request) => {
          let bytes = 0
          for await (const chunk of request.data) bytes += chunk.byteLength
          uploads.push({
            sessionId: request.sessionId,
            ...(request.name === undefined ? {} : { name: request.name }),
            bytes,
          })
          return { receiptId: 'file-receipt-1', file: { name: request.name ?? 'file', bytes } }
        },
        uploadImageStream: async (request) => {
          let bytes = 0
          for await (const chunk of request.data) bytes += chunk.byteLength
          images.push({
            sessionId: request.sessionId,
            ...(request.name === undefined ? {} : { name: request.name }),
            mediaType: request.mediaType,
            bytes,
          })
          return {
            receiptId: 'image-receipt-1',
            image: { mediaType: request.mediaType, bytes },
          }
        },
      },
    })
    const data = Buffer.from('hello').toString('base64')
    const uploaded = await h.model.action({
      action: 'upload',
      requestId: 'up-1',
      sessionId: 's-1',
      data,
      name: 'notes.txt',
    })
    expect(uploaded).toMatchObject({
      outcome: 'accepted',
      result: { receiptId: 'file-receipt-1', file: { name: 'notes.txt', bytes: 5 } },
    })
    expect(uploads).toEqual([{ sessionId: 's-1', name: 'notes.txt', bytes: 5 }])
    await expect(
      h.model.action({
        action: 'upload',
        requestId: 'up-1',
        sessionId: 's-1',
        data,
        name: 'notes.txt',
      }),
    ).resolves.toEqual(uploaded)
    expect(uploads).toHaveLength(1)
    const image = await h.model.action({
      action: 'uploadImage',
      requestId: 'up-2',
      sessionId: 's-1',
      data: Buffer.from([1, 2, 3]).toString('base64'),
      mediaType: 'image/png',
      name: 'shot.png',
    })
    expect(image).toMatchObject({
      outcome: 'accepted',
      result: { receiptId: 'image-receipt-1', image: { mediaType: 'image/png', bytes: 3 } },
    })
    expect(images).toEqual([
      { sessionId: 's-1', name: 'shot.png', mediaType: 'image/png', bytes: 3 },
    ])
    const unavailable = makeHarness()
    await expect(
      unavailable.model.action({ action: 'upload', requestId: 'up-3', sessionId: 's-1', data }),
    ).resolves.toMatchObject({ outcome: 'refused', code: 'session-service-unavailable' })
  })

  it('does not repeat unknown non-idempotent actions in the same process', async () => {
    const h = makeHarness()
    mockOf(h, 'fork').mockRejectedValueOnce(
      Object.assign(new Error('fork timed out'), { name: 'TimeoutError' }),
    )
    const first = await h.model.action({
      action: 'fork',
      requestId: 'fork-unknown',
      sessionId: 's-1',
    })
    expect(first).toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    await expect(
      h.model.action({ action: 'fork', requestId: 'fork-unknown', sessionId: 's-1' }),
    ).resolves.toEqual(first)
    expect(h.controller.fork).toHaveBeenCalledTimes(1)
  })

  it('persists the original stop turn and refuses to cancel a later run after restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-stop-turn-'))
    tempDirs.push(dir)
    const statePath = join(dir, 'state.json')
    let liveEvents = [{ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } }]
    const cancel = vi.fn(() => {
      throw Object.assign(new Error('stop timed out'), { name: 'TimeoutError' })
    })
    const controller = {
      list: vi.fn(async () => ({ items: [] })),
      prompt: vi.fn(async () => ({ accepted: true as const })),
      cancel,
    }
    const sessions = {
      get: (id: string) =>
        id === 's-1' ? { id, header: {}, snapshotEvents: () => liveEvents } : undefined,
      flush: async () => true,
    }
    const first = new RemoteSessionReadModel({
      nodeId: 'pc-a',
      controller: controller as never,
      sessions: sessions as never,
      statePath,
    })
    await expect(first.stop('s-1', 'stop-persisted')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
    liveEvents = [{ type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } }]
    const second = new RemoteSessionReadModel({
      nodeId: 'pc-a',
      controller: controller as never,
      sessions: sessions as never,
      statePath,
    })
    await expect(second.stop('s-1', 'stop-persisted')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'stop-reconciled-unknown',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('refuses to execute when command state cannot be persisted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-persist-fail-'))
    tempDirs.push(dir)
    const blocker = join(dir, 'not-a-directory')
    writeFileSync(blocker, 'x', 'utf8')
    const h = makeHarness({ statePath: join(blocker, 'state.json') })
    await expect(
      h.model.action({ action: 'rename', requestId: 'persist-fail', sessionId: 's-1', title: 'X' }),
    ).rejects.toMatchObject({ code: 'state-persist-failed' })
    expect(h.controller.rename).not.toHaveBeenCalled()
  })

  it('reports an interrupted attempt as unknown without repeating the side effect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-attempted-'))
    tempDirs.push(dir)
    const statePath = join(dir, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        records: {
          'fork-attempted': {
            fingerprint: 'fork\u0000{"sessionId":"s-1"}',
            status: 'attempted',
            sessionId: 's-1',
          },
        },
      }),
      'utf8',
    )
    const h = makeHarness({ statePath })
    const first = await h.model.action({
      action: 'fork',
      requestId: 'fork-attempted',
      sessionId: 's-1',
    })
    expect(first).toMatchObject({
      requestId: 'fork-attempted',
      sessionId: 's-1',
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    expect(h.controller.fork).not.toHaveBeenCalled()
    await expect(
      h.model.action({ action: 'fork', requestId: 'fork-attempted', sessionId: 's-1' }),
    ).resolves.toEqual(first)
    expect(h.controller.fork).not.toHaveBeenCalled()
  })

  it('reconciles an interrupted stop attempt against its persisted turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-stop-attempted-'))
    tempDirs.push(dir)
    const statePath = join(dir, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        records: {
          'stop-attempted': {
            fingerprint: 'stop\u0000s-1\u0000stop-attempted',
            status: 'attempted',
            stopTurn: 1,
            sessionId: 's-1',
          },
        },
      }),
      'utf8',
    )
    const h = makeHarness({ statePath })
    const live = h.sessions.get('s-1')
    if (live === undefined) throw new Error('missing live session')
    live.events = [{ type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } }]
    await expect(
      h.model.action({ action: 'stop', requestId: 'stop-attempted', sessionId: 's-1' }),
    ).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'stop-reconciled-unknown',
    })
    expect(h.controller.cancel).not.toHaveBeenCalled()
    live.events = [{ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } }]
    await expect(
      h.model.action({ action: 'stop', requestId: 'stop-attempted', sessionId: 's-1' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.controller.cancel).toHaveBeenCalledTimes(1)
  })

  it('keeps a persisted null stop turn when reconciling a later run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-stop-null-'))
    tempDirs.push(dir)
    const statePath = join(dir, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        records: {
          'stop-null': {
            fingerprint: 'stop\u0000s-1\u0000stop-null',
            status: 'unknown',
            result: {
              requestId: 'stop-null',
              sessionId: 's-1',
              outcome: 'unknown',
              code: 'delivery-unknown',
              message: 'stop timed out',
            },
            stopTurn: null,
            sessionId: 's-1',
          },
        },
      }),
      'utf8',
    )
    const h = makeHarness({ statePath })
    const live = h.sessions.get('s-1')
    if (live === undefined) throw new Error('missing live session')
    live.events = [{ type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } }]
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        h.model.action({ action: 'stop', requestId: 'stop-null', sessionId: 's-1' }),
      ).resolves.toMatchObject({ outcome: 'unknown', code: 'stop-reconciled-unknown' })
    }
    expect(h.controller.cancel).not.toHaveBeenCalled()
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
      records: Record<string, { stopTurn?: unknown }>
    }
    expect(persisted.records['stop-null']?.stopTurn).toBeNull()
  })

  it('keeps restricted catalogs and create ownership scoped to the requested workspace', async () => {
    const workspaces = [
      {
        id: 'public',
        title: 'Public',
        defaultEnvironmentId: 'env-public',
        sessionIds: ['pub-1'],
      },
      {
        id: 'private',
        title: 'Private',
        defaultEnvironmentId: 'env-private',
        sessionIds: ['priv-1'],
      },
    ]
    const environments = new Map([
      ['env-public', { id: 'env-public', resources: [{ kind: 'dir' as const, path: '/public' }] }],
      [
        'env-private',
        { id: 'env-private', resources: [{ kind: 'dir' as const, path: '/private' }] },
      ],
    ])
    const items = [{ sessionId: 'pub-1' }, { sessionId: 'priv-1' }]
    const create = vi.fn(async (request: { sessionId?: string }) => ({
      sessionId: request.sessionId ?? 'created',
    }))
    const model = new RemoteSessionReadModel({
      nodeId: 'pc-a',
      allowedWorkspaceIds: ['public'],
      allowedWorkspaceRoots: [],
      controller: {
        list: vi.fn(async () => ({ items })),
        create,
      } as never,
      workspaceRegistry: {
        list: () => workspaces,
        archivedSessionIds: [],
        pinnedSessionIds: [],
        resolveBySession: (id: string) =>
          workspaces.find((workspace) => workspace.sessionIds.includes(id)),
        environments: {
          mainDirectory: (id: string) => (id === 'env-public' ? '/public' : '/private'),
          get: (id: string) => environments.get(id),
        },
        archiveSession: vi.fn(async () => undefined),
        unarchiveSession: vi.fn(async () => undefined),
        pinSession: vi.fn(async () => undefined),
        unpinSession: vi.fn(async () => undefined),
        insertSessionBefore: vi.fn(async () => ({ id: 'public' })),
      } as never,
    })
    const catalog = await model.catalog()
    expect(catalog.workspaces.map((workspace) => workspace.id)).toEqual(['public'])
    expect(catalog.environments).toEqual([
      { id: 'env-public', resources: [{ kind: 'dir', path: '/public' }] },
    ])
    await expect(
      model.action({
        action: 'create',
        requestId: 'create-conflict',
        workspaceId: 'public',
        sessionId: 'priv-1',
      }),
    ).resolves.toMatchObject({
      outcome: 'refused',
      code: 'session-id-conflict',
      sessionId: 'priv-1',
    })
    expect(create).not.toHaveBeenCalled()
    await expect(
      model.action({
        action: 'create',
        requestId: 'create-ok',
        workspaceId: 'public',
        sessionId: 'ra-new',
      }),
    ).resolves.toMatchObject({
      outcome: 'accepted',
      result: { sessionId: 'ra-new' },
    })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('fails closed when persisted command state is unreadable or malformed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ra-state-corrupt-'))
    tempDirs.push(dir)
    const cases = [
      '{not json',
      JSON.stringify({ schema: 2, records: {} }),
      JSON.stringify({ schema: 1, records: { x: { status: 'attempted' } } }),
      JSON.stringify({
        schema: 1,
        records: { x: { status: 'done', fingerprint: 'fork\u0000{"sessionId":"s-1"}' } },
      }),
      JSON.stringify({
        schema: 1,
        records: { x: { status: 'unknown', fingerprint: 'fork\u0000{"sessionId":"s-1"}' } },
      }),
      JSON.stringify({
        schema: 1,
        records: {
          x: {
            status: 'done',
            fingerprint: 'fork\u0000{"sessionId":"s-1"}',
            result: {},
          },
        },
      }),
      JSON.stringify({
        schema: 1,
        records: {
          x: {
            status: 'unknown',
            fingerprint: 'fork\u0000{"sessionId":"s-1"}',
            result: {},
          },
        },
      }),
    ]
    for (const [index, content] of cases.entries()) {
      const statePath = join(dir, `state-${String(index)}.json`)
      writeFileSync(statePath, content, 'utf8')
      expect(() => makeHarness({ statePath })).toThrowError(/command state could not be loaded/)
    }
  })
})
