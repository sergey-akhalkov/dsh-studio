/** Worker-side task supervisor: durable helper sessions, budgets, locks, queue and approvals. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  type AdapterCaller,
  type AdapterCreateRequest,
  type AdapterCreateResult,
  type AdapterLogger,
  type AdapterPromptRequest,
  type AdapterPromptResult,
  type AdapterResourceSlot,
  type AdapterSessionRow,
  type AdapterStopRequest,
  type AdapterStopResult,
  type InteractionAuthority,
  InteractionError,
  type InteractionInput,
  type InteractionRecord,
  isRecord,
  type NodeEventQueue,
  type NodeEventQueueStats,
  type NodeEventRecord,
  type OwnerProof,
  type OwnerTrustState,
  type TrustConfirmation,
} from '@dsh-studio/mesh-core'

export type WorkerRefusalCode =
  | 'invalid-request'
  | 'invalid-event'
  | 'invalid-interaction'
  | 'worker-offline'
  | 'worker-revoked'
  | 'stale-leadership'
  | 'attempt-conflict'
  | 'task-ended'
  | 'unknown-attempt'
  | 'stale-attempt'
  | 'stale-result'
  | 'already-terminal'
  | 'already-finished'
  | 'not-running'
  | 'not-started'
  | 'saturated'
  | 'resource-busy'
  | 'resource-unavailable'
  | 'workspace-required'
  | 'workspace-not-allowed'
  | 'workspace-missing'
  | 'workspace-git-unavailable'
  | 'workspace-preparation-failed'
  | 'backpressure'
  | 'queue-full'
  | 'attention-pending'
  | 'event-too-large'
  | 'task-not-active'
  | 'duplicate-event'
  | 'adapter-unavailable'
  | 'prompt-rejected'
  | 'prompt-unavailable'
  | 'stop-not-confirmed'

export interface WorkerRefusal {
  readonly code: WorkerRefusalCode
  readonly message: string
}

function refuse(code: WorkerRefusalCode, message: string): WorkerRefusal {
  return { code, message }
}

/** Structural subset of the shared NodeAdapter used by the worker supervisor. */
export interface WorkerNodeAdapter {
  create(caller: AdapterCaller, request: AdapterCreateRequest): Promise<AdapterCreateResult>
  prompt(caller: AdapterCaller, request: AdapterPromptRequest): Promise<AdapterPromptResult>
  stopRun(caller: AdapterCaller, request: AdapterStopRequest): Promise<AdapterStopResult>
  listSessions?(caller: AdapterCaller): Promise<readonly AdapterSessionRow[]>
}

export interface WorkerWorkspace {
  readonly id: string
  readonly title?: string
  readonly path: string
}

export interface WorkerRepoRequest {
  readonly commit: string
  readonly branch?: string
}

export interface WorkerResultReference {
  readonly kind: 'commit' | 'branch' | 'patch' | 'artifact'
  readonly value: string
  readonly label?: string
}

export interface WorkspaceCheckoutRequest {
  readonly taskId: string
  readonly attemptId: string
  readonly workspaceId?: string
  readonly workspacePath: string
  readonly commit: string
  readonly branch?: string
}

export interface WorkspaceCheckout {
  readonly cwd: string
  readonly commit: string
  readonly branch?: string
}

export interface WorkspaceResultRequest extends WorkspaceCheckoutRequest {
  readonly checkout: WorkspaceCheckout
}

/** Worker-local workspace/git capabilities used for isolated worktrees and result references. */
export interface WorkerWorkspaceGit {
  prepare(request: WorkspaceCheckoutRequest): WorkspaceCheckout | Promise<WorkspaceCheckout>
  collect?(
    request: WorkspaceResultRequest,
  ): readonly WorkerResultReference[] | Promise<readonly WorkerResultReference[]>
  cleanup?(request: {
    readonly taskId: string
    readonly attemptId: string
    readonly cwd: string
  }): void | Promise<void>
}

export type WorkerAttemptStatus =
  | 'starting'
  | 'running'
  | 'waiting-human'
  | 'stopping'
  | 'done'
  | 'stopped'

export interface WorkerTaskRequest {
  readonly taskId: string
  readonly attemptId: string
  readonly leaderNodeId: string
  readonly leadSessionId?: string
  readonly leadProfileId?: string
  readonly leadInstanceId?: string
  readonly term: number
  readonly epoch: number
  readonly workspaceId?: string
  readonly workspacePath?: string
  readonly repo?: WorkerRepoRequest
  readonly agentPreset?: string
  readonly prompt: string
  readonly resources?: readonly string[]
  readonly timeBudgetMs?: number
  readonly costBudget?: number
}

export interface WorkerFollowUpRequest {
  readonly taskId: string
  readonly attemptId: string
  readonly leaderNodeId: string
  readonly term: number
  readonly epoch: number
  readonly requestId: string
  readonly prompt: string
}

export interface WorkerCancelRequest {
  readonly taskId: string
  readonly attemptId: string
  readonly leaderNodeId: string
  readonly term: number
  readonly epoch: number
  readonly requestId?: string
}

export interface WorkerReconcileRequest {
  readonly taskId: string
  readonly leaderNodeId: string
  readonly term: number
  readonly epoch: number
}

export interface WorkerAttemptResultInput {
  readonly taskId: string
  readonly attemptId: string
  readonly term: number
  readonly epoch: number
  readonly outcome: 'done' | 'stopped'
  readonly reason?: string
  readonly reference?: unknown
}

export interface WorkerAttentionRequest {
  readonly interactionId: string
  readonly taskId: string
  readonly attemptId: string
  readonly kind: 'question' | 'approval'
  readonly request: unknown
  readonly requestId?: string
  readonly toolCallId?: string
  readonly createdAt?: number
  readonly expiresAt: number
}

export interface WorkerLocalDecisionRequest {
  readonly interactionId: string
  readonly value: unknown
  readonly now?: number
}

export interface WorkerRemoteDecisionRequest {
  readonly interactionId: string
  readonly value: unknown
  readonly proof?: OwnerProof
  readonly trustState?: OwnerTrustState
  readonly trustConfirmation?: TrustConfirmation | null
  readonly now?: number
}

export interface WorkerOwnerTrustSnapshot {
  readonly trustState: OwnerTrustState
  readonly trustConfirmation?: TrustConfirmation | null
}

export type WorkerOwnerTrustProvider = () =>
  | WorkerOwnerTrustSnapshot
  | null
  | undefined
  | Promise<WorkerOwnerTrustSnapshot | null | undefined>

export interface WorkerAttemptResult {
  readonly taskId: string
  readonly attemptId: string
  readonly term: number
  readonly epoch: number
  readonly outcome: 'done' | 'stopped'
  readonly reason?: string
  readonly reference?: unknown
  readonly references: readonly WorkerResultReference[]
  readonly finishedAt: number
}

export interface WorkerAttempt {
  readonly taskId: string
  readonly attemptId: string
  readonly nodeId: string
  readonly leaderNodeId: string
  readonly leadSessionId?: string
  readonly leadProfileId?: string
  readonly leadInstanceId?: string
  readonly term: number
  readonly epoch: number
  readonly status: WorkerAttemptStatus
  readonly workspaceId?: string
  readonly workspacePath: string
  readonly cwd: string
  readonly repo?: WorkerRepoRequest
  readonly checkout?: WorkspaceCheckout
  readonly resources: readonly string[]
  readonly sessionId?: string
  readonly agentPreset?: string
  readonly timeBudgetMs: number
  readonly costBudget: number
  readonly startedAt: number
  readonly deadlineAt: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly attention?: {
    readonly interactionId: string
    readonly kind: 'question' | 'approval'
    readonly eventId: string
    readonly openedAt: number
  }
  readonly result?: WorkerAttemptResult
}

export type WorkerAdmissionResult =
  | { readonly accepted: true; readonly attempt: WorkerAttempt }
  | ({ readonly accepted: false } & WorkerRefusal)

export type WorkerFollowUpResult =
  | { readonly ok: true; readonly attempt: WorkerAttempt }
  | ({ readonly ok: false } & WorkerRefusal)

export type WorkerFinishResult =
  | {
      readonly ok: true
      readonly attempt: WorkerAttempt
      readonly result: WorkerAttemptResult
    }
  | ({ readonly ok: false } & WorkerRefusal)

