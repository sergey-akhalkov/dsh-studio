import { Worker } from 'node:worker_threads'
import type { AreaWatermarks, JournalCheckpoint, JournalRecord } from './contracts.js'
import type { OutboxEntry } from './journal.js'
import type { VerifiedHistoryTaskPayload, VerifiedHistoryTaskResult } from './verified-history.js'

export const DEFAULT_MAX_HEAVY_WORKERS = 2
export const DEFAULT_MAX_HEAVY_QUEUE_ITEMS = 1024
export const DEFAULT_MAX_ACTOR_QUEUE_ITEMS = 1024

export type WorkerRole = 'coordinator' | 'heavy'

export interface WorkerInitData {
  readonly role: WorkerRole
  readonly workspaceId?: string
  readonly generation?: number
}

export interface RuntimeEvent {
  readonly eventId: string
  readonly sequence: number
  readonly kind: string
  readonly payload?: unknown
}

export interface HeavyTask {
  readonly task: string
  readonly payload?: unknown
}

export interface WaitTaskPayload {
  readonly shared: SharedArrayBuffer
  readonly started?: SharedArrayBuffer
  readonly index?: number
  readonly expected?: number
  readonly timeoutMs?: number
}

export interface WaitTaskResult {
  readonly result: string
  readonly value: number
}

export interface ReviewContextInputPayload {
  readonly changedFiles: readonly {
    readonly path: string
    readonly diff: string
    readonly relevant?: boolean
  }[]
  readonly evidence: readonly {
    readonly id: string
    readonly text: string
    readonly relevant?: boolean
  }[]
  readonly mandatoryPaths: readonly string[]
  readonly mandatoryEvidenceIds: readonly string[]
}

export interface ReviewContextResult {
  readonly files: Readonly<Record<string, string>>
  readonly evidence: Readonly<Record<string, string>>
  readonly prompt: string
  readonly sizeBytes: number
  readonly estimatedTokens: number
}

export interface SnapshotKeyPayload {
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  readonly reviewScope: string
  readonly headOid: string
  readonly verifiedInputsDigest: string
  readonly changeDigest: string
  readonly snapshotFormatVersion: number
}

export interface ReviewInputSignaturePayload {
  readonly root: string
  readonly entries: readonly (readonly [string, string])[]
}

export interface ReviewInputSignatureResult extends ReviewInputSignaturePayload {
  readonly signatureHash: string
}

export interface ReviewChangedEntry {
  readonly path: string
  readonly mode: string
  readonly type: string
  readonly digest: string
  readonly sha256?: string
  readonly size?: number
  readonly blobOid?: string
  readonly status?: string
  readonly originalPath?: string
}

export interface PreparedReviewInputsResult {
  readonly root: string
  readonly completeness: boolean
  readonly headOid: string | undefined
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  readonly verifiedInputsDigest: string
  readonly generation: number
  readonly changedPaths: readonly string[]
  readonly changed: readonly ReviewChangedEntry[]
  readonly snapshotKeyInputs: {
    readonly repositoryIdentity: string
    readonly worktreeIdentity: string
    readonly headOid: string | undefined
    readonly verifiedInputsDigest: string
    readonly completeness: boolean
  }
}

export interface PromptRunSummary {
  readonly id: string
  readonly status: string
  readonly definition: { readonly id: string }
  readonly steps: readonly { readonly id: string; readonly state: string }[]
  readonly branchPath?: readonly string[]
  readonly nextStep?: string
}

/**
 * Serializable dedupe state for trigger evaluation. The worker rebuilds the
 * `isDuplicate(key, definition)` callback from these keys so no closure crosses
 * the thread boundary.
 */
export interface TriggerDedupeSpec {
  readonly keys: readonly string[]
  /** Change suffix for condition-bearing definitions (`key\0change`). */
  readonly currentChange?: string
  /** Non-empty enables the task-review checked-task dedupe bypass. */
  readonly taskReviewTaskIds?: readonly string[]
}

export interface RetentionFileInfo {
  readonly name: string
  readonly size: number
  readonly mtimeMs: number
}

export interface RetentionPlanInput {
  readonly files: readonly RetentionFileInfo[]
  readonly now: number
  readonly retentionMs?: number
  readonly maxWorkspaceBytes?: number
}

export interface RetentionPlanResult {
  readonly remove: readonly string[]
  readonly kept: readonly RetentionFileInfo[]
  readonly keptBytes: number
}

export interface ColdStartReplayResult {
  readonly checkpoint: JournalCheckpoint | undefined
  readonly records: readonly JournalRecord[]
  readonly watermarks: Readonly<Record<string, AreaWatermarks>>
  readonly outbox: readonly OutboxEntry[]
}

export const HEAVY_TASK_NAMES = [
  'echo',
  'sha256',
  'wait',
  'recovery/execution',
  'recovery/change-lead',
  'reconciliation/assessments',
  'adoption/verify',
  'trigger/evaluate',
  'trigger/classify-intent',
  'trigger/evaluate-intent',
  'prompt/active-runs',
  'retention/plan',
  'runtime/cold-start-replay',
  'verified-history/load',
  'projection/verify',
  'review/context',
  'review/prepare-inputs',
  'review/worktree-digest',
  'review/input-signature',
  'review/changed-inputs',
  'review/snapshot-key',
  'review/snapshot-verify',
  'evidence/verify',
  'evidence/spec-digest',
  'evidence/review-digest',
  'evidence/hash-spec-artifacts',
] as const

