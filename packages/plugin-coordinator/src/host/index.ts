import type { Context } from '@deepseek-ai/cordis'
import {
  type Board,
  Board as BoardClass,
  DEFAULT_HOST_ID,
  legacyProfileHostId,
  profileHostId,
  type StorageServiceLike,
} from './board.js'
import { Config, type CoordinatorConfig, resolveConfig } from './config.js'
import {
  type AgentDefaultModelLike,
  type AgentServiceLike,
  type Coordinator,
  Coordinator as CoordinatorLifecycle,
  coordinatorAction,
  type DecisionInput,
  type EscalationInput,
  type HostAgentLike,
  type SessionTitleLike,
  type SubagentServiceLike,
  type TokenMeterLike,
  type WorkingDirectoryLike,
  type WorkspaceRegistryLike,
} from './lifecycle.js'
import {
  COORDINATOR_SESSIONS_PATH,
  coordinatorIdsFor,
  MAX_LOOKUP_SESSIONS,
} from './session-lookup.js'

/**
 * Workspace session coordinator, Host half: one ordinary pinned root Session
 * per workspace generation decides escalated coordination questions from a
 * durable board. The plugin records and delivers every outcome; the users mark
 * lives in the Client half.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-coordinator'

/** Services the coordinator depends on; a Host without them stays inert. */
export const inject = [
  'agents',
  'agentDefaultModel',
  'subagents',
  'workingDirectory',
  'workspaceRegistry',
  'sessionTitle',
  'tokenMeter',
  'tools',
  'storageDomain',
  'std:timer',
]

export { Config }

/** The tool that escalates a question and publishes a decision. */
export const COORDINATOR_TOOL = 'coordinator'

/** Deadline and deferred-rotation evaluation cadence. */
const TICK_MS = 60_000

/** Every method the shared Fetch carrier dispatches so a non-GET reaches the guard. */
const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** The Host Connection Fetch registry seam. */
interface ConnectionServiceLike {
  readonly fetch?: {
    register(route: FetchRouteLike): () => void
  }
}

/** One exact Fetch route of the Host Connection service. */
export interface FetchRouteLike {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

/** The narrow Host context surface the plugin uses. */
interface HostContext {
  get(name: string): unknown
  on(event: string, listener: (...args: never[]) => void): () => void
  effect(callback: () => () => void): () => void
  setInterval?(callback: () => void, delay: number): () => void
  logger?: { warn?(message: string): void }
}

/** The Host tool registry seam. */
interface ToolRegistryLike {
  register(definition: CoordinatorToolDefinition): () => void
}

/** The services one coordinator Host needs. */
export interface CoordinatorHostServices {
  readonly agents: AgentServiceLike
  readonly agentDefaultModel: AgentDefaultModelLike
  readonly subagents: SubagentServiceLike
  readonly workingDirectory: WorkingDirectoryLike
  readonly workspaceRegistry: WorkspaceRegistryLike
  readonly sessionTitle: SessionTitleLike
  readonly tokenMeter: TokenMeterLike
  readonly storageDomain: StorageServiceLike
}

/** The Host services plus the tool registry the plugin mounts into. */
interface ApplyServices extends CoordinatorHostServices {
  readonly tools: ToolRegistryLike
}

export interface CoordinatorHostOptions extends CoordinatorHostServices {
  readonly config: CoordinatorConfig
  readonly now: () => number
  /** Stable Host profile identity; omitted uses the default identity. */
  readonly hostId?: string
  /** The identity the earlier build derived from `DSH_PROFILE`, for board migration. */
  readonly legacyHostId?: string
  readonly log?: (message: string) => void
}

/** The opened durable board and the lifecycle that drives it. */
export interface CoordinatorHost {
  readonly board: Board
  readonly coordinator: Coordinator
}

/**
 * Open the durable board and build the lifecycle. Exported so the Host wiring
 * and the tests drive the same rules; the plugin's `apply` is the production
 * caller.
 */
export async function openCoordinatorHost(
  options: CoordinatorHostOptions,
): Promise<CoordinatorHost> {
  const hostId = options.hostId ?? DEFAULT_HOST_ID
  const legacyHostId = options.legacyHostId ?? hostId
  const board = await BoardClass.open(options.storageDomain, hostId, legacyHostId)
  const coordinator = new CoordinatorLifecycle({
    board,
    config: options.config,
    agents: options.agents,
    agentDefaultModel: options.agentDefaultModel,
    subagents: options.subagents,
    workingDirectory: options.workingDirectory,
    workspaceRegistry: options.workspaceRegistry,
    sessionTitle: options.sessionTitle,
    tokenMeter: options.tokenMeter,
    now: options.now,
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  // A manager already live when the plugin loads (an ordinary chat resumed it
  // before the row mounted) gets its role and guard before it can be handed work.
  for (const agent of options.agents.list()) {
    await coordinator.adopt(agent).catch((error: unknown) => {
      options.log?.(
        `coordinator: the pending outcome of ${agent.session.id} could not be delivered (${error instanceof Error ? error.message : String(error)})`,
      )
    })
  }
  return { board, coordinator }
}

/** The tool registration shape the Host tool registry accepts. */
export interface CoordinatorToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly unknown[]
  }
  execute(
    args: unknown,
    exec: { readonly agent?: HostAgentLike; readonly signal: AbortSignal },
  ): Promise<unknown>
}

/** The tool's canonical one-text output. */
const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
}

