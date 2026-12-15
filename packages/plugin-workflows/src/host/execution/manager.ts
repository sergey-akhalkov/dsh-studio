import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { managedCompletionRefusal } from '../gates.js'
import type { HostAuth } from '../host-auth.js'
import {
  buildCheckpointCoverage,
  type ManagedCheckpointObligation,
  type ManagedCheckpointSnapshot,
  type ManagedLiveLane,
  type ManagedQueuedLane,
} from '../parity.js'
import {
  type ContinuousExecutionConfig,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionRegistryState,
  type ExecutionResponse,
  type ExecutionSummary,
} from './contracts.js'
import { type ExecutionProjection, projectExecutionStatus } from './projection.js'
import { executionCoordinationPaths } from './registry.js'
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
  type InMemoryExecutionService,
  type OwnerEventInput,
  type OwnerIntakeResult,
  type ScopeResolver,
} from './scope.js'

const STATE_VERSION = 1
const STATE_DOMAIN = 'workflows/execution-state/v1'
const STATE_FILE = 'workflows-state.json'

interface StoredExecutionState {
  readonly version: 1
  readonly state: ExecutionRegistryState
  readonly signature?: string
}

export interface ManagedCheckpointHostBinding {
  readonly coverage?: unknown
  readonly deferral?: unknown
  readonly remedyLineage?: unknown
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
}

export interface ContinuousExecutionManagerOptions {
  readonly config: ContinuousExecutionConfig
  readonly resolver: ScopeResolver
  readonly auth?: () => Promise<HostAuth | undefined>
  readonly now?: () => number
  readonly onAdmit?: (summary: ExecutionSummary) => void | Promise<void>
  readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>
}

interface WorkspaceRuntime {
  readonly workspace: string
  readonly inner: InMemoryExecutionService
  readonly ready: Promise<void>
  latest: ExecutionRegistryState
  stateFile?: string
  writeQueue: Promise<void>
}

/**
 * Multi-workspace Host adapter around the execution service. Persists the
 * authenticated registry per Git common directory, exposes the
 * goal-continuity managed-checkpoint hooks and supplies the read-only
 * projection source.
 */
export class ContinuousExecutionManager implements ExecutionService {
  readonly config: ContinuousExecutionConfig
  readonly enabled: boolean
  private readonly options: ContinuousExecutionManagerOptions
  private readonly runtimes = new Map<string, WorkspaceRuntime>()
  private disposed = false
  private readonly onExecution?: (summary: ExecutionSummary) => void | Promise<void>

  constructor(options: ContinuousExecutionManagerOptions) {
    this.options = options
    this.config = options.config
    this.enabled = options.config.enabled
    this.onExecution = options.onAdmit
  }

  private runtimeFor(workspace: string): WorkspaceRuntime {
    const existing = this.runtimes.get(workspace)
    if (existing !== undefined) return existing
    const runtime = {
      workspace,
      latest: EMPTY_EXECUTION_REGISTRY,
    } as unknown as WorkspaceRuntime
    const inner = createInMemoryExecutionService({
      config: this.options.config,
      resolver: this.options.resolver,
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      hooks: {
        persist: async (state) => {
          runtime.latest = state
          await this.enqueueWrite(runtime, state)
        },
        admit: async (summary) => {
          await this.onExecution?.(summary)
        },
        onStop: async (result) => {
          await this.options.onStop?.(result)
        },
      },
    })
    ;(runtime as { inner: InMemoryExecutionService }).inner = inner
    runtime.writeQueue = Promise.resolve()
    ;(runtime as { ready: Promise<void> }).ready = this.loadState(runtime)
    this.runtimes.set(workspace, runtime)
    return runtime
  }

  private async coordinationFile(runtime: WorkspaceRuntime): Promise<string> {
    if (runtime.stateFile !== undefined) return runtime.stateFile
    let directory: string
    try {
      directory = (await executionCoordinationPaths(runtime.workspace)).directory
    } catch {
      directory = join(runtime.workspace, '.dsh', 'workflows', 'execution')
    }
    runtime.stateFile = join(directory, STATE_FILE)
    return runtime.stateFile
  }

  private async loadState(runtime: WorkspaceRuntime): Promise<void> {
    try {
      const file = await this.coordinationFile(runtime)
      const raw = JSON.parse(await readFile(file, 'utf8')) as unknown
      if (typeof raw !== 'object' || raw === null) return
      const stored = raw as Partial<StoredExecutionState>
      if (
        stored.version !== STATE_VERSION ||
        typeof stored.state !== 'object' ||
        stored.state === null
      )
        return
      const state = stored.state as ExecutionRegistryState
      if (state.version !== 1) return
      const signer = await this.options.auth?.()
      if (signer !== undefined && !signer.verify(STATE_DOMAIN, state, stored.signature)) return
      runtime.inner.restoreState(state)
      runtime.latest = state
    } catch {
      // Missing or unreadable state is recovered conservatively from the registry path.
    }
  }

