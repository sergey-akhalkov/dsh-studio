import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type {
  Board,
  ClaimRecord,
  DecisionRecord,
  ManagerRecord,
  MessageRecord,
  StorageDomainLike,
  StorageServiceLike,
  StorageTableLike,
  TopicRecord,
} from '../src/host/board.ts'
import type { CoordinatorConfig } from '../src/host/config.ts'
import { type CoordinatorHost, openCoordinatorHost } from '../src/host/index.ts'
import type {
  AgentRouteOptions,
  Coordinator,
  HostAgentLike,
  HostSessionLike,
} from '../src/host/lifecycle.ts'
import type { CoordinatorScope } from '../src/host/scope.ts'

/**
 * The Host harness: real lifecycle and board logic over in-memory storage and
 * fake Session services, with a controlled clock. Every rule under test is the
 * same code that runs against the live DSH services.
 */

export const WORKSPACE = '/work/repo'
export const OTHER_WORKSPACE = '/work/other'

/** A fixed wall-clock start; tests advance it explicitly. */
export const START = 1_800_000_000_000

export class FakeAgent implements HostAgentLike {
  readonly session: HostSessionLike
  status: 'idle' | 'running'
  ctx?: FakeScope
  readonly followups: UserMessage[] = []
  readonly injections: UserMessage[] = []
  /** The messages this Agent's next turn starts with, as the Session's input. */
  readonly inputs: UserMessage[] = []

  constructor(
    sessionId: string,
    status: 'idle' | 'running' = 'idle',
    header?: HostSessionLike['header'],
  ) {
    this.session = { id: sessionId, ...(header === undefined ? {} : { header }) }
    this.status = status
  }

  followup(message: UserMessage): void {
    this.followups.push(message)
    this.inputs.push(message)
  }

  inject(message: UserMessage): void {
    this.injections.push(message)
  }

  /** One user-authored chat message, as the stock chat delivers it to the next turn. */
  user(text: string): UserMessage {
    const message = {
      id: `user-${String(this.inputs.length)}`,
      role: 'user',
      content: [{ type: 'text' as const, text }],
    } as unknown as UserMessage
    this.inputs.push(message)
    return message
  }

  /** Consume the next turn's input, like the first step of a turn does. */
  takeTurnInput(): UserMessage[] {
    return this.inputs.splice(0)
  }

  /** Every delivered notice, whichever delivery path the agent's status chose. */
  notices(): UserMessage[] {
    return [...this.followups, ...this.injections]
  }
}

export class FakeScope implements CoordinatorScope {
  readonly contexts: Array<{ name: string; order: number; text: () => string }> = []
  readonly guards: Array<(execution: { name: string }) => string | undefined> = []

  readonly systemPrompt = {
    context: (context: { name: string; order: number; text: () => string }): void => {
      this.contexts.push(context)
    },
  }

  readonly tools = {
    guard: (guard: (execution: { name: string }) => string | undefined): void => {
      this.guards.push(guard)
    },
  }

  boardText(): string {
    return this.contexts.map((context) => context.text()).join('\n')
  }

  guardDenial(tool: string): string | undefined {
    for (const guard of this.guards) {
      const denial = guard({ name: tool })
      if (denial !== undefined) return denial
    }
    return undefined
  }
}

interface AgentRecord {
  readonly agent: FakeAgent
  readonly setup: FakeScope | undefined
  readonly meta: { readonly cwd?: string } | undefined
  readonly agentOptions: AgentRouteOptions | undefined
}

export class FakeAgents {
  readonly live = new Map<string, FakeAgent>()
  readonly created: AgentRecord[] = []
  readonly resumed: string[] = []
  readonly scopes = new Map<string, FakeScope>()
  readonly turns = new Map<string, number>()
  createFailure: string | undefined
  resumeFailure: string | undefined
  nextStatus: 'idle' | 'running' = 'idle'

  add(agent: FakeAgent): FakeAgent {
    this.live.set(agent.session.id, agent)
    return agent
  }

  get(sessionId: string): FakeAgent | undefined {
    return this.live.get(sessionId)
  }

  list(): FakeAgent[] {
    return [...this.live.values()]
  }

  turnBoundaryOf(session: HostSessionLike): { lastTurn: number } {
    return { lastTurn: this.turns.get(session.id) ?? 0 }
  }

  async create(options: {
    sessionId: string
    meta?: { cwd?: string }
    agentOptions?: AgentRouteOptions
    setup?: (scope: CoordinatorScope) => void
  }): Promise<{ agent: FakeAgent }> {
    if (this.createFailure !== undefined) throw new Error(this.createFailure)
    const agent = new FakeAgent(options.sessionId, this.nextStatus)
    let setup: FakeScope | undefined
    if (options.setup !== undefined) {
      setup = new FakeScope()
      options.setup(setup)
      agent.ctx = setup
      this.scopes.set(options.sessionId, setup)
    }
    this.live.set(options.sessionId, agent)
    this.created.push({ agent, setup, meta: options.meta, agentOptions: options.agentOptions })
    return { agent }
  }

