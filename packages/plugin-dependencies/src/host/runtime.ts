import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { type ClusterSetupStatus, readClusterSetupStatus } from '@dsh-studio/mesh-core'
import { type Frequency, type ResolvedConfig, resolveConfig } from './config.js'
import type { DisposalKind, LoaderEntryLike } from './lifecycle.js'
import {
  decidePlacement,
  type LeadershipSnapshot,
  type PlacementObservation,
  type PlacementSnapshot,
  placementServiceAvailable,
  type SuppressionCause,
} from './placement.js'
import {
  bootstrapPrompt,
  escalationPrompt,
  isBootstrapPrompt,
  maintenancePrompt,
  promptHash,
  taskTitleFor,
} from './prompts.js'
import {
  defaultGitRunner,
  type GitRunner,
  type RepositoryInfo,
  type RepositoryInventory,
  resolveRepositoryInventory,
  type WorkspaceRegistryLike,
} from './repositories.js'
import {
  ACCEPTANCE_WINDOW_MS,
  buildTiming,
  isExpectedOccurrence,
  isValidTimeZone,
  localTimeZone,
  nextOccurrence,
  occurrencesUpTo,
  scheduleRevision,
} from './schedule-rule.js'
import {
  type Binding,
  type CreationIntent,
  type EscalationRecord,
  type EscalationStatus,
  type HostInterval,
  type JournalState,
  manualOccurrenceKey,
  type Occurrence,
  type OccurrenceState,
  occurrenceKey,
  readBindings,
  readIntents,
  readJournal,
  withStateLock,
  writeBindings as writeBindingsFile,
  writeIntents as writeIntentsFile,
  writeJournal as writeJournalFile,
} from './state.js'

export type { Frequency } from './config.js'
export type { DisposalKind, LoaderEntryLike } from './lifecycle.js'
export type {
  LeadershipSnapshot,
  PlacementObservation,
  PlacementSnapshot,
  SuppressionCause,
} from './placement.js'
export type {
  GitResult,
  GitRunner,
  RepositoryInfo,
  WorkspaceLike,
  WorkspaceRegistryLike,
} from './repositories.js'
export type { CreationIntent, HostInterval } from './state.js'

export interface ScheduleTargetRequest {
  readonly kind: 'session' | 'new_once' | 'new'
  readonly sessionId?: string
  readonly create?: {
    readonly workspaceId?: string
    readonly cwd?: string
    readonly agentPreset?: string
  }
}

export interface ScheduleCreateRequest {
  readonly title: string
  readonly prompt: string
  readonly timing: unknown
  readonly target?: ScheduleTargetRequest
}

export interface ScheduleUpdatePatch {
  readonly title?: string
  readonly prompt?: string
  readonly timing?: unknown
  readonly target?: ScheduleTargetRequest
  readonly active?: boolean
}

export type ScheduleEditRequest =
  | {
      readonly id: string
      readonly action: 'update'
      readonly patch: ScheduleUpdatePatch
      readonly expectedUpdatedAt?: string | null
    }
  | {
      readonly id: string
      readonly action: 'delete'
      readonly expectedUpdatedAt?: string | null
    }

export interface ScheduleTask {
  readonly id: string
  readonly title: string
  readonly prompt: string
  readonly status: 'active' | 'paused' | 'ended'
  readonly updatedAt?: string
  readonly createdAt?: string
  readonly timing?: unknown
  readonly target?: ScheduleTargetRequest
}

export interface ScheduleHistoryReceipt {
  readonly scheduledAt: string
  readonly deliveredAt?: string
  readonly messageId?: string
  readonly targetSessionId?: string
}

export interface ScheduleApi {
  create(request: ScheduleCreateRequest): Promise<ScheduleTask>
  edit(request: ScheduleEditRequest): Promise<unknown>
  catalog(): Promise<readonly ScheduleTask[]>
  view?(request: { readonly id: string }): Promise<unknown>
  history?(request: { readonly id: string; readonly limit: number }): Promise<unknown>
}

export interface AutomationPlacementServiceLike {
  readonly stateDir?: string
  createLeaderTask(request: ScheduleCreateRequest): Promise<ScheduleTask>
  setLeaderOnly(taskId: string): Promise<void>
  clear(taskId: string): Promise<void>
  isLeaderOnly(taskId: string): boolean
  list(): readonly string[]
  leadershipSnapshot(): LeadershipSnapshot
  suppressionObservations?(): readonly PlacementObservation[]
  acknowledgeSuppressions?(ids: readonly string[]): Promise<void>
}

export interface HostContextLike {
  get(name: string): unknown
  on?(event: string, listener: (...args: any[]) => unknown): (() => unknown) | undefined
  effect?(callback: () => (() => unknown) | void): unknown
  inject?(names: readonly string[], callback: (scope: HostContextLike) => void): unknown
  setInterval?(callback: () => void, delayMs: number): (() => void) | unknown
  readonly fiber?: { readonly entry?: LoaderEntryLike }
  readonly logger?: () => { warn?: (message: string) => void; info?: (message: string) => void }
}

export type RuntimeEvidence = 'running' | 'offline' | 'unknown'

export type RuntimeEvidenceFn = (
  occurrenceStart: number,
  occurrenceEnd: number,
  intervals: readonly HostInterval[],
) => RuntimeEvidence | Promise<RuntimeEvidence>

export interface HostOptions {
  readonly now?: () => number
  readonly timeZone?: string | (() => string)
  readonly git?: GitRunner
  readonly stateDir?: string
  readonly runtimeEvidence?: RuntimeEvidenceFn
  readonly readSetupStatus?: (stateDir: string) => ClusterSetupStatus
  readonly writeBindings?: (stateDir: string, bindings: readonly Binding[]) => void
  readonly writeJournal?: (stateDir: string, journal: JournalState) => void
  readonly writeIntents?: (stateDir: string, intents: readonly CreationIntent[]) => void
  readonly sessionLive?: (sessionId: string) => boolean | Promise<boolean>
  readonly reconcileIntervalMs?: number
  readonly hostInstanceId?: string
  readonly hostProcessId?: string
  readonly log?: (message: string) => void
  readonly env?: NodeJS.ProcessEnv
  readonly home?: string
}

export interface StatusRepository {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly path: string
  readonly isGit: boolean
  readonly selected: boolean
}

export interface StatusEscalation {
  readonly key: string
  readonly occurrenceAt: string
  readonly repository: string
  readonly cause: string
  readonly status: EscalationStatus
  readonly url: string | null
}

export interface DependenciesStatusPayload {
  readonly placement: PlacementSnapshot
  readonly frequency: Frequency
  readonly nextRunAt: string | null
  readonly repositories: readonly StatusRepository[]
  readonly escalations: readonly StatusEscalation[]
}

export interface FinishInput {
  readonly outcome?: unknown
  readonly summary?: unknown
  readonly links?: unknown
  readonly blocker?: unknown
}

export interface IncidentInput {
  readonly action?: unknown
  readonly incidentKey?: unknown
  readonly occurrenceKey?: unknown
  readonly outcome?: unknown
  readonly url?: unknown
  readonly note?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isTaskLike(value: unknown): value is ScheduleTask {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.prompt === 'string' &&
    (value.status === 'active' || value.status === 'paused' || value.status === 'ended')
  )
}

function suppressionReason(cause: SuppressionCause): string {
  if (cause === 'non-leader-active-leader') return 'suppressed-non-leader'
  if (cause === 'no-active-leader') return 'no-active-leader'
  if (cause === 'no-quorum') return 'no-quorum'
  return 'unknown-suppression'
}

function suppressionCauseOf(value: unknown): SuppressionCause {
  return value === 'non-leader-active-leader' ||
    value === 'no-active-leader' ||
    value === 'no-quorum' ||
    value === 'unknown'
    ? value
    : 'unknown'
}

type UpdateOutcome =
  | { readonly kind: 'updated'; readonly task: ScheduleTask }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' }

async function findTask(
  schedule: ScheduleApi,
  taskId: string,
  log: (message: string) => void,
): Promise<ScheduleTask | undefined> {
  try {
    if (typeof schedule.view === 'function') {
      const viewed = await schedule.view({ id: taskId })
      if (isRecord(viewed) && viewed.code === 'schedule_not_found') return undefined
      if (isTaskLike(viewed)) return viewed
    }
    const catalog = await schedule.catalog()
    return catalog.find((task) => task.id === taskId)
  } catch (error) {
    log(`Schedule task ${taskId} could not be read: ${errorText(error)}`)
    return undefined
  }
}

async function updateTask(
  schedule: ScheduleApi,
  task: ScheduleTask,
  patch: ScheduleUpdatePatch,
  log: (message: string) => void,
): Promise<UpdateOutcome> {
  let current = task
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await schedule.edit({
        id: current.id,
        action: 'update',
        patch,
        expectedUpdatedAt: current.updatedAt ?? null,
      })
      if (isRecord(result) && result.code === 'schedule_not_found') return { kind: 'missing' }
      if (isRecord(result) && result.code === 'schedule_conflict') {
        if (attempt === 1) return { kind: 'failed' }
        const fresh = await findTask(schedule, current.id, log)
        if (fresh === undefined) return { kind: 'missing' }
        current = fresh
        continue
      }
      if (isTaskLike(result)) return { kind: 'updated', task: result }
      log(`Schedule task ${current.id} update returned an unexpected result`)
      return { kind: 'failed' }
    } catch (error) {
      log(`Schedule task ${current.id} update failed: ${errorText(error)}`)
      return { kind: 'failed' }
    }
  }
  return { kind: 'failed' }
}

