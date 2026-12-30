import { describe, expect, it, vi } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import {
  registerRootSessionTools,
  rootSessionToolDefinitions,
  SessionToolsHost,
} from '../../src/host/session-tools.js'
import {
  type OwnerGrantRequest,
  type RemoteRootSessionTransport,
  ROOT_SESSION_OPERATIONS,
} from '../../src/host/types.js'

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

function makeHarness(
  options: {
    grant?: boolean
    overrides?: Partial<OwnerGrantRequest>
    remoteTransport?: RemoteRootSessionTransport
  } = {},
) {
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
    controller: controller as never,
    workspaceRegistry: workspaceRegistry as never,
    sessions: sessions as never,
    sessionQuery: sessionQuery as never,
    ...(options.remoteTransport === undefined ? {} : { remoteTransport: options.remoteTransport }),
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
      ...options.overrides,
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

  it('filters remote catalog workspaces by the caller grant on both list paths', async () => {
    const transport: RemoteRootSessionTransport = {
      listTargets: vi.fn(async () => [
        {
          nodeId: 'n2',
          label: 'Target PC',
          reachable: true,
          workspaces: [
            { id: 'ws1', title: 'Work', path: '/work' },
            { id: 'ws2', title: 'Other', path: '/other' },
          ],
        },
        {
          nodeId: 'n3',
          label: 'Out-of-scope PC',
          reachable: true,
          workspaces: [{ id: 'ws1', title: 'Work', path: '/work' }],
        },
      ]),
      spawn: vi.fn(async () => ({})),
      prompt: vi.fn(async () => ({})),
      wait: vi.fn(async () => ({})),
      stop: vi.fn(async () => ({})),
    }
    const h = makeHarness({
      overrides: {
        allowedNodeIds: ['local', 'n2'],
        allowedWorkspaceIds: ['ws1'],
      },
      remoteTransport: transport,
    })
    const listed = await h.host.list('caller')
    expect(listed).toMatchObject({
      remote: {
        available: true,
        targets: [
          {
            nodeId: 'n2',
            workspaces: [{ id: 'ws1', title: 'Work', path: '/work' }],
          },
        ],
      },
    })
    const nodeListed = await h.host.list('caller', { nodeId: 'n2' })
    expect(nodeListed).toMatchObject({
      remote: {
        available: true,
        targets: [
          {
            nodeId: 'n2',
            workspaces: [{ id: 'ws1', title: 'Work', path: '/work' }],
          },
        ],
      },
    })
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

  it('retains an unknown reservation after a post-create error and rolls back only definite pre-create refusals', async () => {
    const unknown = makeHarness({ overrides: { maxTotalSpawns: 1 } })
    unknown.controller.create.mockImplementationOnce(async (request: Record<string, unknown>) => {
      const sessionId = String(request.sessionId)
      unknown.sessionRecords.set(sessionId, {
        header: { id: sessionId, createdAt: 1_000, cwd: '/work' },
        events: [],
        workspaceId: 'ws1',
      })
      unknown.workspaceBySession.set(sessionId, 'ws1')
      throw Object.assign(new Error('session was created but attach failed'), {
        code: 'session/workspace-attach-failed',
      })
    })
    const uncertain = await unknown.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'attach-failed',
    })
    expect(uncertain).toMatchObject({ outcome: 'unknown', code: 'session/workspace-attach-failed' })
    expect(unknown.authority.getGrant('caller')).toMatchObject({
      totalSpawns: 1,
      reservedSpawns: 1,
    })
    await expect(
      unknown.host.spawn('caller', { workspaceId: 'ws1', requestId: 'attach-failed-2' }),
    ).rejects.toMatchObject({ code: 'quota-exhausted' })

    const refused = makeHarness({ overrides: { maxTotalSpawns: 1 } })
    refused.controller.create.mockRejectedValueOnce(
      Object.assign(new Error('workspace not found'), { code: 'workspace/not-found' }),
    )
    const definite = await refused.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'pre-create-refusal',
    })
    expect(definite).toMatchObject({ outcome: 'refused', code: 'workspace/not-found' })
    expect(refused.authority.getGrant('caller')).toMatchObject({
      totalSpawns: 0,
      reservedSpawns: 0,
    })
    expect(
      (
        await refused.host.spawn('caller', {
          workspaceId: 'ws1',
          requestId: 'pre-create-refusal-2',
        })
      ).outcome,
    ).toBe('accepted')
  })

  it('counts existing managed idle children against the active quota', async () => {
    const h = makeHarness({ overrides: { maxActiveChildren: 1, maxTotalSpawns: 3 } })
    const firstChild = await h.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'idle-child-1',
    })
    expect(firstChild.outcome).toBe('accepted')
    await expect(
      h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'idle-child-2' }),
    ).rejects.toMatchObject({ code: 'quota-exhausted' })
    h.sessionRecords.delete(firstChild.sessionId)
    h.workspaceBySession.delete(firstChild.sessionId)
    expect(
      (
        await h.host.spawn('caller', {
          workspaceId: 'ws1',
          requestId: 'idle-child-3',
        })
      ).outcome,
    ).toBe('accepted')
  })

  it('serializes concurrent active-quota reservations and treats generic remote errors as unknown', async () => {
    const h = makeHarness({ overrides: { maxActiveChildren: 2, maxTotalSpawns: 5 } })
    const initial = await h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'race-0' })
    expect(initial.outcome).toBe('accepted')
    let releaseFirst: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let listCalls = 0
    h.controller.list.mockImplementation(async () => {
      listCalls += 1
      const items = [...h.sessionRecords.keys()].map((sessionId) => ({
        sessionId,
        running: false,
      }))
      if (listCalls === 1) await gate
      return { items }
    })
    const first = h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'race-1' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'race-2' })
    releaseFirst()
    const results = await Promise.allSettled([first, second])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(h.authority.lineageChildren('caller')).toHaveLength(2)

    const race = makeHarness({
      overrides: { maxActiveChildren: 2, maxTotalSpawns: 5 },
    })
    await race.host.spawn('caller', { workspaceId: 'ws1', requestId: 'complete-race-a' })
    const originalCreate = race.controller.create.getMockImplementation()
    if (originalCreate === undefined) throw new Error('missing create implementation')
    let releaseCreate: () => void = () => undefined
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve
    })
    let createEntered: () => void = () => undefined
    const createStarted = new Promise<void>((resolve) => {
      createEntered = resolve
    })
    race.controller.create.mockImplementationOnce(async (request: Record<string, unknown>) => {
      createEntered()
      await createGate
      return await originalCreate(request)
    })
    const pendingCreate = race.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'complete-race-b',
    })
    await createStarted
    let releaseList: () => void = () => undefined
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve
    })
    let listEntered: () => void = () => undefined
    const listStarted = new Promise<void>((resolve) => {
      listEntered = resolve
    })
    race.controller.list.mockImplementationOnce(async () => {
      const items = [...race.sessionRecords.keys()].map((sessionId) => ({
        sessionId,
        running: false,
      }))
      listEntered()
      await listGate
      return { items }
    })
    const pendingThird = race.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'complete-race-c',
    })
    await listStarted
    releaseCreate()
    expect((await pendingCreate).outcome).toBe('accepted')
    releaseList()
    await expect(pendingThird).rejects.toMatchObject({ code: 'quota-exhausted' })
    expect(race.authority.lineageChildren('caller')).toHaveLength(2)

    const transport: RemoteRootSessionTransport = {
      listTargets: vi.fn(async () => []),
      spawn: vi.fn(async () => {
        throw new Error('connection reset after dispatch')
      }),
      prompt: vi.fn(async () => {
        throw new Error('connection reset after dispatch')
      }),
      wait: vi.fn(async () => ({})),
      stop: vi.fn(async () => {
        throw new Error('connection reset after dispatch')
      }),
    }
    const remote = makeHarness({
      overrides: {
        allowedNodeIds: ['local', 'n2'],
        foreignSessionIds: ['remote-existing'],
        maxTotalSpawns: 1,
        maxActiveChildren: 1,
        maxSpawnsPerMinute: 1,
      },
      remoteTransport: transport,
    })
    const unknown = await remote.host.spawn('caller', {
      nodeId: 'n2',
      workspaceId: 'ws1',
      requestId: 'remote-error-1',
    })
    expect(unknown).toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    expect(remote.authority.getGrant('caller')).toMatchObject({
      totalSpawns: 1,
      reservedSpawns: 1,
    })
    await expect(
      remote.host.spawn('caller', {
        nodeId: 'n2',
        workspaceId: 'ws1',
        requestId: 'remote-error-2',
      }),
    ).rejects.toMatchObject({ code: 'quota-exhausted' })
    expect(transport.spawn).toHaveBeenCalledTimes(1)
    const prompt = await remote.host.prompt('caller', {
      nodeId: 'n2',
      sessionId: 'remote-existing',
      text: 'work',
      requestId: 'remote-prompt-errored',
    })
    expect(prompt).toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
    const stop = await remote.host.stop('caller', {
      nodeId: 'n2',
      sessionId: 'remote-existing',
      requestId: 'remote-stop-errored',
    })
    expect(stop).toMatchObject({ outcome: 'unknown', code: 'delivery-unknown' })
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

  it('bounds answer messages and event data and preserves the first prompt baseline on retry', async () => {
    const h = makeHarness()
    const spawned = await h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'spawn-bounded' })
    const sessionId = spawned.sessionId
    await h.host.prompt('caller', { sessionId, text: 'work', requestId: 'bounded-1' })
    const longFirst = 'A'.repeat(10_001)
    const longSecond = 'B'.repeat(10_001)
    h.setEvents(sessionId, [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'user/message', {
        id: 'u1',
        content: [{ type: 'text', text: 'work' }],
        source: { kind: 'user', rpcId: 'bounded-1' },
      }),
      event(3, 'assistant/message', {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'text', text: longFirst }] },
      }),
      event(4, 'assistant/message', {
        turn: 1,
        step: 2,
        message: { content: [{ type: 'text', text: longSecond }] },
      }),
      event(5, 'turn/end', { turn: 1, reason: { kind: 'stop' } }),
    ])
    const waited = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'bounded-1',
      afterSeq: 0,
      timeoutMs: 1_000,
      maxMessages: 1,
      limit: 1,
    })
    expect(waited.reason).toBe('completed')
    expect(waited.answer.startsWith('B')).toBe(true)
    expect(waited.answer.length).toBeLessThanOrEqual(8_100)
    expect(waited.answer).not.toContain(longFirst)
    expect(waited.events).toHaveLength(1)
    expect(JSON.stringify(waited.events[0]).length).toBeLessThan(12_000)
    expect(waited.truncated).toBe(true)

    await h.host.prompt('caller', { sessionId, text: 'retry', requestId: 'retry-1' })
    h.setEvents(sessionId, [
      event(6, 'turn/start', { turn: 2 }),
      event(7, 'user/message', {
        id: 'u-retry',
        content: [{ type: 'text', text: 'retry' }],
        source: { kind: 'user', rpcId: 'retry-1' },
      }),
      event(8, 'assistant/message', {
        turn: 2,
        step: 1,
        message: { content: [{ type: 'text', text: 'Retried answer' }] },
      }),
      event(9, 'turn/end', { turn: 2, reason: { kind: 'stop' } }),
    ])
    const first = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'retry-1',
      timeoutMs: 1_000,
    })
    expect(first).toMatchObject({ reason: 'completed', answer: 'Retried answer' })
    await h.host.prompt('caller', { sessionId, text: 'retry', requestId: 'retry-1' })
    const second = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'retry-1',
      timeoutMs: 1_000,
    })
    expect(second).toMatchObject({ reason: 'completed', answer: 'Retried answer' })

    await h.host.prompt('caller', { sessionId, text: 'big', requestId: 'big-event-1' })
    h.setEvents(sessionId, [event(20, 'big', { values: Array(200_000).fill(1) })])
    const big = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'big-event-1',
      afterSeq: 0,
      timeoutMs: 1_000,
      limit: 1,
    })
    expect(big.truncated).toBe(true)
    expect(JSON.stringify(big.events[0]).length).toBeLessThan(100_000)

    await h.host.prompt('caller', { sessionId, text: 'empty', requestId: 'empty-event-1' })
    h.setEvents(sessionId, [event(21, 'empty', { values: Array(100_000).fill('') })])
    const emptyValues = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'empty-event-1',
      afterSeq: 0,
      timeoutMs: 1_000,
      limit: 1,
    })
    expect(emptyValues.truncated).toBe(true)
    expect(JSON.stringify(emptyValues.events[0]).length).toBeLessThan(40_000)

    await h.host.prompt('caller', { sessionId, text: 'seq', requestId: 'seq-1' })
    h.setEvents(sessionId, [
      event(30, 'turn/start', { turn: 10 }),
      event(31, 'user/message', {
        id: 'u-seq',
        content: [{ type: 'text', text: 'seq' }],
        source: { kind: 'user', rpcId: 'seq-1' },
      }),
    ])
    h.setWait(async () => ({
      reason: 'timeout',
      state: { active: true, running: true, cursor: 31, queue: [], pendingInput: [] },
      output: { records: [], truncated: false },
    }))
    const firstWait = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'seq-1',
      timeoutMs: 1_000,
    })
    expect(firstWait).toMatchObject({ reason: 'timeout', cursor: 31 })
    const record = h.sessionRecords.get(sessionId)
    if (record === undefined) throw new Error('missing session')
    record.events = [
      ...record.events,
      event(32, 'assistant/message', {
        turn: 10,
        step: 1,
        message: { content: [{ type: 'text', text: 'final answer' }] },
      }),
      event(33, 'turn/end', { turn: 10, reason: { kind: 'stop' } }),
    ]
    h.setWait(async () => ({
      reason: 'idle',
      state: { active: true, running: false, cursor: 33, queue: [], pendingInput: [] },
      output: { records: [], truncated: false },
    }))
    const continued = await h.host.wait('caller', {
      sessionId,
      promptRequestId: 'seq-1',
      afterSeq: firstWait.cursor,
      timeoutMs: 1_000,
    })
    expect(continued).toMatchObject({ reason: 'completed', answer: 'final answer', cursor: 33 })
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

