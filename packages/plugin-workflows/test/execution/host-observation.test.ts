import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/host/index.ts'

type Listener = (...args: unknown[]) => unknown

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-session-review-host-'))
  cleanups.push(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }),
  )
  return directory
}

interface FakeAgentHandle {
  readonly agent: Record<string, unknown>
  readonly events: unknown[]
  readonly steered: unknown[]
  readonly setStatus: (value: string) => void
}

function fakeHost(workspace: string) {
  process.env.DSH_WORKFLOWS_HOST_KEY = 'b'.repeat(64)
  const listeners = new Map<string, Listener[]>()
  const agentListeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const routes: Array<{ path: string; fetch(request: Request): Promise<Response> }> = []
  const agents: Array<Record<string, unknown>> = []
  const runtimeRef: { current?: unknown } = {}

  const makeAgent = (
    sessionId: string,
    origin: string,
    parentSession: string | undefined,
    events: unknown[],
    steered: unknown[],
    initialStatus: string,
  ): FakeAgentHandle => {
    let status = initialStatus
    const agent: Record<string, unknown> = {
      id: sessionId,
      session: {
        id: sessionId,
        header: {
          origin,
          cwd: workspace,
          ...(parentSession === undefined ? {} : { parentSession }),
        },
        snapshotEvents: () => events,
        on: () => () => {},
      },
      options: {},
      ctx: {
        on: (name: string, listener: Listener): (() => void) => {
          const list = agentListeners.get(name) ?? []
          list.push(listener)
          agentListeners.set(name, list)
          return () => {}
        },
      },
      steer: (message: unknown) => {
        steered.push(message)
      },
      cancel: () => {},
      inbox: { remove: () => true },
    }
    Object.defineProperty(agent, 'status', {
      enumerable: true,
      get: () => status,
      set: (value: string) => {
        status = value
      },
    })
    agents.push(agent)
    return {
      agent,
      events,
      steered,
      setStatus: (value: string) => {
        status = value
      },
    }
  }

  const root = makeAgent('session-1', 'root', undefined, [], [], 'running')
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agents.find((entry) => entry.id === id),
          list: () => agents,
        }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') return { watch: async () => async () => {} }
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: { path: string; fetch(request: Request): Promise<Response> }) => {
              routes.push(route)
              return () => {}
            },
          },
        }
      }
      if (name === 'tools') return { get: () => undefined, register: () => () => undefined }
      if (name === 'subagents') return runtimeRef.current
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'commands') return { register: () => () => {} }
      if (name === 'delegationRulesStatus') {
        return {
          workflowOwned: false,
          specReview: true,
          taskProgress: true,
          laneFanout: true,
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
  }

  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'tools/pre-execute') {
      const [payload, finalNext] = args
      let next: () => unknown = finalNext as () => unknown
      for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return next()
    }
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  const emitAgent = async (name: string, ...args: unknown[]): Promise<unknown> => {
    let result: unknown
    for (const listener of agentListeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  cleanups.push(() => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.()
      } catch {
        // teardown is best-effort
      }
    }
  })
  return {
    ctx,
    root,
    rootAgent: root.agent,
    agents,
    makeAgent,
    provided,
    routes,
    emit,
    emitAgent,
    runtimeRef,
    dispose: () => {
      for (let index = disposers.length - 1; index >= 0; index -= 1) {
        try {
          disposers.splice(index, 1)[0]?.()
        } catch {
          // teardown is best-effort
        }
      }
    },
  }
}

