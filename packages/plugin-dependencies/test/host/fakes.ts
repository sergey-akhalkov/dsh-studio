import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { writeClusterSetupStatus } from '@dsh-studio/mesh-core'
import type { LoaderEntryLike } from '../../src/host/lifecycle.ts'
import type {
  AutomationPlacementServiceLike,
  GitResult,
  GitRunner,
  HostContextLike,
  HostOptions,
  LeadershipSnapshot,
  PlacementObservation,
  ScheduleApi,
  ScheduleCreateRequest,
  ScheduleEditRequest,
  ScheduleTask,
  ScheduleUpdatePatch,
  WorkspaceLike,
  WorkspaceRegistryLike,
} from '../../src/host/runtime.ts'
import { createDependenciesHost, type DependenciesRuntime } from '../../src/host/runtime.ts'

const roots: string[] = []

export function tempDir(prefix = 'deps-host-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

export function cleanupTemp(): void {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
}

export interface FakeTask extends ScheduleTask {
  readonly id: string
  readonly title: string
  readonly prompt: string
  readonly status: 'active' | 'paused' | 'ended'
  readonly updatedAt: string
  readonly createdAt: string
  readonly timing: unknown
  readonly target: {
    readonly kind: 'session' | 'new_once' | 'new'
    readonly create?: {
      readonly workspaceId?: string
      readonly cwd?: string
      readonly agentPreset?: string
    }
    readonly sessionId?: string
  }
}

export interface FakeReceipt {
  readonly scheduledAt: string
  readonly deliveredAt: string
  readonly messageId: string
  readonly targetSessionId: string
}

export class FakeSchedule implements ScheduleApi {
  readonly tasks: FakeTask[] = []
  readonly creates: ScheduleCreateRequest[] = []
  readonly edits: ScheduleEditRequest[] = []
  readonly historyRecords = new Map<string, FakeReceipt[]>()
  readonly historyRequests: Array<{ readonly id: string; readonly limit: number }> = []
  historyError: Error | undefined
  createError: Error | undefined
  editError: Error | undefined
  failNextEdits = 0
  private nextId = 1
  private clock = Date.parse('2027-01-01T00:00:00.000Z')

  private stamp(): string {
    this.clock += 1000
    return new Date(this.clock).toISOString()
  }

  private clone(task: FakeTask): FakeTask {
    return {
      ...task,
      timing: task.timing === undefined ? undefined : JSON.parse(JSON.stringify(task.timing)),
      target: JSON.parse(JSON.stringify(task.target)),
    } as FakeTask
  }

  async create(request: ScheduleCreateRequest): Promise<ScheduleTask> {
    this.creates.push(request)
    if (this.createError !== undefined) throw this.createError
    const id = `task-${String(this.nextId)}`
    this.nextId += 1
    const target = request.target ?? { kind: 'new_once' }
    const create = target.kind === 'new' || target.kind === 'new_once' ? target.create : undefined
    const normalizedTarget: FakeTask['target'] =
      target.kind === 'session'
        ? { kind: 'session', sessionId: target.sessionId }
        : target.kind === 'new_once'
          ? {
              kind: 'new_once',
              sessionId: `reserved-${id}`,
              create: {
                ...(create?.workspaceId === undefined ? {} : { workspaceId: create.workspaceId }),
                ...(create?.cwd === undefined ? {} : { cwd: create.cwd }),
                ...(create?.agentPreset === undefined ? {} : { agentPreset: create.agentPreset }),
              },
            }
          : {
              kind: 'new',
              create: {
                ...(create?.workspaceId === undefined ? {} : { workspaceId: create.workspaceId }),
                ...(create?.cwd === undefined ? {} : { cwd: create.cwd }),
                ...(create?.agentPreset === undefined ? {} : { agentPreset: create.agentPreset }),
              },
            }
    const stamp = this.stamp()
    const task: FakeTask = {
      id,
      title: request.title.trim(),
      prompt: request.prompt.trim(),
      status: 'active',
      updatedAt: stamp,
      createdAt: stamp,
      timing: JSON.parse(JSON.stringify(request.timing)),
      target: normalizedTarget,
    }
    this.tasks.push(task)
    return this.clone(task)
  }

  async catalog(): Promise<readonly ScheduleTask[]> {
    return this.tasks.map((task) => this.clone(task))
  }

  async view(request: { readonly id: string }): Promise<unknown> {
    const task = this.tasks.find((entry) => entry.id === request.id)
    return task === undefined ? { id: request.id, code: 'schedule_not_found' } : this.clone(task)
  }

  async edit(request: ScheduleEditRequest): Promise<unknown> {
    this.edits.push(request)
    if (this.editError !== undefined) throw this.editError
    if (this.failNextEdits > 0) {
      this.failNextEdits -= 1
      throw new Error('injected Schedule edit failure')
    }
    const index = this.tasks.findIndex((entry) => entry.id === request.id)
    if (index < 0) return { id: request.id, code: 'schedule_not_found' }
    const task = this.tasks[index] as FakeTask
    if (
      request.expectedUpdatedAt !== undefined &&
      (request.expectedUpdatedAt ?? null) !== (task.updatedAt ?? null)
    ) {
      return { id: request.id, code: 'schedule_conflict' }
    }
    if (request.action === 'delete') {
      this.tasks.splice(index, 1)
      return { id: request.id, deleted: true }
    }
    const patch: ScheduleUpdatePatch = request.patch
    const nextTarget: FakeTask['target'] =
      patch.target === undefined
        ? task.target
        : patch.target.kind === 'session'
          ? { kind: 'session', sessionId: patch.target.sessionId }
          : patch.target.kind === 'new_once'
            ? {
                kind: 'new_once',
                sessionId: `reserved-${task.id}`,
                create: { ...(patch.target.create ?? {}) },
              }
            : { kind: 'new', create: { ...(patch.target.create ?? {}) } }
    const updated: FakeTask = {
      ...task,
      ...(patch.title === undefined ? {} : { title: patch.title.trim() }),
      ...(patch.prompt === undefined ? {} : { prompt: patch.prompt.trim() }),
      ...(patch.timing === undefined ? {} : { timing: JSON.parse(JSON.stringify(patch.timing)) }),
      ...(patch.active === undefined
        ? {}
        : { status: patch.active ? ('active' as const) : ('paused' as const) }),
      target: nextTarget,
      updatedAt: this.stamp(),
    }
    this.tasks.splice(index, 1, updated)
    return this.clone(updated)
  }

  async history(request: { readonly id: string; readonly limit: number }): Promise<unknown> {
    this.historyRequests.push({ id: request.id, limit: request.limit })
    if (this.historyError !== undefined) throw this.historyError
    const records = this.historyRecords.get(request.id)
    if (!this.tasks.some((task) => task.id === request.id) && records === undefined) {
      return { id: request.id, code: 'schedule_not_found' }
    }
    return {
      id: request.id,
      records: (records ?? []).slice(0, request.limit).map((record) => ({ ...record })),
      earlierRecordsUnavailable: false,
      earlierRecordsPruned: false,
      retention: { days: 30, records: 200 },
    }
  }

  deliver(
    taskId: string,
    receipt: Partial<FakeReceipt> & Pick<FakeReceipt, 'scheduledAt' | 'targetSessionId'>,
  ): void {
    const full: FakeReceipt = {
      scheduledAt: receipt.scheduledAt,
      deliveredAt: receipt.deliveredAt ?? receipt.scheduledAt,
      messageId:
        receipt.messageId ?? `msg-${String((this.historyRecords.get(taskId)?.length ?? 0) + 1)}`,
      targetSessionId: receipt.targetSessionId,
    }
    const list = this.historyRecords.get(taskId) ?? []
    list.unshift(full)
    this.historyRecords.set(taskId, list)
  }

  task(taskId: string): FakeTask | undefined {
    return this.tasks.find((task) => task.id === taskId)
  }
}

export class FakePlacement implements AutomationPlacementServiceLike {
  readonly leaderOnly = new Set<string>()
  readonly createCalls: ScheduleCreateRequest[] = []
  readonly setCalls: string[] = []
  readonly clearCalls: string[] = []
  readonly acknowledgeCalls: string[][] = []
  observations: PlacementObservation[] = []
  snapshot: LeadershipSnapshot = {
    activeLeader: true,
    quorum: true,
    leaderNodeId: 'node-1',
    term: 1,
    epoch: 1,
  }
  setError: Error | undefined
  createError: Error | undefined
  stateDir: string | undefined

  constructor(readonly schedule: FakeSchedule) {}

  async createLeaderTask(request: ScheduleCreateRequest): Promise<ScheduleTask> {
    this.createCalls.push(request)
    if (this.createError !== undefined) throw this.createError
    const task = await this.schedule.create(request)
    this.leaderOnly.add(task.id)
    return task
  }

  async setLeaderOnly(taskId: string): Promise<void> {
    this.setCalls.push(taskId)
    if (this.setError !== undefined) throw this.setError
    const viewed = (await this.schedule.view({ id: taskId })) as { readonly code?: unknown }
    if (viewed.code === 'schedule_not_found') throw new Error('task-not-found')
    this.leaderOnly.add(taskId)
  }

  async clear(taskId: string): Promise<void> {
    this.clearCalls.push(taskId)
    this.leaderOnly.delete(taskId)
  }

  isLeaderOnly(taskId: string): boolean {
    return this.leaderOnly.has(taskId)
  }

  list(): readonly string[] {
    return [...this.leaderOnly].sort()
  }

  leadershipSnapshot(): LeadershipSnapshot {
    return { ...this.snapshot }
  }

  suppressionObservations(): readonly PlacementObservation[] {
    return this.observations.map((observation) => ({
      ...observation,
      leadership: { ...observation.leadership },
    }))
  }

  async acknowledgeSuppressions(ids: readonly string[]): Promise<void> {
    this.acknowledgeCalls.push([...ids])
    const remove = new Set(ids)
    this.observations = this.observations.filter((observation) => !remove.has(observation.id))
  }
}

export interface TestWorkspace extends WorkspaceLike {
  readonly mainDirectory?: string
  readonly remote?: unknown
  readonly nodeId?: unknown
}

export function registryOf(workspaces: readonly TestWorkspace[]): WorkspaceRegistryLike {
  const directories = new Map<string, string>()
  const list: WorkspaceLike[] = workspaces.map((workspace) => {
    if (workspace.defaultEnvironmentId !== undefined && workspace.mainDirectory !== undefined) {
      directories.set(workspace.defaultEnvironmentId, workspace.mainDirectory)
    }
    const { mainDirectory: _mainDirectory, ...rest } = workspace
    return rest
  })
  return {
    list: () => list,
    environments: {
      mainDirectory(id: string): string {
        const directory = directories.get(id)
        if (directory === undefined) throw new Error(`unknown environment ${id}`)
        return directory
      },
    },
  }
}

export function fakeGit(
  repositories: Record<string, { readonly git?: boolean; readonly remote?: string }>,
): GitRunner {
  return async (cwd: string, args: readonly string[]): Promise<GitResult> => {
    const key = Object.keys(repositories).find(
      (candidate) => candidate === cwd || candidate.toLowerCase() === cwd.toLowerCase(),
    )
    const entry = key === undefined ? undefined : repositories[key]
    if (args[0] === 'rev-parse') {
      return entry?.git === true
        ? { code: 0, stdout: 'true\n', stderr: '' }
        : { code: 128, stdout: '', stderr: 'not a git repository' }
    }
    if (args[0] === 'config' && args[1] === '--get' && args[2] === 'remote.origin.url') {
      return entry?.git === true && typeof entry.remote === 'string' && entry.remote !== ''
        ? { code: 0, stdout: `${entry.remote}\n`, stderr: '' }
        : { code: 1, stdout: '', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: `unexpected git arguments: ${args.join(' ')}` }
  }
}

export function configureCluster(
  remoteDir: string,
  options: {
    readonly clusterId?: string
    readonly nodeId?: string
    readonly updatedAt?: string
  } = {},
): void {
  mkdirSync(remoteDir, { recursive: true })
  const clusterId = options.clusterId ?? 'cluster-1'
  const nodeId = options.nodeId ?? 'node-1'
  writeFileSync(
    join(remoteDir, 'cluster.json'),
    `${JSON.stringify({
      schema: 1,
      setupEnabled: true,
      clusterId,
      nodeId,
      rpId: 'dsh.local',
      origin: 'https://dsh.local',
      role: 'voter',
    })}\n`,
    'utf8',
  )
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(
    join(remoteDir, 'identity.json'),
    `${JSON.stringify({
      schema: 1,
      nodeId,
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    })}\n`,
    'utf8',
  )
  writeClusterSetupStatus(remoteDir, {
    status: 'configured',
    previouslyConfigured: true,
    clusterId,
    updatedAt: options.updatedAt ?? '2026-12-01T00:00:00.000Z',
  })
}

export function removeCluster(
  remoteDir: string,
  options: {
    readonly clusterId?: string
    readonly removalId?: string
    readonly updatedAt?: string
  } = {},
): void {
  mkdirSync(remoteDir, { recursive: true })
  const clusterId = options.clusterId ?? 'cluster-1'
  writeFileSync(
    join(remoteDir, 'cluster.json'),
    `${JSON.stringify({
      schema: 1,
      setupEnabled: false,
      clusterId,
      nodeId: 'node-1',
      rpId: 'dsh.local',
      origin: 'https://dsh.local',
      role: 'voter',
    })}\n`,
    'utf8',
  )
  writeClusterSetupStatus(remoteDir, {
    status: 'unconfigured',
    previouslyConfigured: true,
    clusterId,
    removalId: options.removalId ?? 'removal-1',
    updatedAt: options.updatedAt ?? '2026-12-01T00:00:00.000Z',
  })
}

export function corruptClusterStatus(remoteDir: string): void {
  mkdirSync(remoteDir, { recursive: true })
  writeFileSync(join(remoteDir, 'placement-setup.json'), '{not json\n', 'utf8')
}

export interface FetchRouteLike {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

export interface FakeTimer {
  readonly callback: () => void
  readonly delay: number
  cleared: boolean
}

export interface FakeHost {
  readonly ctx: HostContextLike
  readonly schedule: ScheduleApi | undefined
  readonly placement: AutomationPlacementServiceLike | undefined
  readonly registry: WorkspaceRegistryLike | undefined
  readonly routes: FetchRouteLike[]
  readonly tools: Map<string, ToolDefinition>
  readonly listeners: Map<string, Set<(...args: any[]) => unknown>>
  readonly timers: FakeTimer[]
  setService(
    name:
      | 'schedule'
      | 'automationPlacement'
      | 'workspaceRegistry'
      | 'agents'
      | 'sessions'
      | 'loader'
      | 'goals'
      | 'goalLoop'
      | 'sessionQuery',
    value: unknown,
  ): void
  emit(event: string, ...args: unknown[]): void
  fireTimers(): void
  activeTimerCount(): number
  dispose(): Promise<void>
  callTool(name: string, args: unknown, sessionId?: string): Promise<unknown>
  fetchStatus(): Promise<{ readonly status: number; readonly body: any }>
}

export function createFakeContext(
  options: {
    readonly schedule?: ScheduleApi
    readonly placement?: AutomationPlacementServiceLike
    readonly workspaceRegistry?: WorkspaceRegistryLike
    readonly connection?: boolean
    readonly tools?: boolean
    readonly entry?: LoaderEntryLike
    readonly agents?: unknown
    readonly sessions?: unknown
  } = {},
): FakeHost {
  const services: Record<string, unknown> = {
    schedule: options.schedule,
    automationPlacement: options.placement,
    workspaceRegistry: options.workspaceRegistry,
    ...(options.agents === undefined ? {} : { agents: options.agents }),
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  }
  const routes: FetchRouteLike[] = []
  const tools = new Map<string, ToolDefinition>()
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>()
  const timers: FakeTimer[] = []
  const cleanups: Array<() => unknown> = []
  const connection =
    options.connection === false
      ? undefined
      : {
          fetch: {
            register(route: FetchRouteLike): () => void {
              routes.push(route)
              return () => {
                const index = routes.indexOf(route)
                if (index >= 0) routes.splice(index, 1)
              }
            },
          },
        }
  const toolRegistry =
    options.tools === false
      ? undefined
      : {
          register(tool: ToolDefinition): () => void {
            tools.set(tool.name, tool)
            return () => {
              if (tools.get(tool.name) === tool) tools.delete(tool.name)
            }
          },
        }
  const get = (name: string): unknown => {
    if (name === 'connection') return connection
    if (name === 'tools') return toolRegistry
    return services[name]
  }
  const on = (event: string, listener: (...args: any[]) => unknown): (() => void) => {
    const set = listeners.get(event) ?? new Set<(...args: any[]) => unknown>()
    set.add(listener)
    listeners.set(event, set)
    return () => {
      set.delete(listener)
    }
  }
  const effect = (callback: () => (() => unknown) | undefined): (() => void) => {
    const disposer = callback()
    if (typeof disposer === 'function') cleanups.push(disposer)
    return () => {
      if (typeof disposer === 'function') void disposer()
    }
  }
  const fiber = { entry: options.entry }
  const setIntervalFake = (callback: () => void, delay: number): (() => void) => {
    const timer: FakeTimer = { callback, delay, cleared: false }
    timers.push(timer)
    return () => {
      timer.cleared = true
    }
  }
  const inject = (names: readonly string[], callback: (scope: HostContextLike) => void): void => {
    if (names.every((name) => get(name) !== undefined)) callback(scope)
  }
  const scope: HostContextLike = {
    get,
    on,
    effect,
    inject,
    setInterval: setIntervalFake,
    fiber,
  }
  const ctx: HostContextLike = {
    get,
    on,
    effect,
    inject,
    setInterval: setIntervalFake,
    fiber,
    logger: () => ({ warn: () => undefined, info: () => undefined }),
  }
  const fake: FakeHost = {
    ctx,
    get schedule(): ScheduleApi | undefined {
      return services.schedule as ScheduleApi | undefined
    },
    get placement(): AutomationPlacementServiceLike | undefined {
      return services.automationPlacement as AutomationPlacementServiceLike | undefined
    },
    get registry(): WorkspaceRegistryLike | undefined {
      return services.workspaceRegistry as WorkspaceRegistryLike | undefined
    },
    routes,
    tools,
    listeners,
    timers,
    setService(name, value) {
      services[name] = value
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) void listener(...args)
    },
    fireTimers() {
      for (const timer of [...timers]) {
        if (!timer.cleared) timer.callback()
      }
    },
    activeTimerCount() {
      return timers.filter((timer) => !timer.cleared).length
    },
    async dispose() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    },
    async callTool(name, args, sessionId) {
      const definition = tools.get(name)
      if (definition === undefined) throw new Error(`unknown tool ${name}`)
      const exec =
        sessionId === undefined
          ? { signal: new AbortController().signal }
          : {
              agent: { session: { id: sessionId } },
              signal: new AbortController().signal,
            }
      return definition.execute(args, exec as never)
    },
    async fetchStatus() {
      const route = routes.find((candidate) => candidate.path.endsWith('/status'))
      if (route === undefined) throw new Error('status route is not registered')
      const response = await route.fetch(new Request(`http://local.test${route.path}`))
      return { status: response.status, body: await response.json() }
    },
  }
  return fake
}

export function loaderEntry(state: {
  readonly registered?: boolean
  readonly disabled?: boolean
  readonly rootUid?: number | null
}): LoaderEntryLike {
  const id = 'dsh-studio-dependencies'
  const entryOptions = { id, disabled: state.disabled ?? false }
  const tree: {
    store: Record<string, unknown>
    ctx: { fiber: { uid: number | null } }
  } = {
    store: {},
    ctx: { fiber: { uid: state.rootUid === undefined ? 1 : state.rootUid } },
  }
  const entry: {
    options: typeof entryOptions
    parent: { tree: typeof tree }
  } = { options: entryOptions, parent: { tree } }
  if (state.registered ?? true) tree.store[id] = entry
  return entry as unknown as LoaderEntryLike
}

export const FIXED_NOW = Date.parse('2026-12-30T10:00:00.000Z')

export function makeHost(
  fake: FakeHost,
  config: Record<string, unknown>,
  options: Partial<HostOptions> = {},
): DependenciesRuntime {
  return createDependenciesHost(fake.ctx, config, {
    now: () => FIXED_NOW,
    timeZone: 'UTC',
    git: fakeGit({}),
    log: () => undefined,
    ...options,
  })
}
