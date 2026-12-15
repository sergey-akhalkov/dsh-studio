import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HEALTH_ROUTE, RUNS_ROUTE } from '../../src/host/api.ts'
import { apply } from '../../src/host/index.ts'

type Listener = (...args: unknown[]) => unknown

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-execution-host-'))
  cleanups.push(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }),
  )
  return directory
}

function fakeHost(workspace: string) {
  process.env.DSH_WORKFLOWS_HOST_KEY = 'b'.repeat(64)
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const routes: Array<{ path: string; fetch(request: Request): Promise<Response> }> = []
  const tools: Record<string, unknown> = {
    get: () => undefined,
    register: () => () => undefined,
  }
  const agent: Record<string, unknown> = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root', cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inbox: { remove: () => true },
  }
  const agents = [agent]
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
      if (name === 'tools') return tools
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
  cleanups.push(() => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.()
      } catch {
        // teardown is best-effort
      }
    }
  })
  return { ctx, agent, provided, routes, emit }
}

describe('continuous execution Host integration', () => {
  it('wires the managed completion guard into goal completion without task-review', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, 'openspec', 'changes', 'alpha'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'alpha', 'tasks.md'),
      '## 1. Alpha\n- [ ] 1.1 Alpha task\n',
      'utf8',
    )
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
    )
    const execution = host.provided.get('workflowsExecution') as {
      recordOwnerEvent(event: Record<string, unknown>): Promise<{ status: string }>
    }
    const intake = await execution.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    const decision = (await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-complete',
        name: 'update_goal',
        arguments: { action: 'complete' },
      },
      async () => ({ kind: 'continue' }),
    )) as { kind?: string; reason?: string } | undefined
    expect(decision?.kind).toBe('deny')
    expect(decision?.reason).toContain('managed completion refused')
  })

  it('serves a populated read-only execution panel through HEALTH_ROUTE', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, 'openspec', 'changes', 'alpha'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'alpha', 'tasks.md'),
      '## 1. Alpha\n- [ ] 1.1 Alpha task\n',
      'utf8',
    )
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
    )
    const execution = host.provided.get('workflowsExecution') as {
      recordOwnerEvent(event: Record<string, unknown>): Promise<{ status: string }>
    }
    expect(
      (
        await execution.recordOwnerEvent({
          eventId: 'event-1',
          sourceKind: 'direct_owner_event',
          rootSessionId: 'session-1',
          originTurn: 1,
          workspaceId: workspace,
          repositoryId: workspace,
          scope: { kind: 'changes', changes: ['alpha'] },
        })
      ).status,
    ).toBe('authorized')
    const file = join(workspace, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const before = await readFile(file, 'utf8')
    const route = host.routes.find((entry) => entry.path === HEALTH_ROUTE)
    expect(route).toBeDefined()
    const response = await route?.fetch(
      new Request(`http://localhost${HEALTH_ROUTE}?session=session-1`),
    )
    expect(response?.status).toBe(200)
    const body = (await response?.json()) as {
      execution?: { availability: string; executions: { total: number } }
    }
    expect(body.execution?.availability).toBe('available')
    expect(body.execution?.executions.total).toBe(1)
    expect(await readFile(file, 'utf8')).toBe(before)
    const runsRoute = host.routes.find((entry) => entry.path === RUNS_ROUTE)
    expect(runsRoute).toBeDefined()
    const runsResponse = await runsRoute?.fetch(
      new Request(`http://localhost${RUNS_ROUTE}?session=session-1`),
    )
    expect(runsResponse?.status).toBe(200)
    const runsBody = (await runsResponse?.json()) as {
      runs?: Array<{ id: string; source?: string }>
    }
    expect(runsBody.runs?.some((row) => row.source === 'execution')).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(before)
  })
})