interface HostReviewService {
  observeSessionPrompt(input: Record<string, unknown>): Promise<{ ok: boolean }>
  recordSessionActivity(input: Record<string, unknown>): Promise<void>
  recordOwnerEvent(event: Record<string, unknown>): Promise<{ status: string }>
  reconcileNow(workspace: string): Promise<void>
  stopSession(workspace: string, sessionId: string, reason?: string): Promise<void>
  snapshotState(workspace: string): Promise<{
    sessionReviews?: {
      sessions: Record<
        string,
        {
          childDelegation?: string
          delegationSource?: string
          role?: string
          parentSessionId?: string
          rootSessionId?: string
          activeMs?: number
          due?: boolean
          ownerRequest?: string
          obligations?: readonly { id: string; description: string; status: string }[]
        }
      >
      history: Record<string, readonly string[]>
      reviews: Record<
        string,
        {
          status?: string
          routeKind?: string
          error?: string
          treeSessionIds?: readonly string[]
          coveredSessionIds?: readonly string[]
          actionIds?: readonly string[]
        }
      >
      actions: Record<string, { status?: string; delivery?: string; blockedReason?: string }>
    }
    authorizations: Record<string, unknown>
    executions: Record<string, unknown>
  }>
}

function executionOf(host: ReturnType<typeof fakeHost>): HostReviewService {
  return host.provided.get('workflowsExecution') as HostReviewService
}

function enableHost(host: ReturnType<typeof fakeHost>, config: Record<string, unknown> = {}): void {
  apply(
    host.ctx as never,
    {
      continuousExecution: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      sessionReview: { enabled: true, activeIntervalMinutes: 30 },
      ...config,
    } as never,
  )
}

function reviewRuntime(onStart?: (childId: string, parentId: string) => void) {
  const starts: Array<Record<string, unknown>> = []
  const prompts: string[] = []
  let sequence = 0
  const runtime = {
    config: { maxActiveSubagents: { get: () => 8 } },
    getProvider: (provider: string) =>
      provider === 'spawn'
        ? {
            id: 'spawn',
            name: 'spawn',
            capabilities: {
              agentOptions: true,
              agentPreset: false,
              outputSchema: false,
              depthLimit: false,
            },
          }
        : undefined,
    interrupt: () => undefined,
    startActivation: async (spec: Record<string, unknown>) => {
      starts.push(spec)
      const blocks = Array.isArray(spec.prompt) ? (spec.prompt as Array<{ text?: string }>) : []
      const prompt = blocks.map((block) => block.text ?? '').join('\n')
      prompts.push(prompt)
      sequence += 1
      const childId = 'assess-child-' + String(sequence)
      const parent = spec.parent as { id?: string } | undefined
      onStart?.(childId, String(parent?.id ?? ''))
      const frozenStart = prompt.indexOf('Frozen input:\n')
      const frozenEnd = prompt.indexOf('\nReturn one JSON object', frozenStart)
      const shapeStart = prompt.indexOf('exact shape:\n')
      const frozen =
        frozenStart >= 0 && frozenEnd > frozenStart
          ? (JSON.parse(prompt.slice(frozenStart + 'Frozen input:\n'.length, frozenEnd)) as {
              rootSessionId: string
              sessions: Array<{ sessionId: string }>
              obligations: Array<{ id: string }>
            })
          : undefined
      const shape =
        shapeStart >= 0
          ? (JSON.parse(prompt.slice(shapeStart + 'exact shape:\n'.length)) as {
              reviewId: string
              inputDigest: string
            })
          : undefined
      const result =
        frozen !== undefined && shape !== undefined
          ? {
              reviewId: shape.reviewId,
              inputDigest: shape.inputDigest,
              summary: 'Reviewed the full tree and found an actionable plan issue.',
              coveredSessionIds: frozen.sessions.map((session) => session.sessionId),
              obligations: frozen.obligations.map((obligation) => ({
                id: obligation.id,
                status: 'covered',
                evidence: ['verified tree evidence'],
              })),
              findings: [
                {
                  severity: 'high',
                  title: 'Plan needs parallel lane',
                  description: 'An independent ready lane can run now.',
                  evidence: ['tree evidence'],
                  owner: 'lead',
                  suggestedAction: 'Start the independent lane and record the result.',
                },
              ],
              actions: [],
              bottlenecks: [],
              usage: { inputTokens: 80, outputTokens: 20, unknown: false },
            }
          : {}
      return {
        childId,
        name: childId,
        messageId: 'message-' + String(sequence),
        dispose: async () => undefined,
        result: Promise.resolve({
          output: [{ type: 'text', text: JSON.stringify(result) }],
          stopReason: 'completed',
        }),
      }
    },
  }
  return { runtime, starts, prompts }
}