  async resume(options: {
    resumeSessionId: string
    agentOptions?: AgentRouteOptions
    setup?: (scope: CoordinatorScope) => void
  }): Promise<{ agent: FakeAgent }> {
    if (this.resumeFailure !== undefined) throw new Error(this.resumeFailure)
    const agent = this.live.get(options.resumeSessionId) ?? new FakeAgent(options.resumeSessionId)
    if (options.setup !== undefined) {
      const scope = new FakeScope()
      options.setup(scope)
      agent.ctx = scope
      this.scopes.set(options.resumeSessionId, scope)
    }
    this.live.set(options.resumeSessionId, agent)
    this.resumed.push(options.resumeSessionId)
    return { agent }
  }
}

export class FakeSubagents {
  readonly roots = new Map<string, string>()

  constructor(private readonly agents: FakeAgents) {}

  rootOf(caller: HostAgentLike): HostAgentLike {
    const rootId = this.roots.get(caller.session.id)
    if (rootId === undefined) return caller
    return this.agents.get(rootId) ?? caller
  }
}

export class FakeWorkingDirectory {
  readonly directories = new Map<string, string>()

  get(session: HostSessionLike): string {
    return this.directories.get(session.id) ?? WORKSPACE
  }

  set(sessionId: string, directory: string): void {
    this.directories.set(sessionId, directory)
  }
}

export class FakeWorkspaceRegistry {
  archivedSessionIds: string[] = []
  readonly pinned: string[] = []
  pinFailure: string | undefined

  async pinSession(sessionId: string): Promise<void> {
    if (this.pinFailure !== undefined) throw new Error(this.pinFailure)
    this.pinned.push(sessionId)
  }
}

export class FakeSessionTitle {
  readonly titles = new Map<string, string>()

  rename(session: HostSessionLike, title: string): { title: string } {
    this.titles.set(session.id, title)
    return { title }
  }
}

export class FakeTokenMeter {
  readonly pressure = new Map<string, { pressureTokens: number; contextWindow: number }>()

  contextPressure(session: HostSessionLike): { pressureTokens: number; contextWindow: number } {
    return this.pressure.get(session.id) ?? { pressureTokens: 0, contextWindow: 100_000 }
  }

  /** Set a 0..1 ratio on one Session. */
  setRatio(sessionId: string, ratio: number): void {
    this.pressure.set(sessionId, { pressureTokens: ratio * 100_000, contextWindow: 100_000 })
  }
}

/** The Host's default model selection. */
export class FakeAgentDefaultModel {
  selection: { provider: string; model: string; reasoningEffort?: string } = {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  }

  currentSelection(): { provider: string; model: string; reasoningEffort?: string } {
    return this.selection
  }
}

interface UnitRecord {
  readonly tables: Map<string, Map<string, unknown>>
}

/** A storage write gate: the test releases the paused write explicitly. */
export interface PutGate {
  readonly reached: Promise<void>
  release(): void
}

/** A storage domain that keeps records across opens, like the real backend. */
export class FakeStorageDomain implements StorageServiceLike {
  readonly units = new Map<string, UnitRecord>()
  /** Table whose next write rejects, simulating an interrupted close. */
  #failTable: string | undefined
  /** Table whose next write pauses until the test releases it. */
  #paused: { table: string; reached: () => void; wait: Promise<void> } | undefined

  /** The next write to this table rejects once. */
  failPutOnce(table: string): void {
    this.#failTable = table
  }

  /** The next write to this table waits until `release()` is called. */
  pausePutOnce(table: string): PutGate {
    let markReached: () => void = () => undefined
    let release: () => void = () => undefined
    const reached = new Promise<void>((resolve) => {
      markReached = resolve
    })
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    this.#paused = { table, reached: markReached, wait }
    return { reached, release }
  }

  async open(spec: {
    readonly name: string
    readonly version: number
    readonly tables: Readonly<Record<string, { valueSchema: { parse(value: unknown): unknown } }>>
  }): Promise<StorageDomainLike> {
    let unit = this.units.get(spec.name)
    if (unit === undefined) {
      unit = { tables: new Map() }
      this.units.set(spec.name, unit)
    }
    // A reopened unit accepts a table added by a newer spec.
    for (const name of Object.keys(spec.tables)) {
      if (!unit.tables.has(name)) unit.tables.set(name, new Map())
    }
    const tables = unit.tables
    const schemas = spec.tables
    const owner = this
    return {
      table(name: string): StorageTableLike<unknown> {
        const records = tables.get(name)
        const schema = schemas[name]
        if (records === undefined || schema === undefined) throw new Error(`no table ${name}`)
        return {
          get: (key: string) => records.get(key),
          entries: () => records.entries(),
          put: async (key: string, value: unknown) => {
            if (owner.#failTable === name) {
              owner.#failTable = undefined
              throw new Error(`the ${name} write was interrupted`)
            }
            const paused = owner.#paused
            if (paused?.table === name) {
              owner.#paused = undefined
              paused.reached()
              await paused.wait
            }
            records.set(key, schema.valueSchema.parse(value))
          },
          delete: async (key: string) => records.delete(key),
        }
      },
      close: () => Promise.resolve(),
    }
  }
}