describe('SessionToolsHost disposal', () => {
  it('does not create a session when the authority is disposed after reservation', async () => {
    const h = makeHarness()
    const original = h.authority.reserveSpawn.bind(h.authority)
    vi.spyOn(h.authority, 'reserveSpawn').mockImplementation((input) => {
      const result = original(input)
      h.authority.dispose()
      return result
    })
    await expect(
      h.host.spawn('caller', { workspaceId: 'ws1', requestId: 'disposed-mid-spawn' }),
    ).rejects.toMatchObject({ code: 'session-service-unavailable' })
    expect(h.createdRequests).toEqual([])
  })

  it('settles the reservation without creating a session when cancelled after reservation', async () => {
    const h = makeHarness()
    const controller = new AbortController()
    const original = h.authority.reserveSpawn.bind(h.authority)
    vi.spyOn(h.authority, 'reserveSpawn').mockImplementation((input) => {
      const result = original(input)
      queueMicrotask(() => controller.abort())
      return result
    })
    await expect(
      h.host.spawn(
        'caller',
        { workspaceId: 'ws1', requestId: 'cancelled-mid-spawn' },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'cancelled' })
    expect(h.createdRequests).toEqual([])
    expect(h.authority.getGrant('caller')).toMatchObject({ totalSpawns: 0, reservedSpawns: 0 })
  })
})