async function deleteTask(
  schedule: ScheduleApi,
  task: ScheduleTask,
  log: (message: string) => void,
): Promise<boolean> {
  let current = task
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await schedule.edit({
        id: current.id,
        action: 'delete',
        expectedUpdatedAt: current.updatedAt ?? null,
      })
      if (isRecord(result) && (result.deleted === true || result.code === 'schedule_not_found')) {
        return true
      }
      if (isRecord(result) && result.code === 'schedule_conflict') {
        if (attempt === 1) return false
        const fresh = await findTask(schedule, current.id, log)
        if (fresh === undefined) return true
        current = fresh
        continue
      }
      log(`Schedule task ${current.id} deletion returned an unexpected result`)
      return false
    } catch (error) {
      log(`Schedule task ${current.id} deletion failed: ${errorText(error)}`)
      return false
    }
  }
  return false
}

/**
 * Evaluate honest Host availability for one occurrence window from recorded
 * process intervals. Only a confirmed interval covering the whole window
 * proves the Host was running; only a clean stop before the window plus a
 * later launch after the window proves the Host was offline. Anything else is
 * unknown.
 */
export function evaluateHostAvailability(
  intervals: readonly HostInterval[],
  occurrenceStart: number,
  occurrenceEnd: number,
  nowMs: number,
  currentInstanceId?: string,
): RuntimeEvidence {
  const resolved: Array<{
    readonly started: number
    readonly end: number
    readonly cleanStop: boolean
    readonly current: boolean
  }> = []
  for (const interval of intervals) {
    const started = Date.parse(interval.startedAt)
    if (Number.isNaN(started)) continue
    const stopped = interval.stoppedAt === undefined ? undefined : Date.parse(interval.stoppedAt)
    const cleanStop = stopped !== undefined && !Number.isNaN(stopped)
    const current =
      !cleanStop && currentInstanceId !== undefined && interval.id === currentInstanceId
    let end: number
    if (cleanStop) {
      end = stopped as number
    } else if (current) {
      end = nowMs
    } else {
      const confirmed =
        interval.lastConfirmedAt === undefined ? Number.NaN : Date.parse(interval.lastConfirmedAt)
      end = Number.isNaN(confirmed) ? started : confirmed
    }
    if (end < started) continue
    resolved.push({ started, end, cleanStop, current })
  }
  if (resolved.some((item) => item.started <= occurrenceStart && item.end >= occurrenceEnd)) {
    return 'running'
  }
  const cleanStopBefore = resolved.some((item) => item.cleanStop && item.end <= occurrenceStart)
  const unprovenOverlap = resolved.some((item) =>
    item.cleanStop
      ? item.started < occurrenceEnd && item.end > occurrenceStart
      : item.started < occurrenceEnd,
  )
  const nextLaunchAfter = resolved.some((item) => item.started >= occurrenceEnd)
  if (cleanStopBefore && nextLaunchAfter && !unprovenOverlap) return 'offline'
  return 'unknown'
}

/** Deterministic goal objective owned by Dependencies for one admitted occurrence. */
export function occurrenceGoalObjective(
  occurrence: Pick<Occurrence, 'occurrenceKey' | 'repository' | 'scheduledAt'>,
): string {
  return (
    `Complete the admitted Dependencies maintenance occurrence ${occurrence.occurrenceKey} ` +
    `for repository ${occurrence.repository} scheduled at ${occurrence.scheduledAt}. ` +
    'Follow the admission instructions and record a truthful outcome with dependencies_finish before completing the goal.'
  )
}

function isOwnerAbortReason(reason: unknown): boolean {
  if (!isRecord(reason) || reason.kind !== 'aborted') return false
  const cause = isRecord(reason.reason) ? reason.reason : undefined
  return cause?.kind === 'user'
}

interface OccurrenceGoalState {
  readonly present: boolean
  readonly recoverable: boolean
  readonly objective?: string
}

/** Durable goal continuation classification over persisted session events. */
export function classifyPersistedGoalEvents(events: readonly unknown[]): OccurrenceGoalState {
  let goal:
    | { id?: string; revision?: number; objective?: string; phase?: string; blockedCode?: string }
    | undefined
  let ownerStopped = false
  let ownerPaused = false
  let technicalPause = false
  let goalRound: { goalId?: string; revision?: number } | undefined
  let technicalRoundGoal: { goalId?: string; revision?: number } | undefined
  for (const raw of events) {
    if (!isRecord(raw)) continue
    const type = raw.type
    const data = isRecord(raw.data) ? raw.data : {}
    if (type === 'turn/start') {
      goalRound = undefined
      continue
    }
    if (type === 'user/message') {
      const source = isRecord(data.source) ? data.source : undefined
      if (source?.kind === 'goal') {
        goalRound = {
          ...(typeof source.goalId === 'string' ? { goalId: source.goalId } : {}),
          ...(typeof source.revision === 'number' ? { revision: source.revision } : {}),
        }
      }
      continue
    }
    if (type === 'goal/change') {
      const operation = typeof data.operation === 'string' ? data.operation : undefined
      const previous = goal
      if (operation === 'clear') {
        goal = undefined
        ownerStopped = false
        ownerPaused = false
        technicalPause = false
        goalRound = undefined
        technicalRoundGoal = undefined
        continue
      }
      const next = isRecord(data.goal) ? data.goal : undefined
      if (next !== undefined) {
        const blocked = isRecord(next.blockedReason) ? next.blockedReason : undefined
        goal = {
          ...(typeof next.id === 'string' ? { id: next.id } : {}),
          ...(typeof next.revision === 'number' ? { revision: next.revision } : {}),
          ...(typeof next.objective === 'string' ? { objective: next.objective } : {}),
          ...(typeof next.phase === 'string' ? { phase: next.phase } : {}),
          ...(typeof blocked?.code === 'string' ? { blockedCode: blocked.code } : {}),
        }
      }
      if (operation === 'create' || operation === 'resume') {
        ownerStopped = false
        ownerPaused = false
        technicalPause = false
        goalRound = undefined
        technicalRoundGoal = undefined
      } else if (operation === 'pause') {
        const matchingRound =
          technicalRoundGoal?.goalId !== undefined &&
          technicalRoundGoal.goalId === previous?.id &&
          technicalRoundGoal.revision === previous?.revision
        if (ownerStopped) technicalPause = false
        else if (matchingRound) technicalPause = true
        else ownerPaused = true
        technicalRoundGoal = undefined
      }
      continue
    }
    if (type === 'turn/end') {
      const reason = isRecord(data.reason) ? data.reason : undefined
      const cause = isRecord(reason?.reason) ? reason.reason : undefined
      if (reason?.kind === 'completed') goalRound = undefined
      else if (reason?.kind === 'aborted' && cause?.kind === 'user') {
        ownerStopped = true
        ownerPaused = false
        technicalPause = false
        goalRound = undefined
        technicalRoundGoal = undefined
      } else if (reason?.kind === 'aborted' && cause?.kind === 'disposed') {
        goalRound = undefined
      } else {
        if (
          goalRound?.goalId !== undefined &&
          goalRound.revision !== undefined &&
          goal?.id === goalRound.goalId &&
          goal.revision === goalRound.revision
        ) {
          technicalRoundGoal = goalRound
        }
        goalRound = undefined
      }
    }
  }
  if (goal === undefined) return { present: false, recoverable: false }
  const recoverable =
    ownerStopped || ownerPaused
      ? false
      : goal.phase === 'active'
        ? true
        : goal.phase === 'paused'
          ? technicalPause
          : goal.phase === 'blocked'
            ? goal.blockedCode !== 'round-limit'
            : false
  return {
    present: true,
    recoverable,
    ...(goal.objective === undefined ? {} : { objective: goal.objective }),
  }
}

const PROCESS_ID_KEY = Symbol.for('dsh-studio.plugin-dependencies.process-id')

function processScopedIdentifier(): string {
  const store = globalThis as unknown as Record<symbol, string | undefined>
  let id = store[PROCESS_ID_KEY]
  if (typeof id !== 'string' || id === '') {
    id = randomUUID()
    store[PROCESS_ID_KEY] = id
  }
  return id
}

/** Runtime state for one Host plugin instance. */
export class DependenciesRuntime {
  readonly instanceId: string
  readonly processId: string

  constructor(
    private readonly ctx: HostContextLike,
    private readonly rawConfig: unknown,
    private readonly options: HostOptions = {},
  ) {
    this.instanceId = options.hostInstanceId ?? randomUUID()
    this.processId = options.hostProcessId ?? processScopedIdentifier()
  }

  private persistBindings(stateDir: string, bindings: readonly Binding[]): void {
    ;(this.options.writeBindings ?? writeBindingsFile)(stateDir, bindings)
  }

  private persistJournal(stateDir: string, journal: JournalState): void {
    ;(this.options.writeJournal ?? writeJournalFile)(stateDir, journal)
  }

  private persistIntents(stateDir: string, intents: readonly CreationIntent[]): void {
    ;(this.options.writeIntents ?? writeIntentsFile)(stateDir, intents)
  }

  private persistJournalChange(
    stateDir: string,
    journal: JournalState,
    changes: {
      readonly occurrences?: Readonly<Record<string, Occurrence>>
      readonly escalations?: Readonly<Record<string, EscalationRecord>>
    },
  ): void {
    this.persistJournal(stateDir, {
      version: 1,
      ...(journal.hostStartedAt === undefined ? {} : { hostStartedAt: journal.hostStartedAt }),
      hostIntervals: journal.hostIntervals ?? [],
      occurrences: changes.occurrences ?? journal.occurrences,
      escalations: changes.escalations ?? journal.escalations,
    })
  }

  private get log(): (message: string) => void {
    return this.options.log ?? ((message: string) => console.error(`[dependencies] ${message}`))
  }

  private now(): number {
    const value = this.options.now === undefined ? Date.now() : this.options.now()
    if (!Number.isFinite(value)) throw new Error('dependencies: invalid clock value')
    return value
  }

  private timeZone(): string {
    const configured = this.options.timeZone
    const candidate =
      typeof configured === 'function' ? configured() : (configured ?? localTimeZone())
    return typeof candidate === 'string' && isValidTimeZone(candidate) ? candidate : 'UTC'
  }

