import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import {
  type ManagedCompletionInput,
  type ManagedCompletionObligation,
  managedCompletionRefusal,
} from '../gates.js'
import type { HostAuth } from '../host-auth.js'
import { startTagsOf } from '../lanes.js'
import {
  buildCheckpointCoverage,
  issueCapacityDeferral,
  type ManagedCapacityDeferral,
  type ManagedCheckpointGateContext,
  type ManagedCheckpointSnapshot,
  type ManagedLiveLane,
  type ManagedQueuedLane,
  type ManagedRemedyLineage,
  resolveManagedStandaloneLane,
} from '../parity.js'
import {
  observeSubagentRuntime,
  SubagentAssignmentError,
  subagentRuntimeObservable,
  submitAssignment,
} from '../subagent-adapter.js'
import { assessBottlenecks, type BottleneckFinding } from './bottlenecks.js'
import {
  type AssignmentAttempt,
  type AuthorizationRecord,
  type ContinuousExecutionConfig,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutableUnit,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionResponse,
  type ExecutionSummary,
} from './contracts.js'
import type {
  AssignmentSubmission,
  AssignmentSubmissionAck,
  RuntimeAssignmentObservation,
} from './dispatch.js'
import type { AssessmentMetricInput } from './metrics.js'
import {
  type AssessmentRouteObservation,
  type ExecutionObservations,
  type ExecutionProjection,
  projectExecutionStatus,
  unavailableExecutionProjection,
} from './projection.js'
import { executionCoordinationPaths } from './registry.js'
import {
  createSystemSchedulerClock,
  ExecutionScheduler,
  type RuntimeOccupantRole,
  type SchedulerEnvironment,
  type SchedulerEvent,
} from './scheduler.js'
import {
  createInMemoryExecutionService,
  type ExecutionBeginInput,
  type ExecutionBeginResult,
  type ExecutionCaller,
  type ExecutionService,
  type ExecutionStatusInput,
  type ExecutionStatusResult,
  type ExecutionStopInput,
  type ExecutionStopResult,
  executionFailure,
  type InMemoryExecutionService,
  type OwnerEventInput,
  type OwnerIntakeResult,
  type ScopeResolver,
} from './scope.js'
import { prepareExecutionWorktree } from './worktrees.js'

const STATE_VERSION = 1
const STATE_DOMAIN = 'workflows/execution-state/v1'
const STATE_FILE = 'workflows-state.json'
const LOCK_TIMEOUT_MS = 5_000
const LOCK_RETRY_MS = 10
const LOCK_STALE_MS = 10_000
const RECONCILE_INTERVAL_MS = 5_000

interface StoredExecutionState {
  readonly version: 1
  readonly state: ExecutionRegistryState
  readonly signature?: string
}

type ManagerRegistryState = ExecutionRegistryState & {
  readonly observationSequences?: Readonly<Record<string, number>>
}

type ManagerAssignmentAttempt = AssignmentAttempt & {
  readonly hostStartSequence?: number
}

export interface ManagedCheckpointHostBinding {
  readonly coverage?: unknown
  readonly deferral?: unknown
  readonly remedyLineage?: unknown
  readonly pending?: {
    readonly queuedLaneIds: readonly string[]
    readonly overflowLaneIds: readonly string[]
    readonly obligationIds: readonly string[]
  }
}

export interface ManagedCheckpointPrepareInput {
  readonly workspace: string
  readonly sessionId: string
  readonly turn: number
  readonly checkpointId: string
  readonly callId: string
  readonly sequence?: number
  readonly outcome: 'done' | 'continue'
  readonly arguments: Readonly<Record<string, unknown>>
  readonly previousRecord?: Readonly<Record<string, unknown>>
  readonly legacyAutomation: boolean
  readonly now: number
}

export interface ManagedCompletionGuardInput {
  readonly workspace: string
  readonly sessionId: string
  readonly turn: number
  readonly checkpointId: string
  readonly callId: string
  readonly sequence?: number
  readonly outcome: 'done'
  readonly arguments: Readonly<Record<string, unknown>>
  readonly legacyAutomation: boolean
  readonly goalEpoch?: string
}

export interface ManagedLaneStartInput {
  readonly workspace: string
  readonly sessionId: string
  readonly turn?: number
  readonly checkpointId: string
  readonly laneId: string
  readonly kind: 'plan' | 'checkpoint'
  readonly change?: string
  readonly n?: number
  readonly arguments: Readonly<Record<string, unknown>>
  readonly cwd?: string
}

export interface ManagedLaneStartResolution {
  readonly laneKey: string
  readonly fingerprint: string
  readonly mode: 'read' | 'write'
  readonly scope?: readonly string[]
  readonly root?: string
  readonly cwd?: string
  readonly owner?: string
  readonly assignmentId?: string
  readonly checkpointId?: string
  readonly confirmed?: boolean
  readonly exited?: boolean
  readonly childId?: string
  readonly planKey?: string
}

/** Live Host seams used to observe runtime capacity and submit real assignments. */
export interface ContinuousExecutionHostAdapter {
  runtime(): SubagentRuntime | undefined
  agent(sessionId: string): Agent | undefined
  observations?: (
    workspace: string,
    state: ExecutionRegistryState,
  ) => Promise<ExecutionObservations | undefined> | ExecutionObservations | undefined
}

export interface MetricsObservationSource {
  recordAssessment?(input: AssessmentMetricInput): boolean
  snapshot(): {
    readonly assessments: {
      readonly buckets: {
        readonly timer: {
          readonly assessments: number
          readonly inputTokens: number
          readonly outputTokens: number
          readonly unknownUsageAssessments: number
        }
        readonly events: {
          readonly assessments: number
          readonly inputTokens: number
          readonly outputTokens: number
          readonly unknownUsageAssessments: number
        }
      }
    }
  }
}

export interface ContinuousExecutionManagerOptions {
  readonly config: ContinuousExecutionConfig
  readonly resolver: ScopeResolver
  readonly auth?: () => Promise<HostAuth | undefined>
  readonly now?: () => number
  readonly onAdmit?: (summary: ExecutionSummary) => void | Promise<void>
  readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>
  readonly runtime?: ContinuousExecutionHostAdapter
  readonly observations?: (
    workspace: string,
    state: ExecutionRegistryState,
  ) => Promise<ExecutionObservations | undefined> | ExecutionObservations | undefined
  readonly metrics?: MetricsObservationSource
  readonly assessmentRoute?: AssessmentRouteObservation
}

class ManagerStateError extends Error {
  readonly code: 'auth_unavailable' | 'state_unavailable' | 'lock_failed'
  constructor(code: ManagerStateError['code'], message: string) {
    super(message)
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validState(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (
    value.version !== 1 ||
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 0
  ) {
    return false
  }
  for (const key of [
    'executions',
    'authorizations',
    'lanes',
    'assignments',
    'triggers',
    'assessments',
    'bottlenecks',
    'waits',
    'stopped',
  ] as const) {
    if (!isRecord(value[key])) return false
  }
  for (const [id, stop] of Object.entries(value.stopped as Record<string, unknown>)) {
    if (!isRecord(stop) || typeof stop.generation !== 'number' || typeof stop.at !== 'number') {
      return false
    }
    const execution = (value.executions as Record<string, unknown>)[id]
    if (!isRecord(execution)) return false
    if (execution.state !== 'stopped' && execution.state !== 'stopping') {
      return false
    }
    if (
      typeof execution.cancellationGeneration !== 'number' ||
      execution.cancellationGeneration < stop.generation
    ) {
      return false
    }
  }
  return true
}

function validStoredState(value: unknown): StoredExecutionState | undefined {
  if (!isRecord(value) || value.version !== STATE_VERSION) return undefined
  if (value.signature !== undefined && typeof value.signature !== 'string') return undefined
  if (!validState(value.state)) return undefined
  return value as unknown as StoredExecutionState
}

function cloneState(state: ExecutionRegistryState): ExecutionRegistryState {
  return structuredClone(state)
}

function mergePreservingStops(
  previous: ExecutionRegistryState,
  proposed: ExecutionRegistryState,
): ManagerRegistryState {
  const stopped: Record<string, { readonly generation: number; readonly at: number }> = {
    ...previous.stopped,
  }
  for (const [id, stop] of Object.entries(proposed.stopped ?? {})) {
    const existing = stopped[id]
    if (existing === undefined || stop.generation > existing.generation) stopped[id] = stop
  }
  const executions: Record<string, ExecutionSummary> = { ...proposed.executions }
  for (const [id, execution] of Object.entries(previous.executions)) {
    if (executions[id] === undefined) executions[id] = execution
  }
  for (const [id, stop] of Object.entries(stopped)) {
    const previousExecution = previous.executions[id]
    const proposedExecution = executions[id]
    const base = previousExecution?.state === 'stopped' ? previousExecution : proposedExecution
    if (base === undefined) continue
    executions[id] = {
      ...base,
      state: 'stopped',
      cancellationGeneration: Math.max(base.cancellationGeneration, stop.generation),
      assessmentsDue: previousExecution?.assessmentsDue ?? base.assessmentsDue,
      nextAssessmentAt: null,
    }
  }
  const assignments: Record<string, AssignmentAttempt> = { ...previous.assignments }
  for (const [id, attempt] of Object.entries(proposed.assignments)) {
    const previousStart = (previous.assignments[id] as ManagerAssignmentAttempt | undefined)
      ?.hostStartSequence
    assignments[id] =
      previousStart !== undefined &&
      (attempt as ManagerAssignmentAttempt).hostStartSequence === undefined
        ? ({ ...attempt, hostStartSequence: previousStart } as ManagerAssignmentAttempt)
        : attempt
  }
  return {
    ...proposed,
    version: 1,
    generation: Math.max(previous.generation, proposed.generation),
    stopped,
    executions,
    authorizations: { ...previous.authorizations, ...proposed.authorizations },
    lanes: { ...previous.lanes, ...proposed.lanes },
    assignments,
    triggers: { ...previous.triggers, ...proposed.triggers },
    assessments: { ...previous.assessments, ...proposed.assessments },
    bottlenecks: { ...previous.bottlenecks, ...proposed.bottlenecks },
    waits: { ...previous.waits, ...proposed.waits },
    observationSequences: {
      ...(previous as ManagerRegistryState).observationSequences,
      ...(proposed as ManagerRegistryState).observationSequences,
    },
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))
}

const localQueues = new Map<string, Promise<unknown>>()

function serialize<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = localQueues.get(key) ?? Promise.resolve()
  const next = previous.then(action, action)
  localQueues.set(
    key,
    next.catch(() => undefined),
  )
  return next
}

