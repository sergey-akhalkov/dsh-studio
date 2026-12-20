import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boardDomainName, legacyBoardDomainName } from '../src/host/board.ts'
import { apply, type CoordinatorToolDefinition, type FetchRouteLike } from '../src/host/index.ts'
import { COORDINATOR_QUESTION_REFUSAL } from '../src/host/scope.ts'
import {
  FakeAgent,
  FakeAgentDefaultModel,
  FakeAgents,
  FakeScope,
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
  options: {
    readonly withStorage?: boolean
    readonly config?: unknown
    readonly storage?: FakeStorageDomain
    readonly agents?: FakeAgents
    readonly profileName?: string
  } = {},
): Promise<Mounted> {
  const ctx = new Context()
  contexts.push(ctx)
  const agents = options.agents ?? new FakeAgents()
  const storage = options.storage ?? new FakeStorageDomain()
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
  if (options.profileName !== undefined) services.profileContext = { name: options.profileName }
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

/** The coordinator IDs the Host's read route reports for some candidate Sessions. */
async function coordinatorsOf(mounted: Mounted, sessionIds: readonly string[]): Promise<string[]> {
  const route = mounted.route
  if (route === undefined) throw new Error('the read route was not registered')
  const response = await route.fetch(
    new Request(
      `http://host/api/coordinator/sessions?sessions=${encodeURIComponent(sessionIds.join(','))}`,
    ),
  )
  const body = (await response.json()) as { coordinators: string[] }
  return body.coordinators
}

function textOf(message: { content: readonly unknown[] } | undefined): string {
  return (message?.content ?? [])
    .map((block) =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as { text: unknown }).text)
        : '',
    )
    .join('')
}