  private gitRunner(): GitRunner {
    return this.options.git ?? defaultGitRunner
  }

  private config(): ResolvedConfig {
    try {
      return resolveConfig(this.rawConfig, this.options.env, this.options.home)
    } catch (error) {
      this.log(`invalid Dependencies config ignored: ${errorText(error)}`)
      return resolveConfig({}, this.options.env, this.options.home)
    }
  }

  private stateDirFor(config: ResolvedConfig): string {
    return resolve(this.options.stateDir ?? join(config.dshHome, 'dependencies'))
  }

  private withLock<T>(run: (config: ResolvedConfig, stateDir: string) => Promise<T>): Promise<T> {
    const config = this.config()
    const stateDir = this.stateDirFor(config)
    return withStateLock(stateDir, () => run(config, stateDir))
  }

  private serviceOf(name: string): unknown {
    try {
      return this.ctx.get(name)
    } catch {
      return undefined
    }
  }

  private goalServicesAvailable(): boolean {
    return this.serviceOf('goals') !== undefined || this.serviceOf('goalLoop') !== undefined
  }

  private liveAgent(sessionId: string): unknown {
    const agents = this.serviceOf('agents')
    if (typeof agents !== 'object' || agents === null) return undefined
    const get = (agents as { get?: unknown }).get
    if (typeof get !== 'function') return undefined
    try {
      return get.call(agents, sessionId)
    } catch {
      return undefined
    }
  }

  private currentGoalFor(sessionId: string): Record<string, unknown> | undefined {
    const goals = this.serviceOf('goals')
    if (typeof goals !== 'object' || goals === null) return undefined
    const get = (goals as { get?: unknown }).get
    if (typeof get !== 'function') return undefined
    const agent = this.liveAgent(sessionId)
    if (agent === undefined) return undefined
    try {
      const value = get.call(goals, agent)
      return isRecord(value) ? value : undefined
    } catch {
      return undefined
    }
  }

  private async persistedGoalFor(sessionId: string): Promise<OccurrenceGoalState> {
    const query = this.serviceOf('sessionQuery') as
      | {
          observeSession?: (
            sessionId: string,
            options?: { signal?: AbortSignal },
          ) => Promise<{
            readonly events?: readonly unknown[]
            [Symbol.dispose]?(): void
          }>
        }
      | undefined
    if (query === undefined || typeof query.observeSession !== 'function')
      return { present: false, recoverable: false }
    try {
      const observation = await query.observeSession(sessionId)
      try {
        return classifyPersistedGoalEvents(observation.events ?? [])
      } finally {
        observation[Symbol.dispose]?.()
      }
    } catch {
      return { present: false, recoverable: false }
    }
  }

  private async occurrenceGoalState(occurrence: Occurrence): Promise<OccurrenceGoalState> {
    if (occurrence.sessionId === undefined) return { present: false, recoverable: false }
    const expected = occurrenceGoalObjective(occurrence)
    const live = this.currentGoalFor(occurrence.sessionId)
    if (live !== undefined) {
      if (live.objective !== expected) return { present: false, recoverable: false }
      const loop = this.serviceOf('goalLoop') as
        | { continuation?: (sessionId: string) => Promise<unknown> }
        | undefined
      if (loop !== undefined && typeof loop.continuation === 'function') {
        try {
          const classified = await loop.continuation(occurrence.sessionId)
          if (isRecord(classified)) {
            return {
              present: true,
              recoverable: classified.recoverable === true,
              objective: expected,
            }
          }
        } catch (error) {
          this.log(`goal continuation query failed for ${occurrence.sessionId}: ${errorText(error)}`)
        }
      }
      const waitingUser =
        live.phase === 'blocked' &&
        isRecord(live.blockedReason) &&
        live.blockedReason.code === 'validated-stop'
      const recoverable =
        (live.phase === 'active' && live.activation === 'armed') || waitingUser
      return { present: true, recoverable, objective: expected }
    }
    const persisted = await this.persistedGoalFor(occurrence.sessionId)
    if (!persisted.present || persisted.objective !== expected)
      return { present: false, recoverable: false }
    return { present: true, recoverable: persisted.recoverable, objective: expected }
  }

  private createOccurrenceGoal(sessionId: string, occurrence: Occurrence): void {
    const goals = this.serviceOf('goals')
    if (typeof goals !== 'object' || goals === null) {
      this.log(`could not create occurrence goal for ${sessionId}: Goal Service unavailable`)
      return
    }
    const get = (goals as { get?: unknown }).get
    const create = (goals as { create?: unknown }).create
    if (typeof get !== 'function' || typeof create !== 'function') {
      this.log(`could not create occurrence goal for ${sessionId}: Goal Service is incomplete`)
      return
    }
    const agents = this.serviceOf('agents')
    if (typeof agents !== 'object' || agents === null) {
      this.log(`could not create occurrence goal for ${sessionId}: Agent registry unavailable`)
      return
    }
    const getAgent = (agents as { get?: unknown }).get
    if (typeof getAgent !== 'function') {
      this.log(`could not create occurrence goal for ${sessionId}: Agent lookup unavailable`)
      return
    }
    let agent: unknown
    try {
      agent = getAgent.call(agents, sessionId)
    } catch (error) {
      this.log(`could not create occurrence goal for ${sessionId}: Agent lookup failed: ${errorText(error)}`)
      return
    }
    if (agent === undefined) {
      this.log(`could not create occurrence goal for ${sessionId}: exact live Agent unavailable`)
      return
    }
    try {
      const current = get.call(goals, agent)
      if (isRecord(current) && current.phase !== 'complete') return
      create.call(goals, agent, { objective: occurrenceGoalObjective(occurrence) })
    } catch (error) {
      this.log(`could not create occurrence goal for ${sessionId}: ${errorText(error)}`)
    }
  }

  private scheduleService(): ScheduleApi | undefined {
    const value = this.serviceOf('schedule')
    if (typeof value !== 'object' || value === null) return undefined
    const schedule = value as Partial<ScheduleApi>
    if (
      typeof schedule.create !== 'function' ||
      typeof schedule.edit !== 'function' ||
      typeof schedule.catalog !== 'function'
    ) {
      return undefined
    }
    return value as ScheduleApi
  }

  private placementService(): AutomationPlacementServiceLike | undefined {
    const value = this.serviceOf('automationPlacement')
    return placementServiceAvailable(value) ? (value as AutomationPlacementServiceLike) : undefined
  }

  private workspaceRegistry(): WorkspaceRegistryLike | undefined {
    const value = this.serviceOf('workspaceRegistry')
    return typeof value === 'object' && value !== null
      ? (value as WorkspaceRegistryLike)
      : undefined
  }

  private sessionLiveDefault(sessionId: string): boolean | undefined {
    const agents = this.serviceOf('agents')
    if (typeof agents === 'object' && agents !== null) {
      const get = (agents as { get?: unknown }).get
      if (typeof get === 'function') {
        try {
          return get.call(agents, sessionId) !== undefined
        } catch (error) {
          this.log(`agent registry lookup failed for ${sessionId}: ${errorText(error)}`)
        }
      }
    }
    const sessions = this.serviceOf('sessions')
    if (typeof sessions === 'object' && sessions !== null) {
      const get = (sessions as { get?: unknown }).get
      if (typeof get === 'function') {
        try {
          return get.call(sessions, sessionId) !== undefined
        } catch (error) {
          this.log(`session lookup failed for ${sessionId}: ${errorText(error)}`)
        }
      }
    }
    return undefined
  }

  private setupStatus(remoteAgentsStateDir: string): ClusterSetupStatus {
    try {
      const reader = this.options.readSetupStatus ?? readClusterSetupStatus
      return reader(remoteAgentsStateDir)
    } catch (error) {
      return {
        status: 'unknown',
        previouslyConfigured: false,
        reason: `cluster setup status could not be read: ${errorText(error)}`,
      }
    }
  }

