import { describe, expect, it, vi } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import {
  registerRootSessionTools,
  rootSessionToolDefinitions,
  SessionToolsHost,
} from '../../src/host/session-tools.js'
import { ROOT_SESSION_OPERATIONS } from '../../src/host/types.js'

function event(seq: number, type: string, data: unknown) {
  return {
    seq,
    type,
    time: 1_000 + seq,
    data,
    ...(type === 'user/message' ||
    type === 'assistant/message' ||
    type === 'turn/start' ||
    type === 'turn/end'
      ? { surfaceOp: 'append' }
      : {}),
  }
}

function turnEvents(requestId: string, text = 'Hello'): unknown[] {
  return [
    event(1, 'turn/start', { turn: 1 }),
    event(2, 'user/message', {
      id: 'u1',
      role: 'user',
      content: [{ type: 'text', text: 'work' }],
      source: { kind: 'user', rpcId: requestId },
    }),
    event(3, 'assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'thinking' },
          { type: 'text', text },
        ],
      },
    }),
    event(4, 'turn/end', { turn: 1, reason: { kind: 'stop' } }),
  ]
}

function makeHarness(options: { grant?: boolean } = {}) {
  let clock = 1_000
  const authority = new SessionSpawnAuthority({ now: () => clock })
  let waitHandler: (request: Record<string, unknown>) => Promise<unknown> = async () => ({
    reason: 'idle',
    state: { active: true, running: false, cursor: 0, queue: [], pendingInput: [] },
    output: { records: [], truncated: false },
  })
  const workspaces = [
    { id: 'ws1', title: 'Work', path: '/work' },
    { id: 'ws2', title: 'Other', path: '/other' },
  ]
  const sessionRecords = new Map<
    string,
    { header: Record<string, unknown>; events: unknown[]; workspaceId?: string }
  >()
  const workspaceBySession = new Map<string, string>()
  const createdRequests: Record<string, unknown>[] = []
  const controller = {
    list: vi.fn(async () => ({
      items: [...sessionRecords.keys()].map((sessionId) => ({
        sessionId,
        running: false,
      })),
    })),
    create: vi.fn(async (request: Record<string, unknown>) => {
      createdRequests.push(request)
      const sessionId = String(request.sessionId)
      sessionRecords.set(sessionId, {
        header: {
          id: sessionId,
          createdAt: clock,
          cwd: String(request.workspaceId) === 'ws1' ? '/work' : '/other',
        },
        events: [],
        workspaceId: String(request.workspaceId),
      })
      workspaceBySession.set(sessionId, String(request.workspaceId))
      return {
        sessionId,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      }
    }),
    prompt: vi.fn(async () => ({ accepted: true as const })),
    cancel: vi.fn(() => ({ accepted: true as const })),
    wait: vi.fn(async (request: Record<string, unknown>) => await waitHandler(request)),
  }
  const workspaceRegistry = {
    list: () => workspaces,
    resolveBySession: (sessionId: string) => {
      const id = workspaceBySession.get(sessionId)
      return id === undefined ? undefined : workspaces.find((workspace) => workspace.id === id)
    },
  }
  const sessions = {
    get: (sessionId: string) => {
      const record = sessionRecords.get(sessionId)
      return record === undefined
        ? undefined
        : {
            id: sessionId,
            header: record.header,
            snapshotEvents: () => record.events,
          }
    },
  }
  const sessionQuery = {
    readSession: async (sessionId: string) => {
      const record = sessionRecords.get(sessionId)
      if (record === undefined) throw new Error('missing session')
      return { session: record.header, events: record.events }
    },
  }
  const host = new SessionToolsHost({
    authority,
    controller,
    workspaceRegistry,
    sessions,
    sessionQuery,
  })
  if (options.grant !== false) {
    authority.grant({
      sessionId: 'caller',
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1', 'ws2'],
      maxActiveChildren: 5,
      maxTotalSpawns: 10,
      maxSpawnsPerMinute: 10,
      remainingDepth: 0,
      expiresAt: 100_000,
      campaign: 'test',
    })
  }
  return {
    authority,
    host,
    controller,
    sessions,
    sessionRecords,
    workspaceBySession,
    createdRequests,
    advance: (ms: number) => {
      clock += ms
    },
    setWait: (handler: (request: Record<string, unknown>) => Promise<unknown>) => {
      waitHandler = handler
    },
    setEvents: (sessionId: string, events: unknown[]) => {
      const record = sessionRecords.get(sessionId)
      if (record === undefined) throw new Error('missing session')
      record.events = events
    },
  }
}