/** Read one optional string argument without trusting the caller. */
function argument(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`coordinator: ${name} must be a non-empty string`)
  }
  return value
}

/** Build the escalation and decision tool over one opened coordinator Host. */
export function coordinatorToolDefinition(coordinator: Coordinator): CoordinatorToolDefinition {
  return {
    name: COORDINATOR_TOOL,
    description:
      'Workspace coordination. `escalate` asks the workspace coordinator for an advisory decision with the other running roots in the same workspace and Host; only those roots qualify as peers, and coordinator managers are excluded. Escalation returns `no peers` when no other running root qualifies. Only the escalating root becomes a claimant for the resource. Pass the question and an optional resource name, and continue working; the outcome arrives later as a coordination notice. `decide` is the coordinator publishing one recorded outcome for an open topic: pass the topicId, an optional holder that is already a claimant or current holder, and a short outcome. The plugin records the holder but does not block other roots from acting. A decision never authorizes a destructive action.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['escalate', 'decide'],
          description:
            'Whether a root escalates a question or the coordinator publishes a decision.',
        },
        question: {
          type: 'string',
          description: 'The coordination question to settle; required for `escalate`.',
        },
        resource: {
          type: 'string',
          description: 'The resource the question disputes, when there is one.',
        },
        topicId: {
          type: 'string',
          description: 'The open topic the coordinator is settling; required for `decide`.',
        },
        holder: {
          type: 'string',
          description: 'The root that keeps a disputed resource; omitted means the status quo.',
        },
        outcome: {
          type: 'string',
          description: 'The short recorded outcome the plugin delivers to the participating roots.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => {
        const record =
          typeof value === 'object' && value !== null ? (value as { text?: unknown }) : undefined
        const text = typeof record?.text === 'string' ? record.text : ''
        return [{ type: 'text' as const, text }]
      },
    },
    execute: async (args, exec) => {
      const agent = exec.agent
      if (agent === undefined) throw new Error('coordinator requires a calling agent')
      const action = coordinatorAction(args)
      if (action === undefined) {
        throw new Error('coordinator: action must be "escalate" or "decide"')
      }
      const value =
        typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
      if (action === 'escalate') {
        const resource = argument(value.resource, 'resource')
        const input: EscalationInput = {
          question: typeof value.question === 'string' ? value.question : '',
          ...(resource === undefined ? {} : { resource }),
        }
        const outcome = await coordinator.escalate(agent, input)
        return { text: outcome.text }
      }
      const holder = argument(value.holder, 'holder')
      const outcome = argument(value.outcome, 'outcome')
      const input: DecisionInput = {
        topicId: typeof value.topicId === 'string' ? value.topicId : '',
        ...(holder === undefined ? {} : { holder }),
        ...(outcome === undefined ? {} : { outcome }),
      }
      const decision = await coordinator.decide(agent, input)
      return { text: decision.text }
    },
  }
}

/** Build the read-only Client lookup route over one opened coordinator Host. */
export function coordinatorLookupRoute(coordinator: Coordinator): FetchRouteLike {
  return {
    path: COORDINATOR_SESSIONS_PATH,
    methods: ROUTE_METHODS,
    requestBody: 'buffered',
    fetch: async (request: Request): Promise<Response> => {
      if (request.method !== 'GET') {
        return Response.json(
          { error: `method ${request.method} is not allowed; use GET` },
          { status: 405, headers: { allow: 'GET' } },
        )
      }
      const url = new URL(request.url)
      const requested = (url.searchParams.get('sessions') ?? '')
        .split(',')
        .filter((id) => id !== '')
        .slice(0, MAX_LOOKUP_SESSIONS)
      return Response.json(
        { coordinators: coordinatorIdsFor(requested, coordinator.currentManagerIds()) },
        { headers: { 'cache-control': 'no-store' } },
      )
    },
  }
}