export interface WorkerCancelResult {
  readonly acknowledged: boolean
  readonly stopped: boolean
  readonly code?: WorkerRefusalCode
  readonly message?: string
  readonly attempt?: WorkerAttempt
  readonly result?: WorkerAttemptResult
}

export type WorkerReconcileResult =
  | {
      readonly ok: true
      readonly taskId: string
      readonly attempt?: WorkerAttempt
      readonly result?: WorkerAttemptResult
      readonly observedRun?: 'running' | 'idle' | 'missing' | 'unknown'
      readonly pendingEvents: readonly NodeEventRecord[]
    }
  | ({ readonly ok: false } & WorkerRefusal)

export type WorkerAttentionResult =
  | {
      readonly accepted: true
      readonly interaction: InteractionRecord
      readonly event?: NodeEventRecord
    }
  | ({ readonly accepted: false } & WorkerRefusal)

export interface WorkerBudgetEnforcement {
  readonly taskId: string
  readonly attemptId: string
  readonly reason: 'time-budget' | 'cost-budget'
  readonly result: WorkerAttemptResult
  readonly stopAcknowledged?: boolean
}

export interface WorkerSupervisorStatus {
  readonly nodeId: string
  readonly online: boolean
  readonly revoked: boolean
  readonly maxConcurrentRuns: number
  readonly activeRuns: number
  readonly availableRuns: number
  readonly saturated: boolean
  readonly activeAttempts: readonly WorkerAttempt[]
  readonly resourceLocks: readonly {
    readonly resource: string
    readonly taskId: string
    readonly attemptId: string
  }[]
  readonly queue: NodeEventQueueStats
  readonly leadership: { readonly term: number; readonly epoch: number }
}

export interface WorkerBudgetMeterInfo {
  readonly taskId: string
  readonly attemptId: string
  readonly sessionId: string
}

export interface WorkerSupervisorOptions {
  readonly nodeId: string
  readonly statePath: string
  readonly adapter: WorkerNodeAdapter
  readonly events: NodeEventQueue
  readonly interactions: InteractionAuthority
  readonly workspaces: readonly WorkerWorkspace[]
  readonly allowedWorkspaceRoots?: readonly string[]
  readonly workspaceGit?: WorkerWorkspaceGit
  readonly resourceSlots?: readonly AdapterResourceSlot[]
  readonly maxConcurrentRuns: number
  readonly defaultTimeBudgetMs: number
  readonly defaultCostBudget: number
  readonly maxTimeBudgetMs?: number
  readonly maxCostBudget?: number
  readonly clock?: () => number
  readonly costMeter?: (info: WorkerBudgetMeterInfo) => number | Promise<number>
  readonly budgetSweepIntervalMs?: number
  readonly ownerTrustProvider?: WorkerOwnerTrustProvider
  readonly logger?: AdapterLogger
}

interface StoredAttempt {
  taskId: string
  attemptId: string
  leaderNodeId: string
  leadSessionId?: string
  leadProfileId?: string
  leadInstanceId?: string
  term: number
  epoch: number
  workspaceId?: string
  workspacePath: string
  cwd: string
  repo?: WorkerRepoRequest
  checkout?: WorkspaceCheckout
  resources: string[]
  sessionId?: string
  agentPreset?: string
  requestHash: string
  createRequestId: string
  promptRequestId: string
  promptDelivered: boolean
  timeBudgetMs: number
  costBudget: number
  startedAt: number
  deadlineAt: number
  status: WorkerAttemptStatus
  attention?: {
    interactionId: string
    kind: 'question' | 'approval'
    eventId: string
    openedAt: number
  }
  result?: WorkerAttemptResult
  createdAt: number
  updatedAt: number
}

interface SupervisorState {
  readonly schema: 1
  revoked: boolean
  leadership: { term: number; epoch: number }
  attempts: Record<string, StoredAttempt>
}

interface NormalizedTaskRequest {
  readonly taskId: string
  readonly attemptId: string
  readonly leaderNodeId: string
  readonly leadSessionId?: string
  readonly leadProfileId?: string
  readonly leadInstanceId?: string
  readonly term: number
  readonly epoch: number
  readonly workspaceId?: string
  readonly workspacePath?: string
  readonly repo?: WorkerRepoRequest
  readonly agentPreset?: string
  readonly prompt: string
  readonly resources: readonly string[]
  readonly timeBudgetMs: number
  readonly costBudget: number
}

const ACTIVE_STATUSES: readonly WorkerAttemptStatus[] = [
  'starting',
  'running',
  'waiting-human',
  'stopping',
]

function isActiveStatus(status: WorkerAttemptStatus): boolean {
  return ACTIVE_STATUSES.includes(status)
}

function emptyState(): SupervisorState {
  return {
    schema: 1,
    revoked: false,
    leadership: { term: 0, epoch: 0 },
    attempts: {},
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message?: unknown }).message)
  }
  return 'unknown error'
}

function isAttemptStatus(value: unknown): value is WorkerAttemptStatus {
  return (
    value === 'starting' ||
    value === 'running' ||
    value === 'waiting-human' ||
    value === 'stopping' ||
    value === 'done' ||
    value === 'stopped'
  )
}

function loadState(path: string): SupervisorState {
  if (!existsSync(path)) return emptyState()
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error('Worker supervisor state is corrupt')
  }
  if (
    !isRecord(value) ||
    value.schema !== 1 ||
    typeof value.revoked !== 'boolean' ||
    !isRecord(value.leadership) ||
    !isFiniteNumber(value.leadership.term) ||
    !isFiniteNumber(value.leadership.epoch) ||
    !isRecord(value.attempts)
  ) {
    throw new Error('Worker supervisor state is corrupt')
  }
  const attempts: Record<string, StoredAttempt> = {}
  for (const [taskId, entry] of Object.entries(value.attempts)) {
    if (
      !isRecord(entry) ||
      typeof entry.taskId !== 'string' ||
      entry.taskId !== taskId ||
      typeof entry.attemptId !== 'string' ||
      typeof entry.leaderNodeId !== 'string' ||
      !isPositiveInteger(entry.term) ||
      !isPositiveInteger(entry.epoch) ||
      typeof entry.workspacePath !== 'string' ||
      typeof entry.cwd !== 'string' ||
      !Array.isArray(entry.resources) ||
      !entry.resources.every((item) => typeof item === 'string') ||
      typeof entry.requestHash !== 'string' ||
      typeof entry.createRequestId !== 'string' ||
      typeof entry.promptRequestId !== 'string' ||
      typeof entry.promptDelivered !== 'boolean' ||
      !isFiniteNumber(entry.timeBudgetMs) ||
      !isFiniteNumber(entry.costBudget) ||
      !isFiniteNumber(entry.startedAt) ||
      !isFiniteNumber(entry.deadlineAt) ||
      !isAttemptStatus(entry.status) ||
      !isFiniteNumber(entry.createdAt) ||
      !isFiniteNumber(entry.updatedAt)
    ) {
      throw new Error('Worker supervisor state is corrupt')
    }
    attempts[taskId] = entry as unknown as StoredAttempt
  }
  return {
    schema: 1,
    revoked: value.revoked,
    leadership: {
      term: value.leadership.term,
      epoch: value.leadership.epoch,
    },
    attempts,
  }
}

function saveState(path: string, state: SupervisorState): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function isPathWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFenceOlder(
  term: number,
  epoch: number,
  current: { readonly term: number; readonly epoch: number },
): boolean {
  return term < current.term || (term === current.term && epoch < current.epoch)
}

function isFenceNewer(
  term: number,
  epoch: number,
  current: { readonly term: number; readonly epoch: number },
): boolean {
  return term > current.term || (term === current.term && epoch > current.epoch)
}

function copyResult(result: WorkerAttemptResult): WorkerAttemptResult {
  return {
    ...result,
    references: result.references.map((reference) => ({ ...reference })),
  }
}