export interface Harness {
  readonly host: CoordinatorHost
  readonly board: Board
  readonly coordinator: Coordinator
  readonly config: CoordinatorConfig
  readonly storage: FakeStorageDomain
  readonly hostId: string
  readonly agents: FakeAgents
  readonly subagents: FakeSubagents
  readonly workingDirectory: FakeWorkingDirectory
  readonly workspaceRegistry: FakeWorkspaceRegistry
  readonly sessionTitle: FakeSessionTitle
  readonly tokenMeter: FakeTokenMeter
  readonly agentDefaultModel: FakeAgentDefaultModel
  readonly clock: {
    now(): number
    advance(ms: number): void
  }
  /** Add one live root and return it. */
  root(
    sessionId: string,
    options?: { readonly workspace?: string; readonly status?: 'idle' | 'running' },
  ): FakeAgent
  /** A fresh Host process over the same persisted records. */
  restart(now?: number): Promise<Harness>
  escalate(
    agent: FakeAgent,
    question: string,
    resource?: string,
  ): Promise<{ kind: string; text: string; topicId?: string; coordinator?: string }>
  decide(
    agent: FakeAgent,
    topicId: string,
    input?: { readonly holder?: string; readonly outcome?: string },
  ): Promise<{ settled: boolean; text: string }>
}

export const DEFAULT_TEST_CONFIG: CoordinatorConfig = {
  quietPressurePercent: 60,
  immediatePressurePercent: 85,
  quietTurns: 40,
  idleMinutes: 120,
  consecutiveFailures: 2,
  answerMinutes: 30,
}

export async function createHarness(
  options: {
    readonly config?: Partial<CoordinatorConfig>
    readonly now?: number
    readonly storage?: FakeStorageDomain
    readonly hostId?: string
    readonly agents?: FakeAgents
  } = {},
): Promise<Harness> {
  const storage = options.storage ?? new FakeStorageDomain()
  const config: CoordinatorConfig = { ...DEFAULT_TEST_CONFIG, ...options.config }
  const hostId = options.hostId ?? 'test-host'
  let now = options.now ?? START
  const agents = options.agents ?? new FakeAgents()
  const subagents = new FakeSubagents(agents)
  const workingDirectory = new FakeWorkingDirectory()
  const workspaceRegistry = new FakeWorkspaceRegistry()
  const sessionTitle = new FakeSessionTitle()
  const tokenMeter = new FakeTokenMeter()
  const agentDefaultModel = new FakeAgentDefaultModel()
  const host = await openCoordinatorHost({
    storageDomain: storage,
    agents,
    agentDefaultModel,
    subagents,
    workingDirectory,
    workspaceRegistry,
    sessionTitle,
    tokenMeter,
    config,
    now: () => now,
    hostId,
  })
  const coordinator = host.coordinator
  const board = host.board
  return {
    host,
    board,
    coordinator,
    config,
    storage,
    hostId,
    agents,
    subagents,
    workingDirectory,
    workspaceRegistry,
    sessionTitle,
    tokenMeter,
    agentDefaultModel,
    clock: {
      now: () => now,
      advance: (ms: number) => {
        now += ms
      },
    },
    root(sessionId, rootOptions = {}) {
      const agent = agents.add(new FakeAgent(sessionId, rootOptions.status ?? 'idle'))
      workingDirectory.set(sessionId, rootOptions.workspace ?? WORKSPACE)
      return agent
    },
    restart: (restartNow = now) => createHarness({ config, now: restartNow, storage, hostId }),
    escalate(agent, question, resource) {
      return coordinator.escalate(agent, {
        question,
        ...(resource === undefined ? {} : { resource }),
      })
    },
    decide(agent, topicId, input = {}) {
      return coordinator.decide(agent, {
        topicId,
        ...(input.holder === undefined ? {} : { holder: input.holder }),
        ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
      })
    },
  }
}

/** Every record the board holds, for reconstruction assertions. */
export function boardRecords(board: Board): {
  managers: ManagerRecord[]
  topics: TopicRecord[]
  decisions: DecisionRecord[]
  claims: ClaimRecord[]
  messages: MessageRecord[]
} {
  return {
    managers: board.managers(),
    topics: board.topics(),
    decisions: board.decisions(),
    claims: board.workspaces().flatMap((workspace) => board.claims(workspace)),
    messages: board.messages(),
  }
}
