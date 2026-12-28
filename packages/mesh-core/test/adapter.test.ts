import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type AdapterCaller,
  type AdapterCallScope,
  type AdapterPromptContentPart,
  type AdapterSession,
  type AdapterSessionController,
  type AdapterSessionCreateRequest,
  type AdapterSessionEvent,
  type AdapterSessionSummary,
  type AdapterSessions,
  type AdapterStatus,
  type AdapterWorkspaceRegistry,
  NODE_ADAPTER_METHODS,
  NodeAdapter,
  type NodeAdapterOptions,
} from '../src/adapter.js'
import { policyFailure, policyOk } from '../src/policy.js'

class FakeSession implements AdapterSession {
  readonly header: AdapterSession['header']
  readonly events: AdapterSessionEvent[] = []
  constructor(
    readonly id: string,
    options: { origin?: 'subagent'; seeded?: boolean; cwd?: string } = {},
  ) {
    this.header = {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.seeded === undefined ? {} : { isSeeded: options.seeded }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    }
  }
  snapshotEvents(): readonly AdapterSessionEvent[] {
    return this.events
  }
}

class FakeSessions implements AdapterSessions {
  readonly map = new Map<string, FakeSession>()
  flushResult = true
  flushes = 0
  get(sessionId: string): AdapterSession | undefined {
    return this.map.get(sessionId)
  }
  async flush(_session: AdapterSession): Promise<boolean> {
    this.flushes += 1
    return this.flushResult
  }
}

class FakeController implements AdapterSessionController {
  rows: AdapterSessionSummary[] = []
  created: AdapterSessionCreateRequest[] = []
  prompts: {
    requestId: string
    sessionId: string
    content: readonly AdapterPromptContentPart[]
  }[] = []
  promptAttempts = 0
  cancels: string[] = []
  createCalls = 0
  createShouldFailAfterCreate = false
  failCancelAfterSuccess = false
  failCancelBefore = false
  constructor(
    private readonly sessions: FakeSessions,
    private readonly titles: Map<string, string>,
  ) {}
  async list(): Promise<{ items: AdapterSessionSummary[] }> {
    return { items: this.rows }
  }
  async prompt(request: {
    requestId: string
    sessionId: string
    mode: 'queue'
    content: readonly AdapterPromptContentPart[]
  }): Promise<{ accepted: true }> {
    this.promptAttempts += 1
    if (!this.prompts.some((item) => item.requestId === request.requestId)) {
      this.prompts.push({
        requestId: request.requestId,
        sessionId: request.sessionId,
        content: request.content,
      })
    }
    return { accepted: true }
  }
  cancel(request: { sessionId: string }): { accepted: true } {
    if (this.failCancelBefore) {
      this.failCancelBefore = false
      throw new Error('transport unavailable before cancel')
    }
    if (!this.sessions.map.has(request.sessionId)) {
      throw { code: 'session/not-found', message: 'session not found (not attached)' }
    }
    if (!this.cancels.includes(request.sessionId)) this.cancels.push(request.sessionId)
    if (this.failCancelAfterSuccess) {
      this.failCancelAfterSuccess = false
      throw new Error('lost cancel response')
    }
    return { accepted: true }
  }
  async create(request: AdapterSessionCreateRequest) {
    this.createCalls += 1
    const sessionId = request.sessionId ?? `generated-${this.createCalls}`
    this.created.push({ ...request, sessionId })
    const session = new FakeSession(sessionId)
    this.sessions.map.set(sessionId, session)
    this.titles.set(sessionId, 'Created session')
    this.rows.push({ sessionId, running: false, updatedAt: 1 })
    if (this.createShouldFailAfterCreate) {
      this.createShouldFailAfterCreate = false
      throw new Error('connection lost after create')
    }
    return { sessionId }
  }
}

const ownerCaller: AdapterCaller = { peerId: 'leader-1' }