function copyAttempt(attempt: StoredAttempt, nodeId: string): WorkerAttempt {
  return {
    taskId: attempt.taskId,
    attemptId: attempt.attemptId,
    nodeId,
    leaderNodeId: attempt.leaderNodeId,
    ...(attempt.leadSessionId === undefined ? {} : { leadSessionId: attempt.leadSessionId }),
    ...(attempt.leadProfileId === undefined ? {} : { leadProfileId: attempt.leadProfileId }),
    ...(attempt.leadInstanceId === undefined ? {} : { leadInstanceId: attempt.leadInstanceId }),
    term: attempt.term,
    epoch: attempt.epoch,
    status: attempt.status,
    ...(attempt.workspaceId === undefined ? {} : { workspaceId: attempt.workspaceId }),
    workspacePath: attempt.workspacePath,
    cwd: attempt.cwd,
    ...(attempt.repo === undefined ? {} : { repo: { ...attempt.repo } }),
    ...(attempt.checkout === undefined ? {} : { checkout: { ...attempt.checkout } }),
    resources: [...attempt.resources],
    ...(attempt.sessionId === undefined ? {} : { sessionId: attempt.sessionId }),
    ...(attempt.agentPreset === undefined ? {} : { agentPreset: attempt.agentPreset }),
    timeBudgetMs: attempt.timeBudgetMs,
    costBudget: attempt.costBudget,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    createdAt: attempt.createdAt,
    updatedAt: attempt.updatedAt,
    ...(attempt.attention === undefined ? {} : { attention: { ...attempt.attention } }),
    ...(attempt.result === undefined ? {} : { result: copyResult(attempt.result) }),
  }
}

/**
 * Worker-side supervisor for remote-agents tasks. It owns durable task/session links,
 * worker-enforced budgets, local capacity and exclusive resources, workspace isolation,
 * event-queue backpressure and local/relayed approval authority.
 */
export class WorkerSupervisor {
  readonly nodeId: string
  readonly events: NodeEventQueue
  readonly interactions: InteractionAuthority
  private readonly options: WorkerSupervisorOptions
  private state: SupervisorState
  private online = true
  private lockTail: Promise<void> = Promise.resolve()
  private readonly budgetSweepIntervalMs: number
  private budgetTimer: ReturnType<typeof setInterval> | undefined
  private budgetSweepInFlight = false

  constructor(options: WorkerSupervisorOptions) {
    if (typeof options.nodeId !== 'string' || options.nodeId.trim() === '') {
      throw new Error('WorkerSupervisor nodeId is required')
    }
    if (typeof options.statePath !== 'string' || options.statePath.trim() === '') {
      throw new Error('WorkerSupervisor statePath is required')
    }
    if (!isPositiveInteger(options.maxConcurrentRuns)) {
      throw new Error('WorkerSupervisor maxConcurrentRuns must be a positive integer')
    }
    if (!isFiniteNumber(options.defaultTimeBudgetMs) || options.defaultTimeBudgetMs <= 0) {
      throw new Error('WorkerSupervisor defaultTimeBudgetMs must be positive')
    }
    if (!isFiniteNumber(options.defaultCostBudget) || options.defaultCostBudget <= 0) {
      throw new Error('WorkerSupervisor defaultCostBudget must be positive')
    }
    if (
      options.maxTimeBudgetMs !== undefined &&
      (!isFiniteNumber(options.maxTimeBudgetMs) || options.maxTimeBudgetMs <= 0)
    ) {
      throw new Error('WorkerSupervisor maxTimeBudgetMs must be positive')
    }
    if (
      options.maxCostBudget !== undefined &&
      (!isFiniteNumber(options.maxCostBudget) || options.maxCostBudget <= 0)
    ) {
      throw new Error('WorkerSupervisor maxCostBudget must be positive')
    }
    if (
      options.budgetSweepIntervalMs !== undefined &&
      (!isFiniteNumber(options.budgetSweepIntervalMs) || options.budgetSweepIntervalMs <= 0)
    ) {
      throw new Error('WorkerSupervisor budgetSweepIntervalMs must be positive')
    }
    this.options = options
    this.nodeId = options.nodeId
    this.events = options.events
    this.interactions = options.interactions
    this.budgetSweepIntervalMs = options.budgetSweepIntervalMs ?? 1000
    this.state = loadState(options.statePath)
  }

  private clock(): number {
    return (this.options.clock ?? Date.now)()
  }

  private persist(): void {
    saveState(this.options.statePath, this.state)
  }