  private remoteAgentsStateDirFromLoader(): string | undefined {
    const loader = this.serviceOf('loader')
    if (typeof loader !== 'object' || loader === null) return undefined
    const entriesMethod = (loader as { entries?: unknown }).entries
    if (typeof entriesMethod !== 'function') return undefined
    let entries: unknown
    try {
      entries = entriesMethod.call(loader)
    } catch {
      return undefined
    }
    if (
      typeof entries !== 'object' ||
      entries === null ||
      typeof (entries as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function'
    ) {
      return undefined
    }
    try {
      for (const entry of entries as Iterable<unknown>) {
        if (!isRecord(entry) || !isRecord(entry.options)) continue
        if (entry.options.id !== 'dsh-studio-remote-agents') continue
        const config = entry.options.config
        if (!isRecord(config)) continue
        const raw = config.stateDir
        return typeof raw === 'string' && raw.trim() !== '' ? resolve(raw.trim()) : undefined
      }
    } catch {
      return undefined
    }
    return undefined
  }

  /** Follow the active placement service or the Remote agents row configuration. */
  private remoteAgentsStateDir(config: ResolvedConfig): string {
    const serviceDir = this.placementService()?.stateDir
    if (typeof serviceDir === 'string' && serviceDir.trim() !== '') return resolve(serviceDir)
    if (config.remoteAgentsStateDirExplicit) return config.remoteAgentsStateDir
    return this.remoteAgentsStateDirFromLoader() ?? config.remoteAgentsStateDir
  }

  private normalizeUnavailableRepositories(
    inventory: RepositoryInventory,
    bindings: readonly Binding[],
    selectedConfig: readonly string[] | undefined,
  ): RepositoryInfo[] {
    const knownIds = new Set(
      inventory.repositories.filter((repo) => repo.probe !== 'unavailable').map((repo) => repo.id),
    )
    return inventory.repositories.map((repo) => {
      if (repo.probe !== 'unavailable') return repo
      const binding = bindings.find((candidate) => candidate.workspaceId === repo.workspaceId)
      if (binding === undefined || knownIds.has(binding.repoId)) return repo
      return {
        ...repo,
        id: binding.repoId,
        selected:
          repo.isGit && (selectedConfig === undefined || selectedConfig.includes(binding.repoId)),
      }
    })
  }

  /** Record the current Host process start and reconcile owned tasks. */
  async start(): Promise<void> {
    return this.withLock(async (config, stateDir) => {
      const journal = readJournal(stateDir)
      const nowIso = new Date(this.now()).toISOString()
      const intervals = [...(journal.hostIntervals ?? [])]
      const existingIndex = intervals.findIndex((interval) => interval.id === this.instanceId)
      const nextIntervals: HostInterval[] =
        existingIndex >= 0
          ? intervals.map((interval, index) =>
              index === existingIndex ? { ...interval, lastConfirmedAt: nowIso } : interval,
            )
          : [...intervals, { id: this.instanceId, startedAt: nowIso, lastConfirmedAt: nowIso }]
      this.persistJournal(stateDir, {
        version: 1,
        hostStartedAt: nowIso,
        hostIntervals: nextIntervals,
        occurrences: journal.occurrences,
        escalations: journal.escalations,
      })
      await this.reconcileLocked(config, stateDir)
    })
  }

  /** Record a clean Host stop for this process interval. */
  async stopHostCleanly(): Promise<void> {
    return this.withLock(async (_config, stateDir) => {
      const journal = readJournal(stateDir)
      const nowIso = new Date(this.now()).toISOString()
      let changed = false
      const intervals = (journal.hostIntervals ?? []).map((interval) => {
        if (interval.id !== this.instanceId) return interval
        changed = true
        return { ...interval, stoppedAt: interval.stoppedAt ?? nowIso, lastConfirmedAt: nowIso }
      })
      if (!changed) return
      this.persistJournal(stateDir, {
        version: 1,
        ...(journal.hostStartedAt === undefined ? {} : { hostStartedAt: journal.hostStartedAt }),
        hostIntervals: intervals,
        occurrences: journal.occurrences,
        escalations: journal.escalations,
      })
    })
  }

  async reconcile(): Promise<void> {
    return this.withLock(async (config, stateDir) => {
      await this.reconcileLocked(config, stateDir)
    })
  }

  private async reconcileLocked(config: ResolvedConfig, stateDir: string): Promise<void> {
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const timeZone = this.timeZone()
    const status = this.setupStatus(this.remoteAgentsStateDir(config))
    const placement = this.placementService()
    const decision = decidePlacement(status, placement !== undefined, config.standaloneConfirmedFor)
    const schedule = this.scheduleService()
    const inventory = await resolveRepositoryInventory(
      this.workspaceRegistry(),
      config.repositories,
      this.gitRunner(),
      this.log,
    )
    let bindings = readBindings(stateDir)
    const repositories = this.normalizeUnavailableRepositories(
      inventory,
      bindings,
      config.repositories,
    )
    const selected = new Map(
      repositories.filter((repo) => repo.selected).map((repo) => [repo.id, repo]),
    )
    let bindingsChanged = false

    let catalog: Map<string, ScheduleTask> | undefined
    if (schedule !== undefined) {
      try {
        const tasks = await schedule.catalog()
        catalog = new Map(tasks.map((task) => [task.id, task]))
      } catch (error) {
        this.log(`Schedule catalog could not be read: ${errorText(error)}`)
      }
    }

    const saveBindings = (): void => {
      if (!bindingsChanged) return
      try {
        this.persistBindings(stateDir, bindings)
        bindingsChanged = false
      } catch (error) {
        this.log(`bindings could not be saved: ${errorText(error)}`)
      }
    }

    const clearMark = async (taskId: string): Promise<void> => {
      const service = this.placementService()
      if (service === undefined) return
      try {
        await service.clear(taskId)
      } catch (error) {
        this.log(`leader-only mark for ${taskId} could not be cleared: ${errorText(error)}`)
      }
    }

    const prompt = bootstrapPrompt()
    const promptDigest = promptHash(prompt)
    let intents = readIntents(stateDir)
    const removeIntentFor = (repoId: string): void => {
      const nextIntents = intents.filter((intent) => intent.repoId !== repoId)
      if (nextIntents.length === intents.length) return
      try {
        this.persistIntents(stateDir, nextIntents)
        intents = nextIntents
      } catch (error) {
        this.log(`creation intent for ${repoId} could not be cleared: ${errorText(error)}`)
      }
    }
    const boundRepos = new Set(bindings.map((binding) => binding.repoId))
    const withoutStale = intents.filter((intent) => !boundRepos.has(intent.repoId))
    if (withoutStale.length !== intents.length) {
      try {
        this.persistIntents(stateDir, withoutStale)
        intents = withoutStale
      } catch (error) {
        this.log(`stale creation intents could not be cleared: ${errorText(error)}`)
      }
    }
    const deferredIntentRepos = new Set<string>()
    const deferredIntentWorkspaces = new Set<string>()
    const deferredIntentTasks = new Map<string, ScheduleTask>()
    if (catalog !== undefined) {
      const occupied = new Set(bindings.map((binding) => binding.taskId))
      for (const intent of [...intents]) {
        if (bindings.some((binding) => binding.repoId === intent.repoId)) continue
        const candidates = [...catalog.values()].filter(
          (task) =>
            !occupied.has(task.id) &&
            isBootstrapPrompt(task.prompt) &&
            task.title === intent.taskTitle,
        )
        if (candidates.length === 0) continue
        if (candidates.length > 1) {
          this.log(
            `multiple owned Schedule tasks match the creation intent for ${intent.repoId}; leaving tasks and intent untouched`,
          )
          deferredIntentRepos.add(intent.repoId)
          deferredIntentWorkspaces.add(intent.workspaceId)
          continue
        }
        const candidate = candidates[0] as ScheduleTask
        const selectedRepo = selected.get(intent.repoId)
        if (selectedRepo === undefined) {
          const explicitlyDeselected =
            config.repositories !== undefined && !config.repositories.includes(intent.repoId)
          const unavailable =
            !explicitlyDeselected &&
            (!inventory.complete ||
              repositories.some(
                (repo) =>
                  repo.probe === 'unavailable' &&
                  (repo.id === intent.repoId || repo.workspaceId === intent.workspaceId),
              ))
          if (unavailable) {
            deferredIntentRepos.add(intent.repoId)
            deferredIntentWorkspaces.add(intent.workspaceId)
            deferredIntentTasks.set(candidate.id, candidate)
            continue
          }
          if (schedule === undefined) continue
          const deleted = await deleteTask(schedule, candidate, this.log)
          if (!deleted) continue
          await clearMark(candidate.id)
          occupied.delete(candidate.id)
          removeIntentFor(intent.repoId)
          continue
        }
        const adopted: Binding = {
          repoId: selectedRepo.id,
          taskId: candidate.id,
          title: selectedRepo.title,
          workspaceId: selectedRepo.workspaceId,
          frequency: intent.frequency,
          timeZone: intent.timeZone,
          anchorAt: intent.anchorAt,
          scheduleRevision: intent.scheduleRevision,
          promptHash: intent.promptHash,
          createdAt: intent.createdAt,
          ...(candidate.status === 'paused' ? { pausedByPlugin: true } : {}),
        }
        bindings.push(adopted)
        occupied.add(candidate.id)
        try {
          this.persistBindings(stateDir, bindings)
          bindingsChanged = false
          removeIntentFor(intent.repoId)
        } catch (error) {
          this.log(
            `adopted binding for ${selectedRepo.title} could not be saved: ${errorText(error)}`,
          )
          bindingsChanged = true
          deferredIntentRepos.add(intent.repoId)
          deferredIntentWorkspaces.add(intent.workspaceId)
        }
      }
    }

    // Only an explicit deselection, a removed Workspace, or a confirmed new
    // identity removes a task; an unprobeable checkout keeps its task.
    const removeOwned = async (binding: Binding): Promise<boolean> => {
      if (schedule === undefined || catalog === undefined) return false
      const task = catalog.get(binding.taskId)
      if (task !== undefined) {
        const deleted = await deleteTask(schedule, task, this.log)
        if (!deleted) return false
      }
      await clearMark(binding.taskId)
      bindingsChanged = true
      return true
    }
    const currentById = new Map(repositories.map((repo) => [repo.id, repo]))
    const byWorkspace = new Map<string, RepositoryInfo[]>()
    for (const repo of repositories) {
      const list = byWorkspace.get(repo.workspaceId) ?? []
      list.push(repo)
      byWorkspace.set(repo.workspaceId, list)
    }
    const kept: Binding[] = []
    for (const binding of bindings) {
      if (config.repositories !== undefined && !config.repositories.includes(binding.repoId)) {
        if (await removeOwned(binding)) continue
        kept.push(binding)
        continue
      }
      if (selected.has(binding.repoId)) {
        kept.push(binding)
        continue
      }
      if (currentById.has(binding.repoId)) {
        kept.push(binding)
        continue
      }
      if (!inventory.complete) {
        kept.push(binding)
        continue
      }
      const workspaceRepos = byWorkspace.get(binding.workspaceId) ?? []
      if (workspaceRepos.length === 0) {
        if (await removeOwned(binding)) continue
        kept.push(binding)
        continue
      }
      if (workspaceRepos.some((repo) => repo.probe === 'unavailable')) {
        kept.push(binding)
        continue
      }
      if (workspaceRepos.some((repo) => repo.probe === 'git')) {
        if (await removeOwned(binding)) continue
      }
      kept.push(binding)
    }
    bindings = kept

    if (decision.mode === 'blocked') {
      if (schedule !== undefined && catalog !== undefined) {
        const remaining: Binding[] = []
        for (const binding of bindings) {
          const task = catalog.get(binding.taskId)
          if (task === undefined) {
            await clearMark(binding.taskId)
            bindingsChanged = true
            continue
          }
          if (task.status === 'active') {
            const outcome = await updateTask(schedule, task, { active: false }, this.log)
            if (outcome.kind === 'missing') {
              await clearMark(binding.taskId)
              bindingsChanged = true
              continue
            }
            if (outcome.kind === 'updated') {
              remaining.push({ ...binding, pausedByPlugin: true })
              bindingsChanged = true
              continue
            }
          }
          remaining.push(binding)
        }
        bindings = remaining
        for (const task of deferredIntentTasks.values()) {
          if (task.status !== 'active') continue
          const outcome = await updateTask(schedule, task, { active: false }, this.log)
          if (outcome.kind === 'missing') {
            await clearMark(task.id)
          }
        }
      } else {
        this.log(
          'Schedule service is unavailable; placement-blocked reconciliation cannot pause tasks',
        )
      }
      saveBindings()
    } else {
      for (const repo of selected.values()) {
        try {
          let index = bindings.findIndex((binding) => binding.repoId === repo.id)
          let binding = index >= 0 ? bindings[index] : undefined
          if (binding !== undefined && schedule !== undefined && catalog !== undefined) {
            const task = catalog.get(binding.taskId)
            if (task === undefined) {
              // Task disappeared: drop the binding, clean a stale mark, recreate below.
              await clearMark(binding.taskId)
              bindings.splice(index, 1)
              bindingsChanged = true
              binding = undefined
              index = -1
            } else {
              const desiredFrequency = config.frequency
              const desiredTimeZone = timeZone
              let anchorAt = binding.anchorAt
              const timingChanged =
                binding.frequency !== desiredFrequency ||
                binding.timeZone !== desiredTimeZone ||
                Number.isNaN(Date.parse(anchorAt))
              if (timingChanged) {
                anchorAt = nextOccurrence(
                  desiredFrequency,
                  desiredTimeZone,
                  undefined,
                  new Date(nowMs),
                ).toISOString()
              }
              const revision = scheduleRevision(desiredFrequency, desiredTimeZone, anchorAt)
              const patch: {
                title?: string
                prompt?: string
                timing?: unknown
                target?: ScheduleTargetRequest
                active?: boolean
              } = {}
              if (task.title !== taskTitleFor(repo.title) || binding.title !== repo.title) {
                patch.title = taskTitleFor(repo.title)
              }
              if (task.prompt.trim() !== prompt || binding.promptHash !== promptDigest) {
                patch.prompt = prompt
              }
              if (
                task.target?.kind !== 'new' ||
                task.target?.create?.workspaceId !== repo.workspaceId
              ) {
                patch.target = { kind: 'new', create: { workspaceId: repo.workspaceId } }
              }
              if (timingChanged || binding.scheduleRevision !== revision) {
                patch.timing = buildTiming(desiredFrequency, desiredTimeZone, anchorAt)
              }
              if (binding.pausedByPlugin === true && task.status === 'paused') {
                patch.active = true
              }
              if (Object.keys(patch).length > 0) {
                const outcome = await updateTask(schedule, task, patch, this.log)
                if (outcome.kind === 'missing') {
                  await clearMark(binding.taskId)
                  bindings.splice(index, 1)
                  bindingsChanged = true
                  binding = undefined
                  index = -1
                } else if (outcome.kind === 'failed') {
                  continue
                }
              }
              if (binding !== undefined) {
                if (decision.mode === 'cluster' && placement !== undefined) {
                  try {
                    await placement.setLeaderOnly(binding.taskId)
                  } catch (error) {
                    this.log(
                      `leader-only mark for ${binding.taskId} could not be ensured: ${errorText(error)}`,
                    )
                  }
                } else if (decision.mode === 'standalone' && placement !== undefined) {
                  try {
                    if (placement.isLeaderOnly(binding.taskId))
                      await placement.clear(binding.taskId)
                  } catch (error) {
                    this.log(
                      `leader-only mark for ${binding.taskId} could not be cleared: ${errorText(error)}`,
                    )
                  }
                }
                const nextBinding: Binding = {
                  repoId: binding.repoId,
                  taskId: binding.taskId,
                  title: repo.title,
                  workspaceId: repo.workspaceId,
                  frequency: desiredFrequency,
                  timeZone: desiredTimeZone,
                  anchorAt,
                  scheduleRevision: revision,
                  promptHash: promptDigest,
                  createdAt: binding.createdAt,
                }
                const changed =
                  binding.title !== nextBinding.title ||
                  binding.workspaceId !== nextBinding.workspaceId ||
                  binding.frequency !== nextBinding.frequency ||
                  binding.timeZone !== nextBinding.timeZone ||
                  binding.anchorAt !== nextBinding.anchorAt ||
                  binding.scheduleRevision !== nextBinding.scheduleRevision ||
                  binding.promptHash !== nextBinding.promptHash ||
                  binding.pausedByPlugin !== undefined
                if (changed) {
                  bindings.splice(index, 1, nextBinding)
                  bindingsChanged = true
                }
                continue
              }
            }
          }
          if (binding === undefined) {
            if (schedule === undefined) {
              this.log(`Schedule service is unavailable; task for ${repo.title} was not created`)
              continue
            }
            if (
              deferredIntentRepos.has(repo.id) ||
              deferredIntentWorkspaces.has(repo.workspaceId) ||
              (catalog === undefined &&
                intents.some(
                  (intent) => intent.repoId === repo.id || intent.workspaceId === repo.workspaceId,
                ))
            ) {
              this.log(`creation intent for ${repo.title} is deferred by task recovery`)
              continue
            }
            const anchorAt = nextOccurrence(
              config.frequency,
              timeZone,
              undefined,
              new Date(nowMs),
            ).toISOString()
            const title = taskTitleFor(repo.title)
            const intent: CreationIntent = {
              repoId: repo.id,
              title: repo.title,
              taskTitle: title,
              workspaceId: repo.workspaceId,
              frequency: config.frequency,
              timeZone,
              anchorAt,
              scheduleRevision: scheduleRevision(config.frequency, timeZone, anchorAt),
              promptHash: promptDigest,
              createdAt: nowIso,
            }
            const nextIntents = [...intents.filter((entry) => entry.repoId !== repo.id), intent]
            try {
              this.persistIntents(stateDir, nextIntents)
              intents = nextIntents
            } catch (error) {
              this.log(`creation intent for ${repo.title} could not be saved: ${errorText(error)}`)
              continue
            }
            const timing = buildTiming(intent.frequency, intent.timeZone, intent.anchorAt)
            const request: ScheduleCreateRequest = {
              title: intent.taskTitle,
              prompt,
              timing,
              target: { kind: 'new', create: { workspaceId: repo.workspaceId } },
            }
            let created: ScheduleTask | undefined
            if (decision.mode === 'cluster') {
              if (placement === undefined) continue
              try {
                created = await placement.createLeaderTask(request)
              } catch (error) {
                this.log(
                  `leader-only task for ${repo.title} could not be created: ${errorText(error)}`,
                )
                continue
              }
            } else {
              try {
                created = await schedule.create(request)
              } catch (error) {
                this.log(`task for ${repo.title} could not be created: ${errorText(error)}`)
                continue
              }
            }
            if (!isTaskLike(created)) {
              this.log(`task creation for ${repo.title} returned no task id`)
              continue
            }
            if (decision.mode !== 'cluster' && placement !== undefined) {
              try {
                if (placement.isLeaderOnly(created.id)) await placement.clear(created.id)
              } catch (error) {
                this.log(
                  `leader-only mark for ${created.id} could not be cleared: ${errorText(error)}`,
                )
              }
            }
            const nextBinding: Binding = {
              repoId: repo.id,
              taskId: created.id,
              title: repo.title,
              workspaceId: repo.workspaceId,
              frequency: intent.frequency,
              timeZone: intent.timeZone,
              anchorAt: intent.anchorAt,
              scheduleRevision: intent.scheduleRevision,
              promptHash: intent.promptHash,
              createdAt: intent.createdAt,
            }
            bindings.push(nextBinding)
            try {
              this.persistBindings(stateDir, bindings)
              bindingsChanged = false
            } catch (error) {
              bindings.pop()
              this.log(
                `binding for ${repo.title} could not be saved after task creation: ${errorText(error)}`,
              )
              continue
            }
            removeIntentFor(repo.id)
          }
        } catch (error) {
          this.log(`reconciliation for repository ${repo.title} failed: ${errorText(error)}`)
        }
      }
      saveBindings()
    }

    await this.reconcileJournalLocked({
      config,
      stateDir,
      placement,
      decisionMode: decision.mode,
      bindings,
      nowMs,
      nowIso,
    })
  }

  private async reconcileJournalLocked(input: {
    readonly config: ResolvedConfig
    readonly stateDir: string
    readonly placement: AutomationPlacementServiceLike | undefined
    readonly decisionMode: PlacementSnapshot['mode']
    readonly bindings: readonly Binding[]
    readonly nowMs: number
    readonly nowIso: string
  }): Promise<void> {
    const journal = readJournal(input.stateDir)
    const occurrences: Record<string, Occurrence> = { ...journal.occurrences }
    const escalations: Record<string, EscalationRecord> = { ...journal.escalations }
    let changed = false
    let heartbeatChanged = false
    const nextIntervals = (journal.hostIntervals ?? []).map((interval) => {
      if (
        interval.id !== this.instanceId ||
        interval.stoppedAt !== undefined ||
        interval.lastConfirmedAt === input.nowIso
      ) {
        return interval
      }
      heartbeatChanged = true
      return { ...interval, lastConfirmedAt: input.nowIso }
    })
    if (heartbeatChanged) changed = true

    // Started occurrences from previous Host processes or dead sessions can never
    // be rerun; record them as outcome-unknown interrupted.
    for (const [key, occurrence] of Object.entries(occurrences)) {
      if (occurrence.state !== 'started') continue
      const goalAware = this.goalServicesAvailable()
      const goalState = goalAware ? await this.occurrenceGoalState(occurrence) : undefined
      let stale = false
      if (occurrence.processId !== undefined) {
        stale = occurrence.processId !== this.processId
      } else if (occurrence.startedAt !== undefined && journal.hostStartedAt !== undefined) {
        const startedMs = Date.parse(occurrence.startedAt)
        const hostStartMs = Date.parse(journal.hostStartedAt)
        stale = !Number.isNaN(startedMs) && !Number.isNaN(hostStartMs) && startedMs < hostStartMs
      }
      if (!stale && occurrence.sessionId !== undefined) {
        try {
          const live =
            this.options.sessionLive !== undefined
              ? await this.options.sessionLive(occurrence.sessionId)
              : this.sessionLiveDefault(occurrence.sessionId)
          if (live === false) stale = true
        } catch (error) {
          this.log(`session live check failed for ${occurrence.sessionId}: ${errorText(error)}`)
        }
      }
      if (stale) {
        if (goalState?.recoverable === true) continue
      } else {
        if (!goalAware) continue
        if (goalState?.recoverable === true) continue
        const live =
          occurrence.sessionId === undefined ? undefined : this.liveAgent(occurrence.sessionId)
        const status =
          isRecord(live) && typeof live.status === 'string' ? live.status : undefined
        if (live !== undefined && status === 'running') continue
      }
      occurrences[key] = {
        ...occurrence,
        state: 'unknown',
        reason: 'interrupted',
        updatedAt: input.nowIso,
      }
      changed = true
    }
    const acknowledge: string[] = []

    if (input.decisionMode === 'standalone') {
      const evidenceFn = this.options.runtimeEvidence
      for (const binding of input.bindings) {
        const expected = occurrencesUpTo(
          binding.frequency,
          binding.timeZone,
          binding.anchorAt,
          new Date(input.nowMs),
          32,
        )
        for (const occurrence of expected) {
          const occurrenceMs = occurrence.getTime()
          const occurrenceEnd = occurrenceMs + ACCEPTANCE_WINDOW_MS
          if (occurrenceEnd > input.nowMs) continue
          const key = occurrenceKey(binding.repoId, occurrenceMs)
          if (occurrences[key] !== undefined || escalations[key] !== undefined) continue
          let evidence: RuntimeEvidence
          if (evidenceFn !== undefined) {
            try {
              evidence = await evidenceFn(occurrenceMs, occurrenceEnd, nextIntervals)
            } catch (error) {
              this.log(`runtime evidence failed: ${errorText(error)}`)
              evidence = 'unknown'
            }
          } else {
            evidence = evaluateHostAvailability(
              nextIntervals,
              occurrenceMs,
              occurrenceEnd,
              input.nowMs,
              this.instanceId,
            )
          }
          const scheduledAt = new Date(occurrenceMs).toISOString()
          const base = {
            occurrenceKey: key,
            repoId: binding.repoId,
            repository: binding.title,
            scheduledAt,
            scheduleRevision: binding.scheduleRevision,
            updatedAt: input.nowIso,
          }
          if (evidence === 'running') {
            occurrences[key] = {
              ...base,
              state: 'skipped',
              reason: 'not-started',
              cause: 'not-started',
              scope: 'proven',
              localEvidence: true,
              provenMiss: true,
              escalationKey: key,
            }
            escalations[key] = {
              key,
              occurrenceKey: key,
              occurrenceAt: scheduledAt,
              repository: binding.title,
              repoId: binding.repoId,
              cause: 'not-started',
              status: 'pending',
              url: null,
              scheduleRevision: binding.scheduleRevision,
              createdAt: input.nowIso,
              updatedAt: input.nowIso,
            }
          } else if (evidence === 'offline') {
            occurrences[key] = {
              ...base,
              state: 'skipped',
              reason: 'host-offline',
              scope: 'local',
              localEvidence: true,
            }
          } else {
            occurrences[key] = {
              ...base,
              state: 'unknown',
              reason: 'insufficient-runtime-evidence',
              scope: 'local',
              localEvidence: true,
            }
          }
          changed = true
        }
      }
    } else if (input.decisionMode === 'cluster') {
      const placement = input.placement
      if (placement !== undefined && typeof placement.suppressionObservations === 'function') {
        let observations: readonly PlacementObservation[] = []
        try {
          observations = placement.suppressionObservations()
        } catch (error) {
          this.log(`suppression observations could not be read: ${errorText(error)}`)
        }
        for (const observation of observations) {
          if (
            !isRecord(observation) ||
            typeof observation.id !== 'string' ||
            typeof observation.taskId !== 'string' ||
            typeof observation.occurrenceAt !== 'string'
          ) {
            continue
          }
          const binding = input.bindings.find(
            (candidate) => candidate.taskId === observation.taskId,
          )
          if (binding === undefined) continue
          const rawOccurrenceAt =
            typeof observation.occurrenceAt === 'string'
              ? observation.occurrenceAt
              : typeof (observation as Record<string, unknown>).scheduledAt === 'string'
                ? ((observation as Record<string, unknown>).scheduledAt as string)
                : undefined
          if (rawOccurrenceAt === undefined) continue
          const occurrenceMs = Date.parse(rawOccurrenceAt)
          if (Number.isNaN(occurrenceMs)) continue
          const key = occurrenceKey(binding.repoId, occurrenceMs)
          const existing = occurrences[key]
          if (
            existing !== undefined &&
            !(existing.state === 'unknown' && existing.sessionId === undefined)
          ) {
            acknowledge.push(observation.id)
            continue
          }
          const cause = suppressionCauseOf(observation.cause)
          occurrences[key] = {
            occurrenceKey: key,
            repoId: binding.repoId,
            repository: binding.title,
            scheduledAt: new Date(occurrenceMs).toISOString(),
            scheduleRevision: binding.scheduleRevision,
            state: 'unknown',
            cause,
            reason: suppressionReason(cause),
            scope: 'local',
            localEvidence: true,
            leadership: { ...observation.leadership },
            ...(existing?.confirmedByOwner === true ? { confirmedByOwner: true } : {}),
            ...(existing?.escalationKey === undefined
              ? {}
              : { escalationKey: existing.escalationKey }),
            ...(typeof observation.messageId === 'string'
              ? { messageId: observation.messageId }
              : {}),
            updatedAt: input.nowIso,
          }
          changed = true
          acknowledge.push(observation.id)
        }
      }
      for (const binding of input.bindings) {
        const expected = occurrencesUpTo(
          binding.frequency,
          binding.timeZone,
          binding.anchorAt,
          new Date(input.nowMs),
          32,
        )
        for (const occurrence of expected) {
          const occurrenceMs = occurrence.getTime()
          if (occurrenceMs + ACCEPTANCE_WINDOW_MS > input.nowMs) continue
          const key = occurrenceKey(binding.repoId, occurrenceMs)
          if (occurrences[key] !== undefined || escalations[key] !== undefined) continue
          occurrences[key] = {
            occurrenceKey: key,
            repoId: binding.repoId,
            repository: binding.title,
            scheduledAt: new Date(occurrenceMs).toISOString(),
            scheduleRevision: binding.scheduleRevision,
            state: 'unknown',
            reason: 'no-local-evidence',
            cause: 'no-local-evidence',
            scope: 'local',
            localEvidence: true,
            updatedAt: input.nowIso,
          }
          changed = true
        }
      }
    }

    if (changed) {
      const next: JournalState = {
        version: 1,
        ...(journal.hostStartedAt === undefined ? {} : { hostStartedAt: journal.hostStartedAt }),
        hostIntervals: nextIntervals,
        occurrences,
        escalations,
      }
      this.persistJournal(input.stateDir, next)
    }
    if (
      acknowledge.length > 0 &&
      input.placement !== undefined &&
      typeof input.placement.acknowledgeSuppressions === 'function'
    ) {
      try {
        await input.placement.acknowledgeSuppressions(acknowledge)
      } catch (error) {
        this.log(`suppression observations could not be acknowledged: ${errorText(error)}`)
      }
    }
  }

  async status(): Promise<DependenciesStatusPayload> {
    return this.withLock(async (config, stateDir) => {
      const nowMs = this.now()
      const timeZone = this.timeZone()
      const setup = this.setupStatus(this.remoteAgentsStateDir(config))
      const providerAvailable = this.placementService() !== undefined
      const placement = decidePlacement(setup, providerAvailable, config.standaloneConfirmedFor)
      const bindings = readBindings(stateDir)
      const inventory = await resolveRepositoryInventory(
        this.workspaceRegistry(),
        config.repositories,
        this.gitRunner(),
        this.log,
      )
      if (!inventory.complete) throw new Error('Workspace registry is unavailable')
      const repositories = this.normalizeUnavailableRepositories(
        inventory,
        bindings,
        config.repositories,
      )
      const journal = readJournal(stateDir)
      let earliest: number | undefined
      for (const binding of bindings) {
        try {
          const next = nextOccurrence(
            binding.frequency,
            binding.timeZone,
            binding.anchorAt,
            new Date(nowMs),
          ).getTime()
          if (earliest === undefined || next < earliest) earliest = next
        } catch (error) {
          this.log(`binding ${binding.repoId} has an invalid schedule rule: ${errorText(error)}`)
        }
      }
      const nextRunAt = new Date(
        earliest ??
          nextOccurrence(config.frequency, timeZone, undefined, new Date(nowMs)).getTime(),
      ).toISOString()
      const escalations = Object.values(journal.escalations)
        .map((escalation) => ({
          key: escalation.key,
          occurrenceAt: escalation.occurrenceAt,
          repository: escalation.repository,
          cause: escalation.cause,
          status: escalation.status,
          url: escalation.url ?? null,
        }))
        .sort((left, right) =>
          left.occurrenceAt === right.occurrenceAt
            ? left.key.localeCompare(right.key)
            : left.occurrenceAt.localeCompare(right.occurrenceAt),
        )
      return {
        placement,
        frequency: config.frequency,
        nextRunAt,
        repositories: repositories.map((repo) => ({
          id: repo.id,
          workspaceId: repo.workspaceId,
          title: repo.title,
          path: repo.path,
          isGit: repo.isGit,
          selected: repo.selected,
        })),
        escalations,
      }
    })
  }

  private refusal(reason: string, message: string): Record<string, unknown> {
    return { admitted: false, reason, message }
  }

  async admit(sessionId: string): Promise<Record<string, unknown>> {
    return this.withLock(async (config, stateDir) => {
      const nowMs = this.now()
      const nowIso = new Date(nowMs).toISOString()
      if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return this.refusal('session-unavailable', 'The invoking session is unavailable.')
      }
      const schedule = this.scheduleService()
      if (schedule === undefined) {
        return this.refusal('schedule-unavailable', 'The Schedule service is unavailable.')
      }
      if (typeof schedule.history !== 'function') {
        return this.refusal(
          'schedule-history-unavailable',
          'Schedule delivery history is unavailable.',
        )
      }
      const bindings = readBindings(stateDir)
      const journal = readJournal(stateDir)
      const matches: Array<{ readonly binding: Binding; readonly record: ScheduleHistoryReceipt }> =
        []
      for (const binding of bindings) {
        let result: unknown
        try {
          result = await schedule.history({ id: binding.taskId, limit: 20 })
        } catch (error) {
          this.log(`Schedule history for ${binding.taskId} failed: ${errorText(error)}`)
          return this.refusal(
            'schedule-history-unavailable',
            'Schedule delivery history could not be read.',
          )
        }
        if (!isRecord(result)) {
          return this.refusal(
            'schedule-history-unavailable',
            'Schedule delivery history is invalid.',
          )
        }
        if (typeof result.code === 'string') continue
        if (!Array.isArray(result.records)) {
          return this.refusal(
            'schedule-history-unavailable',
            'Schedule delivery history is invalid.',
          )
        }
        for (const record of result.records) {
          if (!isRecord(record)) {
            return this.refusal(
              'schedule-history-unavailable',
              'Schedule delivery history is invalid.',
            )
          }
          if (record.targetSessionId !== sessionId) continue
          if (typeof record.scheduledAt !== 'string' || typeof record.messageId !== 'string') {
            return this.refusal('invalid-delivery', 'The Schedule delivery receipt is invalid.')
          }
          matches.push({
            binding,
            record: record as unknown as ScheduleHistoryReceipt,
          })
        }
      }
      if (matches.length === 0) {
        return this.refusal('no-delivery', 'No owned task delivery was found for this session.')
      }
      if (matches.length > 1) {
        return this.refusal(
          'ambiguous-delivery',
          'More than one owned task delivery matches this session.',
        )
      }
      const { binding, record } = matches[0] as {
        readonly binding: Binding
        readonly record: ScheduleHistoryReceipt
      }
      const scheduledMs = Date.parse(record.scheduledAt as string)
      if (Number.isNaN(scheduledMs)) {
        return this.refusal('invalid-delivery', 'The Schedule receipt time is invalid.')
      }
      const scheduledIso = new Date(scheduledMs).toISOString()
      const scheduledOccurrence = isExpectedOccurrence(
        binding.frequency,
        binding.timeZone,
        binding.anchorAt,
        scheduledMs,
      )
      const base = {
        repoId: binding.repoId,
        repository: binding.title,
        scheduledAt: scheduledIso,
        scheduleRevision: binding.scheduleRevision,
        sessionId,
        messageId: record.messageId,
        ...(scheduledOccurrence ? {} : { trigger: 'manual' as const }),
      }
      const manual = !scheduledOccurrence
      const key = manual
        ? manualOccurrenceKey(binding.repoId, scheduledMs)
        : occurrenceKey(binding.repoId, scheduledMs)
      const existingOccurrence = journal.occurrences[key]
      const existingEscalation = journal.escalations[key]
      const promotable =
        existingOccurrence !== undefined &&
        existingOccurrence.state === 'unknown' &&
        existingOccurrence.scope === 'local' &&
        existingOccurrence.startedAt === undefined &&
        existingOccurrence.sessionId === undefined &&
        existingOccurrence.confirmedByOwner !== true &&
        existingOccurrence.escalationKey === undefined &&
        existingOccurrence.processId === undefined &&
        existingOccurrence.reason !== 'interrupted'
      if (existingEscalation !== undefined || (existingOccurrence !== undefined && !promotable)) {
        return this.refusal('already-recorded', 'This maintenance occurrence was already recorded.')
      }
      if (nowMs - scheduledMs > ACCEPTANCE_WINDOW_MS) {
        if (existingOccurrence === undefined) {
          const occurrence: Occurrence = {
            occurrenceKey: key,
            ...base,
            state: 'skipped',
            reason: 'late-delivery',
            scope: 'local',
            localEvidence: true,
            updatedAt: nowIso,
          }
          this.persistJournalChange(stateDir, journal, {
            occurrences: { ...journal.occurrences, [key]: occurrence },
          })
        }
        return this.refusal(
          'late-delivery',
          'The maintenance occurrence missed its 15-minute acceptance window.',
        )
      }
      if (nowMs < scheduledMs) {
        if (existingOccurrence === undefined) {
          const occurrence: Occurrence = {
            occurrenceKey: key,
            ...base,
            state: 'skipped',
            reason: 'outside-window',
            scope: 'local',
            localEvidence: true,
            updatedAt: nowIso,
          }
          this.persistJournalChange(stateDir, journal, {
            occurrences: { ...journal.occurrences, [key]: occurrence },
          })
        }
        return this.refusal('outside-window', 'The delivery is before its scheduled occurrence.')
      }
      const setup = this.setupStatus(this.remoteAgentsStateDir(config))
      const placement = this.placementService()
      const decision = decidePlacement(
        setup,
        placement !== undefined,
        config.standaloneConfirmedFor,
      )
      if (decision.mode === 'blocked') {
        return this.refusal(
          'placement-blocked',
          decision.reason ?? 'Dependencies task placement is blocked.',
        )
      }
      if (decision.mode === 'cluster') {
        if (placement === undefined) {
          return this.refusal('placement-blocked', 'The placement service is unavailable.')
        }
        let leaderOnly = false
        let activeLeader = false
        try {
          leaderOnly = placement.isLeaderOnly(binding.taskId) === true
          activeLeader = placement.leadershipSnapshot().activeLeader === true
        } catch (error) {
          this.log(`placement authorization failed: ${errorText(error)}`)
          return this.refusal('not-leader', 'Placement authorization could not be verified.')
        }
        if (!leaderOnly || !activeLeader) {
          return this.refusal(
            'not-leader',
            'This PC is not the active leader for this leader-only task.',
          )
        }
      }
      const occurrence: Occurrence = {
        occurrenceKey: key,
        ...base,
        state: 'started',
        startedAt: nowIso,
        updatedAt: nowIso,
        processId: this.processId,
      }
      this.persistJournalChange(stateDir, journal, {
        occurrences: { ...journal.occurrences, [key]: occurrence },
      })
      this.createOccurrenceGoal(sessionId, occurrence)
      return {
        admitted: true,
        occurrenceKey: key,
        repository: binding.title,
        scheduledAt: scheduledIso,
        ...(manual ? { manual: true } : {}),
        instructions: maintenancePrompt(),
      }
    })
  }

