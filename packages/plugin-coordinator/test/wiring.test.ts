import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, type CoordinatorToolDefinition, type FetchRouteLike } from '../src/host/index.ts'
import {
  FakeAgent,
  FakeAgentDefaultModel,
  FakeAgents,
  FakeSessionTitle,
  FakeStorageDomain,
  FakeSubagents,
  FakeTokenMeter,
  FakeWorkingDirectory,
  FakeWorkspaceRegistry,
} from './host-harness.ts'

/**
 * The production wiring: apply opens the durable board, registers the tool,
 * listens for coordinator turn outcomes, and serves the Session-ID route. A
 * Host missing the board service stays inert.
 */

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
})

interface Mounted {
  readonly ctx: Context
  readonly agents: FakeAgents
  readonly storage: FakeStorageDomain
  readonly tool?: CoordinatorToolDefinition
  readonly route?: FetchRouteLike
}

function emitSessionEvent(ctx: Context, session: FakeAgent['session'], event: unknown): void {
  ;(ctx.emit as unknown as (name: string, session: unknown, event: unknown) => void)(
    'session/event',
    session,
    event,
  )
}

async function mount(
  options: { readonly withStorage?: boolean; readonly config?: unknown } = {},
): Promise<Mounted> {
  const ctx = new Context()
  contexts.push(ctx)
  const agents = new FakeAgents()
  const storage = new FakeStorageDomain()
  const tools: CoordinatorToolDefinition[] = []
  const routes: FetchRouteLike[] = []
  const services: Record<string, unknown> = {
    agents,
    agentDefaultModel: new FakeAgentDefaultModel(),
    subagents: new FakeSubagents(agents),
    workingDirectory: new FakeWorkingDirectory(),
    workspaceRegistry: new FakeWorkspaceRegistry(),
    sessionTitle: new FakeSessionTitle(),
    tokenMeter: new FakeTokenMeter(),
    tools: {
      register(definition: CoordinatorToolDefinition) {
        tools.push(definition)
        return () => undefined
      },
    },
    connection: {
      fetch: {
        register(route: FetchRouteLike) {
          routes.push(route)
          return () => undefined
        },
      },
    },
  }
  if (options.withStorage !== false) services.storageDomain = storage
  for (const [name, value] of Object.entries(services)) {
    ctx.provide(name as never, value as never)
  }
  await apply(ctx, options.config)
  return {
    ctx,
    agents,
    storage,
    ...(tools[0] === undefined ? {} : { tool: tools[0] }),
    ...(routes[0] === undefined ? {} : { route: routes[0] }),
  }
}

async function firstCoordinator(mounted: Mounted): Promise<FakeAgent> {
  const a = mounted.agents.add(new FakeAgent('root-a'))
  mounted.agents.add(new FakeAgent('root-b'))
  await mounted.tool?.execute(
    { action: 'escalate', question: 'Who builds?', resource: 'parser' },
    { agent: a, signal: new AbortController().signal },
  )
  const coordinator = [...mounted.agents.live.values()].find(
    (agent) => agent.session.id !== 'root-a' && agent.session.id !== 'root-b',
  )
  if (coordinator === undefined) throw new Error('the coordinator was not created')
  return coordinator
}

describe('coordinator Host wiring', () => {
  it('registers the tool and serves only current coordinator IDs on the read route', async () => {
    const mounted = await mount()
    expect(mounted.tool?.name).toBe('coordinator')
    expect(mounted.route?.path).toBe('/api/coordinator/sessions')
    const coordinator = await firstCoordinator(mounted)
    const route = mounted.route
    if (route === undefined) throw new Error('the read route was not registered')
    const response = await route.fetch(
      new Request(
        `http://host/api/coordinator/sessions?sessions=root-a,${coordinator.session.id},root-b`,
      ),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ coordinators: [coordinator.session.id] })
    const refused = await route.fetch(
      new Request('http://host/api/coordinator/sessions', { method: 'POST' }),
    )
    expect(refused.status).toBe(405)
  })

  it('counts coordinator turn failures from the Session event stream', async () => {
    const mounted = await mount()
    const coordinator = await firstCoordinator(mounted)
    const stored = (): unknown =>
      mounted.storage.units
        .get('dsh-studio-coordinator')
        ?.tables.get('managers')
        ?.get(coordinator.session.id)
    emitSessionEvent(mounted.ctx, coordinator.session, {
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'error' } },
    })
    await vi.waitFor(() => {
      expect(stored()).toMatchObject({ failures: 1 })
    })
    emitSessionEvent(mounted.ctx, coordinator.session, {
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    })
    await vi.waitFor(() => {
      expect(stored()).toMatchObject({ failures: 0 })
    })
  })

  it('stays inert without the durable-board service', async () => {
    const mounted = await mount({ withStorage: false })
    expect(mounted.tool).toBeUndefined()
    expect(mounted.route).toBeUndefined()
  })
})