  private async withLock<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.lockTail
    let release = () => {}
    this.lockTail = new Promise<void>((resolveLock) => {
      release = resolveLock
    })
    await previous
    try {
      return await run()
    } finally {
      release()
    }
  }

  private allowedRoots(): readonly string[] {
    const configured = this.options.allowedWorkspaceRoots
    if (configured !== undefined && configured.length > 0) {
      return configured.map((root) => resolve(root))
    }
    return this.options.workspaces.map((workspace) => resolve(workspace.path))
  }

  private isAllowedPath(path: string): boolean {
    return this.allowedRoots().some((root) => isPathWithin(root, path))
  }

  private checkLeadership(term: number, epoch: number): WorkerRefusal | undefined {
    if (!isPositiveInteger(term) || !isPositiveInteger(epoch)) {
      return refuse('invalid-request', 'term and epoch must be positive integers')
    }
    if (isFenceOlder(term, epoch, this.state.leadership)) {
      return refuse(
        'stale-leadership',
        `leadership term ${term}/${epoch} is older than observed ${this.state.leadership.term}/${this.state.leadership.epoch}`,
      )
    }
    return undefined
  }

  private observeLeadership(term: number, epoch: number): void {
    if (isFenceNewer(term, epoch, this.state.leadership)) {
      this.state.leadership = { term, epoch }
      this.persist()
    }
  }

  private activeAttempts(): StoredAttempt[] {
    return Object.values(this.state.attempts).filter((attempt) => isActiveStatus(attempt.status))
  }

  private normalizeTaskRequest(
    input: WorkerTaskRequest,
  ):
    | { readonly ok: true; readonly value: NormalizedTaskRequest }
    | ({ readonly ok: false } & WorkerRefusal) {
    if (!isRecord(input)) {
      return { ok: false, ...refuse('invalid-request', 'task request is required') }
    }
    if (
      typeof input.taskId !== 'string' ||
      input.taskId.trim() === '' ||
      typeof input.attemptId !== 'string' ||
      input.attemptId.trim() === '' ||
      typeof input.leaderNodeId !== 'string' ||
      input.leaderNodeId.trim() === ''
    ) {
      return {
        ok: false,
        ...refuse('invalid-request', 'taskId, attemptId and leaderNodeId are required'),
      }
    }
    if (!isPositiveInteger(input.term) || !isPositiveInteger(input.epoch)) {
      return {
        ok: false,
        ...refuse('invalid-request', 'term and epoch must be positive integers'),
      }
    }
    const hasWorkspaceId = input.workspaceId !== undefined
    const hasWorkspacePath = input.workspacePath !== undefined
    if (hasWorkspaceId === hasWorkspacePath) {
      return { ok: false, ...refuse('workspace-required', 'choose workspaceId or workspacePath') }
    }
    if (
      (hasWorkspaceId &&
        (typeof input.workspaceId !== 'string' || input.workspaceId.trim() === '')) ||
      (hasWorkspacePath &&
        (typeof input.workspacePath !== 'string' || input.workspacePath.trim() === ''))
    ) {
      return {
        ok: false,
        ...refuse('invalid-request', 'workspace reference must be a non-empty string'),
      }
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim() === '') {
      return { ok: false, ...refuse('invalid-request', 'prompt is required') }
    }
    if (
      input.leadSessionId !== undefined &&
      (typeof input.leadSessionId !== 'string' || input.leadSessionId.trim() === '')
    ) {
      return {
        ok: false,
        ...refuse('invalid-request', 'leadSessionId must be a non-empty string'),
      }
    }
    for (const field of ['leadProfileId', 'leadInstanceId'] as const) {
      const value = input[field]
      if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
        return {
          ok: false,
          ...refuse('invalid-request', `${field} must be a non-empty string`),
        }
      }
    }
    if (
      input.agentPreset !== undefined &&
      (typeof input.agentPreset !== 'string' || input.agentPreset.trim() === '')
    ) {
      return {
        ok: false,
        ...refuse('invalid-request', 'agentPreset must be a non-empty string'),
      }
    }
    let repo: WorkerRepoRequest | undefined
    if (input.repo !== undefined) {
      if (
        !isRecord(input.repo) ||
        typeof input.repo.commit !== 'string' ||
        input.repo.commit.trim() === '' ||
        (input.repo.branch !== undefined &&
          (typeof input.repo.branch !== 'string' || input.repo.branch.trim() === ''))
      ) {
        return {
          ok: false,
          ...refuse('invalid-request', 'repo commit and optional branch must be non-empty strings'),
        }
      }
      repo = {
        commit: input.repo.commit,
        ...(input.repo.branch === undefined ? {} : { branch: input.repo.branch }),
      }
    }
    const resources = new Set<string>()
    if (input.resources !== undefined) {
      if (!Array.isArray(input.resources)) {
        return { ok: false, ...refuse('invalid-request', 'resources must be a list of labels') }
      }
      for (const resource of input.resources) {
        if (typeof resource !== 'string' || resource.trim() === '') {
          return {
            ok: false,
            ...refuse('invalid-request', 'resource labels must be non-empty strings'),
          }
        }
        resources.add(resource)
      }
    }
    if (
      input.timeBudgetMs !== undefined &&
      (!isFiniteNumber(input.timeBudgetMs) || input.timeBudgetMs <= 0)
    ) {
      return { ok: false, ...refuse('invalid-request', 'timeBudgetMs must be positive') }
    }
    if (
      input.costBudget !== undefined &&
      (!isFiniteNumber(input.costBudget) || input.costBudget <= 0)
    ) {
      return { ok: false, ...refuse('invalid-request', 'costBudget must be positive') }
    }
    const requestedTime = input.timeBudgetMs ?? this.options.defaultTimeBudgetMs
    const maxTime = this.options.maxTimeBudgetMs
    const timeBudgetMs = maxTime === undefined ? requestedTime : Math.min(requestedTime, maxTime)
    const requestedCost = input.costBudget ?? this.options.defaultCostBudget
    const maxCost = this.options.maxCostBudget
    const costBudget = maxCost === undefined ? requestedCost : Math.min(requestedCost, maxCost)
    return {
      ok: true,
      value: {
        taskId: input.taskId,
        attemptId: input.attemptId,
        leaderNodeId: input.leaderNodeId,
        ...(input.leadSessionId === undefined ? {} : { leadSessionId: input.leadSessionId }),
        ...(input.leadProfileId === undefined ? {} : { leadProfileId: input.leadProfileId }),
        ...(input.leadInstanceId === undefined ? {} : { leadInstanceId: input.leadInstanceId }),
        term: input.term,
        epoch: input.epoch,
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        ...(input.workspacePath === undefined ? {} : { workspacePath: input.workspacePath }),
        ...(repo === undefined ? {} : { repo }),
        ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
        prompt: input.prompt,
        resources: [...resources].sort(),
        timeBudgetMs,
        costBudget,
      },
    }
  }

  private fingerprintOf(request: NormalizedTaskRequest): string {
    return createHash('sha256')
      .update(
        JSON.stringify({
          taskId: request.taskId,
          attemptId: request.attemptId,
          leaderNodeId: request.leaderNodeId,
          leadSessionId: request.leadSessionId ?? null,
          leadProfileId: request.leadProfileId ?? null,
          leadInstanceId: request.leadInstanceId ?? null,
          term: request.term,
          epoch: request.epoch,
          workspaceId: request.workspaceId ?? null,
          workspacePath: request.workspacePath ?? null,
          repo: request.repo ?? null,
          agentPreset: request.agentPreset ?? null,
          prompt: request.prompt,
          resources: request.resources,
          timeBudgetMs: request.timeBudgetMs,
          costBudget: request.costBudget,
        }),
      )
      .digest('hex')
  }

  private resolveWorkspace(
    request: NormalizedTaskRequest,
  ):
    | { readonly ok: true; readonly workspaceId?: string; readonly workspacePath: string }
    | ({ readonly ok: false } & WorkerRefusal) {
    if (request.workspaceId !== undefined) {
      const workspace = this.options.workspaces.find((item) => item.id === request.workspaceId)
      if (workspace === undefined) {
        return {
          ok: false,
          ...refuse('workspace-not-allowed', 'workspace is not configured on this worker'),
        }
      }
      const workspacePath = resolve(workspace.path)
      if (!this.isAllowedPath(workspacePath)) {
        return {
          ok: false,
          ...refuse('workspace-not-allowed', 'workspace is outside the allowed workspace roots'),
        }
      }
      if (!directoryExists(workspacePath)) {
        return {
          ok: false,
          ...refuse('workspace-missing', 'workspace directory does not exist on this worker'),
        }
      }
      return { ok: true, workspaceId: workspace.id, workspacePath }
    }
    const raw = request.workspacePath
    if (raw === undefined || !isAbsolute(raw)) {
      return {
        ok: false,
        ...refuse('workspace-not-allowed', 'workspacePath must be an absolute path'),
      }
    }
    const workspacePath = resolve(raw)
    if (!this.isAllowedPath(workspacePath)) {
      return {
        ok: false,
        ...refuse('workspace-not-allowed', 'workspacePath is outside the allowed workspace roots'),
      }
    }
    if (!directoryExists(workspacePath)) {
      return {
        ok: false,
        ...refuse('workspace-missing', 'workspace directory does not exist on this worker'),
      }
    }
    return { ok: true, workspacePath }
  }

  private resourceCapacity(resource: string): number | undefined {
    const slots = this.options.resourceSlots
    if (slots === undefined) return 1
    const slot = slots.find((item) => item.id === resource)
    if (slot === undefined) return undefined
    if (slot.capacity === undefined) return 1
    return isPositiveInteger(slot.capacity) ? slot.capacity : 1
  }

  private resourceRefusal(resources: readonly string[]): WorkerRefusal | undefined {
    for (const resource of resources) {
      const capacity = this.resourceCapacity(resource)
      if (capacity === undefined) {
        return refuse(
          'resource-unavailable',
          `resource ${resource} is not available on this worker`,
        )
      }
      const used = this.activeAttempts().filter((attempt) =>
        attempt.resources.includes(resource),
      ).length
      if (used >= capacity) {
        return refuse('resource-busy', `resource ${resource} is already reserved`)
      }
    }
    return undefined
  }

  private capacityRefusal(): WorkerRefusal | undefined {
    if (this.activeAttempts().length >= this.options.maxConcurrentRuns) {
      return refuse('saturated', 'worker concurrency limit is reached')
    }
    return undefined
  }

  private queueHasRoomForNewTask(taskId: string): boolean {
    if (this.events.activeTasks().includes(taskId)) return false
    return !this.events.stats().backpressured
  }

  private async cleanupCheckout(taskId: string, attemptId: string, cwd: string): Promise<void> {
    const git = this.options.workspaceGit
    if (git?.cleanup === undefined) return
    try {
      await git.cleanup({ taskId, attemptId, cwd })
    } catch (error) {
      this.options.logger?.warn(`worker workspace cleanup failed: ${messageOf(error)}`)
    }
  }

  private async resumeStartingAttempt(
    attempt: StoredAttempt,
    request: NormalizedTaskRequest,
  ): Promise<WorkerAdmissionResult> {
    const caller: AdapterCaller = { peerId: attempt.leaderNodeId }
    if (attempt.sessionId === undefined) {
      try {
        const created = await this.options.adapter.create(caller, {
          requestId: attempt.createRequestId,
          cwd: attempt.cwd,
          ...(attempt.agentPreset === undefined ? {} : { agentPreset: attempt.agentPreset }),
        })
        attempt.sessionId = created.sessionId
        attempt.updatedAt = this.clock()
        this.persist()
      } catch (error) {
        return {
          accepted: false,
          ...refuse('adapter-unavailable', `session creation failed: ${messageOf(error)}`),
        }
      }
    }
    if (!attempt.promptDelivered) {
      let outcome: AdapterPromptResult
      try {
        outcome = await this.options.adapter.prompt(caller, {
          requestId: attempt.promptRequestId,
          sessionId: attempt.sessionId,
          text: request.prompt,
        })
      } catch (error) {
        return {
          accepted: false,
          ...refuse('adapter-unavailable', `prompt delivery failed: ${messageOf(error)}`),
        }
      }
      if (outcome.outcome !== 'delivered') {
        const now = this.clock()
        await this.terminalize(attempt, 'stopped', `prompt-${outcome.outcome}`, undefined, now)
        return { accepted: true, attempt: copyAttempt(attempt, this.nodeId) }
      }
      attempt.promptDelivered = true
      attempt.status = 'running'
      attempt.updatedAt = this.clock()
      this.persist()
    }
    return { accepted: true, attempt: copyAttempt(attempt, this.nodeId) }
  }

  /** Admit one immutable attempt, creating or reusing its durable helper session. */
  async admit(input: WorkerTaskRequest): Promise<WorkerAdmissionResult> {
    return await this.withLock(async () => {
      const normalized = this.normalizeTaskRequest(input)
      if (!normalized.ok) {
        return { accepted: false, code: normalized.code, message: normalized.message }
      }
      const request = normalized.value
      if (this.state.revoked) {
        return {
          accepted: false,
          ...refuse('worker-revoked', 'worker was revoked and receives no work'),
        }
      }
      if (!this.online) {
        return {
          accepted: false,
          ...refuse('worker-offline', 'worker is offline and refuses new work'),
        }
      }
      const fence = this.checkLeadership(request.term, request.epoch)
      if (fence !== undefined) return { accepted: false, ...fence }
      this.observeLeadership(request.term, request.epoch)

      const fingerprint = this.fingerprintOf(request)
      const existing = this.state.attempts[request.taskId]
      if (existing !== undefined) {
        if (existing.attemptId !== request.attemptId || existing.requestHash !== fingerprint) {
          return {
            accepted: false,
            ...refuse(
              'attempt-conflict',
              'task already has an immutable attempt with another identity or request',
            ),
          }
        }
        if (existing.status === 'starting') {
          return await this.resumeStartingAttempt(existing, request)
        }
        return { accepted: true, attempt: copyAttempt(existing, this.nodeId) }
      }

      const workspace = this.resolveWorkspace(request)
      if (!workspace.ok) {
        return { accepted: false, code: workspace.code, message: workspace.message }
      }
      const resourceProblem = this.resourceRefusal(request.resources)
      if (resourceProblem !== undefined) return { accepted: false, ...resourceProblem }
      const capacityProblem = this.capacityRefusal()
      if (capacityProblem !== undefined) return { accepted: false, ...capacityProblem }
      if (!this.queueHasRoomForNewTask(request.taskId)) {
        return {
          accepted: false,
          ...refuse(
            'backpressure',
            'worker event queue has no headroom for another in-flight task',
          ),
        }
      }

      let cwd = workspace.workspacePath
      let repoCommit: string | undefined
      let repoBranch: string | undefined
      let checkout: WorkspaceCheckout | undefined
      if (request.repo !== undefined) {
        const git = this.options.workspaceGit
        if (git === undefined) {
          return {
            accepted: false,
            ...refuse('workspace-git-unavailable', 'worker has no workspace/git capability'),
          }
        }
        let prepared: WorkspaceCheckout
        try {
          prepared = await git.prepare({
            taskId: request.taskId,
            attemptId: request.attemptId,
            ...(workspace.workspaceId === undefined ? {} : { workspaceId: workspace.workspaceId }),
            workspacePath: workspace.workspacePath,
            commit: request.repo.commit,
            ...(request.repo.branch === undefined ? {} : { branch: request.repo.branch }),
          })
        } catch (error) {
          return {
            accepted: false,
            ...refuse('workspace-preparation-failed', messageOf(error)),
          }
        }
        if (
          !isRecord(prepared) ||
          typeof prepared.cwd !== 'string' ||
          prepared.cwd === '' ||
          typeof prepared.commit !== 'string' ||
          prepared.commit === '' ||
          (prepared.branch !== undefined &&
            (typeof prepared.branch !== 'string' || prepared.branch === ''))
        ) {
          return {
            accepted: false,
            ...refuse('workspace-preparation-failed', 'workspace checkout result is invalid'),
          }
        }
        const checkoutCwd = resolve(prepared.cwd)
        if (!isAbsolute(prepared.cwd) || !this.isAllowedPath(checkoutCwd)) {
          return {
            accepted: false,
            ...refuse('workspace-not-allowed', 'workspace checkout is outside the allowed roots'),
          }
        }
        if (!directoryExists(checkoutCwd)) {
          await this.cleanupCheckout(request.taskId, request.attemptId, checkoutCwd)
          return {
            accepted: false,
            ...refuse('workspace-preparation-failed', 'workspace checkout directory is missing'),
          }
        }
        checkout = {
          cwd: checkoutCwd,
          commit: prepared.commit,
          ...(prepared.branch === undefined ? {} : { branch: prepared.branch }),
        }
        repoCommit = request.repo.commit
        repoBranch = request.repo.branch
        cwd = checkoutCwd
      }

      if (!this.events.admitTask(request.taskId)) {
        if (checkout !== undefined) {
          await this.cleanupCheckout(request.taskId, request.attemptId, checkout.cwd)
        }
        return {
          accepted: false,
          ...refuse(
            'backpressure',
            'worker event queue has no headroom for another in-flight task',
          ),
        }
      }

      const now = this.clock()
      const attempt: StoredAttempt = {
        taskId: request.taskId,
        attemptId: request.attemptId,
        leaderNodeId: request.leaderNodeId,
        ...(request.leadSessionId === undefined ? {} : { leadSessionId: request.leadSessionId }),
        ...(request.leadProfileId === undefined ? {} : { leadProfileId: request.leadProfileId }),
        ...(request.leadInstanceId === undefined ? {} : { leadInstanceId: request.leadInstanceId }),
        term: request.term,
        epoch: request.epoch,
        ...(workspace.workspaceId === undefined ? {} : { workspaceId: workspace.workspaceId }),
        workspacePath: workspace.workspacePath,
        cwd,
        ...(request.repo === undefined
          ? {}
          : {
              repo: {
                commit: repoCommit ?? request.repo.commit,
                ...(repoBranch === undefined ? {} : { branch: repoBranch }),
              },
            }),
        ...(checkout === undefined ? {} : { checkout }),
        resources: [...request.resources],
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        requestHash: fingerprint,
        createRequestId: `${request.taskId}:${request.attemptId}:create`,
        promptRequestId: `${request.taskId}:${request.attemptId}:prompt:initial`,
        promptDelivered: false,
        timeBudgetMs: request.timeBudgetMs,
        costBudget: request.costBudget,
        startedAt: now,
        deadlineAt: now + request.timeBudgetMs,
        status: 'starting',
        createdAt: now,
        updatedAt: now,
      }
      this.state.attempts[request.taskId] = attempt
      this.persist()
      return await this.resumeStartingAttempt(attempt, request)
    })
  }

  private findActiveAttempt(
    taskId: string,
    attemptId: string,
  ):
    | { readonly ok: true; readonly attempt: StoredAttempt }
    | ({ readonly ok: false } & WorkerRefusal) {
    const attempt = this.state.attempts[taskId]
    if (attempt === undefined) {
      return { ok: false, ...refuse('unknown-attempt', 'task has no attempt on this worker') }
    }
    if (attempt.attemptId !== attemptId) {
      return { ok: false, ...refuse('stale-attempt', 'request names another attempt') }
    }
    return { ok: true, attempt }
  }

  /** Deliver a follow-up prompt to the same durable helper session. */
  async followUp(input: WorkerFollowUpRequest): Promise<WorkerFollowUpResult> {
    return await this.withLock(async () => {
      if (
        !isRecord(input) ||
        typeof input.taskId !== 'string' ||
        input.taskId.trim() === '' ||
        typeof input.attemptId !== 'string' ||
        input.attemptId.trim() === '' ||
        typeof input.leaderNodeId !== 'string' ||
        input.leaderNodeId.trim() === '' ||
        typeof input.requestId !== 'string' ||
        input.requestId.trim() === '' ||
        typeof input.prompt !== 'string' ||
        input.prompt.trim() === ''
      ) {
        return { ok: false, ...refuse('invalid-request', 'follow-up fields are invalid') }
      }
      const fence = this.checkLeadership(input.term, input.epoch)
      if (fence !== undefined) return { ok: false, ...fence }
      if (this.state.revoked) {
        return {
          ok: false,
          ...refuse('worker-revoked', 'worker was revoked and receives no work'),
        }
      }
      if (!this.online) {
        return { ok: false, ...refuse('worker-offline', 'worker is offline') }
      }
      this.observeLeadership(input.term, input.epoch)
      const found = this.findActiveAttempt(input.taskId, input.attemptId)
      if (!found.ok) return { ok: false, code: found.code, message: found.message }
      const attempt = found.attempt
      if (attempt.result !== undefined || !isActiveStatus(attempt.status)) {
        return { ok: false, ...refuse('task-ended', 'attempt already has a terminal outcome') }
      }
      if (attempt.sessionId === undefined) {
        return { ok: false, ...refuse('not-started', 'attempt has no helper session yet') }
      }
      let delivered: AdapterPromptResult
      try {
        delivered = await this.options.adapter.prompt(
          { peerId: input.leaderNodeId },
          {
            requestId: `${attempt.taskId}:${attempt.attemptId}:followup:${input.requestId}`,
            sessionId: attempt.sessionId,
            text: input.prompt,
          },
        )
      } catch (error) {
        return {
          ok: false,
          ...refuse('adapter-unavailable', `follow-up delivery failed: ${messageOf(error)}`),
        }
      }
      if (delivered.outcome !== 'delivered') {
        const code = delivered.outcome === 'rejected' ? 'prompt-rejected' : 'prompt-unavailable'
        return {
          ok: false,
          ...refuse(code, delivered.notice ?? `follow-up was ${delivered.outcome}`),
        }
      }
      attempt.updatedAt = this.clock()
      this.persist()
      return { ok: true, attempt: copyAttempt(attempt, this.nodeId) }
    })
  }

  private async terminalize(
    attempt: StoredAttempt,
    outcome: 'done' | 'stopped',
    reason: string | undefined,
    reference: unknown,
    now: number,
  ): Promise<WorkerAttemptResult> {
    if (attempt.result !== undefined) return copyResult(attempt.result)
    let references: WorkerResultReference[] = []
    if (
      attempt.repo !== undefined &&
      attempt.checkout !== undefined &&
      this.options.workspaceGit?.collect !== undefined
    ) {
      try {
        const collected = await this.options.workspaceGit.collect({
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          ...(attempt.workspaceId === undefined ? {} : { workspaceId: attempt.workspaceId }),
          workspacePath: attempt.workspacePath,
          commit: attempt.repo.commit,
          ...(attempt.repo.branch === undefined ? {} : { branch: attempt.repo.branch }),
          checkout: attempt.checkout,
        })
        references = collected.map((item) => ({ ...item }))
      } catch (error) {
        this.options.logger?.warn(`worker result collection failed: ${messageOf(error)}`)
      }
    }
    const result: WorkerAttemptResult = {
      taskId: attempt.taskId,
      attemptId: attempt.attemptId,
      term: attempt.term,
      epoch: attempt.epoch,
      outcome,
      ...(reason === undefined ? {} : { reason }),
      ...(reference === undefined ? {} : { reference }),
      references,
      finishedAt: now,
    }
    attempt.status = outcome
    attempt.result = result
    attempt.attention = undefined
    attempt.updatedAt = now
    const eventId = `terminal:${attempt.taskId}:${attempt.attemptId}`
    const payload = {
      taskId: attempt.taskId,
      attemptId: attempt.attemptId,
      term: attempt.term,
      epoch: attempt.epoch,
      outcome,
      ...(reason === undefined ? {} : { reason }),
      result,
    }
    let enqueued = this.events.enqueue({
      id: eventId,
      taskId: attempt.taskId,
      kind: 'terminal',
      payload,
      createdAt: now,
    })
    if (!enqueued.accepted && enqueued.code === 'event-too-large') {
      enqueued = this.events.enqueue({
        id: eventId,
        taskId: attempt.taskId,
        kind: 'terminal',
        payload: {
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          term: attempt.term,
          epoch: attempt.epoch,
          outcome,
          ...(reason === undefined ? {} : { reason }),
        },
        createdAt: now,
      })
    }
    if (!enqueued.accepted) {
      throw new Error(`worker terminal event was not accepted: ${enqueued.message}`)
    }
    this.persist()
    if (attempt.repo !== undefined) {
      await this.cleanupCheckout(attempt.taskId, attempt.attemptId, attempt.cwd)
    }
    return copyResult(result)
  }

  /** Record the worker-observed terminal outcome of the named attempt. */
  async finishAttempt(input: WorkerAttemptResultInput): Promise<WorkerFinishResult> {
    return await this.withLock(async () => {
      if (
        !isRecord(input) ||
        typeof input.taskId !== 'string' ||
        input.taskId.trim() === '' ||
        typeof input.attemptId !== 'string' ||
        input.attemptId.trim() === '' ||
        (input.outcome !== 'done' && input.outcome !== 'stopped')
      ) {
        return { ok: false, ...refuse('invalid-request', 'result fields are invalid') }
      }
      const attempt = this.state.attempts[input.taskId]
      if (attempt === undefined) {
        return { ok: false, ...refuse('unknown-attempt', 'task has no attempt on this worker') }
      }
      if (
        attempt.attemptId !== input.attemptId ||
        attempt.term !== input.term ||
        attempt.epoch !== input.epoch
      ) {
        return {
          ok: false,
          ...refuse('stale-result', 'result does not match the active attempt fence'),
        }
      }
      if (attempt.result !== undefined) {
        if (attempt.result.outcome === input.outcome) {
          return {
            ok: true,
            attempt: copyAttempt(attempt, this.nodeId),
            result: copyResult(attempt.result),
          }
        }
        return {
          ok: false,
          ...refuse('already-terminal', 'attempt already has another terminal outcome'),
        }
      }
      if (attempt.status === 'starting') {
        return { ok: false, ...refuse('not-running', 'attempt has not started its run') }
      }
      const result = await this.terminalize(
        attempt,
        input.outcome,
        input.reason,
        input.reference,
        this.clock(),
      )
      return { ok: true, attempt: copyAttempt(attempt, this.nodeId), result }
    })
  }

  /** Stop only the named attempt's run; acknowledge only after worker confirmation. */
  async cancel(input: WorkerCancelRequest): Promise<WorkerCancelResult> {
    return await this.withLock(async () => {
      if (
        !isRecord(input) ||
        typeof input.taskId !== 'string' ||
        input.taskId.trim() === '' ||
        typeof input.attemptId !== 'string' ||
        input.attemptId.trim() === '' ||
        typeof input.leaderNodeId !== 'string' ||
        input.leaderNodeId.trim() === '' ||
        (input.requestId !== undefined &&
          (typeof input.requestId !== 'string' || input.requestId.trim() === ''))
      ) {
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('invalid-request', 'cancel fields are invalid'),
        }
      }
      if (this.state.revoked) {
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('worker-revoked', 'worker was revoked and receives no work'),
        }
      }
      const fence = this.checkLeadership(input.term, input.epoch)
      if (fence !== undefined) {
        return { acknowledged: false, stopped: false, ...fence }
      }
      this.observeLeadership(input.term, input.epoch)
      const found = this.findActiveAttempt(input.taskId, input.attemptId)
      if (!found.ok) {
        return {
          acknowledged: false,
          stopped: false,
          code: found.code,
          message: found.message,
        }
      }
      const attempt = found.attempt
      if (isFenceOlder(attempt.term, attempt.epoch, { term: input.term, epoch: input.epoch })) {
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('stale-leadership', 'cancel names an older leadership fence than its attempt'),
        }
      }
      if (attempt.result !== undefined) {
        if (attempt.result.outcome === 'stopped') {
          return {
            acknowledged: true,
            stopped: true,
            attempt: copyAttempt(attempt, this.nodeId),
            result: copyResult(attempt.result),
          }
        }
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('already-finished', 'attempt already finished with another outcome'),
          attempt: copyAttempt(attempt, this.nodeId),
          result: copyResult(attempt.result),
        }
      }
      if (attempt.sessionId === undefined) {
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('not-started', 'attempt has no helper session yet'),
          attempt: copyAttempt(attempt, this.nodeId),
        }
      }
      let stopped: AdapterStopResult
      try {
        stopped = await this.options.adapter.stopRun(
          { peerId: input.leaderNodeId },
          {
            requestId: input.requestId ?? `${attempt.taskId}:${attempt.attemptId}:stop`,
            sessionId: attempt.sessionId,
          },
        )
      } catch (error) {
        if (attempt.status !== 'stopping') {
          attempt.status = 'stopping'
          attempt.updatedAt = this.clock()
          this.persist()
        }
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('adapter-unavailable', `stop failed: ${messageOf(error)}`),
          attempt: copyAttempt(attempt, this.nodeId),
        }
      }
      if (!stopped.stopped) {
        if (attempt.status !== 'stopping') {
          attempt.status = 'stopping'
          attempt.updatedAt = this.clock()
          this.persist()
        }
        return {
          acknowledged: false,
          stopped: false,
          ...refuse('stop-not-confirmed', stopped.notice ?? 'worker did not confirm the stop'),
          attempt: copyAttempt(attempt, this.nodeId),
        }
      }
      const result = await this.terminalize(
        attempt,
        'stopped',
        'cancelled',
        undefined,
        this.clock(),
      )
      return {
        acknowledged: true,
        stopped: true,
        attempt: copyAttempt(attempt, this.nodeId),
        result,
      }
    })
  }

  /** Observe the attempt on behalf of a (possibly new) leader without reassigning or retrying. */
  async reconcile(input: WorkerReconcileRequest): Promise<WorkerReconcileResult> {
    return await this.withLock(async () => {
      if (
        !isRecord(input) ||
        typeof input.taskId !== 'string' ||
        input.taskId.trim() === '' ||
        typeof input.leaderNodeId !== 'string' ||
        input.leaderNodeId.trim() === ''
      ) {
        return { ok: false, ...refuse('invalid-request', 'reconcile fields are invalid') }
      }
      if (this.state.revoked) {
        return {
          ok: false,
          ...refuse('worker-revoked', 'worker was revoked and receives no work'),
        }
      }
      if (!this.online) {
        return { ok: false, ...refuse('worker-offline', 'worker is offline') }
      }
      const fence = this.checkLeadership(input.term, input.epoch)
      if (fence !== undefined) return { ok: false, ...fence }
      this.observeLeadership(input.term, input.epoch)
      await this.enforceBudgets(this.clock())
      const attempt = this.state.attempts[input.taskId]
      if (attempt === undefined) {
        return {
          ok: true,
          taskId: input.taskId,
          pendingEvents: this.pendingEventsForTask(input.taskId),
        }
      }
      let observedRun: 'running' | 'idle' | 'missing' | 'unknown' | undefined
      if (attempt.result === undefined && attempt.sessionId !== undefined) {
        if (this.options.adapter.listSessions === undefined) {
          observedRun = 'unknown'
        } else {
          try {
            const sessions = await this.options.adapter.listSessions({
              peerId: input.leaderNodeId,
            })
            const row = sessions.find((item) => item.sessionId === attempt.sessionId)
            observedRun = row === undefined ? 'missing' : row.running ? 'running' : 'idle'
          } catch {
            observedRun = 'unknown'
          }
        }
      }
      return {
        ok: true,
        taskId: input.taskId,
        attempt: copyAttempt(attempt, this.nodeId),
        ...(attempt.result === undefined ? {} : { result: copyResult(attempt.result) }),
        ...(observedRun === undefined ? {} : { observedRun }),
        pendingEvents: this.pendingEventsForTask(input.taskId),
      }
    })
  }

  private overlayEvent(event: NodeEventRecord): NodeEventRecord {
    if (event.kind !== 'attention' || !isRecord(event.payload)) return event
    const interactionId = event.payload.interactionId
    if (typeof interactionId !== 'string') return event
    const interaction = this.interactions.get(interactionId)
    if (interaction === undefined) return event
    return {
      ...event,
      payload: { ...event.payload, interaction },
    }
  }

  /** Pending bounded worker events with attention records carrying their latest decision in place. */
  pendingEvents(): readonly NodeEventRecord[] {
    return this.events.pending().map((event) => this.overlayEvent(event))
  }

  pendingEventsForTask(taskId: string): readonly NodeEventRecord[] {
    return this.events.pendingForTask(taskId).map((event) => this.overlayEvent(event))
  }

  acknowledgeEvent(eventId: string): boolean {
    return this.events.acknowledge(eventId)
  }

  private expireInteractions(now: number): void {
    const expired = this.interactions.expireDue(now)
    if (expired.length === 0) return
    let changed = false
    for (const attempt of Object.values(this.state.attempts)) {
      if (attempt.status !== 'waiting-human' || attempt.attention === undefined) continue
      if (!expired.includes(attempt.attention.interactionId)) continue
      attempt.attention = undefined
      attempt.status = 'running'
      attempt.updatedAt = now
      changed = true
    }
    if (changed) this.persist()
  }

  private afterDecision(record: InteractionRecord, now: number): void {
    if (record.taskId === undefined) return
    const attempt = this.state.attempts[record.taskId]
    if (attempt === undefined || attempt.result !== undefined) return
    if (attempt.attention?.interactionId !== record.id) return
    attempt.attention = undefined
    if (attempt.status === 'waiting-human') attempt.status = 'running'
    attempt.updatedAt = now
    this.persist()
  }

  /** Open a pending question/approval and its single unacknowledged attention record. */
  requestAttention(input: WorkerAttentionRequest): WorkerAttentionResult {
    if (
      !isRecord(input) ||
      typeof input.interactionId !== 'string' ||
      input.interactionId.trim() === '' ||
      typeof input.taskId !== 'string' ||
      typeof input.attemptId !== 'string' ||
      (input.kind !== 'question' && input.kind !== 'approval') ||
      !isFiniteNumber(input.expiresAt) ||
      (input.createdAt !== undefined && !isFiniteNumber(input.createdAt))
    ) {
      return { accepted: false, ...refuse('invalid-request', 'attention request is invalid') }
    }
    const now = this.clock()
    const existing = this.interactions.get(input.interactionId)
    if (existing !== undefined) {
      if (existing.taskId !== input.taskId || existing.kind !== input.kind) {
        return {
          accepted: false,
          ...refuse('invalid-interaction', 'interaction id belongs to another task or kind'),
        }
      }
      const event = this.events
        .pending()
        .find((item) => item.id === `attention:${input.interactionId}`)
      return {
        accepted: true,
        interaction: existing,
        ...(event === undefined ? {} : { event: this.overlayEvent(event) }),
      }
    }
    const found = this.findActiveAttempt(input.taskId, input.attemptId)
    if (!found.ok) {
      return { accepted: false, code: found.code, message: found.message }
    }
    const attempt = found.attempt
    if (attempt.result !== undefined || !isActiveStatus(attempt.status)) {
      return { accepted: false, ...refuse('task-ended', 'attempt already has a terminal outcome') }
    }
    if (attempt.sessionId === undefined) {
      return { accepted: false, ...refuse('not-started', 'attempt has no helper session yet') }
    }
    this.expireInteractions(now)
    if (this.events.hasUnacknowledgedAttention(input.taskId)) {
      return {
        accepted: false,
        ...refuse('attention-pending', 'an unacknowledged attention record already exists'),
      }
    }
    if (this.interactions.pending().some((item) => item.taskId === input.taskId)) {
      return {
        accepted: false,
        ...refuse('attention-pending', 'a pending interaction already exists for this task'),
      }
    }
    const createdAt = input.createdAt ?? now
    const eventId = `attention:${input.interactionId}`
    const payload = {
      taskId: input.taskId,
      attemptId: input.attemptId,
      term: attempt.term,
      epoch: attempt.epoch,
      interactionId: input.interactionId,
      kind: input.kind,
      request: input.request,
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
      createdAt,
      expiresAt: input.expiresAt,
    }
    const enqueued = this.events.enqueue({
      id: eventId,
      taskId: input.taskId,
      kind: 'attention',
      payload,
      createdAt,
    })
    if (!enqueued.accepted) {
      return { accepted: false, ...refuse(enqueued.code, enqueued.message) }
    }
    const interactionInput: InteractionInput = {
      id: input.interactionId,
      kind: input.kind,
      request: input.request,
      taskId: input.taskId,
      sessionId: attempt.sessionId,
      ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      createdAt,
      expiresAt: input.expiresAt,
      leaderTerm: attempt.term,
      leaderEpoch: attempt.epoch,
    }
    let interaction: InteractionRecord
    try {
      interaction = this.interactions.open(interactionInput)
    } catch (error) {
      this.events.acknowledge(eventId)
      return { accepted: false, ...refuse('invalid-interaction', messageOf(error)) }
    }
    attempt.status = 'waiting-human'
    attempt.attention = {
      interactionId: input.interactionId,
      kind: input.kind,
      eventId,
      openedAt: createdAt,
    }
    attempt.updatedAt = now
    this.persist()
    return { accepted: true, interaction, event: enqueued.event }
  }

  /** Decide a local worker approval by local OS/user authority; no remote proof is required. */
  decideLocally(input: WorkerLocalDecisionRequest): InteractionRecord {
    const now = input.now ?? this.clock()
    const record = this.interactions.decideLocally(input.interactionId, input.value, now)
    this.afterDecision(record, now)
    return record
  }

  /** Decide a relayed approval with owner-device proof and quorum-confirmed fresh trust. */
  async decideRemote(input: WorkerRemoteDecisionRequest): Promise<InteractionRecord> {
    if (this.state.revoked) {
      throw new InteractionError('worker-revoked', 'worker was revoked and receives no decisions')
    }
    if (!this.online) {
      throw new InteractionError('worker-offline', 'worker is offline; relayed decision refused')
    }
    const now = input.now ?? this.clock()
    const trust = await this.resolveOwnerTrust(input)
    const record = await this.interactions.decideRemote({
      interactionId: input.interactionId,
      value: input.value,
      ...(input.proof === undefined ? {} : { proof: input.proof }),
      trustState: trust.trustState,
      trustConfirmation: trust.trustConfirmation ?? null,
      now,
    })
    this.afterDecision(record, now)
    return record
  }

  private async resolveOwnerTrust(
    input: WorkerRemoteDecisionRequest,
  ): Promise<WorkerOwnerTrustSnapshot> {
    const provider = this.options.ownerTrustProvider
    if (provider !== undefined) {
      let snapshot: WorkerOwnerTrustSnapshot | null | undefined
      try {
        snapshot = await provider()
      } catch {
        this.options.logger?.warn('worker owner trust provider failed')
        throw new InteractionError('trust-unconfirmed', 'owner trust could not be resolved current')
      }
      if (snapshot === null || snapshot === undefined || !isRecord(snapshot.trustState)) {
        throw new InteractionError('trust-unconfirmed', 'owner trust was not confirmed current')
      }
      return snapshot
    }
    if (input.trustState === undefined) {
      throw new InteractionError(
        'trust-unconfigured',
        'worker has no owner trust provider and caller supplied no trust state',
      )
    }
    return {
      trustState: input.trustState,
      ...(input.trustConfirmation === undefined
        ? {}
        : { trustConfirmation: input.trustConfirmation }),
    }
  }

  /** Start periodic worker-side budget enforcement; idempotent and does not pin the process. */
  start(): void {
    if (this.budgetTimer !== undefined) return
    this.budgetTimer = setInterval(() => {
      if (this.budgetSweepInFlight) return
      this.budgetSweepInFlight = true
      void this.sweep()
        .catch((error: unknown) => {
          this.options.logger?.warn(`worker budget sweep failed: ${messageOf(error)}`)
        })
        .finally(() => {
          this.budgetSweepInFlight = false
        })
    }, this.budgetSweepIntervalMs)
    this.budgetTimer.unref()
  }

  /** Stop periodic worker-side budget enforcement; idempotent. */
  stop(): void {
    if (this.budgetTimer === undefined) return
    clearInterval(this.budgetTimer)
    this.budgetTimer = undefined
  }

  /**
   * Enforce worker-side time and cost budgets without contacting the lead. Terminal
   * outcomes stay queued for the next leader to reconcile; attempts are never retried.
   */
  async sweep(now?: number): Promise<readonly WorkerBudgetEnforcement[]> {
    return await this.withLock(async () => await this.enforceBudgets(now ?? this.clock()))
  }

  private async enforceBudgets(at: number): Promise<readonly WorkerBudgetEnforcement[]> {
    this.expireInteractions(at)
    const enforced: WorkerBudgetEnforcement[] = []
    for (const attempt of Object.values(this.state.attempts)) {
      if (attempt.result !== undefined) continue
      let reason: 'time-budget' | 'cost-budget' | undefined
      if (at >= attempt.deadlineAt) {
        reason = 'time-budget'
      } else if (
        this.options.costMeter !== undefined &&
        attempt.sessionId !== undefined &&
        attempt.costBudget > 0
      ) {
        let cost = 0
        try {
          cost = await this.options.costMeter({
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            sessionId: attempt.sessionId,
          })
        } catch (error) {
          this.options.logger?.warn(`worker cost meter failed: ${messageOf(error)}`)
          cost = 0
        }
        if (Number.isFinite(cost) && cost >= attempt.costBudget) {
          reason = 'cost-budget'
        }
      }
      if (reason === undefined) continue
      let stopAcknowledged: boolean | undefined
      if (attempt.sessionId !== undefined) {
        try {
          const stopped = await this.options.adapter.stopRun(
            { peerId: attempt.leaderNodeId },
            {
              requestId: `${attempt.taskId}:${attempt.attemptId}:budget-stop`,
              sessionId: attempt.sessionId,
            },
          )
          stopAcknowledged = stopped.stopped
        } catch (error) {
          stopAcknowledged = false
          this.options.logger?.warn(`worker budget stop failed: ${messageOf(error)}`)
        }
      }
      const result = await this.terminalize(attempt, 'stopped', reason, undefined, at)
      enforced.push({
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        reason,
        result,
        ...(stopAcknowledged === undefined ? {} : { stopAcknowledged }),
      })
    }
    return enforced
  }

  /** Pending questions/approvals on this worker, visible to the local owner UI. */
  pendingInteractions(): readonly InteractionRecord[] {
    return this.interactions.pending()
  }

  attempt(taskId: string): WorkerAttempt | undefined {
    const attempt = this.state.attempts[taskId]
    return attempt === undefined ? undefined : copyAttempt(attempt, this.nodeId)
  }

  result(taskId: string): WorkerAttemptResult | undefined {
    const result = this.state.attempts[taskId]?.result
    return result === undefined ? undefined : copyResult(result)
  }

  setOnline(online: boolean): void {
    this.online = online
  }

  /** Revoke this worker durably: no further work, follow-ups or relayed decisions. */
  revoke(): void {
    if (this.state.revoked) return
    this.state.revoked = true
    this.persist()
  }

  status(): WorkerSupervisorStatus {
    const active = this.activeAttempts()
    const saturated = active.length >= this.options.maxConcurrentRuns
    const resourceLocks: { resource: string; taskId: string; attemptId: string }[] = []
    for (const attempt of active) {
      for (const resource of attempt.resources) {
        resourceLocks.push({
          resource,
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
        })
      }
    }
    return {
      nodeId: this.nodeId,
      online: this.online,
      revoked: this.state.revoked,
      maxConcurrentRuns: this.options.maxConcurrentRuns,
      activeRuns: active.length,
      availableRuns: Math.max(0, this.options.maxConcurrentRuns - active.length),
      saturated,
      activeAttempts: active.map((attempt) => copyAttempt(attempt, this.nodeId)),
      resourceLocks,
      queue: this.events.stats(),
      leadership: { ...this.state.leadership },
    }
  }

  /** Durable helper-session links for the Host workspace catalog. */
  sessionLinks(): readonly {
    readonly sessionId: string
    readonly taskId: string
    readonly attemptId: string
    readonly leadNodeId: string
    readonly leadSessionId?: string
    readonly leadProfileId?: string
    readonly leadInstanceId?: string
    readonly status: WorkerAttemptStatus
    readonly updatedAt: number
  }[] {
    return Object.values(this.state.attempts).flatMap((attempt) =>
      attempt.sessionId === undefined
        ? []
        : [
            {
              sessionId: attempt.sessionId,
              taskId: attempt.taskId,
              attemptId: attempt.attemptId,
              leadNodeId: attempt.leaderNodeId,
              ...(attempt.leadSessionId === undefined
                ? {}
                : { leadSessionId: attempt.leadSessionId }),
              ...(attempt.leadProfileId === undefined
                ? {}
                : { leadProfileId: attempt.leadProfileId }),
              ...(attempt.leadInstanceId === undefined
                ? {}
                : { leadInstanceId: attempt.leadInstanceId }),
              status: attempt.status,
              updatedAt: attempt.updatedAt,
            },
          ],
    )
  }
}