export type HeavyTaskName = (typeof HEAVY_TASK_NAMES)[number]

const HEAVY_TASK_NAME_SET: ReadonlySet<string> = new Set(HEAVY_TASK_NAMES)

export function isHeavyTaskName(value: unknown): value is HeavyTaskName {
  return typeof value === 'string' && HEAVY_TASK_NAME_SET.has(value)
}

export interface HeavyTaskPayloads {
  readonly echo: unknown
  readonly sha256: string
  readonly wait: WaitTaskPayload
  readonly 'recovery/execution': { readonly input: unknown }
  readonly 'recovery/change-lead': { readonly input: unknown }
  readonly 'reconciliation/assessments': { readonly input: unknown }
  readonly 'adoption/verify': { readonly workspace: string; readonly change: string }
  readonly 'trigger/evaluate': {
    readonly definition: unknown
    readonly event: unknown
    readonly context: unknown
    /** Serializable replacement for `context.isDuplicate`. */
    readonly dedupe?: TriggerDedupeSpec
    /** Shorthand for `dedupe.keys` when no scoping or bypass is needed. */
    readonly dedupeKeys?: readonly string[]
  }
  readonly 'trigger/classify-intent': { readonly text: string }
  readonly 'trigger/evaluate-intent': {
    readonly definition: unknown
    readonly classification: unknown
    readonly context: unknown
    readonly dedupe?: TriggerDedupeSpec
    readonly dedupeKeys?: readonly string[]
  }
  readonly 'prompt/active-runs': { readonly runs: readonly PromptRunSummary[] }
  readonly 'retention/plan': RetentionPlanInput
  readonly 'runtime/cold-start-replay': {
    readonly areaDir: string
    readonly hmacKeyHex: string
    readonly maxSegmentBytes?: number
  }
  readonly 'verified-history/load': VerifiedHistoryTaskPayload
  readonly 'projection/verify': { readonly document: unknown; readonly hmacKeyHex: string }
  readonly 'review/context': { readonly input: ReviewContextInputPayload }
  readonly 'review/prepare-inputs': { readonly worktree: string; readonly full?: boolean }
  readonly 'review/worktree-digest': { readonly worktree: string; readonly refresh?: boolean }
  readonly 'review/input-signature': {
    readonly kind: 'spec' | 'reviewed'
    readonly changeDir: string
    readonly cwd?: string
  }
  readonly 'review/changed-inputs': {
    readonly previous: ReviewInputSignaturePayload
    readonly current: ReviewInputSignaturePayload
  }
  readonly 'review/snapshot-key': { readonly input: SnapshotKeyPayload }
  readonly 'review/snapshot-verify': { readonly directory: string; readonly manifest?: unknown }
  readonly 'evidence/verify': {
    readonly evidence: unknown
    readonly context: unknown
    readonly item?: string
    /** Serializable marker; the worker reconstructs `git.defaultGit` for it. */
    readonly runGit?: 'default'
  }
  readonly 'evidence/spec-digest': { readonly changeDir: string }
  readonly 'evidence/review-digest': {
    readonly input: {
      readonly scope: 'whole' | 'task'
      readonly specDigest: string
      readonly tree?: string
      readonly artifactDigest?: string
    }
  }
  readonly 'evidence/hash-spec-artifacts': {
    readonly files: readonly (readonly [string, string])[]
    readonly skipSpecs: boolean
  }
}

export interface HeavyTaskResults {
  readonly echo: unknown
  readonly sha256: string
  readonly wait: WaitTaskResult
  readonly 'recovery/execution': unknown
  readonly 'recovery/change-lead': unknown
  readonly 'reconciliation/assessments': unknown
  readonly 'adoption/verify':
    | { readonly ok: true; readonly digest: string }
    | { readonly ok: false; readonly reason: string }
  readonly 'trigger/evaluate': unknown
  readonly 'trigger/classify-intent': unknown
  readonly 'trigger/evaluate-intent': unknown
  readonly 'prompt/active-runs': { readonly text: string }
  readonly 'retention/plan': RetentionPlanResult
  readonly 'runtime/cold-start-replay': ColdStartReplayResult
  readonly 'verified-history/load': VerifiedHistoryTaskResult
  readonly 'projection/verify': unknown
  readonly 'review/context': ReviewContextResult
  readonly 'review/prepare-inputs': PreparedReviewInputsResult
  readonly 'review/worktree-digest': { readonly digest: string | undefined }
  readonly 'review/input-signature': ReviewInputSignatureResult
  readonly 'review/changed-inputs': { readonly paths: readonly string[] }
  readonly 'review/snapshot-key': { readonly key: string }
  readonly 'review/snapshot-verify': unknown
  readonly 'evidence/verify': unknown
  readonly 'evidence/spec-digest': { readonly digest: string }
  readonly 'evidence/review-digest': { readonly digest: string }
  readonly 'evidence/hash-spec-artifacts': { readonly digest: string }
}