function setup(overrides: Partial<NodeAdapterOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mesh-adapter-'))
  const statePath = join(dir, 'adapter.json')
  const sessions = new FakeSessions()
  const titles = new Map<string, string>()
  const controller = new FakeController(sessions, titles)
  const live = new FakeSession('live-1')
  sessions.map.set(live.id, live)
  titles.set(live.id, 'Live task')
  controller.rows.push({ sessionId: live.id, running: true, updatedAt: 2 })
  const cold = new FakeSession('cold-1')
  titles.set(cold.id, 'Old task')
  controller.rows.push({ sessionId: cold.id, running: false, updatedAt: 1 })
  const query = {
    async readSession(sessionId: string) {
      if (sessionId === cold.id) {
        return { session: { id: cold.id, isSeeded: false }, events: cold.events }
      }
      throw { code: 'SESSION_QUERY_SESSION_NOT_FOUND', message: 'not found' }
    },
    async readTitle(sessionId: string) {
      const title = titles.get(sessionId)
      return title === undefined ? undefined : { title }
    },
  }
  const workspaceRegistry: AdapterWorkspaceRegistry = {
    archivedSessionIds: [],
    list: () => [{ id: 'w1', title: 'Project', path: 'project' }],
  }
  const titlesService = {
    get: (session: AdapterSession) => ({ title: titles.get(session.id) ?? '' }),
  }
  const presetRegistry = {
    list: async () => [{ id: 'standard' }, { id: 'broken', broken: 'bad preset' }],
  }
  const make = (extra: Partial<NodeAdapterOptions> = {}) =>
    new NodeAdapter({
      nodeId: 'desk',
      label: 'Desk PC',
      statePath,
      controller,
      sessions,
      sessionTitle: titlesService,
      sessionQuery: query,
      workspaceRegistry,
      agentPresets: presetRegistry,
      ...overrides,
      ...extra,
    })
  return {
    dir,
    statePath,
    sessions,
    titles,
    controller,
    live,
    cold,
    query,
    workspaceRegistry,
    presetRegistry,
    make,
  }
}

