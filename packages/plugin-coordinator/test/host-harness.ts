import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  BOARD_SPEC,
  type Board,
  type ClaimRecord,
  claimKey,
  type DecisionRecord,
  type DeliveryRecord,
  deliveryKey,
  type ManagerRecord,
  type MessageRecord,
  type StorageDomainLike,
  type StorageServiceLike,
  type StorageTableLike,
  type TopicRecord,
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

/**
 * The user-role input log of one Session. It mirrors the dsh-session contract
 * the stock chat and the agent inbox both feed: a message is appended once and
 * `deriveMessages` returns the messages the next turn starts with. The plugin's
 * notices and the user's own chat text enter through this same path.
 */
export class FakeSession {
  readonly header?: HostSessionLike['header']
  readonly #messages: UserMessage[] = []

  constructor(
    readonly id: string,
    header?: HostSessionLike['header'],
  ) {
    if (header !== undefined) this.header = header
  }

  /** Append one accepted user-role message, as the Session log does. */
  append(message: UserMessage): void {
    this.#messages.push(message)
  }

  /** The messages actually passed to the next turn. */
  deriveMessages(): UserMessage[] {
    return [...this.#messages]
  }
}

export class FakeAgent implements HostAgentLike {
  readonly session: FakeSession
  status: 'idle' | 'running'
  ctx?: FakeScope
  readonly followups: UserMessage[] = []
  readonly injections: UserMessage[] = []
  /** Accepted input waiting for the next step or turn, before it enters Session history. */
  readonly inbox = {
    nextStep: [] as UserMessage[],
    nextTurn: [] as UserMessage[],
  }
  /** When set, every follow-up send rejects with this message. */
  followupFailure: string | undefined
  /** When set, every injected send rejects with this message. */
  injectFailure: string | undefined

  constructor(
    sessionId: string,
    status: 'idle' | 'running' = 'idle',
    header?: HostSessionLike['header'],
  ) {
    this.session = new FakeSession(sessionId, header)
    this.status = status
  }

  followup(message: UserMessage): unknown {
    if (this.followupFailure !== undefined) {
      return Promise.reject(new Error(this.followupFailure))
    }
    this.followups.push(message)
    this.inbox.nextTurn.push(message)
  }

  inject(message: UserMessage): unknown {
    if (this.injectFailure !== undefined) {
      return Promise.reject(new Error(this.injectFailure))
    }
    this.injections.push(message)
    this.inbox.nextStep.push(message)
  }

  /** Claim pending inbox input into the Session log, as the next step or turn does. */
  drainInbox(): void {
    for (const message of this.inbox.nextStep.splice(0)) this.session.append(message)
    for (const message of this.inbox.nextTurn.splice(0)) this.session.append(message)
  }

  /** One user-authored chat message, as the stock chat delivers it to the next turn. */
  user(text: string): UserMessage {
    const message = {
      id: `user-${String(this.session.deriveMessages().length)}`,
      role: 'user',
      content: [{ type: 'text' as const, text }],
      source: { kind: 'user' as const },
    } as unknown as UserMessage
    this.session.append(message)
    return message
  }

  /** The messages the coordinator's next turn starts with, from the Session log. */
  turnInput(): UserMessage[] {
    return this.session.deriveMessages()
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
  /** Test seam that runs after a newly created Agent is registered. */
  afterCreate: ((agent: FakeAgent) => void) | undefined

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
    this.afterCreate?.(agent)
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

/** One board domain as a previous build persisted it, for migration tests. */
export interface LegacyBoardSeed {
  readonly owner?: string
  readonly managers?: readonly ManagerRecord[]
  readonly topics?: readonly TopicRecord[]
  readonly decisions?: readonly DecisionRecord[]
  readonly claims?: readonly ClaimRecord[]
  readonly messages?: readonly MessageRecord[]
  readonly deliveries?: readonly DeliveryRecord[]
}

/** A storage write gate: the test releases the paused write explicitly. */
export interface PutGate {
  readonly reached: Promise<void>
  release(): void
}

/** A storage domain that keeps records across opens, like the real backend. */
export class FakeStorageDomain implements StorageServiceLike {
  readonly units = new Map<string, UnitRecord>()
  /** Table write that rejects once, simulating an interrupted close. */
  #failTable: { table: string; writes: number } | undefined
  /** Table whose next write pauses until the test releases it. */
  #paused: { table: string; reached: () => void; wait: Promise<void> } | undefined

  /** The table's next write, or its nth following write, rejects once. */
  failPutOnce(table: string, occurrence = 1): void {
    this.#failTable = { table, writes: occurrence }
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

  /** Persist one board domain exactly as a previous build left it. */
  seed(domainName: string, legacy: LegacyBoardSeed): void {
    let unit = this.units.get(domainName)
    if (unit === undefined) {
      unit = { tables: new Map() }
      this.units.set(domainName, unit)
    }
    const tables = unit.tables
    const write = (table: keyof typeof BOARD_SPEC.tables, key: string, value: unknown): void => {
      let records = tables.get(table)
      if (records === undefined) {
        records = new Map()
        tables.set(table, records)
      }
      records.set(key, BOARD_SPEC.tables[table].valueSchema.parse(value))
    }
    if (legacy.owner !== undefined) write('meta', 'owner', { key: 'owner', value: legacy.owner })
    for (const record of legacy.managers ?? []) write('managers', record.sessionId, record)
    for (const record of legacy.topics ?? []) write('topics', record.id, record)
    for (const record of legacy.decisions ?? []) write('decisions', record.id, record)
    for (const record of legacy.claims ?? []) {
      write('claims', claimKey(record.workspace, record.resource), record)
    }
    for (const record of legacy.messages ?? []) write('messages', record.id, record)
    for (const record of legacy.deliveries ?? []) {
      write('deliveries', deliveryKey(record.topicId, record.sessionId), record)
    }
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
            const failing = owner.#failTable
            if (failing?.table === name) {
              if (failing.writes <= 1) {
                owner.#failTable = undefined
                throw new Error(`the ${name} write was interrupted`)
              }
              failing.writes -= 1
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
  readonly legacyHostId: string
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
    readonly legacyHostId?: string
    readonly agents?: FakeAgents
  } = {},
): Promise<Harness> {
  const storage = options.storage ?? new FakeStorageDomain()
  const config: CoordinatorConfig = { ...DEFAULT_TEST_CONFIG, ...options.config }
  const hostId = options.hostId ?? 'test-host'
  const legacyHostId = options.legacyHostId ?? hostId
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
    legacyHostId,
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
    legacyHostId,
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
    restart: (restartNow = now) =>
      createHarness({ config, now: restartNow, storage, hostId, legacyHostId }),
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