export type HeavyTaskPayload<K extends HeavyTaskName> = HeavyTaskPayloads[K]
export type HeavyTaskResult<K extends HeavyTaskName> = HeavyTaskResults[K]

export type RuntimeErrorCode =
  | 'invalid-request'
  | 'disposed'
  | 'stale-generation'
  | 'cancelled'
  | 'queue-items-overflow'
  | 'unknown-task'
  | 'task-failed'
  | 'worker-exit'
  | 'file-too-large'
  | 'unreadable-store'
  | 'corrupt-hmac'
  | 'invalid-run'
  | 'stale-revision'
  | 'stale-projection'

export interface RuntimeErrorPayload {
  readonly code: RuntimeErrorCode
  readonly message: string
}

export class RuntimeWorkerError extends Error {
  override readonly name = 'RuntimeWorkerError'
  readonly code: RuntimeErrorCode

  constructor(code: RuntimeErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface HostAction {
  readonly id: string
  readonly workspaceId: string
  readonly generation: number
  readonly name: string
  readonly payload?: unknown
  readonly at: number
}

export type HostActionHandler = (action: HostAction) => void | Promise<void>

export interface CoordinatorPong {
  readonly id: number
  readonly workspaceId: string
  readonly generation: number
  readonly admittedEvents: number
  readonly pendingHeavy: number
}

export type HeavyOutcome =
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly error: RuntimeErrorPayload }

export type MainToCoordinatorMessage =
  | {
      readonly type: 'coordinator/event'
      readonly commandId: string
      readonly generation: number
      readonly event: RuntimeEvent
    }
  | {
      readonly type: 'coordinator/heavy'
      readonly commandId: string
      readonly generation: number
      readonly jobId: string
      readonly task: string
      readonly payload?: unknown
    }
  | { readonly type: 'coordinator/fence'; readonly generation: number }
  | { readonly type: 'coordinator/ping'; readonly id: number }
  | { readonly type: 'coordinator/shutdown' }
  | ({
      readonly type: 'heavy/result'
      readonly jobId: string
      readonly workspaceId: string
      readonly generation: number
    } & HeavyOutcome)

export type CoordinatorToMainMessage =
  | {
      readonly type: 'coordinator/ack'
      readonly commandId: string
      readonly status: 'accepted' | 'stale'
      readonly reason?: string
    }
  | {
      readonly type: 'heavy/request'
      readonly jobId: string
      readonly workspaceId: string
      readonly generation: number
      readonly task: string
      readonly payload?: unknown
    }
  | { readonly type: 'host/action'; readonly action: HostAction }
  | ({ readonly type: 'heavy/settled'; readonly jobId: string } & HeavyOutcome)
  | { readonly type: 'coordinator/pong'; readonly pong: CoordinatorPong }

export type MainToHeavyMessage =
  | {
      readonly type: 'heavy/execute'
      readonly jobId: string
      readonly task: string
      readonly payload?: unknown
    }
  | { readonly type: 'heavy/shutdown' }

export type HeavyToMainMessage =
  | { readonly type: 'heavy/ready' }
  | ({ readonly type: 'heavy/result'; readonly jobId: string } & HeavyOutcome)

export type RuntimeRejectionReason =
  | 'invalid-event'
  | 'invalid-request'
  | 'stopped'
  | 'disposed'
  | 'queue-items-overflow'
  | 'worker-exited'

export type RuntimeSubmitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: RuntimeRejectionReason }

export type HeavySubmitResult =
  | { readonly ok: true; readonly jobId: string; readonly promise: Promise<unknown> }
  | { readonly ok: false; readonly reason: RuntimeRejectionReason }

export interface WorkspaceActor {
  readonly workspaceId: string
  readonly generation: number
  readonly stopped: boolean
  submit(event: RuntimeEvent): RuntimeSubmitResult
  runHeavy(task: HeavyTask): HeavySubmitResult
  /** Fence the current generation, cancel its work, and stop accepting commands. */
  stop(): void
  /** Open a fresh active generation (fencing the current one when still active). */
  beginGeneration(): number
  ping(): Promise<CoordinatorPong>
}

export interface WorkerRuntimeOptions {
  /**
   * Compiled worker entry. Defaults to `./worker-entry.js` beside this module. Tests
   * importing this source file pass the URL of the built `lib/runtime/worker-entry.js`.
   */
  readonly workerEntry?: URL | string
  readonly maxHeavyWorkers?: number
  readonly maxHeavyQueueItems?: number
  readonly maxActorQueueItems?: number
  readonly onHostAction?: HostActionHandler
}

export interface WorkerRuntimeStats {
  readonly actors: number
  readonly heavyWorkers: number
  readonly heavyActive: number
  readonly heavyQueued: number
  readonly inFlightCommands: number
  readonly jobsPending: number
  readonly actionsDelivered: number
  readonly staleActionsRejected: number
  readonly actionFailures: number
  readonly disposed: boolean
}

interface PendingPing {
  readonly resolve: (pong: CoordinatorPong) => void
  readonly reject: (error: Error) => void
}