async function acquireDirectoryLock(lock: string): Promise<() => Promise<void>> {
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 })
  const token = `${String(process.pid)}-${randomUUID()}`
  const staged = `${lock}.${token}.tmp`
  await mkdir(staged, { recursive: true, mode: 0o700 })
  const ownerPath = join(staged, 'owner.json')
  await writeFile(ownerPath, JSON.stringify({ token, pid: process.pid, at: Date.now() }), 'utf8')
  const release = async (): Promise<void> => {
    try {
      const raw = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')) as unknown
      if (!isRecord(raw) || raw.token !== token) return
      const released = `${lock}.released.${token}`
      await rename(lock, released).catch(() => undefined)
      await rm(released, { recursive: true, force: true }).catch(() => undefined)
    } catch {
      // A lock already released or reclaimed by another owner is left alone.
    }
  }
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      await rename(staged, lock)
      return release
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') {
        await rm(staged, { recursive: true, force: true }).catch(() => undefined)
        throw new ManagerStateError('lock_failed', 'the execution state lock could not be taken')
      }
      let abandoned = false
      try {
        const owner = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')) as unknown
        if (isRecord(owner) && typeof owner.pid === 'number' && owner.pid !== process.pid) {
          try {
            process.kill(owner.pid, 0)
          } catch (killError) {
            abandoned = (killError as NodeJS.ErrnoException).code === 'ESRCH'
          }
        }
      } catch {
        try {
          abandoned = Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS
        } catch {
          // The owner may have released it between checks.
        }
      }
      if (abandoned) {
        const dead = `${lock}.dead.${token}`
        try {
          await rename(lock, dead)
          await rm(dead, { recursive: true, force: true })
          continue
        } catch {
          // Another process reclaimed or released it.
        }
      }
      if (Date.now() >= deadline) {
        await rm(staged, { recursive: true, force: true }).catch(() => undefined)
        throw new ManagerStateError(
          'lock_failed',
          'the execution state lock is held by another process',
        )
      }
      await sleep(LOCK_RETRY_MS)
    }
  }
}

type VerifiedRead =
  | { readonly status: 'ok'; readonly state: ExecutionRegistryState }
  | { readonly status: 'missing'; readonly state: ExecutionRegistryState }
  | {
      readonly status: 'unavailable'
      readonly state: ExecutionRegistryState
      readonly reason: string
    }

