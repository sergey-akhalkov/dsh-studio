import type {
  AdapterSession,
  AdapterSessionEvent,
  AdapterSessionSummary,
} from '@dsh-studio/mesh-core'
import { describe, expect, it, vi } from 'vitest'
import { PendingInteractionBridge } from '../../src/host/interaction-bridge.js'
import { RemoteSessionReadModel } from '../../src/host/read-model.js'

function events(count: number): AdapterSessionEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    type: index % 2 === 0 ? 'user/message' : 'assistant/message',
    seq: index + 1,
    time: 1_000 + index,
    surfaceOp: 'append' as const,
    data: { text: `message ${index + 1}` },
  }))
}

function makeLive(sessionEvents: AdapterSessionEvent[], cwd = '/work/project'): AdapterSession {
  return {
    id: 'session-1',
    header: { cwd },
    snapshotEvents: () => sessionEvents,
  }
}

function harness() {
  const sessionEvents = events(10)
  const live = makeLive(sessionEvents)
  const flush = vi.fn(async () => true)
  const prompt = vi.fn(async () => ({ accepted: true as const }))
  const cancel = vi.fn(() => ({ accepted: true as const }))
  const list = vi.fn(
    async (): Promise<{ items: AdapterSessionSummary[] }> => ({
      items: [
        { sessionId: 'session-1', running: true, updatedAt: 10 },
        { sessionId: 'session-2', running: false, updatedAt: 20 },
        { sessionId: 'session-archived', running: false, updatedAt: 15 },
        {
          sessionId: 'session-child',
          origin: 'subagent' as const,
          parentSessionId: 'session-1',
          running: false,
          updatedAt: 11,
        },
      ],
    }),
  )
  const sessionTitle = {
    get: (session: AdapterSession) =>
      session.id === 'session-1' ? { title: 'Fix flaky auth tests' } : undefined,
  }
  const workspaceRegistry = {
    list: () => [
      {
        id: 'ws-alpha',
        title: 'dsh-studio',
        defaultEnvironmentId: 'env-alpha',
        sessionIds: ['session-1', 'session-child'],
      },
      {
        id: 'ws-beta',
        title: 'office',
        defaultEnvironmentId: 'env-beta',
        sessionIds: ['session-2'],
      },
    ],
    environments: {
      mainDirectory: (id: string) => (id === 'env-alpha' ? '/work/project' : '/work/office'),
    },
    archivedSessionIds: ['session-archived'],
  }
  const controller = { list, prompt, cancel }
  const sessions = { get: (id: string) => (id === 'session-1' ? live : undefined), flush }
  const interactions = new PendingInteractionBridge()
  const readTitle = vi.fn(async (id: string) => ({ title: `Cold ${id}` }))
  const readModel = new RemoteSessionReadModel({
    nodeId: 'pc-workstation',
    clusterId: 'cluster-1',
    controller,
    sessions,
    sessionTitle,
    sessionQuery: {
      readSession: vi.fn(async (id: string) => {
        if (id === 'missing') throw new Error('session not found')
        return { session: {}, events: [] }
      }),
      readTitle,
    },
    workspaceRegistry,
    interactions,
    relations: () => ({
      lead: { nodeId: 'pc-workstation', sessionId: 'session-1', term: 2, epoch: 1, active: true },
      helpers: [
        {
          sessionId: 'session-2',
          leadSessionId: 'session-1',
          leadNodeId: 'pc-workstation',
          taskId: 'task-2',
        },
      ],
    }),
  })
  return { readModel, interactions, sessionEvents, flush, prompt, cancel, controller, readTitle }
}