interface ActorState {
  readonly workspaceId: string
  readonly worker: Worker
  readonly exitPromise: Promise<void>
  generation: number
  stopped: boolean
  exited: boolean
  lastError: string | undefined
  /** In-flight commands for the current generation; the map value is the heavy job id when present. */
  readonly pendingCommands: Map<string, string | undefined>
  readonly pings: Map<number, PendingPing>
  readonly jobs: Set<string>
}

interface JobRecord {
  readonly jobId: string
  readonly workspaceId: string
  readonly generation: number
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
  settled: boolean
}

export interface PoolJobInput {
  readonly jobId: string
  readonly workspaceId: string
  readonly generation: number
  readonly task: string
  readonly payload: unknown
}

export type PoolJob = PoolJobInput

interface PoolWorker {
  readonly worker: Worker
  current: PoolJob | undefined
  retired: boolean
  /** True when the pool retired this worker on purpose (cancel/fence). */
  cancelled: boolean
  ready: boolean
}

export interface PoolStats {
  readonly workers: number
  readonly active: number
  readonly queued: number
}

export type PoolSubmitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'disposed' | 'queue-items-overflow' }

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`)
  }
  return value
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRuntimeEvent(value: unknown): value is RuntimeEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Record<string, unknown>
  return (
    typeof event.eventId === 'string' &&
    event.eventId.length > 0 &&
    typeof event.sequence === 'number' &&
    Number.isInteger(event.sequence) &&
    event.sequence >= 0 &&
    typeof event.kind === 'string' &&
    event.kind.length > 0
  )
}

function isHeavyTask(value: unknown): value is HeavyTask {
  if (typeof value !== 'object' || value === null) return false
  const task = value as Record<string, unknown>
  return typeof task.task === 'string' && task.task.length > 0
}

function isHostAction(value: unknown): value is HostAction {
  if (typeof value !== 'object' || value === null) return false
  const action = value as Record<string, unknown>
  return (
    typeof action.id === 'string' &&
    typeof action.workspaceId === 'string' &&
    typeof action.generation === 'number' &&
    Number.isInteger(action.generation) &&
    typeof action.name === 'string' &&
    typeof action.at === 'number'
  )
}

export class HeavyWorkerPool {
  private readonly entry: URL | string
  private readonly maxWorkers: number
  private readonly maxQueueItems: number
  private readonly onComplete: (job: PoolJob, outcome: HeavyOutcome) => void
  private readonly queue: PoolJob[] = []
  private readonly workers = new Set<PoolWorker>()
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: {
    readonly entry: URL | string
    readonly maxWorkers: number
    readonly maxQueueItems: number
    readonly onComplete: (job: PoolJob, outcome: HeavyOutcome) => void
  }) {
    this.entry = options.entry
    this.maxWorkers = options.maxWorkers
    this.maxQueueItems = options.maxQueueItems
    this.onComplete = options.onComplete
  }

  submit(input: PoolJobInput): PoolSubmitResult {
    if (this.disposed) return { ok: false, reason: 'disposed' }
    if (this.queue.length >= this.maxQueueItems)
      return { ok: false, reason: 'queue-items-overflow' }
    this.queue.push(input)
    this.pump()
    return { ok: true }
  }

  stats(): PoolStats {
    let active = 0
    for (const entry of this.workers) if (entry.current !== undefined) active += 1
    return { workers: this.workers.size, active, queued: this.queue.length }
  }

  /** Drop queued jobs and terminate workers blocked on matching jobs; caller settles the jobs. */
  cancelWhere(predicate: (job: PoolJob) => boolean): void {
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const job = this.queue[index]
      if (job !== undefined && predicate(job)) this.queue.splice(index, 1)
    }
    for (const entry of this.workers) {
      const job = entry.current
      if (job === undefined || !predicate(job)) continue
      entry.current = undefined
      entry.retired = true
      entry.cancelled = true
      void entry.worker.terminate().catch(() => undefined)
    }
  }

  /** Cancel one queued or running job; caller settles its promise. */
  cancelJob(jobId: string): boolean {
    let cancelled = false
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const job = this.queue[index]
      if (job !== undefined && job.jobId === jobId) {
        this.queue.splice(index, 1)
        cancelled = true
      }
    }
    for (const entry of this.workers) {
      const job = entry.current
      if (job === undefined || job.jobId !== jobId) continue
      entry.current = undefined
      entry.retired = true
      entry.cancelled = true
      cancelled = true
      void entry.worker.terminate().catch(() => undefined)
    }
    return cancelled
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    this.queue.length = 0
    const entries = [...this.workers]
    this.disposePromise = Promise.all(
      entries.map(async (entry) => {
        entry.retired = true
        entry.current = undefined
        try {
          await entry.worker.terminate()
        } catch {
          // An already exited worker needs no further cleanup.
        }
      }),
    ).then(() => {
      this.workers.clear()
    })
    return this.disposePromise
  }

  private pump(): void {
    if (this.disposed) return
    while (this.queue.length > 0) {
      let entry = this.findIdleWorker()
      if (entry === undefined) {
        if (this.workers.size >= this.maxWorkers) return
        entry = this.spawnWorker()
      }
      const job = this.queue.shift()
      if (job === undefined) return
      this.assign(entry, job)
    }
  }

  private findIdleWorker(): PoolWorker | undefined {
    for (const entry of this.workers) {
      if (!entry.retired && entry.current === undefined) return entry
    }
    return undefined
  }

  private spawnWorker(): PoolWorker {
    const worker = new Worker(this.entry, {
      workerData: { role: 'heavy' } satisfies WorkerInitData,
    })
    const entry: PoolWorker = {
      worker,
      current: undefined,
      retired: false,
      cancelled: false,
      ready: false,
    }
    this.workers.add(entry)
    worker.on('message', (raw: unknown) => this.handleMessage(entry, raw))
    worker.on('error', (error: unknown) => this.handleError(entry, error))
    worker.on('exit', () => this.handleExit(entry))
    return entry
  }

  private assign(entry: PoolWorker, job: PoolJob): void {
    entry.current = job
    try {
      entry.worker.postMessage({
        type: 'heavy/execute',
        jobId: job.jobId,
        task: job.task,
        payload: job.payload,
      } satisfies MainToHeavyMessage)
    } catch (error) {
      entry.current = undefined
      this.onComplete(job, {
        ok: false,
        error: { code: 'invalid-request', message: errorMessage(error) },
      })
    }
  }

  private handleMessage(entry: PoolWorker, raw: unknown): void {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as HeavyToMainMessage
    if (message.type === 'heavy/ready') {
      entry.ready = true
      return
    }
    if (message.type !== 'heavy/result' || entry.retired) return
    const job = entry.current
    if (job === undefined || job.jobId !== message.jobId) return
    entry.current = undefined
    this.onComplete(
      job,
      message.ok ? { ok: true, value: message.value } : { ok: false, error: message.error },
    )
    this.pump()
  }

  private handleError(entry: PoolWorker, error: unknown): void {
    entry.retired = true
    const job = entry.current
    entry.current = undefined
    if (job !== undefined) {
      this.onComplete(job, {
        ok: false,
        error: { code: 'worker-exit', message: `heavy worker failed: ${errorMessage(error)}` },
      })
    }
  }

  private handleExit(entry: PoolWorker): void {
    this.workers.delete(entry)
    const job = entry.current
    entry.current = undefined
    if (job !== undefined && !entry.retired) {
      this.onComplete(job, {
        ok: false,
        error: { code: 'worker-exit', message: 'heavy worker exited unexpectedly' },
      })
    }
    if (this.disposed) return
    if (!entry.ready && !entry.cancelled) {
      // A worker that failed to boot must not respawn forever; fail queued work instead.
      const failed = this.queue.splice(0)
      for (const queued of failed) {
        this.onComplete(queued, {
          ok: false,
          error: { code: 'worker-exit', message: 'heavy worker failed to start' },
        })
      }
    }
    this.pump()
  }
}

export class WorkerRuntime {
  private readonly workerEntry: URL | string
  private readonly maxActorQueueItems: number
  private readonly pool: HeavyWorkerPool
  private readonly actors = new Map<string, ActorState>()
  private readonly handles = new Map<string, WorkspaceActor>()
  private readonly jobs = new Map<string, JobRecord>()
  private readonly actionQueue: HostAction[] = []
  private actionHandler: HostActionHandler | undefined
  private actionDrainScheduled = false
  private actionChain: Promise<void> = Promise.resolve()
  private commandSeq = 0
  private jobSeq = 0
  private pingSeq = 0
  private actionsDelivered = 0
  private staleActionsRejected = 0
  private actionFailures = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: WorkerRuntimeOptions = {}) {
    this.workerEntry = options.workerEntry ?? new URL('./worker-entry.js', import.meta.url)
    const maxHeavyWorkers = positiveInteger(
      options.maxHeavyWorkers,
      DEFAULT_MAX_HEAVY_WORKERS,
      'maxHeavyWorkers',
    )
    const maxHeavyQueueItems = positiveInteger(
      options.maxHeavyQueueItems,
      DEFAULT_MAX_HEAVY_QUEUE_ITEMS,
      'maxHeavyQueueItems',
    )
    this.maxActorQueueItems = positiveInteger(
      options.maxActorQueueItems,
      DEFAULT_MAX_ACTOR_QUEUE_ITEMS,
      'maxActorQueueItems',
    )
    if (options.onHostAction !== undefined && typeof options.onHostAction !== 'function') {
      throw new TypeError('onHostAction must be a function')
    }
    this.actionHandler = options.onHostAction
    this.pool = new HeavyWorkerPool({
      entry: this.workerEntry,
      maxWorkers: maxHeavyWorkers,
      maxQueueItems: maxHeavyQueueItems,
      onComplete: (job, outcome) => this.handlePoolComplete(job, outcome),
    })
  }

  /** Returns the lazy workspace actor with its own coordinator worker. */
  actor(workspaceId: string): WorkspaceActor {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      throw new TypeError('workspaceId must be a non-empty string')
    }
    if (this.disposed) throw new RuntimeWorkerError('disposed', 'runtime is disposed')
    const existing = this.handles.get(workspaceId)
    if (existing !== undefined) return existing
    const worker = new Worker(this.workerEntry, {
      workerData: { role: 'coordinator', workspaceId, generation: 1 } satisfies WorkerInitData,
    })
    let resolveExit: () => void = () => {}
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const state: ActorState = {
      workspaceId,
      worker,
      exitPromise,
      generation: 1,
      stopped: false,
      exited: false,
      lastError: undefined,
      pendingCommands: new Map(),
      pings: new Map(),
      jobs: new Set(),
    }
    this.actors.set(workspaceId, state)
    worker.once('exit', () => {
      this.handleCoordinatorExit(state)
      resolveExit()
    })
    worker.on('message', (raw: unknown) => this.handleCoordinatorMessage(state, raw))
    worker.on('error', (error: unknown) => {
      state.lastError = errorMessage(error)
    })
    const handle: WorkspaceActor = {
      workspaceId,
      get generation() {
        return state.generation
      },
      get stopped() {
        return state.stopped
      },
      submit: (event) => this.submitEvent(state, event),
      runHeavy: (task) => this.runHeavy(state, task),
      stop: () => {
        this.stopActor(state)
      },
      beginGeneration: () => this.beginGeneration(state),
      ping: () => this.pingCoordinator(state),
    }
    this.handles.set(workspaceId, handle)
    return handle
  }

  setHostActionHandler(handler: HostActionHandler | undefined): void {
    if (handler !== undefined && typeof handler !== 'function') {
      throw new TypeError('host action handler must be a function')
    }
    this.actionHandler = handler
  }

  async flushHostActions(): Promise<void> {
    for (;;) {
      if (this.actionDrainScheduled) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      const chain = this.actionChain
      await chain
      if (
        !this.actionDrainScheduled &&
        this.actionQueue.length === 0 &&
        this.actionChain === chain
      ) {
        return
      }
    }
  }

  stats(): WorkerRuntimeStats {
    const pool = this.pool.stats()
    let inFlightCommands = 0
    for (const state of this.actors.values()) inFlightCommands += state.pendingCommands.size
    return {
      actors: this.actors.size,
      heavyWorkers: pool.workers,
      heavyActive: pool.active,
      heavyQueued: pool.queued,
      inFlightCommands,
      jobsPending: this.jobs.size,
      actionsDelivered: this.actionsDelivered,
      staleActionsRejected: this.staleActionsRejected,
      actionFailures: this.actionFailures,
      disposed: this.disposed,
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    this.actionQueue.length = 0
    const error: RuntimeErrorPayload = { code: 'disposed', message: 'runtime is disposed' }
    for (const job of [...this.jobs.values()]) this.settleJob(job, { ok: false, error })
    const states = [...this.actors.values()]
    for (const state of states) {
      state.pendingCommands.clear()
      for (const [id, pending] of state.pings) {
        state.pings.delete(id)
        pending.reject(new RuntimeWorkerError(error.code, error.message))
      }
    }
    this.disposePromise = (async () => {
      await Promise.allSettled(states.map((state) => this.shutdownActor(state)))
      await this.pool.dispose()
      this.actors.clear()
      this.handles.clear()
      // A host-action handler may be awaiting dispose, so never await its action chain here.
    })()
    return this.disposePromise
  }

  private submitEvent(state: ActorState, event: RuntimeEvent): RuntimeSubmitResult {
    if (this.disposed) return { ok: false, reason: 'disposed' }
    if (state.exited) return { ok: false, reason: 'worker-exited' }
    if (state.stopped) return { ok: false, reason: 'stopped' }
    if (!isRuntimeEvent(event)) return { ok: false, reason: 'invalid-event' }
    if (state.pendingCommands.size >= this.maxActorQueueItems) {
      return { ok: false, reason: 'queue-items-overflow' }
    }
    const commandId = `cmd-${++this.commandSeq}`
    state.pendingCommands.set(commandId, undefined)
    try {
      state.worker.postMessage({
        type: 'coordinator/event',
        commandId,
        generation: state.generation,
        event,
      } satisfies MainToCoordinatorMessage)
    } catch {
      state.pendingCommands.delete(commandId)
      return { ok: false, reason: 'invalid-event' }
    }
    return { ok: true }
  }

  private runHeavy(state: ActorState, task: HeavyTask): HeavySubmitResult {
    if (this.disposed) return { ok: false, reason: 'disposed' }
    if (state.exited) return { ok: false, reason: 'worker-exited' }
    if (state.stopped) return { ok: false, reason: 'stopped' }
    if (!isHeavyTask(task)) return { ok: false, reason: 'invalid-request' }
    if (
      state.pendingCommands.size >= this.maxActorQueueItems ||
      state.jobs.size >= this.maxActorQueueItems
    ) {
      return { ok: false, reason: 'queue-items-overflow' }
    }
    const jobId = `job-${++this.jobSeq}`
    const commandId = `cmd-${++this.commandSeq}`
    let resolveJob: (value: unknown) => void = () => {}
    let rejectJob: (reason?: unknown) => void = () => {}
    const promise = new Promise<unknown>((resolve, reject) => {
      resolveJob = resolve
      rejectJob = reject
    })
    // Late disposal or fencing can reject before a caller attaches; keep that handled.
    void promise.catch(() => undefined)
    const job: JobRecord = {
      jobId,
      workspaceId: state.workspaceId,
      generation: state.generation,
      resolve: resolveJob,
      reject: rejectJob,
      settled: false,
    }
    this.jobs.set(jobId, job)
    state.jobs.add(jobId)
    state.pendingCommands.set(commandId, jobId)
    try {
      state.worker.postMessage({
        type: 'coordinator/heavy',
        commandId,
        generation: state.generation,
        jobId,
        task: task.task,
        payload: task.payload,
      } satisfies MainToCoordinatorMessage)
    } catch (error) {
      this.jobs.delete(jobId)
      state.jobs.delete(jobId)
      state.pendingCommands.delete(commandId)
      rejectJob(new RuntimeWorkerError('invalid-request', errorMessage(error)))
      return { ok: false, reason: 'invalid-request' }
    }
    return { ok: true, jobId, promise }
  }

  private stopActor(state: ActorState): void {
    if (this.disposed || state.stopped) return
    state.stopped = true
    this.fenceActor(state)
  }

  private beginGeneration(state: ActorState): number {
    if (this.disposed) throw new RuntimeWorkerError('disposed', 'runtime is disposed')
    if (state.exited) throw new RuntimeWorkerError('worker-exit', 'coordinator worker exited')
    if (!state.stopped) this.fenceActor(state)
    state.stopped = false
    return state.generation
  }

  private fenceActor(state: ActorState): void {
    const fencedGeneration = state.generation
    state.generation = fencedGeneration + 1
    for (const jobId of [...state.jobs]) {
      const job = this.jobs.get(jobId)
      if (job !== undefined) {
        this.settleJob(job, {
          ok: false,
          error: { code: 'cancelled', message: 'actor generation was fenced' },
        })
      }
    }
    state.pendingCommands.clear()
    this.sendCoordinator(state, { type: 'coordinator/fence', generation: state.generation })
    this.pool.cancelWhere(
      (job) => job.workspaceId === state.workspaceId && job.generation <= fencedGeneration,
    )
  }

  private settleJob(job: JobRecord, outcome: HeavyOutcome): void {
    if (job.settled) return
    job.settled = true
    this.jobs.delete(job.jobId)
    this.actors.get(job.workspaceId)?.jobs.delete(job.jobId)
    if (outcome.ok) job.resolve(outcome.value)
    else job.reject(new RuntimeWorkerError(outcome.error.code, outcome.error.message))
  }

  private pingCoordinator(state: ActorState): Promise<CoordinatorPong> {
    if (this.disposed) {
      return Promise.reject(new RuntimeWorkerError('disposed', 'runtime is disposed'))
    }
    if (state.exited) {
      return Promise.reject(new RuntimeWorkerError('worker-exit', 'coordinator worker exited'))
    }
    const id = ++this.pingSeq
    return new Promise<CoordinatorPong>((resolve, reject) => {
      state.pings.set(id, { resolve, reject })
      try {
        state.worker.postMessage({
          type: 'coordinator/ping',
          id,
        } satisfies MainToCoordinatorMessage)
      } catch (error) {
        state.pings.delete(id)
        reject(
          error instanceof Error
            ? error
            : new RuntimeWorkerError('worker-exit', errorMessage(error)),
        )
      }
    })
  }

  private sendCoordinator(state: ActorState, message: MainToCoordinatorMessage): boolean {
    if (state.exited) return false
    try {
      state.worker.postMessage(message)
      return true
    } catch {
      // Worker exited; its exit handler settles pending work.
      return false
    }
  }

  private handleCoordinatorMessage(state: ActorState, raw: unknown): void {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as CoordinatorToMainMessage
    switch (message.type) {
      case 'coordinator/ack': {
        const jobId = state.pendingCommands.get(message.commandId)
        if (!state.pendingCommands.delete(message.commandId)) return
        if (message.status !== 'accepted' && jobId !== undefined) {
          const job = this.jobs.get(jobId)
          if (job !== undefined) {
            this.settleJob(job, {
              ok: false,
              error: {
                code: 'stale-generation',
                message: message.reason ?? 'command was fenced before admission',
              },
            })
          }
        }
        return
      }
      case 'heavy/request': {
        this.handleHeavyRequest(state, message)
        return
      }
      case 'host/action': {
        this.handleHostAction(state, message.action)
        return
      }
      case 'heavy/settled': {
        const job = this.jobs.get(message.jobId)
        if (job === undefined) return
        if (this.disposed || state.stopped || state.exited || state.generation !== job.generation) {
          this.settleJob(job, {
            ok: false,
            error: { code: 'cancelled', message: 'job is no longer current' },
          })
          return
        }
        this.settleJob(job, message)
        return
      }
      case 'coordinator/pong': {
        const pending = state.pings.get(message.pong.id)
        if (pending === undefined) return
        state.pings.delete(message.pong.id)
        pending.resolve(message.pong)
        return
      }
    }
  }

  private handleHeavyRequest(
    state: ActorState,
    message: Extract<CoordinatorToMainMessage, { type: 'heavy/request' }>,
  ): void {
    const job = this.jobs.get(message.jobId)
    const current =
      job !== undefined &&
      !job.settled &&
      !this.disposed &&
      !state.exited &&
      !state.stopped &&
      state.generation === job.generation &&
      message.workspaceId === state.workspaceId &&
      message.generation === job.generation
    if (!current || job === undefined) {
      this.sendCoordinator(state, {
        type: 'heavy/result',
        jobId: message.jobId,
        workspaceId: state.workspaceId,
        generation: message.generation,
        ok: false,
        error: { code: 'cancelled', message: 'heavy job is no longer current' },
      })
      return
    }
    const submitted = this.pool.submit({
      jobId: message.jobId,
      workspaceId: state.workspaceId,
      generation: message.generation,
      task: message.task,
      payload: message.payload,
    })
    if (submitted.ok) return
    const error: RuntimeErrorPayload =
      submitted.reason === 'disposed'
        ? { code: 'disposed', message: 'heavy worker pool is disposed' }
        : { code: 'queue-items-overflow', message: 'heavy worker queue is full' }
    this.settleJob(job, { ok: false, error })
    this.sendCoordinator(state, {
      type: 'heavy/result',
      jobId: message.jobId,
      workspaceId: state.workspaceId,
      generation: message.generation,
      ok: false,
      error,
    })
  }

  private handlePoolComplete(job: PoolJob, outcome: HeavyOutcome): void {
    const record = this.jobs.get(job.jobId)
    if (record === undefined || record.settled) return
    const state = this.actors.get(job.workspaceId)
    if (
      this.disposed ||
      state === undefined ||
      state.exited ||
      state.stopped ||
      state.generation !== job.generation
    ) {
      this.settleJob(record, {
        ok: false,
        error: { code: 'cancelled', message: 'heavy job is no longer current' },
      })
      return
    }
    if (outcome.ok) {
      const sent = this.sendCoordinator(state, {
        type: 'heavy/result',
        jobId: job.jobId,
        workspaceId: job.workspaceId,
        generation: job.generation,
        ok: true,
        value: outcome.value,
      })
      if (!sent) {
        this.settleJob(record, {
          ok: false,
          error: { code: 'worker-exit', message: 'coordinator worker is not available' },
        })
      }
      return
    }
    this.settleJob(record, outcome)
    this.sendCoordinator(state, {
      type: 'heavy/result',
      jobId: job.jobId,
      workspaceId: job.workspaceId,
      generation: job.generation,
      ok: false,
      error: outcome.error,
    })
  }

  private handleHostAction(state: ActorState, raw: unknown): void {
    if (
      !isHostAction(raw) ||
      this.disposed ||
      state.exited ||
      state.stopped ||
      raw.workspaceId !== state.workspaceId ||
      raw.generation !== state.generation
    ) {
      this.staleActionsRejected += 1
      return
    }
    this.actionQueue.push(raw)
    this.scheduleActionDrain()
  }

  private scheduleActionDrain(): void {
    if (this.actionDrainScheduled) return
    this.actionDrainScheduled = true
    setImmediate(() => {
      this.actionDrainScheduled = false
      this.drainActions()
    })
  }

  private drainActions(): void {
    while (this.actionQueue.length > 0) {
      const action = this.actionQueue.shift()
      if (action === undefined) continue
      this.actionChain = this.actionChain.then(() => this.dispatchAction(action))
    }
  }

  private async dispatchAction(action: HostAction): Promise<void> {
    if (this.disposed) return
    const state = this.actors.get(action.workspaceId)
    if (
      state === undefined ||
      state.exited ||
      state.stopped ||
      state.generation !== action.generation
    ) {
      this.staleActionsRejected += 1
      return
    }
    const handler = this.actionHandler
    if (handler === undefined) return
    this.actionsDelivered += 1
    try {
      await handler(action)
    } catch {
      this.actionFailures += 1
    }
  }

  private handleCoordinatorExit(state: ActorState): void {
    state.exited = true
    const message = state.lastError ?? 'coordinator worker exited'
    for (const [id, pending] of state.pings) {
      state.pings.delete(id)
      pending.reject(new RuntimeWorkerError('worker-exit', message))
    }
    state.pendingCommands.clear()
    for (const jobId of [...state.jobs]) {
      const job = this.jobs.get(jobId)
      if (job !== undefined) {
        this.settleJob(job, { ok: false, error: { code: 'worker-exit', message } })
      }
    }
    if (!this.disposed) {
      this.pool.cancelWhere(
        (job) => job.workspaceId === state.workspaceId && job.generation <= state.generation,
      )
    }
  }

  private shutdownActor(state: ActorState): Promise<void> {
    if (state.exited) return Promise.resolve()
    try {
      state.worker.postMessage({ type: 'coordinator/shutdown' } satisfies MainToCoordinatorMessage)
    } catch {
      return state.worker.terminate().then(
        () => undefined,
        () => undefined,
      )
    }
    return new Promise<void>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (): void => {
        if (done) return
        done = true
        if (timer !== undefined) clearTimeout(timer)
        resolve()
      }
      timer = setTimeout(() => {
        void state.worker
          .terminate()
          .catch(() => undefined)
          .finally(finish)
      }, 2000)
      timer.unref()
      void state.exitPromise.then(finish)
    })
  }
}