describe('shared node adapter', () => {
  it('returns the same session id for a retried create without creating another session', async () => {
    const { make, controller, statePath } = setup()
    const adapter = make()
    const first = await adapter.create(ownerCaller, {
      requestId: 'create-1',
      workspaceId: 'w1',
      agentPreset: 'standard',
    })
    expect(controller.createCalls).toBe(1)
    expect(controller.created[0]).toMatchObject({
      workspaceId: 'w1',
      agentPreset: 'standard',
      sessionId: first.sessionId,
    })
    await expect(
      adapter.create(ownerCaller, {
        requestId: 'create-1',
        workspaceId: 'w1',
        agentPreset: 'standard',
      }),
    ).resolves.toEqual(first)
    expect(controller.createCalls).toBe(1)

    // A lost response leaves an attempted record with the deterministic id.
    controller.createShouldFailAfterCreate = true
    await expect(
      adapter.create(ownerCaller, { requestId: 'create-lost', workspaceId: 'w1' }),
    ).rejects.toThrow('connection lost')
    expect(controller.createCalls).toBe(2)
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
      commands: Record<string, { status: string; sessionId?: string }>
    }
    expect(Object.values(persisted.commands).some((item) => item.status === 'attempted')).toBe(true)
    const createdId = controller.created[1]?.sessionId

    // A restarted adapter completes the retry from the durable ledger.
    const restarted = make()
    const retried = await restarted.create(ownerCaller, {
      requestId: 'create-lost',
      workspaceId: 'w1',
    })
    expect(retried.sessionId).toBe(createdId)
    expect(controller.createCalls).toBe(2)

    // A completed record also survives another restart.
    await expect(
      make().create(ownerCaller, {
        requestId: 'create-1',
        workspaceId: 'w1',
        agentPreset: 'standard',
      }),
    ).resolves.toEqual(first)
    expect(controller.createCalls).toBe(2)
  })

  it('delivers a prompt at most once and returns the recorded outcome across retries and restart', async () => {
    const { make, controller, sessions } = setup()
    const adapter = make()
    await expect(
      adapter.prompt(ownerCaller, { requestId: 'p1', sessionId: 'live-1', text: 'continue' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    await expect(
      adapter.prompt(ownerCaller, { requestId: 'p1', sessionId: 'live-1', text: 'continue' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.promptAttempts).toBe(1)
    expect(controller.prompts).toHaveLength(1)

    // A durable flush must commit; DSH request-id dedup keeps delivery single.
    sessions.flushResult = false
    await expect(
      adapter.prompt(ownerCaller, { requestId: 'p2', sessionId: 'live-1', text: 'second' }),
    ).rejects.toThrow('flush did not commit')
    expect(controller.promptAttempts).toBe(2)
    expect(controller.prompts).toHaveLength(2)
    sessions.flushResult = true
    const restarted = make()
    await expect(
      restarted.prompt(ownerCaller, { requestId: 'p2', sessionId: 'live-1', text: 'second' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.promptAttempts).toBe(3)
    expect(controller.prompts).toHaveLength(2)
    await expect(
      restarted.prompt(ownerCaller, { requestId: 'p2', sessionId: 'live-1', text: 'second' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.promptAttempts).toBe(3)

    // A completed prompt record survives another restart without calling the controller.
    await expect(
      make().prompt(ownerCaller, { requestId: 'p1', sessionId: 'live-1', text: 'continue' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.promptAttempts).toBe(3)
  })

  it('keeps a late stop retry pinned to the observed run and never stops a later run', async () => {
    const { make, controller, live } = setup()
    const adapter = make()
    live.events.push({ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
    controller.failCancelAfterSuccess = true
    await expect(
      adapter.stopRun(ownerCaller, { requestId: 'stop-lost', sessionId: 'live-1' }),
    ).rejects.toThrow('lost cancel response')
    expect(controller.cancels).toEqual(['live-1'])
    live.events.push(
      { type: 'turn/end', seq: 2, time: 2, data: { turn: 1, reason: { kind: 'cancelled' } } },
      { type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } },
    )
    const restarted = make()
    await expect(
      restarted.stopRun(ownerCaller, { requestId: 'stop-lost', sessionId: 'live-1' }),
    ).resolves.toMatchObject({
      stopped: true,
      notice: 'Stop was already applied to the earlier turn.',
    })
    expect(controller.cancels).toEqual(['live-1'])
    await expect(
      restarted.stopRun(ownerCaller, { requestId: 'stop-lost', sessionId: 'live-1' }),
    ).resolves.toMatchObject({ stopped: true })
    expect(controller.cancels).toEqual(['live-1'])

    // A failed stop that observed no live turn never cancels a turn that starts later.
    const fresh = setup()
    fresh.controller.failCancelBefore = true
    await expect(
      fresh.make().stopRun(ownerCaller, { requestId: 'stop-none', sessionId: 'live-1' }),
    ).rejects.toThrow('transport unavailable before cancel')
    fresh.live.events.push({ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
    await expect(
      fresh.make().stopRun(ownerCaller, { requestId: 'stop-none', sessionId: 'live-1' }),
    ).resolves.toMatchObject({
      stopped: false,
      notice: 'The earlier stop request observed no live turn.',
    })
    expect(fresh.controller.cancels).toEqual([])
  })

  it('refuses unauthorized peers, callers and out-of-scope sessions before touching resources', async () => {
    const { make, controller } = setup({ allowedPeers: ['leader-1'] })
    const adapter = make()
    const intruder: AdapterCaller = { peerId: 'intruder' }
    await expect(
      adapter.create(intruder, { requestId: 'c1', workspaceId: 'w1' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(adapter.handle(intruder, NODE_ADAPTER_METHODS.status)).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(adapter.handle(intruder, 'node.v1.unknown')).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(controller.createCalls).toBe(0)

    const readOnly: AdapterCaller = { peerId: 'leader-1', operations: ['status', 'list'] }
    await expect(
      adapter.create(readOnly, { requestId: 'c2', workspaceId: 'w1' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(controller.createCalls).toBe(0)
    await expect(adapter.status(readOnly)).resolves.toMatchObject({ nodeId: 'desk' })

    await expect(adapter.status({ peerId: '' })).rejects.toMatchObject({ code: 'unauthenticated' })

    const limited: AdapterCaller = {
      peerId: 'leader-1',
      operations: ['prompt', 'stop', 'title', 'events'],
      sessionIds: ['other-session'],
    }
    await expect(
      adapter.prompt(limited, { requestId: 'p1', sessionId: 'live-1', text: 'hi' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      adapter.stopRun(limited, { requestId: 's1', sessionId: 'live-1' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(adapter.sessionTitle(limited, 'live-1')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(adapter.readEvents(limited, { sessionId: 'live-1' })).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(controller.prompts).toHaveLength(0)
    expect(controller.cancels).toEqual([])

    // A plugin authorizer runs before side effects and can admit once it allows.
    let allowed = false
    const scopes: AdapterCallScope[] = []
    const gated = setup({
      authorize: (scope) => {
        scopes.push(scope)
        return allowed ? policyOk() : policyFailure('policy-denied', 'denied by policy')
      },
    })
    const gatedAdapter = gated.make()
    await expect(
      gatedAdapter.create(ownerCaller, { requestId: 'c-gate', workspaceId: 'w1' }),
    ).rejects.toMatchObject({ code: 'policy-denied' })
    expect(gated.controller.createCalls).toBe(0)
    expect(scopes[0]).toMatchObject({
      operation: 'create',
      workspaceId: 'w1',
      caller: { peerId: 'leader-1' },
    })
    allowed = true
    await expect(
      gatedAdapter.create(ownerCaller, { requestId: 'c-gate', workspaceId: 'w1' }),
    ).resolves.toMatchObject({ sessionId: expect.any(String) })
    expect(gated.controller.createCalls).toBe(1)
  })

  it('enforces configured workspace roots and workspace/caller scope before resolving or creating', async () => {
    const { make, controller, sessions, dir } = setup()
    const allowedRoot = join(dir, 'workspace')
    const otherRoot = join(dir, 'other')
    mkdirSync(allowedRoot, { recursive: true })
    mkdirSync(otherRoot, { recursive: true })
    const adapter = make({
      workspaces: [
        { id: 'inside', title: 'Inside', path: join(allowedRoot, 'project') },
        { id: 'outside', title: 'Outside', path: join(otherRoot, 'project') },
      ],
      allowedWorkspaceRoots: [allowedRoot],
      agentPresets: { list: async () => [{ id: 'standard' }] },
    })
    const status = await adapter.status(ownerCaller)
    expect(status.workspaces.map((workspace) => workspace.id)).toEqual(['inside'])

    await expect(
      adapter.create(ownerCaller, { requestId: 'c-outside', workspaceId: 'outside' }),
    ).rejects.toMatchObject({ code: 'workspace-not-allowed' })
    await expect(
      adapter.create(ownerCaller, { requestId: 'c-path', cwd: join(otherRoot, 'project') }),
    ).rejects.toMatchObject({ code: 'workspace-not-allowed' })
    await expect(
      adapter.create(ownerCaller, { requestId: 'c-rel', cwd: 'project' }),
    ).rejects.toMatchObject({ code: 'workspace-not-allowed' })
    await expect(
      adapter.create(ownerCaller, {
        requestId: 'c-escape',
        cwd: join(allowedRoot, '..', 'other', 'project'),
      }),
    ).rejects.toMatchObject({ code: 'workspace-not-allowed' })
    await expect(
      adapter.create(ownerCaller, {
        requestId: 'c-both',
        workspaceId: 'inside',
        cwd: join(allowedRoot, 'project'),
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(adapter.create(ownerCaller, { requestId: 'c-none' })).rejects.toMatchObject({
      code: 'invalid-request',
    })
    await expect(
      adapter.create(ownerCaller, {
        requestId: 'c-preset',
        workspaceId: 'inside',
        agentPreset: 'missing',
      }),
    ).rejects.toMatchObject({ code: 'preset-not-allowed' })
    expect(controller.createCalls).toBe(0)

    const byId = await adapter.create(ownerCaller, {
      requestId: 'c-inside',
      workspaceId: 'inside',
      agentPreset: 'standard',
    })
    expect(controller.createCalls).toBe(1)
    expect(controller.created[0]).toMatchObject({
      workspaceId: 'inside',
      agentPreset: 'standard',
      sessionId: byId.sessionId,
    })
    await adapter.create(ownerCaller, {
      requestId: 'c-cwd',
      cwd: join(allowedRoot, 'nested', 'project'),
    })
    expect(controller.createCalls).toBe(2)
    expect(controller.created[1]).toMatchObject({
      cwd: join(allowedRoot, 'nested', 'project'),
    })

    const scopedCaller: AdapterCaller = { peerId: 'leader-1', workspaceIds: ['other-ws'] }
    await expect(
      adapter.create(scopedCaller, { requestId: 'c-scope', workspaceId: 'inside' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(controller.createCalls).toBe(2)

    // Sessions with a cwd outside the roots are refused before prompt/cancel/read.
    const outsideSession = new FakeSession('outside-1', { cwd: join(otherRoot, 'project') })
    sessions.map.set(outsideSession.id, outsideSession)
    controller.rows.push({ sessionId: outsideSession.id, running: false })
    await expect(
      adapter.prompt(ownerCaller, { requestId: 'p-outside', sessionId: 'outside-1', text: 'hi' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      adapter.stopRun(ownerCaller, { requestId: 's-outside', sessionId: 'outside-1' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(adapter.readEvents(ownerCaller, { sessionId: 'outside-1' })).rejects.toMatchObject(
      {
        code: 'forbidden',
      },
    )
    expect(controller.prompts).toHaveLength(0)
    expect(controller.cancels).toEqual([])
    const rows = await adapter.listSessions(ownerCaller)
    expect(rows.map((row) => row.sessionId)).not.toContain('outside-1')
  })

  it('refuses cold title and prompt outside allowed roots or caller workspace before controller access', async () => {
    const { make, controller, dir, titles } = setup()
    const allowedRoot = join(dir, 'allowed')
    const otherRoot = join(dir, 'other')
    mkdirSync(allowedRoot, { recursive: true })
    mkdirSync(otherRoot, { recursive: true })
    const workspaces = [
      { id: 'inside', title: 'Inside', path: join(allowedRoot, 'project') },
      { id: 'outside', title: 'Outside', path: join(otherRoot, 'project') },
    ]
    titles.set('cold-outside', 'Outside cold title')
    titles.set('cold-no-cwd', 'Unknown cwd title')
    titles.set('cold-inside', 'Inside cold title')
    let titleReads = 0
    const query = {
      async readSession(sessionId: string) {
        if (sessionId === 'cold-outside') {
          return {
            session: { id: sessionId, isSeeded: false, cwd: join(otherRoot, 'project') },
            events: [],
          }
        }
        if (sessionId === 'cold-no-cwd') {
          return { session: { id: sessionId, isSeeded: false }, events: [] }
        }
        if (sessionId === 'cold-inside') {
          return {
            session: { id: sessionId, isSeeded: false, cwd: join(allowedRoot, 'project') },
            events: [],
          }
        }
        throw { code: 'SESSION_QUERY_SESSION_NOT_FOUND', message: 'not found' }
      },
      async readTitle(sessionId: string) {
        titleReads += 1
        const title = titles.get(sessionId)
        return title === undefined ? undefined : { title }
      },
    }
    const adapter = make({
      sessionQuery: query,
      allowedWorkspaceRoots: [allowedRoot],
      workspaces,
    })
    await expect(adapter.sessionTitle(ownerCaller, 'cold-outside')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(
      adapter.prompt(ownerCaller, {
        requestId: 'p-outside',
        sessionId: 'cold-outside',
        text: 'hi',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(adapter.sessionTitle(ownerCaller, 'cold-no-cwd')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(
      adapter.prompt(ownerCaller, { requestId: 'p-no-cwd', sessionId: 'cold-no-cwd', text: 'hi' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(titleReads).toBe(0)
    expect(controller.promptAttempts).toBe(0)

    titleReads = 0
    const scopedCaller: AdapterCaller = { peerId: 'leader-1', workspaceIds: ['outside'] }
    const scopedAdapter = make({ sessionQuery: query, workspaces })
    await expect(scopedAdapter.sessionTitle(scopedCaller, 'cold-inside')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(
      scopedAdapter.prompt(scopedCaller, {
        requestId: 'p-scope',
        sessionId: 'cold-inside',
        text: 'hi',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(titleReads).toBe(0)
    expect(controller.promptAttempts).toBe(0)
  })

  it('advertises only supported operations, configured workspaces, presets, capacity and limits', async () => {
    const { make, dir } = setup()
    const workspacePath = join(dir, 'alpha')
    const adapter = make({
      nodeId: 'node-7',
      label: 'Worker 7',
      workspaces: [{ id: 'w-a', title: 'Alpha', path: workspacePath }],
      agentPresets: {
        list: async () => [{ id: 'standard' }, { id: 'broken', broken: 'bad' }, { id: 'research' }],
      },
      capacity: {
        maxConcurrentRuns: 4,
        activeRuns: 1,
        resourceSlots: [{ id: 'gpu', capacity: 1, available: 0, labels: ['cuda'] }],
      },
      limits: { maxPromptCharacters: 9000, maxPromptBytes: 12000, maxEventRead: 25 },
      operations: ['create', 'prompt', 'list'],
    })
    await expect(adapter.status(ownerCaller)).resolves.toEqual({
      protocolVersion: 1,
      nodeId: 'node-7',
      label: 'Worker 7',
      operations: ['status', 'list', 'create', 'prompt'],
      workspaces: [{ id: 'w-a', title: 'Alpha', path: workspacePath }],
      presets: ['standard', 'research'],
      capacity: {
        maxConcurrentRuns: 4,
        activeRuns: 1,
        availableRuns: 3,
        resourceSlots: [{ id: 'gpu', capacity: 1, available: 0, labels: ['cuda'] }],
      },
      limits: { maxPromptCharacters: 9000, maxPromptBytes: 12000, maxEventRead: 25 },
    })
    await expect(
      adapter.stopRun(ownerCaller, { requestId: 'stop-disabled', sessionId: 'live-1' }),
    ).rejects.toMatchObject({ code: 'operation-not-supported' })

    const listOnlyController: AdapterSessionController = {
      list: async () => ({ items: [] }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
    }
    const limited = await make({ controller: listOnlyController }).status(ownerCaller)
    expect(limited.operations).not.toContain('create')
    expect(limited.operations).toContain('prompt')
    expect(limited.operations).toContain('events')
  })

  it('applies configured request-size limits without inheriting a 4096-character prompt limit', async () => {
    const { make, controller } = setup()
    const unbounded = make()
    await expect(
      unbounded.prompt(ownerCaller, {
        requestId: 'long-default',
        sessionId: 'live-1',
        text: 'x'.repeat(5000),
      }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.prompts).toHaveLength(1)
    const status = await unbounded.status(ownerCaller)
    expect(status.limits.maxPromptCharacters).toBeUndefined()
    expect(status.limits.maxPromptBytes).toBeUndefined()

    const limited = make({ limits: { maxPromptCharacters: 12000 } })
    await expect(
      limited.prompt(ownerCaller, {
        requestId: 'over-chars',
        sessionId: 'live-1',
        text: 'y'.repeat(12001),
      }),
    ).resolves.toEqual({
      accepted: true,
      outcome: 'rejected',
      notice: 'The prompt text must contain at most 12000 characters.',
    })
    expect(controller.prompts).toHaveLength(1)
    await expect(
      limited.prompt(ownerCaller, {
        requestId: 'under-chars',
        sessionId: 'live-1',
        text: 'y'.repeat(12000),
      }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.prompts).toHaveLength(2)

    const byteLimited = make({ limits: { maxPromptBytes: 4 } })
    await expect(
      byteLimited.prompt(ownerCaller, {
        requestId: 'over-bytes',
        sessionId: 'live-1',
        text: 'ééé',
      }),
    ).resolves.toMatchObject({ accepted: true, outcome: 'rejected' })
    await expect(
      byteLimited.prompt(ownerCaller, {
        requestId: 'under-bytes',
        sessionId: 'live-1',
        text: 'éé',
      }),
    ).resolves.toMatchObject({ accepted: true, outcome: 'delivered' })
    expect(controller.prompts).toHaveLength(3)

    const source = readFileSync(new URL('../src/adapter.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('4096')
    expect(source).not.toMatch(/telegram/i)
  })

  it('serves session list, titles and bounded authorized event history', async () => {
    const { make, live, cold } = setup()
    const adapter = make({ limits: { maxEventRead: 3 } })
    for (let seq = 1; seq <= 5; seq += 1) {
      live.events.push({ type: 'assistant/message', seq, time: seq, data: { seq } })
    }
    cold.events.push({ type: 'assistant/message', seq: 1, time: 1, data: {} })
    await expect(adapter.listSessions(ownerCaller)).resolves.toEqual([
      { sessionId: 'live-1', title: 'Live task', running: true, archived: false },
      { sessionId: 'cold-1', title: 'Old task', running: false, archived: false },
    ])
    await expect(adapter.sessionTitle(ownerCaller, 'live-1')).resolves.toEqual({
      title: 'Live task',
    })
    await expect(adapter.sessionTitle(ownerCaller, 'cold-1')).resolves.toEqual({
      title: 'Old task',
    })
    await expect(adapter.sessionTitle(ownerCaller, 'missing')).resolves.toEqual({})

    const latest = await adapter.readEvents(ownerCaller, { sessionId: 'live-1', limit: 10 })
    expect(latest.events.map((event) => event.seq)).toEqual([3, 4, 5])
    expect(latest.truncated).toBe(true)
    const next = await adapter.readEvents(ownerCaller, {
      sessionId: 'live-1',
      afterSeq: 1,
      limit: 2,
    })
    expect(next.events.map((event) => event.seq)).toEqual([2, 3])
    expect(next.truncated).toBe(true)
    const tail = await adapter.readEvents(ownerCaller, {
      sessionId: 'live-1',
      afterSeq: 3,
      limit: 2,
    })
    expect(tail.events.map((event) => event.seq)).toEqual([4, 5])
    expect(tail.truncated).toBe(false)
    const coldEvents = await adapter.readEvents(ownerCaller, { sessionId: 'cold-1' })
    expect(coldEvents.events.map((event) => event.seq)).toEqual([1])
    expect(coldEvents.truncated).toBe(false)
    await expect(adapter.readEvents(ownerCaller, { sessionId: 'missing' })).rejects.toMatchObject({
      code: 'session-not-found',
    })

    const scoped: AdapterCaller = { peerId: 'leader-1', sessionIds: ['live-1'] }
    const rows = await adapter.listSessions(scoped)
    expect(rows.map((row) => row.sessionId)).toEqual(['live-1'])
    await expect(adapter.readEvents(scoped, { sessionId: 'cold-1' })).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('serves versioned methods through handle and rolls back a failed ledger write', async () => {
    const { make, controller } = setup()
    const adapter = make()
    const status = (await adapter.handle(ownerCaller, NODE_ADAPTER_METHODS.status)) as AdapterStatus
    expect(status.protocolVersion).toBe(1)
    await expect(adapter.handle(ownerCaller, 'status')).rejects.toMatchObject({
      code: 'unknown-method',
    })
    const created = (await adapter.handle(ownerCaller, NODE_ADAPTER_METHODS.create, {
      requestId: 'handle-create',
      workspaceId: 'w1',
    })) as { sessionId: string }
    expect(created.sessionId).toBeDefined()
    expect(controller.createCalls).toBe(1)
    const listed = (await adapter.handle(ownerCaller, NODE_ADAPTER_METHODS.list)) as {
      sessions: readonly { sessionId: string }[]
    }
    expect(listed.sessions.some((row) => row.sessionId === created.sessionId)).toBe(true)
    await expect(
      adapter.handle(ownerCaller, NODE_ADAPTER_METHODS.title, { sessionId: 'live-1' }),
    ).resolves.toEqual({ title: 'Live task' })
    await expect(
      adapter.handle(ownerCaller, NODE_ADAPTER_METHODS.prompt, {
        requestId: 'handle-prompt',
        sessionId: 'live-1',
        text: 'hi',
      }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })

    // A durable ledger write failure happens before the controller create runs.
    const broken = setup()
    rmSync(broken.statePath, { force: true })
    mkdirSync(broken.statePath)
    const brokenAdapter = broken.make()
    await expect(brokenAdapter.create(ownerCaller, { requestId: 'ledger-down' })).rejects.toThrow()
    expect(broken.controller.createCalls).toBe(0)
    rmSync(broken.statePath, { recursive: true, force: true })
    const recovered = broken.make()
    await expect(
      recovered.create(ownerCaller, { requestId: 'ledger-down' }),
    ).resolves.toMatchObject({ sessionId: expect.any(String) })
    expect(broken.controller.createCalls).toBe(1)
  })
})