async function waitForState(
  service: HostReviewService,
  workspace: string,
  predicate: (state: Awaited<ReturnType<HostReviewService['snapshotState']>>) => boolean,
  attempts = 150,
): Promise<Awaited<ReturnType<HostReviewService['snapshotState']>>> {
  let state = await service.snapshotState(workspace)
  for (let attempt = 0; attempt < attempts && !predicate(state); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15))
    state = await service.snapshotState(workspace)
  }
  return state
}

const REVIEWERS = { flash: { provider: 'spawn', model: 'deepseek-flash' } } as const

describe('session execution review Host observation', () => {
  it('observes ordinary Russian and English prompts through the Host pre-step without write authority', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    enableHost(host)
    host.root.events.push({
      type: 'user/message',
      seq: 1,
      data: {
        turn: 1,
        source: { kind: 'user' },
        text: 'Сделай обзор документации и исправь замечания',
      },
    })
    host.root.events.push({
      type: 'user/message',
      seq: 2,
      data: { turn: 1, source: { kind: 'user' }, text: 'Implement release notes and tests' },
    })
    await host.emit(
      'agent/pre-step',
      { agent: host.root.agent, turn: 1, step: 1, messages: [] },
      async () => ({ kind: 'continue' }),
    )
    const service = executionOf(host)
    const state = await waitForState(service, workspace, (current) => {
      const session = current.sessionReviews?.sessions['session-1']
      return (
        session?.ownerRequest?.includes('Implement release notes and tests') === true &&
        (session.obligations?.length ?? 0) >= 2
      )
    })
    const session = state.sessionReviews?.sessions['session-1']
    expect(session?.role).toBe('root')
    expect(session?.ownerRequest).toContain('Implement release notes and tests')
    const descriptions = (session?.obligations ?? []).map((obligation) => obligation.description)
    expect(descriptions).toContain('Сделай обзор документации и исправь замечания')
    expect(descriptions).toContain('Implement release notes and tests')
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
  })

  it('tracks manual and automatic subagents in the session tree and excludes reviewer children', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = new Date('2026-12-21T00:30:00Z').getTime()
    vi.setSystemTime(start)
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    const fake = reviewRuntime((childId) => {
      void host.emitAgent('subagent/start', {
        id: childId,
        runId: 'run-' + childId,
        provider: 'spawn',
        parentSessionId: 'session-1',
        local: true,
      })
    })
    host.runtimeRef.current = fake.runtime
    enableHost(host, { reviewers: REVIEWERS })
    const service = executionOf(host)
    await service.observeSessionPrompt({
      workspaceId: workspace,
      sessionId: 'session-1',
      ownerRequest: 'Deliver outcomes A and B',
      obligations: [
        { id: 'root-A', description: 'Outcome A' },
        { id: 'root-B', description: 'Outcome B' },
      ],
    })
    const manual = host.makeAgent('child-manual', 'subagent', 'session-1', [], [], 'running')
    await host.emit(
      'agent/pre-step',
      { agent: manual.agent, turn: 1, step: 1, messages: [] },
      async () => ({ kind: 'continue' }),
    )
    await host.emitAgent('subagent/start', {
      id: 'child-auto',
      runId: 'run-auto',
      provider: 'spawn',
      parentSessionId: 'session-1',
      local: true,
    })
    let state = await waitForState(
      service,
      workspace,
      (current) =>
        current.sessionReviews?.sessions['child-auto'] !== undefined &&
        current.sessionReviews?.sessions['child-manual'] !== undefined,
    )
    for (const childId of ['child-manual', 'child-auto']) {
      expect(state.sessionReviews?.sessions[childId]).toMatchObject({
        role: 'subagent',
        rootSessionId: 'session-1',
        parentSessionId: 'session-1',
      })
    }
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
    vi.setSystemTime(start + 30 * 60_000)
    await service.recordSessionActivity({ workspaceId: workspace, sessionId: 'session-1' })
    await service.reconcileNow(workspace)
    expect(fake.starts).toHaveLength(1)
    const reviewSpec = fake.starts[0] ?? {}
    expect(reviewSpec.parent).toBe(host.rootAgent)
    state = await service.snapshotState(workspace)
    expect(state.sessionReviews?.sessions['assess-child-1']).toBeUndefined()
    const history = state.sessionReviews?.history['session-1'] ?? []
    expect(history).toHaveLength(1)
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.status).toBe('validated')
    expect(record?.treeSessionIds).toHaveLength(3)
    expect(record?.treeSessionIds).toEqual(
      expect.arrayContaining(['session-1', 'child-manual', 'child-auto']),
    )
    expect(record?.treeSessionIds).not.toContain('assess-child-1')
    expect(record?.coveredSessionIds).toEqual(
      expect.arrayContaining(['session-1', 'child-manual', 'child-auto']),
    )
    expect(record?.coveredSessionIds).not.toContain('assess-child-1')
  })

  it('delivers one bounded non-owner Host steer to a running lead, suppresses completed sessions and stop', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = new Date('2026-12-21T00:00:00Z').getTime()
    vi.setSystemTime(start)
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    const fake = reviewRuntime()
    host.runtimeRef.current = fake.runtime
    enableHost(host, { reviewers: REVIEWERS })
    const service = executionOf(host)
    await service.observeSessionPrompt({
      workspaceId: workspace,
      sessionId: 'session-1',
      ownerRequest: 'Implement outcomes A and B',
      obligations: [
        { id: 'ob-a', description: 'Outcome A' },
        { id: 'ob-b', description: 'Outcome B' },
      ],
    })
    await service.recordSessionActivity({ workspaceId: workspace, sessionId: 'session-1' })
    vi.setSystemTime(start + 30 * 60_000)
    await service.recordSessionActivity({ workspaceId: workspace, sessionId: 'session-1' })
    await service.reconcileNow(workspace)
    expect(fake.starts).toHaveLength(1)
    const spec = fake.starts[0] ?? {}
    expect(spec).toMatchObject({
      readOnly: true,
      reviewAuthority: false,
      delegation: 'none',
      maxDepth: 0,
      toolFilter: { allow: [] },
    })
    expect(spec.agentOptions).toMatchObject({
      provider: 'spawn',
      model: 'deepseek-flash',
      maxTokens: 4096,
    })
    expect(fake.prompts[0]).toContain('Do not edit files')
    expect(host.root.steered).toHaveLength(1)
    const message = host.root.steered[0] as {
      role: string
      content: Array<{ text?: string }>
      source: { kind: string; reviewId?: string }
    }
    expect(message.role).toBe('user')
    expect(message.source.kind).toBe('workflows-session-review')
    expect(message.source.kind).not.toBe('user')
    const text = (message.content ?? []).map((block) => block.text ?? '').join('\n')
    expect(text).toContain('Plan needs parallel lane')
    expect(text.length).toBeLessThanOrEqual(2_000)

    let state = await service.snapshotState(workspace)
    const firstHistory = state.sessionReviews?.history['session-1'] ?? []
    expect(firstHistory).toHaveLength(1)
    const firstRecord = state.sessionReviews?.reviews[firstHistory[0] ?? '']
    expect(firstRecord?.status).toBe('validated')
    expect(firstRecord?.treeSessionIds).toEqual(['session-1'])
    expect(firstRecord?.coveredSessionIds).toEqual(['session-1'])

    host.root.setStatus('completed')
    vi.setSystemTime(start + 60 * 60_000)
    await service.recordSessionActivity({ workspaceId: workspace, sessionId: 'session-1' })
    await service.reconcileNow(workspace)
    expect(host.root.steered).toHaveLength(1)
    state = await service.snapshotState(workspace)
    const secondHistory = state.sessionReviews?.history['session-1'] ?? []
    expect(secondHistory).toHaveLength(2)
    const secondRecord = state.sessionReviews?.reviews[secondHistory[1] ?? '']
    const secondActions = (secondRecord?.actionIds ?? []).map(
      (id) => state.sessionReviews?.actions[id],
    )
    expect(secondActions.some((action) => action?.status === 'blocked')).toBe(true)

    host.root.setStatus('running')
    const controller = new AbortController()
    controller.abort()
    await host.emit('agent/turn-stopping', {
      agent: host.root.agent,
      turn: 1,
      signal: controller.signal,
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    state = await service.snapshotState(workspace)
    expect(state.sessionReviews?.sessions['session-1']?.due).toBe(false)
    const startsAtStop = fake.starts.length
    const recordIdsAtStop = new Set(Object.keys(state.sessionReviews?.reviews ?? {}))
    vi.setSystemTime(start + 180 * 60_000)
    await service.recordSessionActivity({ workspaceId: workspace, sessionId: 'session-1' })
    await service.reconcileNow(workspace)
    expect(fake.starts.length).toBe(startsAtStop)
    expect(host.root.steered).toHaveLength(1)
    state = await service.snapshotState(workspace)
    for (const id of recordIdsAtStop) {
      expect(state.sessionReviews?.reviews[id]).toBeDefined()
    }
  })

  it('keeps a forbidden-delegation ordinary prompt unregistered and persists lead-only routing across restart without child launches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = new Date('2026-12-21T01:00:00Z').getTime()
    vi.setSystemTime(start)
    const workspace = await tempWorkspace()
    const firstHost = fakeHost(workspace)
    const firstRuntime = reviewRuntime()
    firstHost.runtimeRef.current = firstRuntime.runtime
    enableHost(firstHost, { reviewers: REVIEWERS })
    const first = executionOf(firstHost)
    const intake = await first.recordOwnerEvent({
      eventId: 'ordinary-forbidden',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-forbidden',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      text: 'Implement the ordinary request without a slash command',
      childDelegation: 'forbidden',
    })
    expect(intake.status).toBe('ignored')
    let state = await first.snapshotState(workspace)
    expect(state.sessionReviews?.sessions['root-forbidden']).toMatchObject({
      childDelegation: 'forbidden',
      delegationSource: 'direct_owner_event',
      rootSessionId: 'root-forbidden',
    })
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
    await first.recordSessionActivity({ workspaceId: workspace, sessionId: 'root-forbidden' })
    vi.setSystemTime(start + 20 * 60_000)
    await first.recordSessionActivity({ workspaceId: workspace, sessionId: 'root-forbidden' })
    await firstHost.dispose()

    vi.setSystemTime(start + 30 * 60_000)
    const secondHost = fakeHost(workspace)
    const secondRuntime = reviewRuntime()
    secondHost.runtimeRef.current = secondRuntime.runtime
    enableHost(secondHost, { reviewers: REVIEWERS })
    const second = executionOf(secondHost)
    await second.recordSessionActivity({ workspaceId: workspace, sessionId: 'root-forbidden' })
    vi.setSystemTime(start + 40 * 60_000)
    await second.recordSessionActivity({ workspaceId: workspace, sessionId: 'root-forbidden' })
    await second.reconcileNow(workspace)
    state = await second.snapshotState(workspace)
    expect(state.sessionReviews?.sessions['root-forbidden']?.childDelegation).toBe('forbidden')
    expect(firstRuntime.starts).toHaveLength(0)
    expect(secondRuntime.starts).toHaveLength(0)
    const history = state.sessionReviews?.history['root-forbidden'] ?? []
    expect(history).toHaveLength(1)
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.routeKind).toBe('lead_read_only')
    expect(record?.error ?? '').toContain('no child was launched')
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
  })
})