describe('SessionToolsHost', () => {
  it('supports local list, spawn, prompt, wait, and stop without a cluster or Remote agents', async () => {
    const h = makeHarness()
    const listed = await h.host.list('caller')
    expect(listed).toMatchObject({
      local: {
        nodeId: 'local',
        workspaces: [
          { id: 'ws1', title: 'Work' },
          { id: 'ws2', title: 'Other' },
        ],
      },
      remote: { available: false, code: 'remote-unavailable' },
    })
    const spawned = await h.host.spawn('caller', {
      workspaceId: 'ws1',
      agentPreset: 'standard',
      requestId: 'spawn-1',
    })
    expect(spawned).toMatchObject({
      requestId: 'spawn-1',
      outcome: 'accepted',
      lineage: {
        parentSessionId: 'caller',
        workspaceId: 'ws1',
        campaign: 'test',
        requestId: 'spawn-1',
      },
      childCanSpawn: false,
    })
    const sessionId = spawned.sessionId
    expect(sessionId).toMatch(/^session-ts-/)
    expect(h.controller.create).toHaveBeenCalledWith({
      workspaceId: 'ws1',
      sessionId,
      agentPreset: 'standard',
    })
    expect(h.createdRequests[0]).not.toHaveProperty('cwd')
    expect(h.createdRequests[0]).not.toHaveProperty('parentSession')
    const listAfter = await h.host.list('caller')
    expect(listAfter).toMatchObject({
      local: { sessions: [{ sessionId, workspaceId: 'ws1' }] },
    })

    const prompt = await h.host.prompt('caller', {
      sessionId,
      text: 'Do the work',
      requestId: 'prompt-1',
    })
    expect(prompt).toMatchObject({
      requestId: 'prompt-1',
      sessionId,
      outcome: 'accepted',
      cursorBeforePrompt: 0,
    })
    expect(h.controller.prompt).toHaveBeenCalledWith(
      {
        requestId: 'prompt-1',
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: 'Do the work' }],
      },
      expect.any(AbortSignal),
    )
    h.setEvents(sessionId, turnEvents('prompt-1', 'Finished'))
    h.setWait(async () => ({
      reason: 'idle',
      state: { active: true, running: false, cursor: 4, queue: [], pendingInput: [] },
      output: { records: [], truncated: false },
    }))
    const waited = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'prompt-1',
      afterSeq: 0,
      timeoutMs: 1_000,
    })
    expect(waited).toMatchObject({
      sessionId,
      reason: 'completed',
      answer: 'Finished',
      cursor: 4,
      state: { active: true, running: false, pendingInput: [], queuedPrompt: false },
    })
    expect(waited.events).toHaveLength(4)
    const bounded = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'prompt-1',
      afterSeq: 0,
      timeoutMs: 1_000,
      limit: 2,
    })
    expect(bounded).toMatchObject({
      reason: 'completed',
      cursor: 2,
      truncated: true,
    })
    expect(bounded.events).toHaveLength(2)
    const stopped = await h.host.stop('caller', { sessionId, requestId: 'stop-1' })
    expect(stopped).toMatchObject({ sessionId, outcome: 'accepted', requestId: 'stop-1' })
    expect(h.controller.cancel).toHaveBeenCalledWith({ sessionId })
  })

  it('keeps an unknown spawn reservation idempotent and keeps stop separate from revoke', async () => {
    const h = makeHarness()
    h.controller.create.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    )
    const unknown = await h.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'spawn-unknown',
    })
    expect(unknown).toMatchObject({
      requestId: 'spawn-unknown',
      outcome: 'unknown',
      code: 'delivery-unknown',
    })
    expect(h.controller.create).toHaveBeenCalledTimes(1)
    const replay = await h.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'spawn-unknown',
    })
    expect(replay).toEqual(unknown)
    expect(h.controller.create).toHaveBeenCalledTimes(1)
    expect(h.authority.getGrant('caller')).toMatchObject({
      totalSpawns: 1,
      reservedSpawns: 1,
    })

    const spawned = await h.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'spawn-own',
    })
    await h.host.stop('caller', { sessionId: spawned.sessionId, requestId: 'stop-own' })
    expect(h.controller.cancel).toHaveBeenCalledTimes(1)
    expect(h.authority.getGrant('caller')?.revoked).toBe(false)
    h.authority.revoke('caller')
    expect(h.controller.cancel).toHaveBeenCalledTimes(1)
    expect(h.authority.lineageOf(spawned.sessionId)).toBeDefined()
  })

  it('refuses ungranted children, foreign sessions, and unknown workspaces', async () => {
    const h = makeHarness()
    await expect(
      h.host.spawn('ungranted', {
        workspaceId: 'ws1',
        requestId: 'no-grant',
      }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    await expect(
      h.host.spawn('caller', {
        workspaceId: 'ws-missing',
        requestId: 'bad-workspace',
      }),
    ).rejects.toMatchObject({ code: 'workspace-not-found' })
    expect(h.controller.create).not.toHaveBeenCalled()
    const spawned = await h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'child-1' })
    await expect(
      h.host.spawn(spawned.sessionId, { workspaceId: 'ws1', requestId: 'child-2' }),
    ).rejects.toMatchObject({ code: 'grant-required' })
    h.sessionRecords.set('foreign', {
      header: { id: 'foreign', createdAt: 900, cwd: '/work' },
      events: [],
    })
    h.workspaceBySession.set('foreign', 'ws1')
    await expect(
      h.host.prompt('caller', { sessionId: 'foreign', text: 'hi', requestId: 'foreign-1' }),
    ).rejects.toMatchObject({ code: 'not-session-owner' })
    h.authority.grant({
      sessionId: 'caller',
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 5,
      maxTotalSpawns: 10,
      maxSpawnsPerMinute: 10,
      remainingDepth: 0,
      expiresAt: 100_000,
      foreignSessionIds: ['foreign'],
    })
    await expect(
      h.host.prompt('caller', { sessionId: 'foreign', text: 'hi', requestId: 'foreign-2' }),
    ).resolves.toMatchObject({ outcome: 'accepted', requestId: 'foreign-2' })
  })

  it('does not treat a queued prompt after a cancelled turn as completed', async () => {
    const h = makeHarness()
    const spawned = await h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'spawn-q' })
    const sessionId = spawned.sessionId
    await h.host.prompt('caller', { sessionId, text: 'queued', requestId: 'queued-1' })
    h.setEvents(sessionId, [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'user/message', {
        id: 'u-old',
        content: [{ type: 'text', text: 'old' }],
        source: { kind: 'user', rpcId: 'old-request' },
      }),
      event(3, 'assistant/message', {
        turn: 1,
        message: { content: [{ type: 'text', text: 'old answer' }] },
      }),
      event(4, 'turn/end', { turn: 1, reason: { kind: 'cancelled' } }),
    ])
    h.setWait(async () => ({
      reason: 'idle',
      state: {
        active: true,
        running: false,
        cursor: 4,
        queue: [{ id: 'q1', placement: 'queued', rpcId: 'queued-1', content: [] }],
        pendingInput: [],
      },
      output: { records: [], truncated: false },
    }))
    const waited = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'queued-1',
      afterSeq: 0,
      timeoutMs: 1_000,
    })
    expect(waited.reason).toBe('queued')
    expect(waited.answer).toBe('')
    expect(waited.state.queuedPrompt).toBe(true)
    expect(h.controller.cancel).not.toHaveBeenCalled()
  })

  it('reports input-required, timeout, and unknown prompt delivery without decisions or stops', async () => {
    const h = makeHarness()
    const spawned = await h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'spawn-w' })
    const sessionId = spawned.sessionId
    await h.host.prompt('caller', { sessionId, text: 'act', requestId: 'prompt-w' })
    h.setWait(async () => ({
      reason: 'input-required',
      state: {
        active: true,
        running: false,
        cursor: 2,
        queue: [],
        pendingInput: ['approval'],
      },
      output: { records: [], truncated: false },
    }))
    const input = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'prompt-w',
      afterSeq: 0,
      timeoutMs: 1_000,
    })
    expect(input).toMatchObject({
      reason: 'input-required',
      state: { pendingInput: ['approval'] },
    })
    expect(h.controller.cancel).not.toHaveBeenCalled()

    h.setWait(async () => ({
      reason: 'timeout',
      state: { active: true, running: true, cursor: 1, queue: [], pendingInput: [] },
      output: { records: [], truncated: false },
    }))
    const timedOut = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'prompt-w',
      afterSeq: 0,
      timeoutMs: 1_000,
    })
    expect(timedOut.reason).toBe('timeout')
    expect(h.controller.cancel).not.toHaveBeenCalled()

    h.controller.prompt.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    )
    await expect(
      h.host.prompt('caller', {
        sessionId,
        text: 'unknown',
        requestId: 'prompt-unknown',
      }),
    ).resolves.toMatchObject({
      requestId: 'prompt-unknown',
      outcome: 'unknown',
      code: 'delivery-unknown',
      cursorBeforePrompt: 0,
    })
  })

  it('registers tools with caller context validation and rejects arbitrary cwd or grant arguments', async () => {
    const h = makeHarness()
    const definitions = rootSessionToolDefinitions(h.host)
    expect(definitions.map((definition) => definition.name)).toEqual([
      'root_sessions_list',
      'root_sessions_spawn',
      'root_sessions_prompt',
      'root_sessions_wait',
      'root_sessions_stop',
    ])
    const spawn = definitions.find((definition) => definition.name === 'root_sessions_spawn')
    if (spawn === undefined) throw new Error('missing spawn tool')
    await expect(
      spawn.execute(
        { workspaceId: 'ws1', cwd: '/etc', grant: { maxTotalSpawns: 99 } },
        { sessionId: 'caller' },
      ),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(spawn.execute({ workspaceId: 'ws1' }, {})).rejects.toMatchObject({
      code: 'unauthenticated',
    })
    const listed = await definitions
      .find((definition) => definition.name === 'root_sessions_list')
      ?.execute({}, { agent: { session: { id: 'caller' } } })
    expect(listed).toMatchObject({ local: { nodeId: 'local' } })
    const registered: string[] = []
    const dispose = registerRootSessionTools(
      {
        register(definition: { readonly name: string }) {
          registered.push(definition.name)
          return () => undefined
        },
      },
      h.host,
    )
    expect(registered).toEqual(definitions.map((definition) => definition.name))
    dispose()
  })
})