async function firstCoordinator(mounted: Mounted): Promise<FakeAgent> {
  const a = mounted.agents.add(new FakeAgent('root-a'))
  mounted.agents.add(new FakeAgent('root-b', 'running'))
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
    const stored = (): unknown => {
      for (const unit of mounted.storage.units.values()) {
        const managers = unit.tables.get('managers')
        if (managers?.has(coordinator.session.id) === true) {
          return managers.get(coordinator.session.id)
        }
      }
      return undefined
    }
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

  it('composes a manager resumed by ordinary chat from the agent/created event', async () => {
    const mounted = await mount()
    const coordinator = await firstCoordinator(mounted)
    // The stock chat reopened the manager outside the plugin: it is live again
    // with a fresh scope that has no coordinator composition.
    mounted.agents.live.delete(coordinator.session.id)
    const revived = new FakeAgent(coordinator.session.id)
    const scope = new FakeScope()
    revived.ctx = scope
    mounted.agents.add(revived)
    ;(mounted.ctx.emit as unknown as (name: string, payload: unknown) => void)('agent/created', {
      agent: revived,
    })
    expect(scope.guardDenial('ask_user_question')).toBe(COORDINATOR_QUESTION_REFUSAL)
    expect(scope.boardText()).toContain(coordinator.session.id)
  })

  it('isolates desktop and web profiles through apply without a supplied hostId', async () => {
    const storage = new FakeStorageDomain()
    const desktop = await mount({ storage, profileName: 'desktop' })
    const desktopManager = (await firstCoordinator(desktop)).session.id
    const web = await mount({ storage, profileName: 'web' })
    const webManager = (await firstCoordinator(web)).session.id

    expect(webManager).not.toBe(desktopManager)
    expect(storage.units.has(boardDomainName('desktop'))).toBe(true)
    expect(storage.units.has(boardDomainName('web'))).toBe(true)
    // The legacy candidates may be opened as empty sources, but neither profile
    // stores a manager in the default-identity legacy board.
    expect(
      storage.units.get(legacyBoardDomainName('default'))?.tables.get('managers')?.size ?? 0,
    ).toBe(0)
    // Neither profile counts the other profile's coordinator as its own.
    expect(await coordinatorsOf(web, [desktopManager, webManager])).toEqual([webManager])
    expect(await coordinatorsOf(desktop, [desktopManager, webManager])).toEqual([desktopManager])

    // Each profile restarts into its own persisted domain.
    await desktop.ctx.fiber.dispose().catch(() => undefined)
    const desktopRestarted = await mount({ storage, profileName: 'desktop' })
    expect(await coordinatorsOf(desktopRestarted, [desktopManager])).toEqual([desktopManager])
    await web.ctx.fiber.dispose().catch(() => undefined)
    const webRestarted = await mount({ storage, profileName: 'web' })
    expect(await coordinatorsOf(webRestarted, [webManager])).toEqual([webManager])
    expect(await coordinatorsOf(webRestarted, [desktopManager])).toEqual([])
  })

  it('keeps the question and settles it unavailable when no coordinator can be created', async () => {
    const mounted = await mount()
    const a = mounted.agents.add(new FakeAgent('root-a'))
    const b = mounted.agents.add(new FakeAgent('root-b', 'running'))
    mounted.agents.createFailure = 'the coordinator route is gone'
    const result = (await mounted.tool?.execute(
      { action: 'escalate', question: 'Who builds the parser?', resource: 'parser' },
      { agent: a, signal: new AbortController().signal },
    )) as { text: string } | undefined
    expect(result).toBeDefined()
    expect(Object.keys(result ?? {})).toEqual(['text'])
    expect(result?.text).toContain('unavailable')
    expect(mounted.agents.created).toHaveLength(0)
    const topics = [...mounted.storage.units.values()].flatMap((unit) => [
      ...(unit.tables.get('topics')?.values() ?? []),
    ])
    expect(topics).toHaveLength(1)
    expect(topics[0]).toMatchObject({
      question: 'Who builds the parser?',
      participants: ['root-a', 'root-b'],
      status: 'closed',
      reason: 'unavailable',
    })
    const topicId = (topics[0] as { id: string }).id
    expect(result?.text).toContain(topicId)
    expect(a.injections).toHaveLength(0)
    expect(a.followups).toHaveLength(1)
    expect(textOf(a.followups[0])).toContain('settled by fallback')
    expect(textOf(a.followups[0])).toContain('unavailable')
    expect(b.followups).toHaveLength(0)
    expect(b.injections).toHaveLength(1)
    expect(textOf(b.injections[0])).toContain('settled by fallback')
    expect(textOf(b.injections[0])).toContain('unavailable')
    expect(textOf(b.injections[0])).not.toContain('opened for')
  })

  it('keeps an idle peer fallback outcome pending without a wake or deliveredAt', async () => {
    const mounted = await mount()
    const a = mounted.agents.add(new FakeAgent('root-a'))
    const b = mounted.agents.add(new FakeAgent('root-b', 'running'))
    mounted.agents.createFailure = 'the coordinator route is gone'
    const gate = mounted.storage.pausePutOnce('topics')
    const pending = mounted.tool?.execute(
      { action: 'escalate', question: 'Who builds the parser?', resource: 'parser' },
      { agent: a, signal: new AbortController().signal },
    ) as Promise<{ text: string }> | undefined
    await gate.reached
    b.status = 'idle'
    gate.release()
    const result = await pending
    expect(result?.text).toContain('unavailable')
    const topics = [...mounted.storage.units.values()].flatMap((unit) => [
      ...(unit.tables.get('topics')?.values() ?? []),
    ]) as Array<{ id: string; participants: string[]; status: string; reason?: string }>
    expect(topics).toHaveLength(1)
    expect(topics[0]).toMatchObject({
      participants: ['root-a', 'root-b'],
      status: 'closed',
      reason: 'unavailable',
    })
    const topicId = topics[0]?.id ?? ''
    expect(result?.text).toContain(topicId)
    const deliveries = [...mounted.storage.units.values()].flatMap((unit) => [
      ...(unit.tables.get('deliveries')?.values() ?? []),
    ]) as Array<{ topicId: string; sessionId: string; deliveredAt?: number }>
    const peerDelivery = deliveries.find(
      (delivery) => delivery.topicId === topicId && delivery.sessionId === 'root-b',
    )
    expect(peerDelivery).toBeDefined()
    expect(peerDelivery?.deliveredAt).toBeUndefined()
    expect(b.injections).toHaveLength(0)
    expect(b.followups).toHaveLength(0)
    expect(b.notices()).toHaveLength(0)
    expect(a.followups).toHaveLength(1)
    expect(textOf(a.followups[0])).toContain('settled by fallback')
  })

  it('stays inert without the durable-board service', async () => {
    const mounted = await mount({ withStorage: false })
    expect(mounted.tool).toBeUndefined()
    expect(mounted.route).toBeUndefined()
  })
})