/** Probe every required service; `undefined` means the plugin stays inert. */
function hostServices(ctx: HostContext): ApplyServices | undefined {
  const agents = ctx.get('agents') as AgentServiceLike | undefined
  const agentDefaultModel = ctx.get('agentDefaultModel') as AgentDefaultModelLike | undefined
  const subagents = ctx.get('subagents') as SubagentServiceLike | undefined
  const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryLike | undefined
  const workspaceRegistry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const sessionTitle = ctx.get('sessionTitle') as SessionTitleLike | undefined
  const tokenMeter = ctx.get('tokenMeter') as TokenMeterLike | undefined
  const storageDomain = ctx.get('storageDomain') as StorageServiceLike | undefined
  const tools = ctx.get('tools') as ToolRegistryLike | undefined
  if (
    agents === undefined ||
    typeof agents.get !== 'function' ||
    typeof agents.list !== 'function' ||
    typeof agents.create !== 'function' ||
    typeof agents.resume !== 'function' ||
    typeof agents.turnBoundaryOf !== 'function' ||
    agentDefaultModel === undefined ||
    typeof agentDefaultModel.currentSelection !== 'function' ||
    subagents === undefined ||
    typeof subagents.rootOf !== 'function' ||
    workingDirectory === undefined ||
    typeof workingDirectory.get !== 'function' ||
    workspaceRegistry === undefined ||
    typeof workspaceRegistry.pinSession !== 'function' ||
    sessionTitle === undefined ||
    typeof sessionTitle.rename !== 'function' ||
    tokenMeter === undefined ||
    typeof tokenMeter.contextPressure !== 'function' ||
    storageDomain === undefined ||
    typeof storageDomain.open !== 'function' ||
    tools === undefined ||
    typeof tools.register !== 'function'
  ) {
    return undefined
  }
  return {
    agents,
    agentDefaultModel,
    subagents,
    workingDirectory,
    workspaceRegistry,
    sessionTitle,
    tokenMeter,
    storageDomain,
    tools,
  }
}

/**
 * Mount the Host half: open the durable board, register the escalation and
 * decision tool, install the deadline timer, listen for coordinator turn
 * outcomes, and serve the Client's Session-ID lookup route.
 */
export async function apply(rawCtx: Context, config?: unknown): Promise<void> {
  const ctx = rawCtx as unknown as HostContext
  const services = hostServices(ctx)
  if (services === undefined) return
  const resolved: CoordinatorConfig = resolveConfig(config)
  // The launcher's profile names this Host: two profiles sharing one storage
  // home must not see each other's board, and DSH_PROFILE is not authoritative.
  // That variable is still the exact identity the earlier build used, so it
  // identifies a board that build left without an owner marker.
  const profile = ctx.get('profileContext') as { readonly name?: unknown } | undefined
  const { tools, ...hostServicesOnly } = services
  let host: CoordinatorHost
  try {
    host = await openCoordinatorHost({
      ...hostServicesOnly,
      config: resolved,
      now: () => Date.now(),
      hostId: profileHostId(profile),
      legacyHostId: legacyProfileHostId(process.env),
      log: (message) => ctx.logger?.warn?.(message),
    })
  } catch (error) {
    ctx.logger?.warn?.(
      `coordinator: the durable board could not open (${error instanceof Error ? error.message : String(error)})`,
    )
    return
  }
  const { board, coordinator } = host
  ctx.effect(() => () => {
    void board.close()
  })

  // A manager resumed by ordinary chat arrives as a new Agent: compose its
  // coordinator role and guard here, before it can be handed a topic.
  ctx.on('agent/created', ((payload: { agent?: HostAgentLike }) => {
    if (payload.agent === undefined) return
    void coordinator.adopt(payload.agent).catch((error: unknown) => {
      ctx.logger?.warn?.(
        `coordinator: the pending outcome of ${payload.agent?.session.id ?? 'a Session'} could not be delivered (${error instanceof Error ? error.message : String(error)})`,
      )
    })
  }) as (...args: never[]) => void)

  tools.register(coordinatorToolDefinition(coordinator))

  // A coordinator turn outcome feeds the consecutive-failure threshold.
  ctx.on('session/event', ((session: unknown, event: unknown) => {
    const sessionId =
      typeof session === 'object' && session !== null ? (session as { id?: unknown }).id : undefined
    if (typeof sessionId !== 'string' || !coordinator.isCoordinator(sessionId)) return
    if (typeof event !== 'object' || event === null) return
    const record = event as { type?: unknown; data?: { reason?: { kind?: unknown } } }
    if (record.type !== 'turn/end') return
    const failed = record.data?.reason?.kind === 'error'
    void coordinator.recordTurnResult(sessionId, failed).catch((error: unknown) => {
      ctx.logger?.warn?.(
        `coordinator: the turn outcome of ${sessionId} could not be recorded (${error instanceof Error ? error.message : String(error)})`,
      )
    })
  }) as (...args: never[]) => void)

  // The timer settles unanswered deadlines and deferred quiet rotations.
  ctx.effect(() => {
    if (typeof ctx.setInterval !== 'function') return () => undefined
    return ctx.setInterval(() => {
      void coordinator.evaluate().catch((error: unknown) => {
        ctx.logger?.warn?.(
          `coordinator: the deadline evaluation failed (${error instanceof Error ? error.message : String(error)})`,
        )
      })
    }, TICK_MS)
  })

  // The Client half identifies coordinator rows by Session ID through this route.
  const connection = ctx.get('connection') as ConnectionServiceLike | undefined
  if (connection?.fetch === undefined) return
  const route = coordinatorLookupRoute(coordinator)
  ctx.effect(() =>
    (connection.fetch as NonNullable<ConnectionServiceLike['fetch']>).register(route),
  )
}