export class ContinuousExecutionManager implements ExecutionService {
  readonly config: ContinuousExecutionConfig
  readonly enabled: boolean
  private readonly options: ContinuousExecutionManagerOptions
  private readonly stateFiles = new Map<string, string>()
  private readonly writeQueues = new Map<string, Promise<void>>()
  private readonly knownWorkspaces = new Set<string>()
  private readonly reconcileQueues = new Map<string, Promise<void>>()
  private disposed = false
  private readonly onExecution?: (summary: ExecutionSummary) => void | Promise<void>
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(options: ContinuousExecutionManagerOptions) {
    this.options = options
    this.config = options.config
    this.enabled = options.config.enabled
    this.onExecution = options.onAdmit
    if (this.enabled && options.runtime !== undefined) {
      this.timer = setInterval(() => {
        void this.reconcileAll()
      }, RECONCILE_INTERVAL_MS)
      ;(this.timer as { unref?: () => void }).unref?.()
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private async stateFile(workspace: string): Promise<string> {
    const cached = this.stateFiles.get(workspace)
    if (cached !== undefined) return cached
    let directory: string
    try {
      directory = (await executionCoordinationPaths(workspace)).directory
    } catch {
      directory = join(workspace, '.dsh', 'workflows', 'execution')
    }
    const file = join(directory, STATE_FILE)
    this.stateFiles.set(workspace, file)
    return file
  }

  private async signer(): Promise<HostAuth | undefined> {
    try {
      return await this.options.auth?.()
    } catch {
      return undefined
    }
  }

  /** Pure verified read: no lock directory, no mkdir, no cache creation. */
  private async readVerified(workspace: string): Promise<VerifiedRead> {
    let file: string
    try {
      file = await this.stateFile(workspace)
    } catch {
      return {
        status: 'unavailable',
        state: EMPTY_EXECUTION_REGISTRY,
        reason: 'the execution state location is unavailable',
      }
    }
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(file, 'utf8')) as unknown
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'missing', state: EMPTY_EXECUTION_REGISTRY }
      }
      return {
        status: 'unavailable',
        state: EMPTY_EXECUTION_REGISTRY,
        reason: 'the execution state is unreadable or malformed',
      }
    }
    const stored = validStoredState(raw)
    if (stored === undefined || stored.signature === undefined) {
      return {
        status: 'unavailable',
        state: EMPTY_EXECUTION_REGISTRY,
        reason: 'the execution state is malformed or unsigned',
      }
    }
    const auth = await this.signer()
    if (auth === undefined) {
      return {
        status: 'unavailable',
        state: EMPTY_EXECUTION_REGISTRY,
        reason: 'Host authentication is unavailable; the execution state cannot be verified',
      }
    }
    if (!auth.verify(STATE_DOMAIN, stored.state, stored.signature)) {
      return {
        status: 'unavailable',
        state: EMPTY_EXECUTION_REGISTRY,
        reason: 'the execution state failed authentication',
      }
    }
    return { status: 'ok', state: stored.state }
  }

  private async mutateLocked<T>(
    workspace: string,
    action: (base: ExecutionRegistryState) => Promise<{
      readonly state: ExecutionRegistryState
      readonly changed: boolean
      readonly result: T
    }>,
  ): Promise<T> {
    const file = await this.stateFile(workspace)
    this.knownWorkspaces.add(workspace)
    return serialize(file, async () => {
      const release = await acquireDirectoryLock(`${file}.lock`)
      try {
        const auth = await this.signer()
        if (auth === undefined) {
          throw new ManagerStateError(
            'auth_unavailable',
            'Host authentication is unavailable; the execution state was not overwritten',
          )
        }
        const loaded = await this.readVerified(workspace)
        if (loaded.status === 'unavailable') {
          throw new ManagerStateError(
            'state_unavailable',
            `${loaded.reason}; the existing execution state was preserved`,
          )
        }
        const base = cloneState(loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY)
        const outcome = await action(base)
        if (!outcome.changed) return outcome.result
        const merged = mergePreservingStops(base, outcome.state)
        const next: ExecutionRegistryState = {
          ...merged,
          version: 1,
          generation: Math.max(base.generation + 1, merged.generation),
        }
        const envelope: StoredExecutionState = {
          version: STATE_VERSION,
          state: next,
          signature: auth.sign(STATE_DOMAIN, next),
        }
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        const temporary = `${file}.${String(process.pid)}-${randomUUID()}.tmp`
        await writeFile(temporary, `${JSON.stringify(envelope)}\n`, 'utf8')
        await rename(temporary, file)
        return outcome.result
      } finally {
        await release()
      }
    })
  }

  private stateFailure<T>(error: unknown): ExecutionResponse<T> {
    if (error instanceof ManagerStateError) {
      return executionFailure('CAPABILITY_UNAVAILABLE', error.message, {
        retryable: error.code !== 'state_unavailable',
      } as never) as ExecutionResponse<T>
    }
    return executionFailure(
      'INTERNAL_ERROR',
      error instanceof Error ? error.message.slice(0, 240) : 'the execution state operation failed',
    ) as ExecutionResponse<T>
  }

  private async runScope<T>(
    workspace: string,
    operation: (inner: InMemoryExecutionService) => Promise<T>,
    sideEffects: {
      readonly admit?: (summary: ExecutionSummary) => void
      readonly stop?: (result: ExecutionStopResult) => void
      readonly persist?: (state: ExecutionRegistryState) => void
      readonly afterPersist?: (state: ExecutionRegistryState, result: T) => ExecutionRegistryState
    } = {},
  ): Promise<T> {
    const captured: {
      state?: ExecutionRegistryState
      admit?: ExecutionSummary
      stop?: ExecutionStopResult
    } = {}
    const result = await this.mutateLocked(workspace, async (base) => {
      const inner = createInMemoryExecutionService({
        config: this.options.config,
        resolver: this.options.resolver,
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
        state: base,
        hooks: {
          persist: async (state) => {
            captured.state = cloneState(state)
            sideEffects.persist?.(state)
          },
          admit: async (summary) => {
            captured.admit = summary
          },
          onStop: async (stopResult) => {
            captured.stop = stopResult
          },
        },
      })
      const value = await operation(inner)
      const finalState =
        captured.state === undefined || sideEffects.afterPersist === undefined
          ? (captured.state ?? base)
          : sideEffects.afterPersist(captured.state, value)
      return {
        state: finalState,
        changed: captured.state !== undefined,
        result: value,
      }
    })
    if (captured.state !== undefined) {
      if (captured.admit !== undefined) {
        sideEffects.admit?.(captured.admit)
        await this.onExecution?.(captured.admit)
      }
      if (captured.stop !== undefined) {
        sideEffects.stop?.(captured.stop)
        await this.options.onStop?.(captured.stop)
      }
    }
    return result
  }

  private assessMilestones(
    workspace: string,
    state: ExecutionRegistryState,
    executionIds: readonly string[],
    now: number,
  ): ExecutionRegistryState {
    let next = state
    const route =
      this.options.assessmentRoute === undefined
        ? 'assessment-route-unavailable'
        : `${this.options.assessmentRoute.provider ?? 'unknown'}:${this.options.assessmentRoute.model ?? 'default'}`
    for (const executionId of executionIds) {
      const summary = next.executions[executionId]
      if (summary === undefined) continue
      const findings: BottleneckFinding[] = []
      for (const lane of summary.lanes) {
        if (lane.state === 'completed' || lane.state === 'cancelled') continue
        const waiting = lane.state === 'capacity_wait' && lane.capacityWait !== undefined
        findings.push({
          cause: waiting
            ? `capacity:${lane.id}`
            : lane.state === 'blocked'
              ? `blocked:${lane.id}`
              : `unfinished:${lane.id}`,
          kind: waiting
            ? 'capacity_saturation'
            : lane.state === 'awaiting_review'
              ? 'delayed_review'
              : lane.state === 'awaiting_integration'
                ? 'integration_congestion'
                : lane.state === 'blocked'
                  ? 'other'
                  : 'under_decomposition',
          affectedLanes: [lane.id],
          owner: summary.rootSessionId,
          expectedReleaseCondition: waiting
            ? (lane.capacityWait?.releaseCondition ?? 'a compatible capacity slot is released')
            : `lane ${lane.id} completes with verified evidence`,
          proposedRemedy: waiting
            ? 'start a compatible worker when capacity is released'
            : `assign or continue lane ${lane.id}`,
          nextReviewAt: now + summary.assessmentIntervalSeconds * 1000,
        })
      }
      const triggers = summary.assessmentsDue
      const assessmentId = `assessment:${executionId}:${String(
        triggers.at(-1)?.triggerId ?? `generation:${String(next.generation)}`,
      )}`
      const assessment = assessBottlenecks({
        assessmentId,
        executionId,
        now,
        reviewIntervalMs: summary.assessmentIntervalSeconds * 1000,
        findings,
        previous: next.bottlenecks[executionId] ?? [],
      })
      const bottlenecks = assessment.bottlenecks
      next = {
        ...next,
        bottlenecks: { ...next.bottlenecks, [executionId]: bottlenecks },
        executions: {
          ...next.executions,
          [executionId]: {
            ...summary,
            bottleneckIds: bottlenecks.map((bottleneck) => bottleneck.id),
          },
        },
      }
      try {
        this.options.metrics?.recordAssessment?.({
          assessmentId,
          triggers: triggers.map((trigger) => ({
            triggerId: trigger.triggerId,
            kind: trigger.kind,
            observedAt: trigger.observedAt,
          })),
          validatedAt: now,
          route,
          cause: 'mandatory_milestone',
          validated: true,
          attempts: 1,
          retries: 0,
          usage: [
            {
              inputTokens: null,
              outputTokens: null,
            },
          ],
          examined: summary.lanes.length,
          outstanding: findings.length,
          splits: [],
        })
      } catch {
        // Measurement failure never blocks the mandatory milestone.
      }
      void workspace
    }
    return next
  }

  async recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult> {
    if (this.disposed) return { status: 'ignored', reason: 'the execution service is disposed' }
    if (!this.enabled) {
      return { status: 'ignored', reason: 'continuous execution is disabled' }
    }
    try {
      const result = await this.runScope(event.workspaceId, (inner) =>
        inner.recordOwnerEvent(event),
      )
      if (result.status === 'authorized' && result.created) {
        await this.requestReconcile(event.workspaceId)
      }
      return result
    } catch (error) {
      if (error instanceof ManagerStateError) {
        return { status: 'ignored', reason: error.message }
      }
      throw error
    }
  }

  async begin(
    caller: ExecutionCaller,
    input: ExecutionBeginInput,
  ): Promise<ExecutionResponse<ExecutionBeginResult>> {
    if (this.disposed) {
      return executionFailure('INTERNAL_ERROR', 'the execution service is disposed', {
        retryable: true,
      })
    }
    if (!this.enabled) {
      return executionFailure(
        'CAPABILITY_UNAVAILABLE',
        'continuous execution is disabled by Host configuration',
      )
    }
    try {
      const result = await this.runScope(caller.workspace, (inner) => inner.begin(caller, input))
      if (result.ok) {
        await this.requestReconcile(caller.workspace)
      }
      return result
    } catch (error) {
      return this.stateFailure(error)
    }
  }

  async status(
    caller: ExecutionCaller,
    input: ExecutionStatusInput,
  ): Promise<ExecutionResponse<ExecutionStatusResult>> {
    const loaded = await this.readVerified(caller.workspace)
    this.knownWorkspaces.add(caller.workspace)
    if (loaded.status === 'unavailable') {
      return executionFailure(
        'CAPABILITY_UNAVAILABLE',
        `${loaded.reason}; the status is unavailable`,
      )
    }
    const inner = createInMemoryExecutionService({
      config: this.options.config,
      resolver: this.options.resolver,
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      state: loaded.state,
    })
    return inner.status(caller, input)
  }

  async stop(
    caller: ExecutionCaller,
    input: ExecutionStopInput,
  ): Promise<ExecutionResponse<ExecutionStopResult>> {
    try {
      const result = await this.runScope(caller.workspace, (inner) => inner.stop(caller, input))
      if (result.ok) this.notifyScheduler(caller.workspace, 'stop', input.executionId)
      return result
    } catch (error) {
      return this.stateFailure(error)
    }
  }

  async recordMilestone(
    executionId: string,
    kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
    observedAt?: number,
  ): Promise<ExecutionResponse<ExecutionSummary>> {
    for (const workspace of this.knownWorkspaces) {
      const loaded = await this.readVerified(workspace)
      if (loaded.status !== 'ok' || loaded.state.executions[executionId] === undefined) continue
      try {
        const result = await this.runScope(
          workspace,
          (inner) => {
            const method = inner.recordMilestone
            if (method === undefined)
              throw new Error('execution milestone recording is unavailable')
            return method.call(inner, executionId, kind, observedAt)
          },
          {
            afterPersist: (state) =>
              this.assessMilestones(workspace, state, [executionId], observedAt ?? this.now()),
          },
        )
        if (result.ok) this.notifyScheduler(workspace, schedulerEventKind(kind), executionId)
        return result
      } catch (error) {
        return this.stateFailure(error)
      }
    }
    return {
      ok: false,
      error: {
        code: 'EXECUTION_NOT_FOUND',
        message: `execution "${executionId}" is not registered`,
        executionId,
        laneId: null,
        retryable: false,
        requiresOwner: false,
      },
    }
  }

  /** Record one Host milestone for every active execution owned by a session. */
  async recordSessionMilestone(
    workspace: string,
    sessionId: string,
    kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
    observedAt?: number,
  ): Promise<void> {
    if (!this.enabled || this.disposed) return
    const loaded = await this.readVerified(workspace)
    if (loaded.status !== 'ok') return
    const ids = Object.values(loaded.state.executions)
      .filter(
        (summary) =>
          summary.rootSessionId === sessionId &&
          summary.state !== 'stopped' &&
          summary.state !== 'completed' &&
          summary.state !== 'failed',
      )
      .map((summary) => summary.executionId)
    if (ids.length === 0) return
    try {
      await this.runScope(
        workspace,
        async (inner) => {
          const method = inner.recordMilestone
          if (method === undefined) return
          for (const id of ids) await method.call(inner, id, kind, observedAt)
        },
        {
          afterPersist: (state) =>
            this.assessMilestones(workspace, state, ids, observedAt ?? this.now()),
        },
      )
      this.notifyScheduler(workspace, schedulerEventKind(kind))
    } catch {
      // A milestone observation never breaks the Host turn.
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    await Promise.allSettled([...this.writeQueues.values()])
    await Promise.allSettled([...this.reconcileQueues.values()])
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  async snapshotState(workspace: string): Promise<ExecutionRegistryState> {
    const loaded = await this.readVerified(workspace)
    if (loaded.status === 'unavailable') {
      throw new Error(`${loaded.reason}; the execution state cannot be read`)
    }
    return loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY
  }

  async projection(workspace: string, now?: number): Promise<ExecutionProjection> {
    const at = now ?? this.now()
    const loaded = await this.readVerified(workspace)
    if (loaded.status === 'unavailable') {
      return unavailableExecutionProjection(at, loaded.reason)
    }
    const state = loaded.status === 'ok' ? loaded.state : EMPTY_EXECUTION_REGISTRY
    const observations = await this.observationsFor(workspace, state)
    const source = {
      registry: state,
      ...(observations === undefined ? {} : { observations }),
      availability: 'available' as const,
    } as unknown as Parameters<typeof projectExecutionStatus>[0]
    return projectExecutionStatus(source, { workspaceId: workspace, now: at })
  }

  private runtimeLimit(runtime: SubagentRuntime | undefined): number | undefined {
    if (runtime === undefined) return undefined
    try {
      const config = (
        runtime as unknown as { config?: { maxActiveSubagents?: { get?: () => unknown } } }
      ).config
      const value = config?.maxActiveSubagents?.get?.()
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        ? value
        : undefined
    } catch {
      return undefined
    }
  }

  private runtimeEnvironment(
    workspace: string,
    state: ExecutionRegistryState,
  ): SchedulerEnvironment | undefined {
    const adapter = this.options.runtime
    if (adapter === undefined) return undefined
    const runtime = adapter.runtime()
    if (runtime === undefined || !subagentRuntimeObservable(runtime)) return undefined
    const roleOfOccupant = (input: {
      readonly childId?: string
      readonly runId?: string
      readonly assignmentId?: string
    }): RuntimeOccupantRole => {
      for (const attempt of Object.values(state.assignments)) {
        if (
          (input.assignmentId !== undefined && attempt.assignmentId === input.assignmentId) ||
          (input.childId !== undefined && attempt.childId === input.childId)
        ) {
          const summary = state.executions[attempt.executionId]
          const lane = summary?.lanes.find((entry) => entry.id === attempt.laneId)
          if (lane?.mode === 'write') return 'writing'
          if (lane?.kind === 'lead') return 'assessment'
        }
      }
      return 'other'
    }
    const treeIds = new Set<string>()
    for (const summary of Object.values(state.executions)) {
      if (
        summary.state !== 'stopped' &&
        summary.state !== 'completed' &&
        summary.state !== 'failed'
      ) {
        treeIds.add(summary.rootSessionId)
      }
    }
    const limit = this.runtimeLimit(runtime)
    const runtimeSnapshots = [...treeIds].map((treeId) => ({
      treeId,
      ...(limit === undefined ? { limit: 8 } : { limit }),
      occupants: observeSubagentRuntime(runtime, treeId, roleOfOccupant),
    }))
    const leadRoots: Record<string, string> = {}
    for (const summary of Object.values(state.executions)) {
      leadRoots[summary.workspaceId] = summary.workspaceId || workspace
    }
    return { runtime: runtimeSnapshots, leadRoots }
  }

  private async observationsFor(
    workspace: string,
    state: ExecutionRegistryState,
  ): Promise<ExecutionObservations | undefined> {
    const observations: Record<string, unknown> = {}
    const adapterEnvironment = this.runtimeEnvironment(workspace, state)
    if (adapterEnvironment?.runtime !== undefined) {
      let occupied = 0
      let pending = 0
      let foreignOccupied = 0
      let assessmentOccupants = 0
      let reviewOccupants = 0
      let limit = 0
      for (const tree of adapterEnvironment.runtime) {
        limit += tree.limit
        for (const occupant of tree.occupants) {
          occupied += 1
          if (occupant.phase === 'pending' || occupant.phase === 'materializing') pending += 1
          if (occupant.role === 'assessment') assessmentOccupants += 1
          if (occupant.role === 'review') reviewOccupants += 1
          if (occupant.assignmentId === undefined) foreignOccupied += 1
        }
      }
      observations.capacity = {
        runtime: {
          limit,
          occupied,
          pending,
          foreignOccupied,
          assessmentOccupants,
          reviewOccupants,
        },
      }
    }
    if (this.options.assessmentRoute !== undefined) {
      observations.assessmentRoute = this.options.assessmentRoute
    }
    const snapshot = (() => {
      try {
        return this.options.metrics?.snapshot()
      } catch {
        return undefined
      }
    })()
    if (snapshot !== undefined) {
      const timer = snapshot.assessments.buckets.timer
      const events = snapshot.assessments.buckets.events
      observations.usage = {
        timerCount: timer.assessments,
        eventCount: events.assessments,
        inputTokens: timer.inputTokens + events.inputTokens,
        outputTokens: timer.outputTokens + events.outputTokens,
        unknown: timer.unknownUsageAssessments > 0 || events.unknownUsageAssessments > 0,
        timer: {
          runs: timer.assessments,
          inputTokens: timer.inputTokens,
          outputTokens: timer.outputTokens,
          unknown: timer.unknownUsageAssessments > 0,
        },
        events: {
          runs: events.assessments,
          inputTokens: events.inputTokens,
          outputTokens: events.outputTokens,
          unknown: events.unknownUsageAssessments > 0,
        },
      }
    }
    const [runtimeObs, customObs] = await Promise.all([
      adapterEnvironment === undefined
        ? undefined
        : this.options.runtime?.observations?.(workspace, state),
      this.options.observations?.(workspace, state),
    ])
    for (const source of [runtimeObs, customObs]) {
      if (source === undefined) continue
      for (const [key, value] of Object.entries(source)) {
        if (value !== undefined) observations[key] = value
      }
    }
    return Object.keys(observations).length === 0
      ? undefined
      : (observations as ExecutionObservations)
  }

  private async prepareWorktrees(
    workspace: string,
    state: ExecutionRegistryState,
  ): Promise<boolean> {
    const requests: Array<{
      readonly executionId: string
      readonly laneId: string
      readonly request: Parameters<typeof prepareExecutionWorktree>[0]
    }> = []
    for (const summary of Object.values(state.executions)) {
      if (
        summary.state === 'stopped' ||
        summary.state === 'completed' ||
        summary.state === 'failed' ||
        state.stopped[summary.executionId] !== undefined
      ) {
        continue
      }
      for (const lane of summary.lanes) {
        if (lane.mode !== 'write' || lane.worktree !== undefined) continue
        if (lane.state !== 'planned' && lane.state !== 'ready') continue
        requests.push({
          executionId: summary.executionId,
          laneId: lane.id,
          request: {
            workspace: summary.workspaceId || workspace,
            executionId: summary.executionId,
            laneId: lane.id,
            baseRevision: 'HEAD',
            callId: `prepare:${summary.executionId}:${lane.id}`,
            laneKey: lane.id,
            session: summary.rootSessionId,
          },
        })
      }
    }
    if (requests.length === 0) return false
    const results = await Promise.all(
      requests.map(async (entry) => {
        try {
          return { entry, prepared: await prepareExecutionWorktree(entry.request) }
        } catch {
          return { entry, prepared: undefined }
        }
      }),
    )
    const ready = results.flatMap(({ entry, prepared }) =>
      prepared?.ok === true ? [{ entry, prepared }] : [],
    )
    if (ready.length === 0) return false
    let changed = false
    try {
      await this.mutateLocked(workspace, async (base) => {
        let nextState: ExecutionRegistryState = base
        let applied = false
        for (const { entry, prepared } of ready) {
          if (!prepared.ok) continue
          const summary = nextState.executions[entry.executionId]
          const currentLane = summary?.lanes.find((lane) => lane.id === entry.laneId)
          if (
            summary === undefined ||
            currentLane === undefined ||
            currentLane.worktree !== undefined
          ) {
            continue
          }
          const updatedLane: ExecutionLane = {
            ...currentLane,
            worktree: prepared.path,
            branch: prepared.branch,
            baseRevision: prepared.baseRevision,
          }
          nextState = {
            ...nextState,
            executions: {
              ...nextState.executions,
              [entry.executionId]: {
                ...summary,
                lanes: summary.lanes.map((entryLane) =>
                  entryLane.id === entry.laneId ? updatedLane : entryLane,
                ),
              },
            },
            lanes: {
              ...nextState.lanes,
              [`${entry.executionId}\u0000${entry.laneId}`]: updatedLane,
            },
          }
          applied = true
        }
        return { state: nextState, changed: applied, result: undefined }
      })
      changed = true
    } catch {
      // Worktree preparation failure leaves the lane unprepared; no write is admitted.
    }
    return changed
  }

  private notifyScheduler(
    workspace: string,
    kind: SchedulerEvent['kind'],
    executionId?: string,
  ): void {
    if (!this.enabled || this.disposed) return
    void this.requestReconcile(workspace, {
      id: `host:${kind}:${String(this.now())}:${randomUUID().slice(0, 8)}`,
      kind,
      ...(executionId === undefined ? {} : { executionId }),
    })
  }

  private async reconcileAll(): Promise<void> {
    if (this.disposed) return
    for (const workspace of this.knownWorkspaces) {
      try {
        await this.requestReconcile(workspace)
      } catch {
        // A periodic reconciliation failure never breaks the Host.
      }
    }
  }

  private async requestReconcile(workspace: string, _event?: SchedulerEvent): Promise<void> {
    if (!this.enabled || this.disposed) return
    if (this.options.runtime === undefined) return
    const key = await this.stateFile(workspace)
    const previous = this.reconcileQueues.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(() => this.reconcileOnce(workspace))
    this.reconcileQueues.set(
      key,
      next.catch(() => undefined),
    )
    return next
  }

  private async reconcileOnce(workspace: string): Promise<void> {
    if (this.disposed || !this.enabled) return
    let loaded = await this.readVerified(workspace)
    if (loaded.status !== 'ok') return
    if (
      Object.values(loaded.state.executions).every(
        (summary) =>
          summary.state === 'stopped' ||
          summary.state === 'completed' ||
          summary.state === 'failed' ||
          loaded.status !== 'ok' ||
          loaded.state.stopped[summary.executionId] !== undefined,
      )
    ) {
      return
    }
    await this.prepareWorktrees(workspace, loaded.state)
    loaded = await this.readVerified(workspace)
    if (loaded.status !== 'ok') return
    const state = loaded.state
    const adapter = this.options.runtime
    if (adapter === undefined) return
    const adapterEnvironment = this.runtimeEnvironment(workspace, state)
    if (adapterEnvironment === undefined) return
    const pendingSubmits: Promise<unknown>[] = []
    const scheduler = new ExecutionScheduler({
      clock: createSystemSchedulerClock(),
      state,
      observe: () => {
        const runtime = adapter.runtime()
        if (runtime === undefined || !subagentRuntimeObservable(runtime)) {
          throw new Error('the subagent runtime capacity cannot be observed')
        }
        const fresh = this.runtimeEnvironment(workspace, state)
        if (fresh === undefined) throw new Error('the subagent runtime capacity cannot be observed')
        return fresh
      },
      submit: async (submission: AssignmentSubmission): Promise<AssignmentSubmissionAck> => {
        const runtime = adapter.runtime()
        if (runtime === undefined) {
          throw new SubagentAssignmentError(
            'RUNTIME_UNAVAILABLE',
            'the subagent runtime is unavailable; no assignment was started',
            true,
          )
        }
        const parent = adapter.agent(submission.ownerSessionId)
        if (parent === undefined) {
          throw new SubagentAssignmentError(
            'PARENT_UNAVAILABLE',
            'the authorized root session is offline; no assignment was started',
          )
        }
        const task = submitAssignment({
          runtime,
          parent,
          submission,
          provider: submission.provider ?? 'spawn',
          delivery: 'parent',
          now: this.options.now,
        })
        pendingSubmits.push(task)
        return task
      },
      onStateChange: (nextState, change) => {
        const write = this.enqueueSchedulerStateWrite(workspace, nextState, change)
        this.writeQueues.set(workspace, write)
      },
    })
    try {
      const pass = await scheduler.reconcile()
      await Promise.allSettled(pendingSubmits)
      await Promise.resolve()
      await this.writeQueues.get(workspace)
      if (pass !== undefined && pass.admissions.length > 0) {
        await this.recordSessionAdmissionMilestone(workspace, state)
      }
    } finally {
      scheduler.dispose()
    }
  }

  private async recordSessionAdmissionMilestone(
    workspace: string,
    _state: ExecutionRegistryState,
  ): Promise<void> {
    // Admission changes are persisted by scheduler state writes; a scope change
    // is re-evaluated on the next reconciliation pass.
    this.knownWorkspaces.add(workspace)
  }

  private enqueueSchedulerStateWrite(
    workspace: string,
    proposed: ExecutionRegistryState,
    change: { readonly reason: string },
  ): Promise<void> {
    const previous = this.writeQueues.get(workspace) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.mutateLocked(workspace, async (base) => {
            const merged = mergePreservingStops(base, proposed)
            const executions: Record<string, ExecutionSummary> = {}
            for (const [id, summary] of Object.entries(merged.executions)) {
              const hasAssignment = Object.values(merged.assignments).some(
                (attempt) =>
                  attempt.executionId === id &&
                  (attempt.attemptState === 'accepted' ||
                    attempt.attemptState === 'confirmed' ||
                    attempt.attemptState === 'submitted'),
              )
              executions[id] =
                summary.state === 'planning' && hasAssignment
                  ? { ...summary, state: 'running' }
                  : summary
            }
            return {
              state: { ...merged, executions },
              changed: true,
              result: undefined,
            }
          })
        } catch {
          // An unavailable auth/runtime never overwrites the signed state.
        }
      })
    this.writeQueues.set(
      workspace,
      next.catch(() => undefined),
    )
    void change
    return next
  }

  /** Feed one actual runtime observation (start/end/confirmation) into scheduling. */
  async observeRuntime(
    workspace: string,
    observation: RuntimeAssignmentObservation,
  ): Promise<void> {
    if (!this.enabled || this.disposed || this.options.runtime === undefined) return
    const loaded = await this.readVerified(workspace)
    if (loaded.status !== 'ok') return
    const seen = Object.values(loaded.state.assignments).some(
      (attempt) =>
        (observation.assignmentId !== undefined &&
          attempt.assignmentId === observation.assignmentId) ||
        (observation.childId !== '' && attempt.childId === observation.childId),
    )
    if (!seen) return
    const adapter = this.options.runtime
    if (adapter === undefined) return
    const state = loaded.state
    const scheduler = new ExecutionScheduler({
      clock: createSystemSchedulerClock(),
      state,
      observe: () => this.runtimeEnvironment(workspace, state) ?? {},
      submit: () => {
        throw new Error('observation-only scheduler cannot submit')
      },
      onStateChange: (nextState, change) => {
        const write = this.enqueueSchedulerStateWrite(workspace, nextState, change)
        this.writeQueues.set(workspace, write)
      },
    })
    try {
      scheduler.applyObservations([observation])
      await this.writeQueues.get(workspace)
    } finally {
      scheduler.dispose()
    }
    await this.requestReconcile(workspace)
  }

  /**
   * Record the Host observation sequence of a checkpoint or worker-start tool
   * call in the same sequence space the checkpoint gates compare. This is
   * bookkeeping only: it never confirms an assignment or starts work.
   */
  async recordHostObservation(
    workspace: string,
    sessionId: string,
    callId: string,
    sequence: number,
    input?: {
      readonly kind?: 'checkpoint' | 'worker_start'
      readonly arguments?: Readonly<Record<string, unknown>>
    },
  ): Promise<void> {
    if (
      this.disposed ||
      !this.enabled ||
      !Number.isFinite(sequence) ||
      callId === '' ||
      sessionId === ''
    )
      return
    const loaded = await this.readVerified(workspace)
    if (loaded.status !== 'ok') return
    try {
      await this.mutateLocked(workspace, async (base) => {
        const state = base as ManagerRegistryState
        const key = `${sessionId}\u0000${callId}`
        const existingSequence = state.observationSequences?.[key]
        let changed = existingSequence !== sequence
        const observationSequences = {
          ...(state.observationSequences ?? {}),
          [key]: sequence,
        }
        let assignments = base.assignments
        if (input?.kind === 'worker_start' && input.arguments !== undefined) {
          const tags = startTagsOf(input.arguments)
          if (tags.length === 1) {
            const tag = tags[0] as (typeof tags)[number]
            const candidates = (
              Object.values(base.assignments) as Array<
                ManagerAssignmentAttempt & {
                  readonly metadata?: Record<string, unknown>
                  readonly confirmedAt?: number
                }
              >
            )
              .filter((attempt) => {
                if (attempt.attemptState !== 'confirmed' || attempt.hostStartSequence !== undefined)
                  return false
                const execution = base.executions[attempt.executionId]
                if (execution === undefined || execution.rootSessionId !== sessionId) return false
                if (attempt.tag !== tag.text) return false
                const lane = execution.lanes.find((entry) => entry.id === attempt.laneId)
                if (lane === undefined) return false
                if (tag.kind === 'plan') {
                  const planKey = `${tag.change ?? ''}#${String(tag.n ?? '')}`
                  return (
                    lane.id === planKey ||
                    lane.child?.parentPlanKey === planKey ||
                    attempt.metadata?.parentPlanKey === planKey
                  )
                }
                return lane.id === tag.laneId || attempt.laneId === tag.laneId
              })
              .sort((left, right) => (right.confirmedAt ?? 0) - (left.confirmedAt ?? 0))
            const matched = candidates[0]
            if (matched !== undefined) {
              assignments = {
                ...base.assignments,
                [matched.assignmentId]: {
                  ...matched,
                  hostStartSequence: sequence,
                } as ManagerAssignmentAttempt,
              }
              changed = true
            }
          }
        }
        if (!changed) return { state: base, changed: false, result: undefined }
        const next: ManagerRegistryState = {
          ...base,
          observationSequences,
          assignments,
        }
        return { state: next, changed: true, result: undefined }
      })
    } catch {
      // Observation bookkeeping is best-effort and never blocks the tool call.
    }
  }

  async notifyMilestone(
    kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
  ): Promise<void> {
    for (const workspace of this.knownWorkspaces) {
      const loaded = await this.readVerified(workspace)
      if (loaded.status !== 'ok') continue
      for (const summary of Object.values(loaded.state.executions)) {
        if (
          summary.state === 'planning' ||
          summary.state === 'running' ||
          summary.state === 'recovering' ||
          summary.state === 'blocked'
        ) {
          await this.recordMilestone(summary.executionId, kind)
        }
      }
    }
  }

  private summaryFor(
    state: ExecutionRegistryState,
    workspace: string,
    sessionId: string,
  ): ExecutionSummary | undefined {
    const candidates = Object.values(state.executions)
      .filter(
        (summary) =>
          summary.rootSessionId === sessionId &&
          (summary.workspaceId === workspace || summary.repositoryId === workspace),
      )
      .sort(
        (left, right) =>
          right.generation - left.generation ||
          right.scopeRevision - left.scopeRevision ||
          right.cancellationGeneration - left.cancellationGeneration,
      )
    return candidates[0]
  }

  private authorizationFor(
    state: ExecutionRegistryState,
    workspace: string,
    sessionId: string,
  ): AuthorizationRecord | undefined {
    return Object.values(state.authorizations)
      .filter(
        (authorization) =>
          authorization.rootSessionId === sessionId &&
          (authorization.workspaceId === workspace || authorization.repositoryId === workspace),
      )
      .sort(
        (left, right) =>
          right.generation - left.generation || right.scopeRevision - left.scopeRevision,
      )[0]
  }

  private liveLanes(state: ExecutionRegistryState, summary: ExecutionSummary): ManagedLiveLane[] {
    const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]))
    const attempts = Object.values(state.assignments).filter(
      (attempt) =>
        attempt.executionId === summary.executionId &&
        (attempt.attemptState === 'confirmed' || attempt.attemptState === 'accepted'),
    )
    const live: ManagedLiveLane[] = []
    for (const attempt of attempts) {
      const lane = laneIndex.get(attempt.laneId)
      if (lane === undefined) continue
      const confirmedAt = attempt.confirmedAt ?? attempt.startedAt ?? 0
      live.push({
        laneId: lane.id,
        assignmentId: attempt.assignmentId,
        fingerprint: lane.fingerprint,
        confirmedAt,
        ...(attempt.startedAt === undefined ? {} : { startedAt: attempt.startedAt }),
        tag: attempt.tag,
        ...(lane.kind === 'child' ? { childId: lane.id } : {}),
        ...(lane.owner === undefined ? {} : { owner: lane.owner }),
        mode: lane.mode,
        kind: lane.kind,
        ...(lane.owner === 'lead' ? { lead: true } : {}),
        startKind: attempt.kind,
        attemptState: attempt.attemptState,
        runtimeConfirmed: attempt.attemptState === 'confirmed',
        ...(typeof (attempt as ManagerAssignmentAttempt).hostStartSequence === 'number'
          ? { startSequence: (attempt as ManagerAssignmentAttempt).hostStartSequence }
          : {}),
      })
    }
    return live
  }

  private queuedLanes(
    state: ExecutionRegistryState,
    summary: ExecutionSummary,
  ): ManagedQueuedLane[] {
    const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]))
    return Object.values(state.waits)
      .filter((wait) => wait.executionId === summary.executionId)
      .flatMap((wait) => {
        const lane = laneIndex.get(wait.laneId)
        if (lane === undefined) return []
        return [
          {
            laneId: wait.laneId,
            fingerprint: wait.fingerprint,
            wait,
            prerequisitesSatisfied: true,
            ...(lane.owner === undefined ? {} : { owner: lane.owner }),
            mode: lane.mode,
            planKey: lane.id,
          },
        ]
      })
  }

  private unitsForOutcome(
    outcomes: readonly { readonly id: string }[],
    units: readonly ExecutableUnit[],
    outcomeId: string,
  ): ExecutableUnit[] {
    const direct = units.filter((unit) => unit.id === outcomeId || unit.change === outcomeId)
    if (direct.length > 0) return direct
    const index = outcomes.findIndex((outcome) => outcome.id === outcomeId)
    const positional = index >= 0 ? units[index] : undefined
    return positional === undefined ? [] : [positional]
  }

  private completionObligations(
    state: ExecutionRegistryState | undefined,
    summary: ExecutionSummary | undefined,
    authorization: AuthorizationRecord | undefined,
    completion: AuthorizationRecord['completion'],
  ): ManagedCompletionObligation[] {
    const obligations: ManagedCompletionObligation[] = []
    const executionId =
      summary?.executionId ??
      (authorization === undefined ? undefined : `exec-${authorization.authorizationId}`)
    const outcomes = summary?.outcomes ?? authorization?.outcomes ?? []
    const units = summary?.units ?? []
    const lanes: readonly ExecutionLane[] =
      summary?.lanes ??
      (state === undefined || executionId === undefined
        ? []
        : Object.values(state.lanes).filter((lane) => lane.executionId === executionId))
    const lanesForUnit = (unitId: string): ExecutionLane[] =>
      lanes.filter((lane) => lane.unitId === unitId)
    for (const outcome of outcomes) {
      const mapped = this.unitsForOutcome(outcomes, units, outcome.id)
      const mappedLanes = mapped.flatMap((unit) => lanesForUnit(unit.id))
      const completed =
        mapped.length > 0 &&
        mapped.every((unit) => {
          const unitLanes = lanesForUnit(unit.id)
          const tasksCompleted =
            unit.tasks.length === 0 ||
            unit.tasks.every((task) =>
              unitLanes.some(
                (lane) => lane.state === 'completed' && lane.taskCoverage.includes(task),
              ),
            )
          return (
            unitLanes.length > 0 &&
            unitLanes.every((lane) => lane.state === 'completed') &&
            tasksCompleted
          )
        })
      obligations.push({
        id: `outcome:${outcome.id}`,
        kind: 'outcome',
        state: completed ? 'completed' : mapped.length === 0 ? 'unplanned' : 'pending',
        verified: completed,
        current: true,
        ...(completed
          ? {
              evidence: `completed lanes: ${mappedLanes
                .map((lane) => lane.id)
                .sort()
                .join(', ')}`,
            }
          : {}),
      })
    }
    for (const unit of units) {
      const unitLanes = lanesForUnit(unit.id)
      const completed =
        unitLanes.length > 0 && unitLanes.every((lane) => lane.state === 'completed')
      obligations.push({
        id: `unit:${unit.id}`,
        kind: 'other',
        state: completed ? 'completed' : unitLanes.length === 0 ? 'unplanned' : 'pending',
        verified: completed,
        current: true,
        ...(completed
          ? {
              evidence: `completed lanes: ${unitLanes
                .map((lane) => lane.id)
                .sort()
                .join(', ')}`,
            }
          : {}),
      })
      for (const task of unit.tasks) {
        const covering = unitLanes.filter((lane) => lane.taskCoverage.includes(task))
        const taskCompleted =
          covering.length > 0 && covering.every((lane) => lane.state === 'completed')
        obligations.push({
          id: `task:${unit.id}:${task}`,
          kind: 'task',
          state: taskCompleted ? 'completed' : covering.length === 0 ? 'unplanned' : 'pending',
          verified: taskCompleted,
          current: true,
          ...(taskCompleted
            ? {
                evidence: `completed lanes: ${covering
                  .map((lane) => lane.id)
                  .sort()
                  .join(', ')}`,
              }
            : {}),
        })
      }
    }
    const started =
      lanes.some((lane) => lane.state !== 'planned') ||
      (state !== undefined &&
        executionId !== undefined &&
        Object.values(state.assignments).some((attempt) => attempt.executionId === executionId))
    if (summary === undefined) {
      obligations.push({
        id: `execution:${executionId ?? 'missing'}`,
        kind: 'other',
        state: 'missing',
        verified: false,
        current: true,
      })
    } else if (summary.state === 'planning' && !started) {
      obligations.push({
        id: `planning:${summary.executionId}`,
        kind: 'planning',
        state: 'pending',
        verified: false,
        current: true,
      })
    }
    const due = summary === undefined ? [] : summary.assessmentsDue
    if (summary === undefined || due.length > 0) {
      obligations.push({
        id: `assessment:${executionId ?? 'missing'}`,
        kind: 'assessment',
        state: 'pending',
        verified: false,
        current: true,
      })
    }
    for (const lane of lanes) {
      if (lane.state === 'completed' || lane.state === 'cancelled') continue
      const kind: ManagedCompletionObligation['kind'] =
        lane.state === 'awaiting_review'
          ? 'review'
          : lane.state === 'needs_correction'
            ? 'correction'
            : lane.state === 'awaiting_integration'
              ? 'integration'
              : lane.state === 'recovering'
                ? 'recovery'
                : lane.state === 'capacity_wait'
                  ? 'capacity_wait'
                  : lane.state === 'blocked'
                    ? 'other'
                    : 'assignment'
      obligations.push({
        id: `lane:${lane.id}`,
        kind,
        state: lane.state,
        verified: false,
        current: true,
        required: kind === 'integration' ? true : undefined,
      })
    }
    if (completion === 'integrate') {
      const allCompleted =
        summary?.state === 'completed' &&
        lanes.length > 0 &&
        lanes.every((lane) => lane.state === 'completed')
      obligations.push({
        id: `integration:${executionId ?? 'missing'}`,
        kind: 'integration',
        state: allCompleted ? 'completed' : 'pending',
        verified: allCompleted,
        current: true,
        required: true,
        ...(allCompleted
          ? { evidence: 'all execution lanes completed under integrate boundary' }
          : {}),
      })
    }
    if (completion === 'archive') {
      const archived = summary?.state === 'completed'
      obligations.push({
        id: `archive:${executionId ?? 'missing'}`,
        kind: 'archive',
        state: archived ? 'completed' : 'pending',
        verified: archived,
        current: true,
        required: true,
        ...(archived ? { evidence: 'execution completed under archive boundary' } : {}),
      })
    }
    const stopped = state?.stopped[executionId ?? ''] !== undefined
    if (stopped || (summary?.state !== 'stopped' && summary?.state !== 'stopping')) {
      // Stop state is conveyed through the execution block; no extra row.
    }
    return obligations
  }

  private snapshotFor(
    state: ExecutionRegistryState,
    summary: ExecutionSummary,
    now: number,
    request?: Partial<ManagedCheckpointPrepareInput>,
  ): ManagedCheckpointSnapshot {
    const live = this.liveLanes(state, summary)
    const queued = this.queuedLanes(state, summary)
    const obligations = this.completionObligations(
      state,
      summary,
      state.authorizations[summary.authorizationId],
      summary.completion,
    ).map((item) => ({
      id: item.id,
      kind: item.kind,
      state: item.state,
      ...(item.verified === undefined ? {} : { verified: item.verified }),
      ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      ...(item.required === undefined ? {} : { required: item.required }),
    }))
    const inventory = obligations.filter(
      (item) => item.kind !== 'other' && item.kind !== 'assessment',
    )
    const liveIds = new Set(live.map((lane) => lane.laneId))
    const queuedIds = new Set(queued.map((lane) => lane.laneId))
    const remaining = obligations.filter(
      (item) =>
        item.verified !== true &&
        !liveIds.has(item.id.replace(/^lane:/u, '')) &&
        !queuedIds.has(item.id.replace(/^lane:/u, '')),
    )
    const latestAssessment = (state.assessments[summary.executionId] ?? []).at(-1)
    const assessmentCurrent =
      summary.assessmentsDue.length === 0 &&
      latestAssessment !== undefined &&
      latestAssessment.scopeRevision === summary.scopeRevision &&
      latestAssessment.uncovered.length === 0
    const deadline =
      typeof summary.nextAssessmentAt === 'number' &&
      Number.isFinite(summary.nextAssessmentAt) &&
      summary.nextAssessmentAt > now
        ? summary.nextAssessmentAt
        : now + summary.assessmentIntervalSeconds * 1000
    const noUsefulAlternative =
      queued.length > 0 &&
      !summary.lanes.some(
        (lane) =>
          (lane.state === 'planned' || lane.state === 'ready') &&
          lane.kind !== 'lead' &&
          !liveIds.has(lane.id),
      )
    const occupiedReservationIds = [...new Set(live.map((lane) => lane.assignmentId))].sort()
    const confirmedStarts = Object.values(state.assignments)
      .filter(
        (attempt) =>
          attempt.executionId === summary.executionId && attempt.attemptState === 'confirmed',
      )
      .flatMap((attempt) => {
        const sequence = (attempt as ManagerAssignmentAttempt).hostStartSequence
        if (sequence === undefined) return []
        return [
          {
            assignmentId: attempt.assignmentId,
            laneId: attempt.laneId,
            fingerprint: attempt.fingerprint,
            kind: attempt.kind,
            attemptState: attempt.attemptState,
            confirmed: true,
            startSequence: sequence,
            ...(attempt.startedAt === undefined ? {} : { startedAt: attempt.startedAt }),
            ...(attempt.tag === undefined ? {} : { tag: attempt.tag }),
          },
        ]
      })
    const runtimeLimit = this.runtimeLimit(this.options.runtime?.runtime()) ?? 8
    const snapshot: ManagedCheckpointSnapshot & { readonly resourceLimit?: number } = {
      executionId: summary.executionId,
      authorizationId: summary.authorizationId,
      rootSessionId: summary.rootSessionId,
      workspaceId: summary.workspaceId,
      repositoryId: summary.repositoryId,
      scopeRevision: summary.scopeRevision,
      generation: summary.generation,
      cancellationGeneration: summary.cancellationGeneration,
      snapshotGeneration: state.generation,
      writingLimit: summary.writingLimit,
      runtimeLimit,
      live,
      queued,
      remaining,
      inventory,
      occupiedReservationIds,
      confirmedStarts,
      assessmentCurrent,
      assessmentDeadline: deadline,
      noUsefulAlternative,
      unrelatedObligationsHold: !obligations.some(
        (item) =>
          (item.kind === 'review' ||
            item.kind === 'correction' ||
            item.kind === 'decision' ||
            item.kind === 'recovery') &&
          item.verified !== true,
      ),
      ownerDecisionPending: false,
      actionableStaleBottleneck: false,
      retroOwned: request?.legacyAutomation === false,
      legacyAutomation: request?.legacyAutomation === true,
      state: 'current',
      now,
    }
    return snapshot
  }

  async prepareCheckpoint(
    request: ManagedCheckpointPrepareInput,
  ): Promise<ManagedCheckpointHostBinding | undefined> {
    const loaded = await this.readVerified(request.workspace)
    this.knownWorkspaces.add(request.workspace)
    if (loaded.status !== 'ok') return undefined
    const state = loaded.state
    const summary = this.summaryFor(state, request.workspace, request.sessionId)
    if (summary === undefined) return undefined
    const snapshot = this.snapshotFor(state, summary, request.now, request)
    let projection: ReturnType<typeof buildCheckpointCoverage>
    try {
      projection = buildCheckpointCoverage(snapshot)
    } catch {
      return undefined
    }
    const pending = {
      queuedLaneIds: projection.queuedLaneIds,
      overflowLaneIds: projection.overflowLiveLaneIds,
      obligationIds: snapshot.remaining.map((item) => item.id),
    }
    const bottleneck = isRecord(request.arguments.bottleneck)
      ? (request.arguments.bottleneck as Record<string, unknown>)
      : undefined
    let deferral: ManagedCapacityDeferral | undefined
    let remedyLineage: ManagedRemedyLineage | undefined
    if (
      request.outcome === 'continue' &&
      bottleneck !== undefined &&
      bottleneck.action === 'worker_start' &&
      typeof bottleneck.id === 'string' &&
      bottleneck.id.trim() !== ''
    ) {
      const blocking = Array.isArray(bottleneck.blockingLanes)
        ? bottleneck.blockingLanes.filter((entry): entry is string => typeof entry === 'string')
        : []
      const target =
        snapshot.queued.find((lane) => blocking.includes(lane.laneId)) ?? snapshot.queued[0]
      if (target !== undefined) {
        const issued = issueCapacityDeferral({
          snapshot,
          checkpointId: request.checkpointId,
          callId: request.callId,
          bottleneckId: bottleneck.id.trim(),
          laneId: target.laneId,
          now: request.now,
        })
        if (issued.ok) deferral = issued.deferral
      }
      const previous = request.previousRecord
      const observationSequences = (state as ManagerRegistryState).observationSequences ?? {}
      const observationSequenceFor = (callId: string | undefined): number | undefined => {
        if (callId === undefined) return undefined
        const value = observationSequences[`${request.sessionId}\u0000${callId}`]
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined
      }
      if (previous !== undefined && deferral === undefined) {
        const previousDeferral = isRecord(previous.managedDeferral)
          ? previous.managedDeferral
          : undefined
        const previousCallId =
          typeof previous.callId === 'string'
            ? previous.callId
            : typeof previousDeferral?.callId === 'string'
              ? previousDeferral.callId
              : undefined
        const originalSequence = observationSequenceFor(previousCallId)
        const refreshSequence = observationSequenceFor(request.callId)
        const expectedLaneId =
          typeof previousDeferral?.laneId === 'string'
            ? previousDeferral.laneId
            : blocking.length === 1
              ? blocking[0]
              : undefined
        const expectedFingerprint =
          typeof previousDeferral?.targetFingerprint === 'string'
            ? previousDeferral.targetFingerprint
            : undefined
        const confirmed = (snapshot.confirmedStarts ?? []).find(
          (start) =>
            start.confirmed === true &&
            start.kind !== 'continuation' &&
            (blocking.length === 0 || blocking.includes(start.laneId)) &&
            (expectedLaneId === undefined || start.laneId === expectedLaneId) &&
            (expectedFingerprint === undefined || start.fingerprint === expectedFingerprint) &&
            (previousDeferral === undefined ||
              previousDeferral.bottleneckId === undefined ||
              previousDeferral.bottleneckId === bottleneck.id) &&
            (previousDeferral === undefined ||
              previousDeferral.checkpointId === undefined ||
              previousDeferral.checkpointId === request.checkpointId) &&
            start.startSequence !== undefined &&
            originalSequence !== undefined &&
            refreshSequence !== undefined &&
            start.startSequence > originalSequence &&
            start.startSequence < refreshSequence,
        )
        const originalDigest =
          typeof previous.managedDigest === 'string'
            ? previous.managedDigest
            : typeof previousDeferral?.originalDigest === 'string'
              ? previousDeferral.originalDigest
              : undefined
        if (
          previousCallId !== undefined &&
          confirmed !== undefined &&
          confirmed.startSequence !== undefined &&
          originalSequence !== undefined &&
          refreshSequence !== undefined &&
          originalDigest !== undefined &&
          refreshSequence > confirmed.startSequence
        ) {
          remedyLineage = {
            version: 1,
            executionId: summary.executionId,
            scopeRevision: summary.scopeRevision,
            generation: summary.generation,
            checkpointId: request.checkpointId,
            bottleneckId: bottleneck.id.trim(),
            action: 'worker_start',
            laneId: confirmed.laneId,
            targetFingerprint: confirmed.fingerprint,
            originalCallId: previousCallId,
            originalSequence,
            originalDigest,
            confirmedAttemptId: confirmed.assignmentId,
            confirmedStartSequence: confirmed.startSequence,
          }
        }
      }
    }
    return {
      coverage: projection.coverage,
      pending,
      ...(deferral === undefined ? {} : { deferral }),
      ...(remedyLineage === undefined ? {} : { remedyLineage }),
    }
  }

  async completionRefusal(request: ManagedCompletionGuardInput): Promise<string | undefined> {
    const loaded = await this.readVerified(request.workspace)
    this.knownWorkspaces.add(request.workspace)
    if (loaded.status === 'missing') return undefined
    if (loaded.status === 'unavailable') {
      return `managed completion refused: ${loaded.reason}; the completion cannot be verified`
    }
    const state = loaded.state
    const summary = this.summaryFor(state, request.workspace, request.sessionId)
    const authorization =
      summary === undefined
        ? this.authorizationFor(state, request.workspace, request.sessionId)
        : state.authorizations[summary.authorizationId]
    if (summary === undefined && authorization === undefined) return undefined
    if (
      request.goalEpoch !== undefined &&
      authorization?.goalEpoch !== undefined &&
      authorization.goalEpoch !== request.goalEpoch
    ) {
      const authorizedGoal = authorization.goalEpoch.split(':')[0]
      const requestedGoal = request.goalEpoch.split(':')[0]
      if (authorizedGoal !== requestedGoal) return undefined
      return 'managed completion refused: the linked goal epoch changed since authorization'
    }
    const executionId =
      summary?.executionId ??
      (authorization === undefined ? undefined : `exec-${authorization.authorizationId}`)
    const stopped = executionId !== undefined && authorization?.generation !== summary?.generation
    const completion = summary?.completion ?? authorization?.completion ?? 'implement'
    const obligations = this.completionObligations(state, summary, authorization, completion)
    if (summary === undefined) {
      // Authorization without an execution summary is an incomplete managed record.
      obligations.unshift({
        id: `execution:${executionId ?? 'missing'}`,
        kind: 'other',
        state: 'missing',
        verified: false,
        current: true,
      })
    }
    const obligated: ManagedCompletionObligation[] = obligations
    const authorizationCurrent =
      authorization !== undefined &&
      (summary === undefined || authorization.generation === summary.generation) &&
      (summary === undefined || authorization.scopeRevision === summary.scopeRevision)
    const authorizationGeneration = authorization?.generation ?? -1
    const expectedGeneration = summary?.generation ?? authorizationGeneration
    const scopeRevision = summary?.scopeRevision ?? authorization?.scopeRevision ?? -1
    const scopeRevisionCurrent = authorization?.scopeRevision ?? summary?.scopeRevision ?? -1
    const input: ManagedCompletionInput = {
      linked: true,
      execution: {
        state: summary?.state ?? (stopped ? 'stopped' : 'planning'),
        scopeRevision,
        scopeRevisionCurrent,
        canceled:
          summary?.state === 'stopped' ||
          summary?.state === 'stopping' ||
          (executionId !== undefined && state.stopped[executionId] !== undefined),
      },
      authorization: {
        current: authorizationCurrent,
        generation: authorizationGeneration,
        expectedGeneration,
        ownerAuthorized:
          authorization !== undefined &&
          authorization.rootSessionId === request.sessionId &&
          (authorization.workspaceId === request.workspace ||
            authorization.repositoryId === request.workspace),
      },
      completion,
      obligations: obligated,
    }
    return managedCompletionRefusal(input)
  }

  async resolveLaneStart(
    request: ManagedLaneStartInput,
  ): Promise<ManagedLaneStartResolution | undefined> {
    const loaded = await this.readVerified(request.workspace)
    this.knownWorkspaces.add(request.workspace)
    if (loaded.status !== 'ok') return undefined
    const state = loaded.state
    const summary = this.summaryFor(state, request.workspace, request.sessionId)
    if (summary === undefined) return undefined
    const authorization = state.authorizations[summary.authorizationId]
    if (authorization === undefined) return undefined
    const identity =
      request.kind === 'plan'
        ? request.change === undefined
          ? request.laneId
          : `${request.change}#${String(request.n ?? '')}`
        : request.laneId
    const lane = summary.lanes.find(
      (candidate) =>
        candidate.id === identity ||
        (request.kind === 'plan' && candidate.child?.parentPlanKey === identity),
    )
    if (lane === undefined) return undefined
    const assignment = Object.values(state.assignments).find(
      (attempt) =>
        attempt.executionId === summary.executionId &&
        attempt.laneId === lane.id &&
        attempt.attemptState === 'confirmed',
    )
    if (assignment === undefined) return undefined
    const metadata = (assignment as { readonly metadata?: Record<string, unknown> }).metadata
    const checkpointId =
      (typeof (assignment as { readonly checkpointId?: unknown }).checkpointId === 'string'
        ? (assignment as { readonly checkpointId?: string }).checkpointId
        : undefined) ??
      (typeof metadata?.checkpointId === 'string' ? metadata.checkpointId : undefined) ??
      request.checkpointId
    const originTurn =
      typeof (assignment as unknown as { readonly originTurn?: unknown }).originTurn === 'number'
        ? (assignment as unknown as { readonly originTurn: number }).originTurn
        : typeof metadata?.originTurn === 'number'
          ? metadata.originTurn
          : authorization.originTurn
    const planKey = lane.child?.parentPlanKey ?? (request.kind === 'plan' ? lane.id : undefined)
    const tag =
      request.kind === 'plan'
        ? {
            kind: 'plan' as const,
            change: request.change,
            n: request.n,
            checkpointId,
            laneId: lane.id,
          }
        : {
            kind: 'checkpoint' as const,
            checkpointId,
            laneId: lane.id,
          }
    const binding = {
      executionId: summary.executionId,
      scopeRevision: summary.scopeRevision,
      rootSessionId: summary.rootSessionId,
      originTurn,
      checkpointId,
      laneId: lane.id,
      owner: lane.owner ?? summary.rootSessionId,
      scope: lane.paths,
      mode: lane.mode,
      fingerprint: lane.fingerprint,
      assignmentId: assignment.assignmentId,
      ...(assignment.root === undefined ? {} : { root: assignment.root }),
      generation: summary.generation,
      tag: assignment.tag,
      ...(planKey === undefined ? {} : { planKey }),
      ...(assignment.childId === undefined ? {} : { childId: assignment.childId }),
      confirmed: true,
      exited: false,
    }
    const resolved = resolveManagedStandaloneLane({
      binding,
      tag,
      context: {
        executionId: summary.executionId,
        scopeRevision: summary.scopeRevision,
        generation: summary.generation,
        rootSessionId: summary.rootSessionId,
        turn: request.turn ?? originTurn,
        checkpointId,
        currentFingerprint: lane.fingerprint,
        currentMode: lane.mode,
        ...(lane.owner === undefined ? {} : { currentOwner: lane.owner }),
        currentScope: lane.paths,
        ...(request.kind === 'plan' ? { expectedPlanKey: identity } : { expectedLaneId: lane.id }),
      },
    })
    if (!resolved.ok) return undefined
    return {
      laneKey: resolved.laneKey,
      fingerprint: resolved.fingerprint,
      mode: resolved.mode,
      scope: resolved.scope,
      ...(resolved.root === undefined ? {} : { root: resolved.root }),
      ...(resolved.owner === undefined ? {} : { owner: resolved.owner }),
      assignmentId: resolved.assignmentId,
      checkpointId,
      confirmed: true,
      exited: false,
      ...(resolved.childId === undefined ? {} : { childId: resolved.childId }),
      ...(resolved.planKey === undefined ? {} : { planKey: resolved.planKey }),
    }
  }

  /** Shared current snapshot and authority context for every managed close path. */
  async checkpointContext(
    workspace: string,
    sessionId: string,
    now?: number,
  ): Promise<ManagedCheckpointGateContext | undefined> {
    const loaded = await this.readVerified(workspace)
    this.knownWorkspaces.add(workspace)
    if (loaded.status === 'unavailable') {
      return {
        state: 'unavailable',
        ...(now === undefined ? {} : { now }),
        currentFingerprints: {},
      }
    }
    if (loaded.status === 'missing') return undefined
    const state = loaded.state
    const summary = this.summaryFor(state, workspace, sessionId)
    if (summary === undefined) return undefined
    const at = now ?? this.now()
    const snapshot = this.snapshotFor(state, summary, at)
    const currentFingerprints: Record<string, string> = {}
    for (const lane of summary.lanes) currentFingerprints[lane.id] = lane.fingerprint
    return {
      snapshot,
      now: at,
      state: 'current',
      currentScopeRevision: summary.scopeRevision,
      currentGeneration: summary.generation,
      currentRegistryGeneration: state.generation,
      currentFingerprints,
    }
  }
}

function schedulerEventKind(
  kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
): SchedulerEvent['kind'] {
  switch (kind) {
    case 'intake':
    case 'scope_revision':
    case 'goal_change':
      return 'scope_change'
    case 'checkpoint':
    case 'turn_close':
      return 'custom'
    case 'worker_end':
      return 'worker_event'
    case 'review_result':
      return 'review_result'
    case 'resource_release':
      return 'resource_change'
    case 'dependency_change':
      return 'dependency_release'
    case 'integration_transition':
      return 'integration_result'
    case 'progress_expiry':
      return 'progress_expiry'
    case 'recovery':
      return 'recovery'
  }
}

export function createContinuousExecutionManager(
  options: ContinuousExecutionManagerOptions,
): ContinuousExecutionManager {
  return new ContinuousExecutionManager(options)
}