describe('RemoteSessionReadModel', () => {
  it('uses list title projections for cold sessions instead of folding every session log', async () => {
    const h = harness()
    h.controller.list.mockResolvedValueOnce({
      items: [
        {
          sessionId: 'cold-projected',
          running: false,
          updatedAt: 30,
          projections: { kind: 'cached', values: { title: 'Projected title' } },
        },
        { sessionId: 'cold-log', running: false, updatedAt: 20 },
      ],
    })
    const catalog = await h.readModel.catalog()
    expect(catalog.sessions.find((row) => row.sessionId === 'cold-projected')?.title).toBe(
      'Projected title',
    )
    expect(catalog.sessions.find((row) => row.sessionId === 'cold-log')?.title).toBe(
      'Cold cold-log',
    )
    expect(h.readTitle).toHaveBeenCalledTimes(1)
    expect(h.readTitle).toHaveBeenCalledWith('cold-log')
  })

  it('coalesces concurrent cold title reads and reuses them across catalog and openSession', async () => {
    const h = harness()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.readTitle.mockImplementation(async (id: string) => {
      await gate
      return { title: `Cold ${id}` }
    })
    const first = h.readModel.catalog()
    const second = h.readModel.catalog()
    const opened = h.readModel.openSession('session-2')
    await vi.waitFor(() => expect(h.readTitle).toHaveBeenCalled())
    release()
    const [firstCatalog, secondCatalog, result] = await Promise.all([first, second, opened])
    expect(h.readTitle).toHaveBeenCalledTimes(3)
    expect(firstCatalog.sessions.find((row) => row.sessionId === 'session-2')?.title).toBe(
      'Cold session-2',
    )
    expect(secondCatalog.sessions.find((row) => row.sessionId === 'session-2')?.title).toBe(
      'Cold session-2',
    )
    expect(result.title).toBe('Cold session-2')
    await h.readModel.catalog()
    expect(h.readTitle).toHaveBeenCalledTimes(3)
  })

  it('refreshes a cached cold title when the session updates or is renamed', async () => {
    const h = harness()
    await h.readModel.catalog()
    expect(h.readTitle).toHaveBeenCalledTimes(3)
    h.controller.list.mockResolvedValueOnce({
      items: [{ sessionId: 'session-2', running: false, updatedAt: 21 }],
    })
    h.readTitle.mockResolvedValueOnce({ title: 'Updated cold title' })
    const updated = await h.readModel.catalog()
    expect(updated.sessions.find((row) => row.sessionId === 'session-2')?.title).toBe(
      'Updated cold title',
    )
    expect(h.readTitle).toHaveBeenCalledTimes(4)

    Object.assign(h.controller, {
      rename: vi.fn(async ({ title }: { title: string }) => ({ title })),
    })
    h.controller.list.mockResolvedValueOnce({
      items: [{ sessionId: 'session-2', running: false, updatedAt: 21 }],
    })
    h.readTitle.mockResolvedValueOnce({ title: 'Renamed cold title' })
    await expect(
      h.readModel.action({
        action: 'rename',
        sessionId: 'session-2',
        title: 'New name',
        requestId: 'rename-1',
      }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    const renamed = await h.readModel.catalog()
    expect(renamed.sessions.find((row) => row.sessionId === 'session-2')?.title).toBe(
      'Renamed cold title',
    )
    expect(h.readTitle).toHaveBeenCalledTimes(5)
  })

  it('builds the real workspace and session catalog including subagents and relation links', async () => {
    const h = harness()
    const catalog = await h.readModel.catalog()
    expect(catalog).toMatchObject({
      nodeId: 'pc-workstation',
      clusterId: 'cluster-1',
      workspaces: [
        { id: 'ws-alpha', title: 'dsh-studio', path: '/work/project' },
        { id: 'ws-beta', title: 'office', path: '/work/office' },
      ],
    })
    expect(catalog.sessions.map((row) => row.sessionId)).toEqual([
      'session-1',
      'session-2',
      'session-archived',
    ])
    expect(catalog.subagents).toHaveLength(1)
    expect(catalog.sessions[0]).toMatchObject({
      sessionId: 'session-1',
      title: 'Fix flaky auth tests',
      workspaceId: 'ws-alpha',
      running: true,
      status: 'active',
      role: 'lead',
    })
    expect(catalog.sessions[1]).toMatchObject({
      sessionId: 'session-2',
      title: 'Cold session-2',
      workspaceId: 'ws-beta',
      status: 'completed',
      role: 'helper',
      leadSessionId: 'session-1',
      taskId: 'task-2',
    })
    expect(catalog.sessions[2]).toMatchObject({ archived: true, status: 'archived' })
    expect(catalog.subagents[0]).toMatchObject({
      sessionId: 'session-child',
      origin: 'subagent',
      parentSessionId: 'session-1',
      workspaceId: 'ws-alpha',
    })
  })

  it('marks sessions with pending interactions and exposes the bridge list', async () => {
    const h = harness()
    h.interactions.watch('session-1')
    const approval = h.interactions.handleApproval(
      { agent: { id: 'session-1' }, toolName: 'shell', reason: 'Run tests' },
      async () => 'unavailable',
    )
    const pending = h.interactions.pending('session-1')[0]
    if (pending === undefined) throw new Error('expected a pending interaction')
    const catalog = await h.readModel.catalog()
    expect(catalog.sessions.find((row) => row.sessionId === 'session-1')).toMatchObject({
      attention: true,
      attentionCount: 1,
    })
    const opened = await h.readModel.openSession('session-1')
    expect(opened.pendingInteractions).toHaveLength(1)
    expect(opened).toMatchObject({ sessionId: 'session-1', title: 'Fix flaky auth tests' })
    expect(opened.subagents.map((row) => row.sessionId)).toEqual(['session-child'])
    expect(opened.workspace).toMatchObject({ id: 'ws-alpha', path: '/work/project' })
    expect(opened.capabilities).toMatchObject({
      prompt: true,
      stop: true,
      history: true,
      fork: false,
      archive: false,
      attachments: false,
    })
    h.readModel.decide(pending.id, 'allowed-once', 'remote-owner')
    await expect(approval).resolves.toBe('allowed-once')
  })

  it('pages history by cursor and resets explicitly when a cursor cannot be resumed', async () => {
    const h = harness()
    const opened = await h.readModel.openSession('session-1', { limit: 3 })
    expect(opened.history.map((event) => event.seq)).toEqual([8, 9, 10])
    expect(opened.cursor).toBe(10)
    expect(opened.truncated).toBe(true)
    expect(opened.hasOlder).toBe(true)
    const older = await h.readModel.openSession('session-1', { beforeSeq: 8, limit: 3 })
    expect(older.history.map((event) => event.seq)).toEqual([5, 6, 7])
    expect(older.hasOlder).toBe(true)
    expect(older.truncated).toBe(true)
    const oldest = await h.readModel.openSession('session-1', { beforeSeq: 5, limit: 4 })
    expect(oldest.history.map((event) => event.seq)).toEqual([1, 2, 3, 4])
    expect(oldest.hasOlder).toBeUndefined()
    expect(oldest.truncated).toBe(false)
    const reset = await h.readModel.openSession('session-1', { afterSeq: 999, limit: 3 })
    expect(reset.reset).toBe(true)
    expect(reset.history.map((event) => event.seq)).toEqual([8, 9, 10])
    expect(reset.hasOlder).toBe(true)

    await expect(h.readModel.stream('session-1', 7, { limit: 2 })).resolves.toMatchObject({
      events: [{ seq: 8 }, { seq: 9 }],
      cursor: 9,
      truncated: true,
      reset: false,
    })
    await expect(h.readModel.stream('session-1', 9, { limit: 5 })).resolves.toMatchObject({
      events: [{ seq: 10 }],
      cursor: 10,
      reset: false,
    })
    await expect(h.readModel.stream('session-1', 10)).resolves.toMatchObject({
      events: [],
      cursor: 10,
      reset: false,
    })
    await expect(h.readModel.stream('session-1', 99, { limit: 3 })).resolves.toMatchObject({
      events: [{ seq: 8 }, { seq: 9 }, { seq: 10 }],
      reset: true,
    })
    await expect(h.readModel.openSession('missing')).rejects.toThrow(/session not found/)
  })

  it('delivers addressed prompts with request-id dedupe and real flushes', async () => {
    const h = harness()
    await expect(h.readModel.prompt('session-1', 'run tests', 'req-1')).resolves.toMatchObject({
      requestId: 'req-1',
      sessionId: 'session-1',
      outcome: 'accepted',
    })
    expect(h.prompt).toHaveBeenCalledWith(
      {
        requestId: 'req-1',
        sessionId: 'session-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'run tests' }],
      },
      expect.any(AbortSignal),
    )
    expect(h.flush).toHaveBeenCalledOnce()
    await expect(h.readModel.prompt('session-1', 'run tests', 'req-1')).resolves.toMatchObject({
      outcome: 'accepted',
    })
    expect(h.prompt).toHaveBeenCalledOnce()
    await expect(h.readModel.prompt('session-1', '', 'req-2')).rejects.toThrow(/required/)
    await expect(h.readModel.prompt('session-1', 'x', '')).rejects.toThrow(/request id/)
  })

  it('reports refused prompts and unknown flush outcomes without caching unknown as success', async () => {
    const h = harness()
    h.prompt.mockRejectedValueOnce(new Error('session not found'))
    await expect(h.readModel.prompt('session-1', 'x', 'req-refused')).resolves.toMatchObject({
      outcome: 'refused',
      code: 'prompt-refused',
    })
    h.flush.mockResolvedValueOnce(false)
    await expect(h.readModel.prompt('session-1', 'x', 'req-unknown')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'flush-unconfirmed',
    })
    h.prompt.mockRejectedValueOnce(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    await expect(h.readModel.prompt('session-1', 'x', 'req-timeout')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
  })

  it('stops the real session and reports refused stops', async () => {
    const h = harness()
    await expect(h.readModel.stop('session-1', 'stop-1')).resolves.toMatchObject({
      outcome: 'accepted',
    })
    expect(h.cancel).toHaveBeenCalledWith({ sessionId: 'session-1' })
    h.cancel.mockImplementationOnce(() => {
      throw new Error('cannot stop')
    })
    await expect(h.readModel.stop('session-1', 'stop-2')).resolves.toMatchObject({
      outcome: 'refused',
      code: 'stop-refused',
    })
    await expect(h.readModel.stop('session-1', '')).rejects.toThrow(/request id/)
  })

  it('enforces the configured workspace scope on catalog, history, watch and commands', async () => {
    const h = harness()
    const callbacks = {
      readSession: vi.fn(async (id: string) => {
        if (id === 'cold-allowed') {
          return { session: { cwd: '/work/project' }, events: [] }
        }
        if (id === 'cold-denied') {
          return { session: { cwd: '/work/office' }, events: [] }
        }
        throw new Error('session not found')
      }),
      readTitle: vi.fn(async () => ({ title: 'Title' })),
    }
    const restricted = new RemoteSessionReadModel({
      nodeId: 'pc-workstation',
      clusterId: 'cluster-1',
      controller: h.controller as never,
      sessions: {
        get: (id: string) =>
          id === 'session-1'
            ? {
                id,
                header: { cwd: '/work/project' },
                snapshotEvents: () => h.sessionEvents,
              }
            : id === 'session-2'
              ? {
                  id,
                  header: { cwd: '/work/office' },
                  snapshotEvents: () => h.sessionEvents,
                }
              : undefined,
        flush: h.flush,
      },
      sessionTitle: {
        get: () => ({ title: 'Scoped' }),
      },
      sessionQuery: callbacks as never,
      workspaceRegistry: {
        list: () => [
          { id: 'ws-alpha', title: 'dsh-studio', path: '/work/project' },
          { id: 'ws-beta', title: 'office', path: '/work/office' },
        ],
        archivedSessionIds: [],
      },
      allowedWorkspaceRoots: ['/work/project'],
    })
    const catalog = await restricted.catalog()
    expect(catalog.workspaces.map((row) => row.id)).toEqual(['ws-alpha'])
    expect(catalog.sessions.map((row) => row.sessionId)).toEqual(['session-1'])
    await expect(restricted.openSession('session-1')).resolves.toMatchObject({
      sessionId: 'session-1',
    })
    await expect(restricted.openSession('cold-allowed')).resolves.toMatchObject({
      sessionId: 'cold-allowed',
    })
    for (const action of [
      () => restricted.openSession('session-2'),
      () => restricted.openSession('cold-denied'),
      () => restricted.stream('session-2'),
      () => restricted.prompt('session-2', 'hi', 'r1'),
      () => restricted.stop('session-2', 'r2'),
      () => restricted.watch('session-2'),
    ]) {
      await expect(action()).rejects.toThrow(/permitted workspaces|session not found/)
    }
    await expect(restricted.watch('session-1')).resolves.toBeTypeOf('function')

    const releaseDenied = restricted.interactions.watch('session-2')
    const deniedApproval = restricted.interactions.handleApproval(
      { agent: { id: 'session-2' }, toolName: 'shell' },
      async () => 'unavailable',
    )
    const denied = restricted.interactions.pending('session-2')[0]
    if (denied === undefined) throw new Error('expected a pending denied interaction')
    await expect(restricted.assertRemoteDecisionAllowed(denied.id)).rejects.toThrow(
      /permitted workspaces/,
    )
    expect(restricted.interactions.get(denied.id)).toMatchObject({ status: 'pending' })
    restricted.interactions.close(denied.id, 'cancelled')
    await expect(deniedApproval).resolves.toBe('cancelled')
    releaseDenied()
  })

  it('carries profile and instance identity and environment in composite addresses', async () => {
    const h = harness()
    const first = new RemoteSessionReadModel({
      nodeId: 'pc-workstation',
      profileId: 'desktop',
      instanceId: 'instance-a',
      controller: h.controller as never,
      sessions: {
        get: (id: string) =>
          id === 'session-1'
            ? {
                id,
                header: { cwd: '/work/project' },
                snapshotEvents: () => h.sessionEvents,
              }
            : undefined,
        flush: async () => true,
      },
      sessionTitle: { get: () => ({ title: 'Same id' }) },
      workspaceRegistry: {
        list: () => [{ id: 'ws-alpha', title: 'project', path: '/work/project' }],
        archivedSessionIds: [],
      },
    })
    const second = new RemoteSessionReadModel({
      nodeId: 'pc-workstation',
      profileId: 'web-dev',
      instanceId: 'instance-b',
      controller: h.controller as never,
      sessions: {
        get: (id: string) =>
          id === 'session-1'
            ? {
                id,
                header: { cwd: '/work/project' },
                snapshotEvents: () => h.sessionEvents,
              }
            : undefined,
        flush: async () => true,
      },
      sessionTitle: { get: () => ({ title: 'Same id' }) },
      workspaceRegistry: {
        list: () => [{ id: 'ws-alpha', title: 'project', path: '/work/project' }],
        archivedSessionIds: [],
      },
    })
    const openedFirst = await first.openSession('session-1')
    const openedSecond = await second.openSession('session-1')
    expect(openedFirst.address).toMatchObject({
      nodeId: 'pc-workstation',
      profileId: 'desktop',
      instanceId: 'instance-a',
      sessionId: 'session-1',
    })
    expect(openedSecond.address).toMatchObject({
      profileId: 'web-dev',
      instanceId: 'instance-b',
      sessionId: 'session-1',
    })
    expect(openedFirst.address).not.toEqual(openedSecond.address)
    expect(openedFirst.environment).toMatchObject({
      workspacePath: '/work/project',
      cwd: '/work/project',
      profileId: 'desktop',
      instanceId: 'instance-a',
    })
  })

  it('streams pending interaction changes with cursors', async () => {
    const h = harness()
    const opened = await h.readModel.openSession('session-1')
    expect(opened.interactionCursor).toBe(0)
    const release = await h.readModel.watch('session-1')
    const approval = h.interactions.handleApproval(
      { agent: { id: 'session-1' }, toolName: 'shell', reason: 'Run tests' },
      async () => 'unavailable',
    )
    const streamedOpen = await h.readModel.stream('session-1', opened.cursor, {
      interactionCursor: opened.interactionCursor,
      interactionIncarnation: opened.interactionIncarnation,
    })
    expect(streamedOpen.interactionEvents).toMatchObject([
      { type: 'opened', interaction: { kind: 'approval', status: 'pending' } },
    ])
    const interaction = h.interactions.pending('session-1')[0]
    if (interaction === undefined) throw new Error('expected pending interaction')
    h.readModel.decide(interaction.id, 'allowed-once', 'local-owner-ui', 'decide-1')
    await expect(approval).resolves.toBe('allowed-once')
    const streamedDecided = await h.readModel.stream('session-1', opened.cursor, {
      interactionCursor: streamedOpen.interactionCursor,
      interactionIncarnation: streamedOpen.interactionIncarnation,
    })
    expect(streamedDecided.interactionEvents).toMatchObject([
      { type: 'decided', interaction: { status: 'answered' } },
    ])
    const reset = await h.readModel.stream('session-1', opened.cursor, {
      interactionCursor: 999,
      interactionIncarnation: streamedDecided.interactionIncarnation,
    })
    expect(reset).toMatchObject({
      interactionReset: true,
      pendingInteractions: [expect.objectContaining({ status: 'answered' })],
    })
    release()
  })

  it('refuses request id reuse across different commands or payloads', async () => {
    const h = harness()
    await h.readModel.prompt('session-1', 'first', 'shared-id')
    await expect(h.readModel.prompt('session-1', 'second', 'shared-id')).rejects.toThrow(
      /another command/,
    )
    await expect(h.readModel.stop('session-1', 'shared-id')).rejects.toThrow(/another command/)
  })

  it('reserves request identity before uncertain delivery and coalesces identical concurrent retries', async () => {
    const h = harness()
    h.flush.mockResolvedValueOnce(false)
    await expect(h.readModel.prompt('session-1', 'first', 'uncertain-id')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'flush-unconfirmed',
    })
    expect(h.prompt).toHaveBeenCalledTimes(1)
    await expect(h.readModel.prompt('session-1', 'different', 'uncertain-id')).rejects.toThrow(
      /another command/,
    )
    expect(h.prompt).toHaveBeenCalledTimes(1)
    await expect(h.readModel.prompt('session-1', 'first', 'uncertain-id')).resolves.toMatchObject({
      outcome: 'accepted',
    })
    expect(h.prompt).toHaveBeenCalledTimes(2)

    h.prompt.mockClear()
    let release: ((value: { accepted: true }) => void) | undefined
    h.prompt.mockImplementationOnce(
      () =>
        new Promise<{ accepted: true }>((resolve) => {
          release = resolve
        }),
    )
    const first = h.readModel.prompt('session-1', 'same', 'concurrent-id')
    const second = h.readModel.prompt('session-1', 'same', 'concurrent-id')
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(release).toBeTypeOf('function')
    release?.({ accepted: true })
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { outcome: 'accepted' },
      { outcome: 'accepted' },
    ])
    expect(h.prompt).toHaveBeenCalledTimes(1)
  })

  it('never cancels a later run when retrying an uncertain stop', async () => {
    let liveEvents: AdapterSessionEvent[] = [
      { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    ]
    const cancel = vi.fn(() => {
      throw Object.assign(new Error('stop timed out'), { name: 'TimeoutError' })
    })
    const model = new RemoteSessionReadModel({
      nodeId: 'pc-a',
      controller: {
        list: vi.fn(async () => ({ items: [] })),
        prompt: vi.fn(async () => ({ accepted: true as const })),
        cancel,
      },
      sessions: {
        get: (id: string) =>
          id === 's1'
            ? {
                id,
                header: {},
                snapshotEvents: () => liveEvents,
              }
            : undefined,
        flush: async () => true,
      },
    })
    await expect(model.stop('s1', 'stop-1')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
    liveEvents = [
      { type: 'turn/end', seq: 2, time: 2, data: { turn: 1 } },
      { type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } },
    ]
    await expect(model.stop('s1', 'stop-1')).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'stop-reconciled-unknown',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('reads workspace title and session membership through registry getters', async () => {
    class WorkspaceRow {
      constructor(
        readonly id: string,
        private readonly name: string,
        private readonly members: readonly string[],
      ) {}
      get title(): string {
        return this.name
      }
      get defaultEnvironmentId(): string {
        return 'env-1'
      }
      get sessionIds(): readonly string[] {
        return this.members
      }
    }
    const model = new RemoteSessionReadModel({
      nodeId: 'pc-a',
      controller: {
        list: vi.fn(async () => ({
          items: [{ sessionId: 'session-g', running: false, updatedAt: 5 }],
        })),
        prompt: vi.fn(async () => ({ accepted: true as const })),
        cancel: vi.fn(() => ({ accepted: true as const })),
      },
      sessionQuery: {
        readSession: vi.fn(async () => ({ session: {}, events: [] })),
        readTitle: vi.fn(async () => ({ title: 'Getter session' })),
      },
      workspaceRegistry: {
        list: () => [new WorkspaceRow('ws-1', 'Getter workspace', ['session-g']) as never],
        archivedSessionIds: [],
        environments: { mainDirectory: () => '/work/project' },
      },
    })
    const catalog = await model.catalog()
    expect(catalog.workspaces).toEqual([
      {
        id: 'ws-1',
        title: 'Getter workspace',
        path: '/work/project',
        defaultEnvironmentId: 'env-1',
        sessionIds: ['session-g'],
      },
    ])
    expect(catalog.sessions[0]).toMatchObject({
      sessionId: 'session-g',
      title: 'Getter session',
      workspaceId: 'ws-1',
    })
  })
})