  private enqueueWrite(runtime: WorkspaceRuntime, state: ExecutionRegistryState): Promise<void> {
    const run = runtime.writeQueue.then(async () => {
      const file = await this.coordinationFile(runtime)
      const signer = await this.options.auth?.()
      const envelope: StoredExecutionState = {
        version: STATE_VERSION,
        state,
        ...(signer === undefined ? {} : { signature: signer.sign(STATE_DOMAIN, state) }),
      }
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.${String(process.pid)}-${String(Date.now())}.tmp`
      await writeFile(temporary, `${JSON.stringify(envelope)}\n`, 'utf8')
      await rename(temporary, file)
    })
    runtime.writeQueue = run.catch(() => undefined)
    return run
  }

  private async instanceFor(workspace: string): Promise<WorkspaceRuntime> {
    const runtime = this.runtimeFor(workspace)
    await runtime.ready
    return runtime
  }

  private allRuntimes(): WorkspaceRuntime[] {
    return [...this.runtimes.values()]
  }

  async recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult> {
    const runtime = await this.instanceFor(event.workspaceId)
    return runtime.inner.recordOwnerEvent(event)
  }

  async begin(
    caller: ExecutionCaller,
    input: ExecutionBeginInput,
  ): Promise<ExecutionResponse<ExecutionBeginResult>> {
    const runtime = await this.instanceFor(caller.workspace)
    return runtime.inner.begin(caller, input)
  }

  async status(
    caller: ExecutionCaller,
    input: ExecutionStatusInput,
  ): Promise<ExecutionResponse<ExecutionStatusResult>> {
    const runtime = await this.instanceFor(caller.workspace)
    return runtime.inner.status(caller, input)
  }

  async stop(
    caller: ExecutionCaller,
    input: ExecutionStopInput,
  ): Promise<ExecutionResponse<ExecutionStopResult>> {
    const runtime = await this.instanceFor(caller.workspace)
    return runtime.inner.stop(caller, input)
  }

  async recordMilestone(
    executionId: string,
    kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
    observedAt?: number,
  ): Promise<ExecutionResponse<ExecutionSummary>> {
    for (const runtime of this.allRuntimes()) {
      await runtime.ready
      if (runtime.latest.executions[executionId] === undefined) continue
      const method = runtime.inner.recordMilestone
      if (method === undefined) throw new Error('execution milestone recording is unavailable')
      return method.call(runtime.inner, executionId, kind, observedAt)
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

  async dispose(): Promise<void> {
    this.disposed = true
    for (const runtime of this.allRuntimes()) {
      await runtime.ready
      runtime.inner.dispose()
      await runtime.writeQueue
    }
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  async snapshotState(workspace: string): Promise<ExecutionRegistryState> {
    const runtime = await this.instanceFor(workspace)
    return runtime.latest
  }

  async projection(workspace: string, now?: number): Promise<ExecutionProjection> {
    const runtime = await this.instanceFor(workspace)
    return projectExecutionStatus(runtime.latest, {
      workspaceId: workspace,
      now: now ?? this.options.now?.() ?? Date.now(),
    })
  }

  async notifyMilestone(
    kind: Parameters<NonNullable<ExecutionService['recordMilestone']>>[1],
  ): Promise<void> {
    for (const runtime of this.allRuntimes()) {
      await runtime.ready
      const active = Object.values(runtime.latest.executions).filter(
        (summary) =>
          summary.state === 'planning' ||
          summary.state === 'running' ||
          summary.state === 'recovering' ||
          summary.state === 'blocked',
      )
      for (const summary of active) {
        await this.recordMilestone(summary.executionId, kind)
      }
    }
  }

  private summaryFor(runtime: WorkspaceRuntime, sessionId: string): ExecutionSummary | undefined {
    const candidates = Object.values(runtime.latest.executions)
      .filter(
        (summary) =>
          summary.rootSessionId === sessionId &&
          summary.state !== 'stopped' &&
          summary.state !== 'completed' &&
          summary.state !== 'failed',
      )
      .sort((left, right) => right.generation - left.generation)
    return candidates[0]
  }

  private liveLanes(runtime: WorkspaceRuntime, summary: ExecutionSummary): ManagedLiveLane[] {
    const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]))
    const attempts = Object.values(runtime.latest.assignments).filter(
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
      })
    }
    return live
  }

  private queuedLanes(runtime: WorkspaceRuntime, summary: ExecutionSummary): ManagedQueuedLane[] {
    const laneIndex = new Map(summary.lanes.map((lane) => [lane.id, lane]))
    return Object.values(runtime.latest.waits)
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

  private obligations(summary: ExecutionSummary): ManagedCheckpointObligation[] {
    const obligations: ManagedCheckpointObligation[] = []
    for (const outcome of summary.outcomes) {
      const done = summary.lanes.filter((lane) => lane.state === 'completed').length
      obligations.push({
        id: outcome.id,
        kind: 'outcome',
        state: summary.units.length > 0 && done >= summary.units.length ? 'completed' : 'pending',
        verified: done >= summary.units.length,
      })
    }
    for (const lane of summary.lanes) {
      if (lane.state === 'completed' || lane.state === 'cancelled') continue
      obligations.push({
        id: lane.id,
        kind: 'assignment',
        state: lane.state,
        fingerprint: lane.fingerprint,
      })
    }
    return obligations
  }

  private snapshotFor(
    runtime: WorkspaceRuntime,
    summary: ExecutionSummary,
    now: number,
  ): ManagedCheckpointSnapshot {
    const live = this.liveLanes(runtime, summary)
    const queued = this.queuedLanes(runtime, summary)
    const obligations = this.obligations(summary)
    const liveIds = new Set(live.map((lane) => lane.laneId))
    const queuedIds = new Set(queued.map((lane) => lane.laneId))
    const remaining = obligations.filter((item) => !liveIds.has(item.id) && !queuedIds.has(item.id))
    return {
      executionId: summary.executionId,
      authorizationId: summary.authorizationId,
      rootSessionId: summary.rootSessionId,
      workspaceId: summary.workspaceId,
      repositoryId: summary.repositoryId,
      scopeRevision: summary.scopeRevision,
      generation: summary.generation,
      cancellationGeneration: summary.cancellationGeneration,
      snapshotGeneration: runtime.latest.generation,
      writingLimit: summary.writingLimit,
      runtimeLimit: 8,
      live,
      queued,
      remaining,
      inventory: obligations,
      state: 'current',
      now,
    }
  }

  async prepareCheckpoint(
    request: ManagedCheckpointPrepareInput,
  ): Promise<ManagedCheckpointHostBinding | undefined> {
    const runtime = await this.instanceFor(request.workspace)
    const summary = this.summaryFor(runtime, request.sessionId)
    if (summary === undefined) return undefined
    const snapshot = this.snapshotFor(runtime, summary, request.now)
    const { coverage } = buildCheckpointCoverage(snapshot)
    return { coverage }
  }

  async completionRefusal(request: ManagedCompletionGuardInput): Promise<string | undefined> {
    const runtime = await this.instanceFor(request.workspace)
    const summary = this.summaryFor(runtime, request.sessionId)
    if (summary === undefined) return undefined
    return managedCompletionRefusal({
      linked: true,
      authorization: {
        current: true,
        generation: summary.generation,
        expectedGeneration: summary.generation,
      },
      execution: {
        state: summary.state,
        scopeRevision: summary.scopeRevision,
        scopeRevisionCurrent: summary.scopeRevision,
        canceled: summary.state === 'stopped' || summary.state === 'stopping',
      },
      completion: summary.completion,
      obligations: this.obligations(summary).map((item) => ({
        ...item,
        kind: item.kind === 'assignment' ? 'assignment' : 'outcome',
      })),
    })
  }

  async resolveLaneStart(
    request: ManagedLaneStartInput,
  ): Promise<ManagedLaneStartResolution | undefined> {
    const runtime = await this.instanceFor(request.workspace)
    const summary = this.summaryFor(runtime, request.sessionId)
    if (summary === undefined) return undefined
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
    const assignment = Object.values(runtime.latest.assignments).find(
      (attempt) =>
        attempt.executionId === summary.executionId &&
        attempt.laneId === lane.id &&
        (attempt.attemptState === 'confirmed' || attempt.attemptState === 'accepted'),
    )
    return {
      laneKey: lane.id,
      fingerprint: lane.fingerprint,
      mode: lane.mode,
      scope: lane.paths,
      ...(lane.worktree === undefined ? {} : { root: lane.worktree }),
      ...(assignment === undefined ? {} : { assignmentId: assignment.assignmentId }),
      ...(lane.owner === undefined ? {} : { owner: lane.owner }),
    }
  }
}

export function createContinuousExecutionManager(
  options: ContinuousExecutionManagerOptions,
): ContinuousExecutionManager {
  return new ContinuousExecutionManager(options)
}
