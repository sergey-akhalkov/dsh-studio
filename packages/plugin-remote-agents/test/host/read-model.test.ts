import type { AdapterSession, AdapterSessionEvent } from '@dsh-studio/mesh-core'
import { describe, expect, it, vi } from 'vitest'
import { PendingInteractionBridge } from '../../src/host/interaction-bridge.js'
import { RemoteSessionReadModel } from '../../src/host/read-model.js'

function events(count: number): AdapterSessionEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    type: index % 2 === 0 ? 'user/message' : 'assistant/message',
    seq: index + 1,
    time: 1_000 + index,
    data: { text: `message ${index + 1}` },
  }))
}

function makeLive(sessionEvents: AdapterSessionEvent[], cwd = 'C:\\work\\project'): AdapterSession {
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
  const list = vi.fn(async () => ({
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
  }))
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
      mainDirectory: (id: string) =>
        id === 'env-alpha' ? 'C:\\work\\project' : 'C:\\work\\office',
    },
    archivedSessionIds: ['session-archived'],
  }
  const controller = { list, prompt, cancel }
  const sessions = { get: (id: string) => (id === 'session-1' ? live : undefined), flush }
  const interactions = new PendingInteractionBridge()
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
      readTitle: vi.fn(async (id: string) => ({ title: `Cold ${id}` })),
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
  return { readModel, interactions, sessionEvents, flush, prompt, cancel, controller }
}

describe('RemoteSessionReadModel', () => {
  it('builds the real workspace and session catalog including subagents and relation links', async () => {
    const h = harness()
    const catalog = await h.readModel.catalog()
    expect(catalog).toMatchObject({
      nodeId: 'pc-workstation',
      clusterId: 'cluster-1',
      workspaces: [
        { id: 'ws-alpha', title: 'dsh-studio', path: 'C:\\work\\project' },
        { id: 'ws-beta', title: 'office', path: 'C:\\work\\office' },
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
    expect(opened.workspace).toMatchObject({ id: 'ws-alpha', path: 'C:\\work\\project' })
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
})