  async finish(sessionId: string, input: FinishInput): Promise<Record<string, unknown>> {
    return this.withLock(async (_config, stateDir) => {
      const outcome = input.outcome
      if (
        outcome !== 'completed' &&
        outcome !== 'failed' &&
        outcome !== 'blocked' &&
        outcome !== 'skipped'
      ) {
        return { recorded: false, reason: 'invalid-outcome' }
      }
      if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return { recorded: false, reason: 'session-unavailable' }
      }
      const journal = readJournal(stateDir)
      const occurrences = Object.values(journal.occurrences)
      const started = occurrences.find(
        (occurrence) => occurrence.sessionId === sessionId && occurrence.state === 'started',
      )
      if (started === undefined) {
        const finished = occurrences.find(
          (occurrence) => occurrence.sessionId === sessionId && occurrence.state !== 'started',
        )
        if (finished === undefined) {
          return { recorded: false, reason: 'no-started-occurrence' }
        }
        if (finished.state === 'unknown') {
          return {
            recorded: false,
            reason: 'interrupted',
            occurrenceKey: finished.occurrenceKey,
            state: finished.state,
          }
        }
        if (finished.state === 'skipped' && (finished.startedAt === undefined || finished.finishedAt === undefined)) {
          return { recorded: false, reason: 'no-started-occurrence' }
        }
        return {
          recorded: false,
          reason: 'already-finished',
          occurrenceKey: finished.occurrenceKey,
          outcome: finished.state,
          ...(finished.summary === undefined ? {} : { summary: finished.summary }),
          ...(finished.links === undefined ? {} : { links: finished.links }),
          ...(finished.blocker === undefined ? {} : { blocker: finished.blocker }),
          ...(finished.finishedAt === undefined ? {} : { finishedAt: finished.finishedAt }),
        }
      }
      const links = Array.isArray(input.links)
        ? input.links.filter((link): link is string => typeof link === 'string')
        : undefined
      const summary = typeof input.summary === 'string' ? input.summary : undefined
      const blocker = typeof input.blocker === 'string' ? input.blocker : undefined
      const nowIso = new Date(this.now()).toISOString()
      const updated: Occurrence = {
        ...started,
        state: outcome as OccurrenceState,
        finishedAt: nowIso,
        updatedAt: nowIso,
        ...(summary === undefined ? {} : { summary }),
        ...(links === undefined ? {} : { links }),
        ...(blocker === undefined ? {} : { blocker }),
      }
      this.persistJournalChange(stateDir, journal, {
        occurrences: { ...journal.occurrences, [started.occurrenceKey]: updated },
      })
      return { recorded: true, occurrenceKey: started.occurrenceKey, outcome }
    })
  }

  async sessionEnded(sessionId: string, reason?: unknown): Promise<void> {
    return this.withLock(async (_config, stateDir) => {
      const journal = readJournal(stateDir)
      const occurrences = { ...journal.occurrences }
      let changed = false
      const nowIso = new Date(this.now()).toISOString()
      const ownerStopped = isOwnerAbortReason(reason)
      for (const [key, occurrence] of Object.entries(occurrences)) {
        if (occurrence.sessionId !== sessionId || occurrence.state !== 'started') continue
        if (!ownerStopped) {
          const goalState = await this.occurrenceGoalState(occurrence)
          if (goalState.recoverable) continue
        }
        occurrences[key] = {
          ...occurrence,
          state: 'unknown',
          reason: 'interrupted',
          updatedAt: nowIso,
        }
        changed = true
      }
      if (!changed) return
      this.persistJournalChange(stateDir, journal, { occurrences })
    })
  }

  async goalChanged(sessionId: string, operation?: string): Promise<void> {
    if (operation === 'create' || operation === 'resume' || operation === 'edit') return
    return this.withLock(async (_config, stateDir) => {
      const journal = readJournal(stateDir)
      const occurrences = { ...journal.occurrences }
      let changed = false
      const nowIso = new Date(this.now()).toISOString()
      for (const [key, occurrence] of Object.entries(occurrences)) {
        if (occurrence.sessionId !== sessionId || occurrence.state !== 'started') continue
        const goalState = await this.occurrenceGoalState(occurrence)
        if (goalState.recoverable) continue
        occurrences[key] = {
          ...occurrence,
          state: 'unknown',
          reason: 'interrupted',
          updatedAt: nowIso,
        }
        changed = true
      }
      if (!changed) return
      this.persistJournalChange(stateDir, journal, { occurrences })
    })
  }

  async incidents(raw: IncidentInput): Promise<Record<string, unknown>> {
    return this.withLock(async (config, stateDir) => {
      const action = raw.action
      if (typeof action !== 'string') {
        return { ok: false, reason: 'invalid-arguments', message: 'action is required' }
      }
      if (action === 'list' || action === 'confirm') {
        try {
          await this.reconcileLocked(config, stateDir)
        } catch (error) {
          this.log(`reconciliation failed before incidents ${action}: ${errorText(error)}`)
        }
      }
      const journal = readJournal(stateDir)
      if (action === 'list') {
        const escalations = Object.values(journal.escalations)
          .map((escalation) => ({ ...escalation }))
          .sort((left, right) =>
            left.occurrenceAt === right.occurrenceAt
              ? left.key.localeCompare(right.key)
              : left.occurrenceAt.localeCompare(right.occurrenceAt),
          )
        const occurrences = Object.values(journal.occurrences)
          .filter((occurrence) => occurrence.state === 'unknown' && occurrence.scope === 'local')
          .sort((left, right) =>
            left.scheduledAt === right.scheduledAt
              ? left.occurrenceKey.localeCompare(right.occurrenceKey)
              : left.scheduledAt.localeCompare(right.scheduledAt),
          )
          .map((occurrence) => ({
            occurrenceKey: occurrence.occurrenceKey,
            repository: occurrence.repository,
            occurrenceAt: occurrence.scheduledAt,
            state: occurrence.state,
            reason: occurrence.reason ?? null,
            cause: occurrence.cause ?? null,
            scope: occurrence.scope ?? null,
            confirmable: true,
          }))
        return { escalations, occurrences }
      }
      if (action === 'instructions') {
        const escalation =
          typeof raw.incidentKey === 'string' ? journal.escalations[raw.incidentKey] : undefined
        return {
          instructions: escalationPrompt(),
          ...(escalation === undefined ? {} : { escalation: { ...escalation } }),
        }
      }
      if (action === 'confirm') {
        const requested = raw.occurrenceKey
        if (typeof requested !== 'string' || requested.trim() === '') {
          return { confirmed: false, reason: 'invalid-arguments' }
        }
        const occurrence = journal.occurrences[requested]
        if (occurrence === undefined) {
          return { confirmed: false, reason: 'occurrence-not-found' }
        }
        if (occurrence.state !== 'unknown' || occurrence.scope !== 'local') {
          return { confirmed: false, reason: 'not-confirmable' }
        }
        const existing = journal.escalations[requested]
        if (existing !== undefined) {
          return { confirmed: true, escalation: { ...existing } }
        }
        const nowIso = new Date(this.now()).toISOString()
        const cause = `owner-confirmed:${occurrence.cause ?? occurrence.reason ?? 'unknown'}`
        const escalation: EscalationRecord = {
          key: requested,
          occurrenceKey: requested,
          occurrenceAt: occurrence.scheduledAt,
          repository: occurrence.repository,
          repoId: occurrence.repoId,
          cause,
          status: 'pending',
          url: null,
          ...(occurrence.scheduleRevision === undefined
            ? {}
            : { scheduleRevision: occurrence.scheduleRevision }),
          confirmedByOwner: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        }
        const updatedOccurrence: Occurrence = {
          ...occurrence,
          confirmedByOwner: true,
          escalationKey: requested,
          updatedAt: nowIso,
        }
        this.persistJournalChange(stateDir, journal, {
          occurrences: { ...journal.occurrences, [requested]: updatedOccurrence },
          escalations: { ...journal.escalations, [requested]: escalation },
        })
        return { confirmed: true, escalation: { ...escalation } }
      }
      if (action === 'record' || action === 'dismiss') {
        const incidentKey = raw.incidentKey
        if (typeof incidentKey !== 'string' || incidentKey.trim() === '') {
          return { recorded: false, reason: 'invalid-arguments' }
        }
        const existing = journal.escalations[incidentKey]
        if (existing === undefined) {
          return { recorded: false, reason: 'escalation-not-found' }
        }
        let outcome: EscalationStatus
        if (action === 'dismiss') {
          outcome = 'dismissed'
        } else {
          if (
            raw.outcome !== 'published' &&
            raw.outcome !== 'blocked' &&
            raw.outcome !== 'dismissed'
          ) {
            return { recorded: false, reason: 'invalid-outcome' }
          }
          outcome = raw.outcome
        }
        const url =
          typeof raw.url === 'string' && raw.url.trim() !== '' ? raw.url.trim() : existing.url
        const note = typeof raw.note === 'string' ? raw.note : existing.note
        const nowIso = new Date(this.now()).toISOString()
        const updated: EscalationRecord = {
          ...existing,
          status: outcome,
          url,
          ...(note === undefined ? {} : { note }),
          updatedAt: nowIso,
        }
        this.persistJournalChange(stateDir, journal, {
          escalations: { ...journal.escalations, [incidentKey]: updated },
        })
        return { recorded: true, escalation: { ...updated } }
      }
      return {
        ok: false,
        reason: 'invalid-action',
        message: `unsupported incidents action: ${action}`,
      }
    })
  }

  async teardown(kind: Extract<DisposalKind, 'row-disabled' | 'bundle-removed'>): Promise<void> {
    return this.withLock(async (_config, stateDir) => {
      const bindings = readBindings(stateDir)
      const intents = readIntents(stateDir)
      const schedule = this.scheduleService()
      if (schedule === undefined) {
        this.log('Schedule service is unavailable; owned tasks were not changed by teardown')
        return
      }
      let catalog: Map<string, ScheduleTask>
      try {
        const tasks = await schedule.catalog()
        catalog = new Map(tasks.map((task) => [task.id, task]))
      } catch (error) {
        this.log(`Schedule catalog could not be read during teardown: ${errorText(error)}`)
        return
      }
      const placement = this.placementService()
      const ownedTasks = [...catalog.values()].filter((task) => isBootstrapPrompt(task.prompt))
      if (kind === 'row-disabled') {
        const pausedIds = new Set<string>()
        for (const task of ownedTasks) {
          if (task.status !== 'active') continue
          const outcome = await updateTask(schedule, task, { active: false }, this.log)
          if (outcome.kind === 'updated') pausedIds.add(task.id)
        }
        if (bindings.length > 0) {
          try {
            this.persistBindings(
              stateDir,
              bindings.map((binding) =>
                pausedIds.has(binding.taskId) ? { ...binding, pausedByPlugin: true } : binding,
              ),
            )
          } catch (error) {
            this.log(`bindings could not be saved during disable: ${errorText(error)}`)
          }
        }
        return
      }
      const deletedIds = new Set<string>()
      const failedIds = new Set<string>()
      for (const task of ownedTasks) {
        const deleted = await deleteTask(schedule, task, this.log)
        if (deleted) deletedIds.add(task.id)
        else failedIds.add(task.id)
      }
      const ownedIds = new Set(ownedTasks.map((task) => task.id))
      for (const binding of bindings) {
        if (!ownedIds.has(binding.taskId) && !failedIds.has(binding.taskId)) {
          deletedIds.add(binding.taskId)
        }
      }
      for (const taskId of deletedIds) {
        if (placement === undefined) continue
        try {
          await placement.clear(taskId)
        } catch (error) {
          this.log(`leader-only mark for ${taskId} could not be cleared: ${errorText(error)}`)
        }
      }
      const remainingBindings = bindings.filter((binding) => failedIds.has(binding.taskId))
      try {
        this.persistBindings(stateDir, remainingBindings)
      } catch (error) {
        this.log(`bindings could not be saved during removal: ${errorText(error)}`)
      }
      const remainingIntents = intents.filter((intent) =>
        ownedTasks.some((task) => failedIds.has(task.id) && task.title === intent.taskTitle),
      )
      if (remainingIntents.length !== intents.length || intents.length > 0) {
        try {
          this.persistIntents(stateDir, remainingIntents)
        } catch (error) {
          this.log(`intents could not be saved during removal: ${errorText(error)}`)
        }
      }
    })
  }
}

export function createDependenciesHost(
  ctx: HostContextLike,
  rawConfig: unknown = {},
  options: HostOptions = {},
): DependenciesRuntime {
  return new DependenciesRuntime(ctx, rawConfig, options)
}
