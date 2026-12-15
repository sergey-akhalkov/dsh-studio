import { createHash } from 'node:crypto'
import { LANE_ID } from '../lanes.js'
import { type ReviewerMap, resolveReviewer } from '../review.js'
import {
  ASSESSMENT_INTERVAL_LIMITS,
  type AssessmentResult,
  type AssessmentTrigger,
  type AssessmentTriggerKind,
  type AssignmentAttempt,
  type AuthorizationRecord,
  CONTINUOUS_EXECUTION_DEFAULTS,
  type ExecutableUnit,
  type ExecutionChild,
  type ExecutionError,
  type ExecutionFailureCode,
  type ExecutionLane,
  type LaneMode,
} from './contracts.js'
import {
  analyzeWriteConflicts,
  type ConflictOrder,
  findDependencyCycles,
  isCanonicalRepoPath,
  isPathWithin,
  type LanePrerequisite,
  normalizeRepoPath,
  type PathClaim,
  pathsOverlap,
  type SharedOutputPolicy,
} from './dependencies.js'

/** Default assessment route is the configured `reviewers.flash` entry, never a review. */
export const ASSESSMENT_ROUTE_TARGET = 'flash'

export const ASSESSMENT_BOUNDS = {
  maxInputCharacters: 32_000,
  maxOutputTokens: 4_096,
  maxOutputBytes: 65_536,
  timeoutMs: 120_000,
  maxAttempts: 2,
  retryDelayMs: 1_000,
} as const

export const ASSESSMENT_OVERDUE_AFTER_MS = 60_000
export const ASSESSMENT_RECONCILE_AFTER_MS = 5_000

export type AssessmentIssueCode =
  | 'STALE_REVISION'
  | 'STALE_INPUT'
  | 'PARTIAL_COVERAGE'
  | 'UNSUPPORTED_SERIAL_CLAIM'
  | 'UNCOVERED_WORK'
  | 'EMPTY_REMAINDER_UNPROVEN'
  | 'INVALID_ASSESSMENT'
  | 'INVALID_PARTITION'
  | 'INVALID_CHILD_ID'
  | 'INVALID_FINGERPRINT'
  | 'INVALID_PATH'
  | 'PATH_NOT_AUTHORIZED'
  | 'UNKNOWN_TASK'
  | 'INCOMPLETE_PARTITION'
  | 'DUPLICATE_CHILD_ID'
  | 'DUPLICATE_TASK_COVERAGE'
  | 'UNKNOWN_PREREQUISITE'
  | 'DEPENDENCY_CYCLE'
  | 'RELINQUISHMENT_REQUIRED'
  | 'WRITE_CONFLICT'
  | 'SHARED_OUTPUT_CONFLICT'
  | 'CAPABILITY_UNAVAILABLE'
  | 'OWNER_DECISION_REQUIRED'
  | 'INPUT_TOO_LARGE'
  | 'TIMEOUT'
  | 'OUTPUT_TOO_LARGE'
  | 'INVALID_RESULT'
  | 'EXECUTION_STOPPED'

export interface AssessmentError {
  readonly code: AssessmentIssueCode
  readonly executionCode: ExecutionFailureCode
  readonly message: string
  readonly executionId: string | null
  readonly laneId: string | null
  readonly retryable: boolean
  readonly requiresOwner: boolean
  readonly details: Readonly<Record<string, unknown>>
}

function executionCodeFor(code: AssessmentIssueCode): ExecutionFailureCode {
  switch (code) {
    case 'STALE_REVISION':
      return 'SCOPE_REVISION_STALE'
    case 'PATH_NOT_AUTHORIZED':
      return 'SCOPE_NOT_AUTHORIZED'
    case 'CAPABILITY_UNAVAILABLE':
    case 'INPUT_TOO_LARGE':
    case 'OUTPUT_TOO_LARGE':
    case 'TIMEOUT':
      return 'CAPABILITY_UNAVAILABLE'
    case 'OWNER_DECISION_REQUIRED':
      return 'OWNER_DECISION_REQUIRED'
    case 'EXECUTION_STOPPED':
      return 'EXECUTION_STOPPED'
    case 'RELINQUISHMENT_REQUIRED':
    case 'DUPLICATE_CHILD_ID':
      return 'ASSIGNMENT_CONFLICT'
    case 'INVALID_RESULT':
      return 'INTERNAL_ERROR'
    default:
      return 'SCOPE_INCOMPLETE'
  }
}

export function assessmentError(
  code: AssessmentIssueCode,
  message: string,
  options: {
    readonly executionId?: string | null
    readonly laneId?: string | null
    readonly retryable?: boolean
    readonly requiresOwner?: boolean
    readonly details?: Readonly<Record<string, unknown>>
  } = {},
): AssessmentError {
  return {
    code,
    executionCode: executionCodeFor(code),
    message,
    executionId: options.executionId ?? null,
    laneId: options.laneId ?? null,
    retryable: options.retryable ?? (code === 'CAPABILITY_UNAVAILABLE' || code === 'TIMEOUT'),
    requiresOwner: options.requiresOwner ?? code === 'OWNER_DECISION_REQUIRED',
    details: options.details ?? {},
  }
}

/** Convert a structured assessment issue to the shared execution error shape. */
export function toExecutionError(
  error: AssessmentError,
  overrides: { readonly executionId?: string | null; readonly laneId?: string | null } = {},
): ExecutionError {
  return {
    code: error.executionCode,
    message: error.message,
    executionId: overrides.executionId ?? error.executionId,
    laneId: overrides.laneId ?? error.laneId,
    retryable: error.retryable,
    requiresOwner: error.requiresOwner,
    details: { issue: error.code, ...error.details },
  }
}

// ---------------------------------------------------------------------------
// Obligation inventory and execution-child identity
// ---------------------------------------------------------------------------

export interface ObligationRecord {
  readonly id: string
  readonly kind: 'outcome' | 'task' | 'derived'
  readonly outcomeId?: string
  readonly unitId?: string
  readonly taskId?: string
  readonly description?: string
}

export function outcomeObligationId(outcomeId: string): string {
  return `outcome:${outcomeId}`
}

export function taskObligationId(unitId: string, taskId: string): string {
  return `task:${unitId}:${taskId}`
}

export function reviewObligationId(planKey: string): string {
  return `review:${planKey}`
}

/** Complete accepted inventory, independent of any model-declared lanes. */
export function acceptedObligations(
  authorization: Pick<AuthorizationRecord, 'outcomes'>,
  units: readonly ExecutableUnit[],
  derived: readonly ObligationRecord[] = [],
): readonly ObligationRecord[] {
  const records = new Map<string, ObligationRecord>()
  for (const outcome of authorization.outcomes) {
    const id = outcomeObligationId(outcome.id)
    if (!records.has(id)) {
      records.set(id, {
        id,
        kind: 'outcome',
        outcomeId: outcome.id,
        description: outcome.description,
      })
    }
  }
  for (const unit of units) {
    for (const taskId of unit.tasks) {
      const id = taskObligationId(unit.id, taskId)
      if (!records.has(id)) {
        records.set(id, {
          id,
          kind: 'task',
          unitId: unit.id,
          taskId,
          ...(unit.change === undefined ? {} : { outcomeId: unit.change }),
        })
      }
    }
  }
  for (const obligation of derived) {
    if (!records.has(obligation.id)) records.set(obligation.id, obligation)
  }
  return [...records.values()]
}

export function executionChildFingerprint(child: Omit<ExecutionChild, 'fingerprint'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        childId: child.childId,
        parentPlanKey: child.parentPlanKey,
        parentHeadingFingerprint: child.parentHeadingFingerprint,
        partitionRevision: child.partitionRevision,
        taskIds: [...child.taskIds].sort(),
        deliverableSubsets: [...child.deliverableSubsets].sort(),
        paths: [...child.paths].sort(),
        mode: child.mode,
      }),
    )
    .digest('hex')
    .slice(0, 16)
}

export function createExecutionChild(input: Omit<ExecutionChild, 'fingerprint'>): ExecutionChild {
  return { ...input, fingerprint: executionChildFingerprint(input) }
}

// ---------------------------------------------------------------------------
// Bounded read-only assessment route and request
// ---------------------------------------------------------------------------

export interface AssessmentRestrictions {
  readonly childDelegation: 'allowed' | 'forbidden'
  /** False when only implementation delegation is forbidden; assessment still uses Flash. */
  readonly implementationDelegationAllowed?: boolean
  readonly providerAvailable?: (provider: string) => boolean
}

export interface FlashAssessmentRoute {
  readonly kind: 'flash_subagent'
  readonly targetId: typeof ASSESSMENT_ROUTE_TARGET
  readonly provider: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly agentOptions?: Readonly<Record<string, unknown>>
  readonly readOnly: true
  readonly reviewAuthority: false
  readonly bounds: typeof ASSESSMENT_BOUNDS
}

export interface LeadAssessmentRoute {
  readonly kind: 'lead_read_only'
  readonly targetId: 'lead'
  readonly readOnly: true
  readonly reviewAuthority: false
  readonly bounds: typeof ASSESSMENT_BOUNDS
}

export type AssessmentRoute = FlashAssessmentRoute | LeadAssessmentRoute

export type AssessmentRouteDecision =
  | { readonly ok: true; readonly route: AssessmentRoute }
  | { readonly ok: false; readonly error: AssessmentError }

export function resolveAssessmentRoute(
  reviewers: ReviewerMap,
  restrictions: AssessmentRestrictions,
  executionId?: string,
): AssessmentRouteDecision {
  if (restrictions.childDelegation === 'forbidden') {
    return {
      ok: true,
      route: {
        kind: 'lead_read_only',
        targetId: 'lead',
        readOnly: true,
        reviewAuthority: false,
        bounds: ASSESSMENT_BOUNDS,
      },
    }
  }
  const resolved = resolveReviewer(reviewers, ASSESSMENT_ROUTE_TARGET)
  if (!resolved.ok) {
    return {
      ok: false,
      error: assessmentError('CAPABILITY_UNAVAILABLE', resolved.error, {
        executionId: executionId ?? null,
        retryable: true,
        details: {
          target: ASSESSMENT_ROUTE_TARGET,
          recovery: {
            action: 'configure_reviewers_flash',
            message:
              'Configure reviewers.flash for bounded read-only assessment; do not substitute the lead or Codex reviewer.',
            maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
            retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
          },
        },
      }),
    }
  }
  const reviewer = resolved.reviewer
  if (restrictions.providerAvailable?.(reviewer.provider) === false) {
    return {
      ok: false,
      error: assessmentError(
        'CAPABILITY_UNAVAILABLE',
        `assessment provider "${reviewer.provider}" is unavailable; reviewers.flash requires a bounded read-only child`,
        {
          executionId: executionId ?? null,
          retryable: true,
          details: {
            target: ASSESSMENT_ROUTE_TARGET,
            provider: reviewer.provider,
            recovery: {
              action: 'restore_assessment_provider',
              message:
                'Restore the configured reviewers.flash provider; no silent fallback is permitted.',
              maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
              retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
            },
          },
        },
      ),
    }
  }
  const agentOptions = reviewer.agentOptions
  const effectiveModel =
    reviewer.model ?? (typeof agentOptions?.model === 'string' ? agentOptions.model : undefined)
  const effectiveReasoningEffort =
    reviewer.reasoningEffort ??
    (typeof agentOptions?.reasoningEffort === 'string' ? agentOptions.reasoningEffort : undefined)
  return {
    ok: true,
    route: {
      kind: 'flash_subagent',
      targetId: ASSESSMENT_ROUTE_TARGET,
      provider: reviewer.provider,
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(effectiveReasoningEffort === undefined
        ? {}
        : { reasoningEffort: effectiveReasoningEffort }),
      ...(agentOptions === undefined ? {} : { agentOptions: { ...agentOptions } }),
      readOnly: true,
      reviewAuthority: false,
      bounds: ASSESSMENT_BOUNDS,
    },
  }
}

export type MandatoryReviewDecision =
  | { readonly required: false; readonly status: 'not_required' }
  | {
      readonly required: true
      readonly status: 'available'
      readonly route: 'child_reviewer' | 'authenticated_alternative'
    }
  | {
      readonly required: true
      readonly status: 'blocked'
      readonly code: 'OWNER_DECISION_REQUIRED'
      readonly message: string
      readonly requiresOwner: true
      readonly noChildStarted: true
    }

export function resolveMandatoryReview(input: {
  readonly required: boolean
  readonly restrictions: Pick<AssessmentRestrictions, 'childDelegation'>
  readonly authenticatedResolution?: boolean
}): MandatoryReviewDecision {
  if (!input.required) return { required: false, status: 'not_required' }
  if (input.restrictions.childDelegation === 'allowed') {
    return { required: true, status: 'available', route: 'child_reviewer' }
  }
  if (input.authenticatedResolution === true) {
    return { required: true, status: 'available', route: 'authenticated_alternative' }
  }
  return {
    required: true,
    status: 'blocked',
    code: 'OWNER_DECISION_REQUIRED',
    message:
      'independent review requires a child while every child is forbidden; authenticated owner resolution is required',
    requiresOwner: true,
    noChildStarted: true,
  }
}

export interface AssessmentRequest {
  readonly executionId: string
  readonly assessmentId: string
  readonly inputDigest: string
  readonly scopeRevision: number
  readonly triggerIds: readonly string[]
  readonly obligations: readonly string[]
  readonly settledObligations: readonly string[]
  readonly route: AssessmentRoute
  readonly prompt: string
  readonly payload: string
  readonly readOnly: true
  readonly reviewAuthority: false
  readonly bounds: typeof ASSESSMENT_BOUNDS
}

export function buildAssessmentRequest(
  context: AssessmentContext,
  routeDecision: AssessmentRouteDecision,
):
  | { readonly ok: true; readonly request: AssessmentRequest }
  | { readonly ok: false; readonly error: AssessmentError } {
  if (!routeDecision.ok) return { ok: false, error: routeDecision.error }
  const inventory = acceptedObligations(
    context.authorization,
    context.units,
    context.derivedObligations ?? [],
  )
  const settled = new Set(context.settledObligations ?? [])
  const boundedPayload = {
    executionId: context.executionId,
    scopeRevision: context.authorization.scopeRevision,
    assessmentId: context.assessmentId,
    inputDigest: context.inputDigest,
    triggers: context.capturedTriggers.map((trigger) => ({
      triggerId: trigger.triggerId,
      kind: trigger.kind,
      observedAt: trigger.observedAt,
    })),
    outcomes: context.authorization.outcomes.map((outcome) => ({
      id: outcome.id,
      description: outcome.description.slice(0, 160),
    })),
    units: context.units.map((unit) => ({
      id: unit.id,
      ...(unit.change === undefined ? {} : { change: unit.change }),
      tasks: unit.tasks,
      paths: unit.paths,
    })),
    obligations: inventory.map((obligation) => ({
      id: obligation.id,
      kind: obligation.kind,
      ...(obligation.description === undefined
        ? {}
        : { description: obligation.description.slice(0, 160) }),
      remaining: !settled.has(obligation.id),
    })),
    lanes: (context.lanes ?? []).map((lane) => ({
      id: lane.id,
      unitId: lane.unitId,
      state: lane.state,
      mode: lane.mode,
      taskCoverage: lane.taskCoverage,
      paths: lane.paths,
      dependencies: lane.dependencies,
      ...(lane.child === undefined
        ? {}
        : { child: { childId: lane.child.childId, taskIds: lane.child.taskIds } }),
    })),
    assignments: (context.assignments ?? []).map((attempt) => ({
      assignmentId: attempt.assignmentId,
      laneId: attempt.laneId,
      attemptState: attempt.attemptState,
      ...(attempt.confirmedAt === undefined ? {} : { confirmedAt: attempt.confirmedAt }),
    })),
    ...(context.observations === undefined ? {} : { observations: context.observations }),
  }
  const payload = JSON.stringify(boundedPayload)
  const prompt = [
    'You are a bounded read-only whole-scope assessment worker for continuous execution.',
    'Do not edit files, run mutating commands, or grant approvals. You have no review authority.',
    'Examine every accepted outcome, task and unfinished obligation. Return one AssessmentResult JSON object.',
    'For every remaining obligation give an independently assignable route, an active verified assignment, a concrete constraint with a release condition, or an explicit uncovered gap.',
    'Do not justify serial work by repeating a heading, citing a plan, or saying slots are busy.',
    'Input evidence:',
    payload,
  ].join('\n')
  if (prompt.length > ASSESSMENT_BOUNDS.maxInputCharacters) {
    return {
      ok: false,
      error: assessmentError(
        'INPUT_TOO_LARGE',
        `assessment input ${String(prompt.length)} exceeds bound ${String(ASSESSMENT_BOUNDS.maxInputCharacters)}`,
        {
          executionId: context.executionId,
          retryable: false,
          details: {
            length: prompt.length,
            maxInputCharacters: ASSESSMENT_BOUNDS.maxInputCharacters,
          },
        },
      ),
    }
  }
  return {
    ok: true,
    request: {
      executionId: context.executionId,
      assessmentId: context.assessmentId,
      inputDigest: context.inputDigest,
      scopeRevision: context.authorization.scopeRevision,
      triggerIds: context.capturedTriggers.map((trigger) => trigger.triggerId),
      obligations: inventory.map((obligation) => obligation.id),
      settledObligations: [...settled].filter((id) => inventory.some((item) => item.id === id)),
      route: routeDecision.route,
      prompt,
      payload,
      readOnly: true,
      reviewAuthority: false,
      bounds: ASSESSMENT_BOUNDS,
    },
  }
}

export interface AssessmentRunSuccess {
  readonly ok: true
  readonly result: unknown
  readonly attempts: number
  readonly elapsedMs: number
  readonly route: AssessmentRoute
}

export interface AssessmentRunFailure {
  readonly ok: false
  readonly error: AssessmentError
  readonly attempts: number
  readonly elapsedMs: number
  readonly route: AssessmentRoute
  readonly boundedRecovery: {
    readonly action: string
    readonly maxAttempts: number
    readonly retryAfterMs: number
  }
}

export type AssessmentRunOutcome = AssessmentRunSuccess | AssessmentRunFailure

/** Exact launch request handed to the real subagent adapter boundary. */
export interface AssessmentRunnerRequest {
  readonly provider: string
  readonly prompt: string
  readonly label: string
  readonly delivery: 'caller'
  readonly readOnly: true
  readonly reviewAuthority: false
  readonly bounds: typeof ASSESSMENT_BOUNDS
  readonly model?: string
  readonly reasoningEffort?: string
  readonly agentOptions?: Readonly<Record<string, unknown>>
}

export interface AssessmentRunnerResult {
  readonly completed: boolean
  readonly result?: unknown
  readonly text?: string
  readonly error?: string
}

export interface AssessmentRunner {
  run(request: AssessmentRunnerRequest, signal?: AbortSignal): Promise<AssessmentRunnerResult>
}

/** Build the read-only launch request without dropping effective provider options. */
export function buildAssessmentLaunch(request: AssessmentRequest): AssessmentRunnerRequest {
  if (request.route.kind !== 'flash_subagent') {
    throw new Error('bounded assessment launch requires a configured Flash subagent route')
  }
  const route = request.route
  if (route.targetId !== ASSESSMENT_ROUTE_TARGET || route.provider.trim() === '') {
    throw new Error('bounded assessment launch requires the configured reviewers.flash provider')
  }
  if (
    request.readOnly !== true ||
    request.reviewAuthority !== false ||
    route.readOnly !== true ||
    route.reviewAuthority !== false
  ) {
    throw new Error('bounded assessment launch must remain read-only with no review authority')
  }
  const agentOptions = route.agentOptions === undefined ? undefined : { ...route.agentOptions }
  const effectiveModel =
    route.model ?? (typeof agentOptions?.model === 'string' ? agentOptions.model : undefined)
  const effectiveReasoningEffort =
    route.reasoningEffort ??
    (typeof agentOptions?.reasoningEffort === 'string' ? agentOptions.reasoningEffort : undefined)
  return {
    provider: route.provider,
    prompt: request.prompt,
    label: `workflows assessment ${request.assessmentId}`.slice(0, 120),
    delivery: 'caller',
    readOnly: true,
    reviewAuthority: false,
    bounds: request.bounds,
    ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
    ...(effectiveReasoningEffort === undefined
      ? {}
      : { reasoningEffort: effectiveReasoningEffort }),
    ...(agentOptions === undefined ? {} : { agentOptions }),
  }
}

function assessmentLaunchFailure(
  request: AssessmentRequest,
  message: string,
  action: string,
): AssessmentRunFailure {
  const error = assessmentError('CAPABILITY_UNAVAILABLE', message, {
    executionId: request.executionId,
    retryable: true,
    details: {
      target: ASSESSMENT_ROUTE_TARGET,
      recovery: {
        action,
        message,
        maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
        retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
      },
    },
  })
  return {
    ok: false,
    error,
    attempts: 0,
    elapsedMs: 0,
    route: request.route,
    boundedRecovery: {
      action,
      maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
      retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
    },
  }
}

/**
 * Run one bounded planner with timeout, retry and output caps. A slow planner
 * returns a structured failure; it never delays other ready work.
 */
export async function runBoundedAssessment(options: {
  readonly request: AssessmentRequest
  readonly run: (request: AssessmentRequest, signal: AbortSignal) => Promise<unknown>
  readonly signal?: AbortSignal
  /** Test seam; defaults to the route bound. */
  readonly timeoutMs?: number
  readonly retryDelayMs?: number
}): Promise<AssessmentRunOutcome> {
  const started = Date.now()
  const timeoutMs = options.timeoutMs ?? options.request.bounds.timeoutMs
  const retryDelayMs = options.retryDelayMs ?? options.request.bounds.retryDelayMs
  const externallyAborted = (): boolean => options.signal?.aborted === true
  let attempts = 0
  let lastError: AssessmentError | null = null
  while (attempts < options.request.bounds.maxAttempts) {
    attempts += 1
    if (externallyAborted()) {
      lastError = assessmentError('EXECUTION_STOPPED', 'assessment was stopped before dispatch', {
        executionId: options.request.executionId,
        retryable: false,
      })
      break
    }
    const controller = new AbortController()
    const abortExternal = (): void => controller.abort()
    options.signal?.addEventListener('abort', abortExternal, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          reject(new Error('assessment timed out'))
        }, timeoutMs)
      })
      const value = await Promise.race([
        Promise.resolve().then(() => options.run(options.request, controller.signal)),
        timeout,
      ])
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', abortExternal)
      const serialized = ((): string => {
        try {
          return JSON.stringify(value) ?? ''
        } catch {
          return ''
        }
      })()
      if (new TextEncoder().encode(serialized).length > options.request.bounds.maxOutputBytes) {
        return {
          ok: false,
          error: assessmentError(
            'OUTPUT_TOO_LARGE',
            `assessment output exceeds ${String(options.request.bounds.maxOutputBytes)} bytes`,
            {
              executionId: options.request.executionId,
              retryable: false,
              details: { maxOutputBytes: options.request.bounds.maxOutputBytes },
            },
          ),
          attempts,
          elapsedMs: Date.now() - started,
          route: options.request.route,
          boundedRecovery: {
            action: 'shrink_assessment_output',
            maxAttempts: options.request.bounds.maxAttempts,
            retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
          },
        }
      }
      return {
        ok: true,
        result: value,
        attempts,
        elapsedMs: Date.now() - started,
        route: options.request.route,
      }
    } catch (error) {
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', abortExternal)
      if (externallyAborted()) {
        lastError = assessmentError(
          'EXECUTION_STOPPED',
          'assessment was stopped during execution',
          {
            executionId: options.request.executionId,
            retryable: false,
          },
        )
        break
      }
      lastError = timedOut
        ? assessmentError('TIMEOUT', `assessment exceeded ${String(timeoutMs)}ms`, {
            executionId: options.request.executionId,
            retryable: true,
            details: { timeoutMs, route: options.request.route.targetId },
          })
        : typeof error === 'object' &&
            error !== null &&
            (error as { name?: unknown }).name === 'ConfigError'
          ? assessmentError(
              'CAPABILITY_UNAVAILABLE',
              `assessment route is unavailable: ${error instanceof Error ? error.message : String(error)}`,
              {
                executionId: options.request.executionId,
                retryable: true,
                details: { route: options.request.route.targetId },
              },
            )
          : assessmentError('INVALID_RESULT', `assessment planner failed: ${String(error)}`, {
              executionId: options.request.executionId,
              retryable: true,
              details: { route: options.request.route.targetId },
            })
      if (attempts < options.request.bounds.maxAttempts && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      }
    }
  }
  const error =
    lastError ??
    assessmentError('INVALID_RESULT', 'assessment produced no result', {
      executionId: options.request.executionId,
      retryable: true,
    })
  return {
    ok: false,
    error,
    attempts,
    elapsedMs: Date.now() - started,
    route: options.request.route,
    boundedRecovery: {
      action:
        error.code === 'OUTPUT_TOO_LARGE' ? 'shrink_assessment_output' : 'retry_bounded_assessment',
      maxAttempts: options.request.bounds.maxAttempts,
      retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
    },
  }
}

/**
 * Run the bounded assessment through the real subagent adapter boundary,
 * preserving the effective Flash provider/options and the read-only bounds.
 */
export async function runAssessmentWithRunner(options: {
  readonly request: AssessmentRequest
  readonly runner: AssessmentRunner
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly retryDelayMs?: number
}): Promise<AssessmentRunOutcome> {
  let launch: AssessmentRunnerRequest
  try {
    launch = buildAssessmentLaunch(options.request)
  } catch (error) {
    return assessmentLaunchFailure(
      options.request,
      error instanceof Error ? error.message : String(error),
      'configure_reviewers_flash',
    )
  }
  return runBoundedAssessment({
    request: options.request,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.retryDelayMs === undefined ? {} : { retryDelayMs: options.retryDelayMs }),
    run: async (request, signal) => {
      const current = buildAssessmentLaunch(request)
      if (
        current.provider !== launch.provider ||
        current.model !== launch.model ||
        current.reasoningEffort !== launch.reasoningEffort ||
        JSON.stringify(current.agentOptions ?? {}) !== JSON.stringify(launch.agentOptions ?? {})
      ) {
        throw new Error('assessment launch route changed after request construction')
      }
      const child = await options.runner.run(current, signal)
      if (child.completed !== true) {
        throw new Error(child.error ?? 'assessment worker stopped without completing')
      }
      if (child.result !== undefined) return child.result
      if (child.text !== undefined) return child.text
      return null
    },
  })
}

// ---------------------------------------------------------------------------
// Execution-child partition validation
// ---------------------------------------------------------------------------

export interface PartitionParent {
  readonly planKey: string
  readonly parentLaneId?: string
  readonly headingFingerprint: string
  readonly unfinishedTaskIds: readonly string[]
  readonly requiredDeliverables?: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  readonly state?: ExecutionLane['state']
  readonly hasActiveAssignment?: boolean
}

export interface VerifiedRelinquishment {
  readonly laneId: string
  readonly verifiedAt: number
  readonly revision: string
  readonly releasedTaskIds: readonly string[]
  readonly releasedPaths: readonly string[]
  readonly executionId?: string
  readonly scopeRevision?: number
  readonly attemptId?: string
  readonly generation?: number
  readonly fingerprint?: string
}

export interface PartitionIssue {
  readonly code: AssessmentIssueCode
  readonly childId?: string
  readonly obligationId?: string
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface RejectedPartition {
  readonly childId: string
  readonly issues: readonly PartitionIssue[]
}

export interface ExecutionPartitionInput {
  readonly executionId: string
  readonly scopeRevision: number
  readonly parent: PartitionParent
  readonly proposed: readonly ExecutionChild[]
  readonly dependencies?: Readonly<Record<string, readonly string[]>>
  readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>
  readonly sharedOutputPaths?: readonly string[]
  readonly allowedPaths?: readonly string[]
  readonly existingLanes?: readonly ExecutionLane[]
  readonly assignments?: readonly AssignmentAttempt[]
  readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[]
  readonly knownTargets?: readonly string[]
}

export interface ExecutionPartitionOutcome {
  readonly ok: boolean
  readonly accepted: readonly ExecutionChild[]
  readonly rejected: readonly RejectedPartition[]
  readonly issues: readonly PartitionIssue[]
  readonly ordering: readonly ConflictOrder[]
  readonly uncoveredTaskIds: readonly string[]
  readonly missingDeliverables: readonly string[]
}

const ACTIVE_WRITER_STATES = new Set<ExecutionLane['state']>([
  'reserved',
  'preparing',
  'starting',
  'running',
  'awaiting_review',
  'needs_correction',
  'awaiting_integration',
  'recovering',
])

const ASSIGNABLE_ROUTE_STATES = new Set<ExecutionLane['state']>([
  'planned',
  'ready',
  'capacity_wait',
])

const EXECUTING_STATES = new Set<ExecutionLane['state']>([
  'reserved',
  'preparing',
  'starting',
  'running',
  'awaiting_review',
  'needs_correction',
  'awaiting_integration',
  'recovering',
])

function pathCoveredByAny(path: string, scopes: readonly string[]): boolean {
  return scopes.some((scope) => isPathWithin(path, scope))
}

function issue(
  code: AssessmentIssueCode,
  message: string,
  extra: Omit<PartitionIssue, 'code' | 'message'> = {},
): PartitionIssue {
  return { code, message, ...extra }
}

function validateChildShape(
  child: ExecutionChild,
  parent: PartitionParent,
  existingLaneIds: ReadonlySet<string>,
): PartitionIssue[] {
  const issues: PartitionIssue[] = []
  const childId = typeof child.childId === 'string' ? child.childId : ''
  if (
    !Array.isArray(child.taskIds) ||
    !Array.isArray(child.deliverableSubsets) ||
    !Array.isArray(child.paths) ||
    child.taskIds.some((task) => typeof task !== 'string' || task.length === 0) ||
    child.deliverableSubsets.some((item) => typeof item !== 'string' || item.length === 0) ||
    child.paths.some((path) => typeof path !== 'string')
  ) {
    issues.push(issue('INVALID_PARTITION', `child ${childId} has malformed arrays`, { childId }))
    return issues
  }
  if (
    childId.length === 0 ||
    childId.length > 64 ||
    !LANE_ID.test(childId) ||
    childId === parent.parentLaneId ||
    childId === parent.planKey
  ) {
    issues.push(
      issue(
        'INVALID_CHILD_ID',
        `child id "${childId}" must be a distinct bounded lane identifier`,
        { childId },
      ),
    )
  }
  if (child.parentPlanKey !== parent.planKey) {
    issues.push(
      issue(
        'INVALID_PARTITION',
        `child ${childId} parent plan key ${child.parentPlanKey} does not match ${parent.planKey}`,
        { childId },
      ),
    )
  }
  if (child.parentHeadingFingerprint !== parent.headingFingerprint) {
    issues.push(
      issue(
        'INVALID_FINGERPRINT',
        `child ${childId} heading fingerprint does not match parent ${parent.planKey}`,
        { childId },
      ),
    )
  }
  if (!Number.isSafeInteger(child.partitionRevision) || child.partitionRevision < 1) {
    issues.push(
      issue('INVALID_PARTITION', `child ${childId} has an invalid partition revision`, {
        childId,
      }),
    )
  }
  if (child.mode !== 'read' && child.mode !== 'write') {
    issues.push(issue('INVALID_PARTITION', `child ${childId} has an invalid mode`, { childId }))
  }
  if (parent.mode === 'read' && child.mode === 'write') {
    issues.push(
      issue('INVALID_PARTITION', `child ${childId} widens a read parent into write mode`, {
        childId,
      }),
    )
  }
  if (child.fingerprint !== executionChildFingerprint(child)) {
    issues.push(
      issue('INVALID_FINGERPRINT', `child ${childId} fingerprint does not match its partition`, {
        childId,
      }),
    )
  }
  if (
    existingLaneIds.has(childId) &&
    childId !== parent.parentLaneId &&
    childId !== parent.planKey
  ) {
    issues.push(
      issue('DUPLICATE_CHILD_ID', `child id ${childId} already names an existing lane`, {
        childId,
      }),
    )
  }
  if (typeof child.fingerprint !== 'string' || child.fingerprint.length === 0) {
    issues.push(
      issue('INVALID_FINGERPRINT', `child ${childId} is missing a fingerprint`, { childId }),
    )
  }
  if (new Set(child.taskIds).size !== child.taskIds.length) {
    issues.push(issue('INVALID_PARTITION', `child ${childId} lists duplicate tasks`, { childId }))
  }
  if (new Set(child.deliverableSubsets).size !== child.deliverableSubsets.length) {
    issues.push(
      issue('INVALID_PARTITION', `child ${childId} lists duplicate deliverable subsets`, {
        childId,
      }),
    )
  }
  if (child.taskIds.length === 0 && child.deliverableSubsets.length === 0) {
    issues.push(
      issue('INVALID_PARTITION', `child ${childId} covers no task or deliverable subset`, {
        childId,
      }),
    )
  }
  const parentTasks = new Set(parent.unfinishedTaskIds)
  for (const taskId of child.taskIds) {
    if (!parentTasks.has(taskId)) {
      issues.push(
        issue(
          'UNKNOWN_TASK',
          `child ${childId} covers task ${taskId} outside unfinished parent scope`,
          {
            childId,
            details: { taskId },
          },
        ),
      )
    }
  }
  const required = parent.requiredDeliverables
  if (required !== undefined) {
    const allowedDeliverables = new Set(required)
    for (const deliverable of child.deliverableSubsets) {
      if (!allowedDeliverables.has(deliverable)) {
        issues.push(
          issue(
            'INVALID_PARTITION',
            `child ${childId} deliverable subset ${deliverable} is outside required scope`,
            { childId, details: { deliverable } },
          ),
        )
      }
    }
  }
  for (const path of child.paths) {
    if (!isCanonicalRepoPath(path)) {
      issues.push(
        issue('INVALID_PATH', `child ${childId} path "${path}" is not canonical`, { childId }),
      )
      continue
    }
    if (parent.paths.length > 0 && !pathCoveredByAny(path, parent.paths)) {
      issues.push(
        issue('PATH_NOT_AUTHORIZED', `child ${childId} path "${path}" is outside parent scope`, {
          childId,
          details: { path },
        }),
      )
    }
  }
  return issues
}

function activeParentWriter(input: ExecutionPartitionInput, parentLaneId: string): boolean {
  if (input.parent.hasActiveAssignment === true) return true
  if (input.parent.state !== undefined && ACTIVE_WRITER_STATES.has(input.parent.state)) return true
  const lane = input.existingLanes?.find((item) => item.id === parentLaneId)
  if (lane !== undefined && ACTIVE_WRITER_STATES.has(lane.state)) return true
  return (
    input.assignments?.some(
      (attempt) =>
        attempt.executionId === input.executionId &&
        attempt.laneId === parentLaneId &&
        attempt.attemptState === 'confirmed' &&
        attempt.endedAt === undefined,
    ) === true
  )
}

function validRelinquishment(
  input: ExecutionPartitionInput,
  parentLaneId: string,
  parent: PartitionParent,
): VerifiedRelinquishment | undefined {
  const releasedTaskIds = new Set(parent.unfinishedTaskIds)
  const activeAttempts = (input.assignments ?? []).filter(
    (attempt) =>
      attempt.executionId === input.executionId &&
      attempt.laneId === parentLaneId &&
      attempt.endedAt === undefined &&
      (attempt.attemptState === 'confirmed' ||
        attempt.attemptState === 'intent' ||
        attempt.attemptState === 'submitted' ||
        attempt.attemptState === 'accepted'),
  )
  const currentLane = input.existingLanes?.find((lane) => lane.id === parentLaneId)
  return input.verifiedRelinquishments?.find((item) => {
    if (
      item.laneId !== parentLaneId ||
      !Number.isFinite(item.verifiedAt) ||
      typeof item.revision !== 'string' ||
      item.revision.length === 0 ||
      item.executionId !== input.executionId ||
      item.scopeRevision !== input.scopeRevision ||
      typeof item.attemptId !== 'string' ||
      item.attemptId.length === 0 ||
      typeof item.generation !== 'number' ||
      !Number.isSafeInteger(item.generation) ||
      typeof item.fingerprint !== 'string' ||
      item.fingerprint.length === 0
    ) {
      return false
    }
    if (![...releasedTaskIds].every((taskId) => item.releasedTaskIds.includes(taskId))) {
      return false
    }
    if (
      parent.paths.length > 0 &&
      !parent.paths.every((path) => pathCoveredByAny(path, item.releasedPaths))
    ) {
      return false
    }
    if (activeAttempts.length > 0) {
      const current = activeAttempts.find(
        (attempt) =>
          attempt.assignmentId === item.attemptId &&
          attempt.generation === item.generation &&
          attempt.fingerprint === item.fingerprint,
      )
      if (current === undefined) return false
      const startedAt = current.startedAt ?? current.confirmedAt
      if (startedAt === undefined || item.verifiedAt < startedAt) return false
      if (currentLane !== undefined && currentLane.fingerprint !== current.fingerprint) {
        return false
      }
      return true
    }
    if (
      currentLane !== undefined &&
      currentLane.fingerprint !== undefined &&
      item.fingerprint !== currentLane.fingerprint
    ) {
      return false
    }
    return true
  })
}

/**
 * Validate a proposed execution-child partition: membership, fingerprints,
 * task/deliverable coverage, write boundaries, shared outputs, prerequisites
 * and safe relinquishment. Invalid children are withheld while valid siblings
 * remain accepted and eligible.
 */
export function validateExecutionPartition(
  input: ExecutionPartitionInput,
): ExecutionPartitionOutcome {
  const parent = input.parent
  const parentLaneId = parent.parentLaneId ?? parent.planKey
  const proposed = [...input.proposed]
  const proposedIds = new Set(proposed.map((child) => child.childId))
  const existingLaneIds = new Set((input.existingLanes ?? []).map((lane) => lane.id))
  const issuesByChild = new Map<string, PartitionIssue[]>()
  const wholeIssues: PartitionIssue[] = []

  const addIssue = (childId: string, value: PartitionIssue): void => {
    const list = issuesByChild.get(childId) ?? []
    list.push(value)
    issuesByChild.set(childId, list)
  }

  if (proposedIds.size !== proposed.length) {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const child of proposed) {
      if (seen.has(child.childId)) duplicates.add(child.childId)
      seen.add(child.childId)
    }
    for (const child of proposed) {
      if (duplicates.has(child.childId)) {
        addIssue(
          child.childId,
          issue('DUPLICATE_CHILD_ID', `duplicate proposed child id ${child.childId}`, {
            childId: child.childId,
          }),
        )
      }
    }
  }

  const knownTargets = new Set<string>([
    ...proposedIds,
    ...existingLaneIds,
    parentLaneId,
    parent.planKey,
    ...(input.knownTargets ?? []),
  ])

  for (const child of proposed) {
    const childId = typeof child.childId === 'string' ? child.childId : String(child.childId)
    for (const item of validateChildShape(child, parent, existingLaneIds)) {
      addIssue(childId, { ...item, childId: item.childId ?? childId })
    }
    for (const path of child.paths ?? []) {
      if (
        input.allowedPaths !== undefined &&
        input.allowedPaths.length > 0 &&
        isCanonicalRepoPath(path) &&
        !pathCoveredByAny(path, input.allowedPaths)
      ) {
        addIssue(
          childId,
          issue('PATH_NOT_AUTHORIZED', `child ${childId} path "${path}" is not authorized`, {
            childId,
            details: { path },
          }),
        )
      }
    }
    const dependencies = input.dependencies?.[childId] ?? []
    for (const target of dependencies) {
      if (typeof target !== 'string' || target.length === 0 || !knownTargets.has(target)) {
        addIssue(
          childId,
          issue(
            'UNKNOWN_PREREQUISITE',
            `child ${childId} names unknown prerequisite "${String(target)}"`,
            { childId, details: { target } },
          ),
        )
      }
    }
  }

  if (
    activeParentWriter(input, parentLaneId) &&
    validRelinquishment(input, parentLaneId, parent) === undefined
  ) {
    if (proposed.length === 0) {
      wholeIssues.push(
        issue(
          'RELINQUISHMENT_REQUIRED',
          `parent lane ${parentLaneId} still holds active write ownership; verified relinquishment is required`,
          { details: { parentLaneId } },
        ),
      )
    } else {
      for (const child of proposed) {
        addIssue(
          child.childId,
          issue(
            'RELINQUISHMENT_REQUIRED',
            `parent lane ${parentLaneId} still holds active write ownership; verified relinquishment is required before child ${child.childId}`,
            { childId: child.childId, details: { parentLaneId } },
          ),
        )
      }
    }
  }

  const edges: Record<string, string[]> = {}
  for (const child of proposed) {
    edges[child.childId] = (input.dependencies?.[child.childId] ?? []).filter((target) =>
      proposedIds.has(target),
    )
  }
  const childCycles = findDependencyCycles(edges)
  for (const cycle of childCycles) {
    for (const childId of cycle) {
      addIssue(
        childId,
        issue('DEPENDENCY_CYCLE', `child ${childId} is in dependency cycle ${cycle.join(', ')}`, {
          childId,
          details: { cycle },
        }),
      )
    }
  }

  // Task coverage and deliverable splits.
  const deliverableOwners = new Map<string, string>()
  for (const child of proposed) {
    for (const deliverable of child.deliverableSubsets ?? []) {
      const owner = deliverableOwners.get(deliverable)
      if (owner !== undefined && owner !== child.childId) {
        addIssue(
          child.childId,
          issue(
            'DUPLICATE_TASK_COVERAGE',
            `deliverable ${deliverable} is assigned to both ${owner} and ${child.childId}`,
            { childId: child.childId, details: { deliverable, owner } },
          ),
        )
      } else {
        deliverableOwners.set(deliverable, child.childId)
      }
    }
  }
  for (const taskId of parent.unfinishedTaskIds) {
    const covering = proposed.filter((child) => (child.taskIds ?? []).includes(taskId))
    if (covering.length === 0) {
      wholeIssues.push(
        issue('INCOMPLETE_PARTITION', `unfinished task ${taskId} is not covered by any child`, {
          details: { taskId },
        }),
      )
      continue
    }
    if (covering.length > 1) {
      const deliverableSets = covering.map((child) => new Set(child.deliverableSubsets ?? []))
      const validSplit = covering.every((child, index) => {
        if ((child.deliverableSubsets ?? []).length === 0) return false
        return deliverableSets.every(
          (other, otherIndex) =>
            otherIndex === index ||
            [...(child.deliverableSubsets ?? [])].every((item) => !other.has(item)),
        )
      })
      if (!validSplit) {
        for (const child of covering) {
          addIssue(
            child.childId,
            issue(
              'DUPLICATE_TASK_COVERAGE',
              `task ${taskId} is covered by several children without disjoint deliverable subsets`,
              { childId: child.childId, details: { taskId } },
            ),
          )
        }
      }
    }
  }
  // Conflicting write claims need an explicit ordering edge; shared outputs need an owner or serialization.
  const openChildren = (): ExecutionChild[] =>
    proposed.filter((child) => (issuesByChild.get(child.childId) ?? []).length === 0)
  let candidates = openChildren()
  const deps = input.dependencies ?? {}

  const sharedKeys = [
    ...new Set([
      ...Object.keys(input.sharedOutputs ?? {}).map((key) => normalizeRepoPath(key)),
      ...(input.sharedOutputPaths ?? []).map((key) => normalizeRepoPath(key)),
    ]),
  ]
  for (const sharedPath of sharedKeys) {
    const policy = Object.entries(input.sharedOutputs ?? {}).find(
      ([key]) => normalizeRepoPath(key) === sharedPath,
    )?.[1]
    const touching = candidates.filter((child) =>
      child.paths.some((path) => pathsOverlap(path, sharedPath)),
    )
    if (touching.length === 0) continue
    if (policy === undefined) {
      for (const child of touching) {
        addIssue(
          child.childId,
          issue(
            'SHARED_OUTPUT_CONFLICT',
            `shared output ${sharedPath} requires explicit ownership or serialized integration`,
            { childId: child.childId, details: { path: sharedPath } },
          ),
        )
      }
      continue
    }
    if ('ownerChildId' in policy) {
      for (const child of touching) {
        if (child.childId !== policy.ownerChildId) {
          addIssue(
            child.childId,
            issue(
              'SHARED_OUTPUT_CONFLICT',
              `shared output ${sharedPath} is owned by ${policy.ownerChildId}, not ${child.childId}`,
              { childId: child.childId, details: { path: sharedPath, owner: policy.ownerChildId } },
            ),
          )
        }
      }
      continue
    }
    if (touching.length > 1) {
      const closure = new Map<string, Set<string>>()
      for (const child of touching) {
        const reachable = new Set<string>()
        const walk = (laneId: string, path: Set<string>): void => {
          for (const target of deps[laneId] ?? []) {
            if (path.has(target)) continue
            reachable.add(target)
            path.add(target)
            walk(target, path)
            path.delete(target)
          }
        }
        walk(child.childId, new Set([child.childId]))
        closure.set(child.childId, reachable)
      }
      const unordered = touching.filter((child) =>
        touching.some(
          (other) =>
            other.childId !== child.childId &&
            closure.get(child.childId)?.has(other.childId) !== true &&
            closure.get(other.childId)?.has(child.childId) !== true,
        ),
      )
      for (const child of unordered) {
        addIssue(
          child.childId,
          issue(
            'SHARED_OUTPUT_CONFLICT',
            `shared output ${sharedPath} needs serialized integration ordering for ${child.childId}`,
            { childId: child.childId, details: { path: sharedPath } },
          ),
        )
      }
    }
  }
  candidates = openChildren()
  const writeClaims: PathClaim[] = candidates.map((child) => ({
    laneId: child.childId,
    paths: child.paths,
    mode: child.mode,
  }))
  const conflictAnalysis = analyzeWriteConflicts(writeClaims, deps)
  for (const conflict of conflictAnalysis.conflicts) {
    for (const laneId of conflict.lanes) {
      addIssue(
        laneId,
        issue(
          'WRITE_CONFLICT',
          `overlapping write path "${conflict.path}" with ${conflict.lanes.filter((id) => id !== laneId).join(', ')} requires dependency ordering or consolidation`,
          { childId: laneId, details: { path: conflict.path, lanes: conflict.lanes } },
        ),
      )
    }
  }
  candidates = openChildren()

  const accepted = candidates
  const acceptedDeliverables = new Set(accepted.flatMap((child) => child.deliverableSubsets ?? []))
  const missingDeliverables = (parent.requiredDeliverables ?? []).filter(
    (deliverable) => !acceptedDeliverables.has(deliverable),
  )
  if (missingDeliverables.length > 0) {
    wholeIssues.push(
      issue(
        'INCOMPLETE_PARTITION',
        `required deliverables are not covered by accepted children: ${missingDeliverables.join(', ')}`,
        { details: { missingDeliverables } },
      ),
    )
  }
  const acceptedIds = new Set(accepted.map((child) => child.childId))
  const ordering = conflictAnalysis.ordered.filter(
    (entry) => acceptedIds.has(entry.before) && acceptedIds.has(entry.after),
  )
  const rejected: RejectedPartition[] = []
  for (const child of proposed) {
    const childIssues = issuesByChild.get(child.childId)
    if (childIssues !== undefined && childIssues.length > 0) {
      rejected.push({ childId: child.childId, issues: childIssues })
    }
  }
  const uncoveredTaskIds = parent.unfinishedTaskIds.filter(
    (taskId) => !accepted.some((child) => child.taskIds.includes(taskId)),
  )
  return {
    ok:
      rejected.length === 0 &&
      wholeIssues.length === 0 &&
      uncoveredTaskIds.length === 0 &&
      missingDeliverables.length === 0,
    accepted,
    rejected,
    issues: wholeIssues,
    ordering,
    uncoveredTaskIds,
    missingDeliverables,
  }
}

export interface ProposedPartitionContext {
  readonly executionId: string
  readonly scopeRevision: number
  readonly authorization: AuthorizationRecord
  readonly units: readonly ExecutableUnit[]
  readonly settledObligations?: readonly string[]
  readonly lanes?: readonly ExecutionLane[]
  readonly assignments?: readonly AssignmentAttempt[]
  readonly partitionDependencies?: Readonly<Record<string, readonly string[]>>
  readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>
  readonly sharedOutputPaths?: readonly string[]
  readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[]
  readonly partitionParents?: Readonly<Record<string, PartitionParent>>
  readonly knownTargets?: readonly string[]
  readonly proposed: readonly ExecutionChild[]
}

export interface ProposedPartitionsOutcome {
  readonly accepted: readonly ExecutionChild[]
  readonly rejected: readonly RejectedPartition[]
  readonly ordering: readonly ConflictOrder[]
  readonly issues: readonly PartitionIssue[]
  readonly missingDeliverables: readonly MissingDeliverable[]
}

export interface MissingDeliverable {
  readonly parentPlanKey: string
  readonly deliverable: string
}

function unitForPlanKey(
  units: readonly ExecutableUnit[],
  parentPlanKey: string,
): ExecutableUnit | undefined {
  const change = parentPlanKey.split('#')[0] ?? parentPlanKey
  return units.find((unit) => unit.change === change || unit.id === change)
}

/** Validate proposed partitions independently per parent plan lane. */
export function validateProposedPartitions(
  context: ProposedPartitionContext,
): ProposedPartitionsOutcome {
  const groups = new Map<string, ExecutionChild[]>()
  for (const child of context.proposed) {
    const key =
      typeof child.parentPlanKey === 'string' ? child.parentPlanKey : String(child.parentPlanKey)
    const list = groups.get(key) ?? []
    list.push(child)
    groups.set(key, list)
  }
  const accepted: ExecutionChild[] = []
  const rejectedById = new Map<string, PartitionIssue[]>()
  const issues: PartitionIssue[] = []
  const ordering: ConflictOrder[] = []
  const missingDeliverables: MissingDeliverable[] = []
  const relinquishedLaneIds = new Set<string>()
  const allProposedIds = new Set(
    context.proposed.map((child) =>
      typeof child.childId === 'string' ? child.childId : String(child.childId),
    ),
  )
  const knownTargets = [...new Set([...(context.knownTargets ?? []), ...allProposedIds])]
  for (const [parentPlanKey, children] of [...groups.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const parent = context.partitionParents?.[parentPlanKey]
    if (parent === undefined) {
      const unknown = issue(
        'INVALID_PARTITION',
        `no verified partition parent matches plan key ${parentPlanKey}`,
        { details: { parentPlanKey } },
      )
      issues.push(unknown)
      for (const child of children) {
        rejectedById.set(child.childId, [unknown])
      }
      continue
    }
    const existingParentLane = context.lanes?.find(
      (lane) => lane.id === (parent.parentLaneId ?? parent.planKey),
    )
    const parentIssue =
      parent.planKey !== parentPlanKey
        ? issue(
            'INVALID_PARTITION',
            `partition parent key ${parent.planKey} does not match requested plan key ${parentPlanKey}`,
            { details: { parentPlanKey, parentKey: parent.planKey } },
          )
        : parent.headingFingerprint.trim().length === 0 ||
            (existingParentLane?.child !== undefined &&
              existingParentLane.child.parentHeadingFingerprint !== parent.headingFingerprint)
          ? issue(
              'INVALID_FINGERPRINT',
              `partition parent ${parentPlanKey} heading fingerprint is not current`,
              { details: { parentPlanKey } },
            )
          : undefined
    if (parentIssue !== undefined) {
      issues.push(parentIssue)
      for (const child of children) {
        rejectedById.set(child.childId, [parentIssue])
      }
      continue
    }
    const unit = unitForPlanKey(context.units, parentPlanKey)
    const allowedPaths =
      unit === undefined
        ? undefined
        : (context.authorization.allowedPaths[unit.id] ??
          context.authorization.allowedPaths[unit.change ?? unit.id] ??
          unit.paths)
    const partitionInput: ExecutionPartitionInput = {
      executionId: context.executionId,
      scopeRevision: context.scopeRevision,
      parent,
      proposed: children,
      ...(context.partitionDependencies === undefined
        ? {}
        : { dependencies: context.partitionDependencies }),
      ...(context.sharedOutputs === undefined ? {} : { sharedOutputs: context.sharedOutputs }),
      ...(context.sharedOutputPaths === undefined
        ? {}
        : { sharedOutputPaths: context.sharedOutputPaths }),
      ...(allowedPaths === undefined ? {} : { allowedPaths }),
      ...(context.lanes === undefined ? {} : { existingLanes: context.lanes }),
      ...(context.assignments === undefined ? {} : { assignments: context.assignments }),
      ...(context.verifiedRelinquishments === undefined
        ? {}
        : { verifiedRelinquishments: context.verifiedRelinquishments }),
      ...(knownTargets.length === 0 ? {} : { knownTargets }),
    }
    const parentLaneId = parent.parentLaneId ?? parent.planKey
    if (
      activeParentWriter(partitionInput, parentLaneId) &&
      validRelinquishment(partitionInput, parentLaneId, parent) !== undefined
    ) {
      relinquishedLaneIds.add(parentLaneId)
    }
    const outcome = validateExecutionPartition(partitionInput)
    accepted.push(...outcome.accepted)
    for (const rejected of outcome.rejected) {
      rejectedById.set(rejected.childId, [...rejected.issues])
    }
    issues.push(...outcome.issues)
    ordering.push(...outcome.ordering)
    for (const deliverable of outcome.missingDeliverables) {
      missingDeliverables.push({ parentPlanKey, deliverable })
    }
  }

  const acceptedById = new Map(accepted.map((child) => [child.childId, child]))
  const deps: Record<string, readonly string[]> = { ...(context.partitionDependencies ?? {}) }
  const externalClaims: PathClaim[] = []
  for (const lane of context.lanes ?? []) {
    if (lane.executionId !== context.executionId || lane.mode !== 'write') continue
    if (!ACTIVE_WRITER_STATES.has(lane.state)) continue
    if (relinquishedLaneIds.has(lane.id) || acceptedById.has(lane.id)) continue
    externalClaims.push({ laneId: lane.id, paths: lane.paths, mode: lane.mode })
    if (deps[lane.id] === undefined && lane.dependencies.length > 0) {
      deps[lane.id] = lane.dependencies
    }
  }
  const mergedClaims: PathClaim[] = [
    ...accepted.map((child) => ({
      laneId: child.childId,
      paths: child.paths,
      mode: child.mode,
    })),
    ...externalClaims,
  ]
  const crossAnalysis = analyzeWriteConflicts(mergedClaims, deps)
  const crossRejected = new Set<string>()
  for (const conflict of crossAnalysis.conflicts) {
    for (const laneId of conflict.lanes) {
      if (!acceptedById.has(laneId)) continue
      crossRejected.add(laneId)
      const list = rejectedById.get(laneId) ?? []
      list.push(
        issue(
          'WRITE_CONFLICT',
          `overlapping write path "${conflict.path}" with ${conflict.lanes.filter((id) => id !== laneId).join(', ')} requires dependency ordering or consolidation`,
          { childId: laneId, details: { path: conflict.path, lanes: conflict.lanes } },
        ),
      )
      rejectedById.set(laneId, list)
    }
  }
  const finalAccepted = accepted.filter((child) => !crossRejected.has(child.childId))
  const finalAcceptedIds = new Set(finalAccepted.map((child) => child.childId))
  const externalIds = new Set(externalClaims.map((claim) => claim.laneId))
  const orderingKeys = new Set(
    ordering.map((entry) => `${entry.before}\0${entry.after}\0${entry.path}`),
  )
  for (const entry of crossAnalysis.ordered) {
    const sides = [entry.before, entry.after]
    if (!sides.some((id) => finalAcceptedIds.has(id))) continue
    if (!sides.every((id) => finalAcceptedIds.has(id) || externalIds.has(id))) continue
    const key = `${entry.before}\0${entry.after}\0${entry.path}`
    if (orderingKeys.has(key)) continue
    orderingKeys.add(key)
    ordering.push(entry)
  }
  const rejected: RejectedPartition[] = []
  for (const child of context.proposed) {
    const childIssues = rejectedById.get(child.childId)
    if (childIssues !== undefined && childIssues.length > 0) {
      if (!rejected.some((item) => item.childId === child.childId)) {
        rejected.push({ childId: child.childId, issues: childIssues })
      }
    }
  }
  return {
    accepted: finalAccepted,
    rejected,
    ordering,
    issues,
    missingDeliverables,
  }
}

// ---------------------------------------------------------------------------
// Whole-scope assessment validation
// ---------------------------------------------------------------------------

export interface AssessmentContext {
  readonly executionId: string
  readonly authorization: AuthorizationRecord
  readonly units: readonly ExecutableUnit[]
  readonly inputDigest: string
  readonly assessmentId: string
  /** Current scope revision; defaults to the authorization revision. */
  readonly scopeRevision?: number
  readonly capturedTriggers: readonly AssessmentTrigger[]
  readonly derivedObligations?: readonly ObligationRecord[]
  readonly settledObligations?: readonly string[]
  readonly lanes?: readonly ExecutionLane[]
  readonly assignments?: readonly AssignmentAttempt[]
  readonly partitionDependencies?: Readonly<Record<string, readonly string[]>>
  readonly sharedOutputs?: Readonly<Record<string, SharedOutputPolicy>>
  readonly sharedOutputPaths?: readonly string[]
  readonly verifiedRelinquishments?: readonly VerifiedRelinquishment[]
  readonly partitionParents?: Readonly<Record<string, PartitionParent>>
  readonly knownTargets?: readonly string[]
  readonly planHeadings?: readonly string[]
  readonly observations?: unknown
}

export interface AssessmentCoverageGap {
  readonly obligationId: string
  readonly reason: string
  readonly source: 'uncovered' | 'rejected_partition' | 'missing_deliverable'
  readonly deliverable?: string
  readonly parentPlanKey?: string
}

export interface AssessmentValidationSuccess {
  readonly ok: true
  readonly assessment: AssessmentResult
  readonly acceptedPartitions: readonly ExecutionChild[]
  readonly rejectedPartitions: readonly RejectedPartition[]
  readonly ordering: readonly ConflictOrder[]
  readonly coverageGaps: readonly AssessmentCoverageGap[]
  readonly complete: boolean
  readonly remainingObligationIds: readonly string[]
  readonly examinedObligationIds: readonly string[]
  readonly coverageRatio: number
  readonly missingDeliverables: readonly string[]
}

export interface AssessmentValidationFailure {
  readonly ok: false
  readonly error: AssessmentError
}

export type AssessmentValidationOutcome = AssessmentValidationSuccess | AssessmentValidationFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function assessmentShapeIssue(value: unknown): string | null {
  if (!isRecord(value)) return 'result must be an object'
  if (typeof value.assessmentId !== 'string' || value.assessmentId.length === 0) {
    return 'assessmentId must be a non-empty string'
  }
  if (!isStringArray(value.triggerIds)) return 'triggerIds must be a string array'
  if (typeof value.scopeRevision !== 'number' || !Number.isSafeInteger(value.scopeRevision)) {
    return 'scopeRevision must be an integer'
  }
  if (typeof value.inputDigest !== 'string') return 'inputDigest must be a string'
  if (!isStringArray(value.coveredObligations)) return 'coveredObligations must be a string array'
  if (!Array.isArray(value.proposedPartitions)) return 'proposedPartitions must be an array'
  for (const child of value.proposedPartitions) {
    if (
      !isRecord(child) ||
      typeof child.childId !== 'string' ||
      typeof child.parentPlanKey !== 'string' ||
      typeof child.parentHeadingFingerprint !== 'string' ||
      typeof child.partitionRevision !== 'number' ||
      !isStringArray(child.taskIds) ||
      !isStringArray(child.deliverableSubsets) ||
      !isStringArray(child.paths) ||
      (child.mode !== 'read' && child.mode !== 'write') ||
      typeof child.fingerprint !== 'string'
    ) {
      return 'proposedPartitions entries require child identity, arrays, mode and fingerprint'
    }
  }
  if (!Array.isArray(value.retainedConstraints)) return 'retainedConstraints must be an array'
  for (const constraint of value.retainedConstraints) {
    if (
      !isRecord(constraint) ||
      typeof constraint.obligationId !== 'string' ||
      typeof constraint.reason !== 'string' ||
      typeof constraint.releaseCondition !== 'string'
    ) {
      return 'retainedConstraints entries require obligationId, reason and releaseCondition'
    }
  }
  if (!isStringArray(value.alternatives)) return 'alternatives must be a string array'
  if (!Array.isArray(value.bottlenecks)) return 'bottlenecks must be an array'
  if (!isStringArray(value.actions)) return 'actions must be a string array'
  if (!isStringArray(value.releaseConditions)) return 'releaseConditions must be a string array'
  if (!isStringArray(value.uncovered)) return 'uncovered must be a string array'
  if (
    value.nextReviewAt !== null &&
    (typeof value.nextReviewAt !== 'number' || !Number.isFinite(value.nextReviewAt))
  ) {
    return 'nextReviewAt must be a finite number or null'
  }
  if (
    value.suspension !== undefined &&
    value.suspension !== 'owner_decision' &&
    value.suspension !== 'external_wait'
  ) {
    return 'suspension must be owner_decision or external_wait'
  }
  if (value.suspension !== undefined && value.nextReviewAt !== null) {
    return 'nextReviewAt must be null while suspended'
  }
  return null
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
}

function unsupportedSerialClaim(
  reason: string,
  releaseCondition: string,
  obligation: ObligationRecord,
  context: AssessmentContext,
): boolean {
  const normalized = normalizeText(reason)
  if (normalized.length === 0) return true
  if (normalized === normalizeText(obligation.id)) return true
  if (
    obligation.description !== undefined &&
    normalized === normalizeText(obligation.description)
  ) {
    return true
  }
  if (obligation.taskId !== undefined && normalized === normalizeText(obligation.taskId))
    return true
  for (const heading of context.planHeadings ?? []) {
    if (normalized === normalizeText(heading)) return true
  }
  const serial =
    /\b(sequential|sequentially|serial|serially|one at a time|in sequence|no parallel(?:ism)?|not parallelizable|not splittable|not divisible|indivisible|cannot be split|cannot split|must run in order)\b/u
  if (serial.test(normalized)) return true
  const planReference =
    /\b(heading|existing plan|current plan|same plan|declared sequential|declared serial|as the plan says|plan declares|existing lane says)\b/u
  if (planReference.test(normalized)) return true
  const busyPool =
    /\b(?:all|every|each)\s+(?:of\s+)?(?:the\s+)?(?:(?:[\w-]+|\d+)\s+){0,2}(?:slots?|lanes?|workers?|writers?|agents?|children|subagents?|capacity|headroom|resources?|pool)\s+(?:are|is|remain|remains|stay|stays)?\s*(?:(?:currently|now|already|all|fully|completely)\s*)*(?:busy|occupied|full|saturated|in use|exhausted|at capacity|unavailable)\b|\b(?:no|zero)\s+(?:free\s+|available\s+|idle\s+)?(?:slots?|capacity|headroom|workers?|writers?|agents?|children|subagents?|resources?)\b|\b(?:pool|capacity|slots?|workers?|writers?|agents?|children|subagents?|resources?)\s+(?:are|is|remain|remains)?\s*(?:(?:currently|now|already|all|fully|completely)\s*)*(?:full|busy|saturated|exhausted|occupied|unavailable)\b|\b(?:resource|capacity)\s+(?:constraint|limit|unavailable|exhausted|saturated)\b|\bwaiting\s+(?:for|on)\s+(?:a\s+|an\s+|the\s+|free\s+|available\s+)*(?:slots?|capacity|headroom|workers?|writers?|agents?|children|subagents?|resources?|pool)\b|\bbusy pool\b/u
  if (busyPool.test(normalized)) return true
  const genericRelease =
    /^(when free|when possible|later|none|n\/a|tbd|when slots free|when capacity available|when there is capacity)$/u
  const genericCapacityRelease =
    /^(?:when|once|after|if)\s+(?:(?:a|an|the|some|any)\s+)?(?:(?:free|available|idle)\s+)?(?:(?:slot|slots|capacity|headroom|worker|workers|writer|writers|agent|agents|child|children|subagent|subagents|resource|resources|pool)(?:\s+(?:is|are|becomes?|be|gets?|frees?|freed|released|available|free|open|up))*|there\s+is\s+(?:a\s+)?(?:free\s+)?(?:slot|capacity|headroom))(?:\s+(?:free|available|open|up))?$/u
  if (
    releaseCondition.trim().length === 0 ||
    genericRelease.test(normalizeText(releaseCondition)) ||
    genericCapacityRelease.test(normalizeText(releaseCondition))
  ) {
    return true
  }
  return false
}

function parseUncoveredObligation(
  entry: string,
  inventoryIds: ReadonlySet<string>,
): { obligationId: string; reason: string } | null {
  const orderedIds = [...inventoryIds].sort((left, right) => right.length - left.length)
  for (const id of orderedIds) {
    if (entry === id) return { obligationId: id, reason: '' }
    if (entry.startsWith(`${id}:`) || entry.startsWith(`${id} `) || entry.startsWith(`${id} -`)) {
      return {
        obligationId: id,
        reason: entry
          .slice(id.length)
          .replace(/^[:\s-]+/u, '')
          .trim(),
      }
    }
  }
  return null
}

function confirmedAttemptForLane(
  context: AssessmentContext,
  lane: ExecutionLane,
): AssignmentAttempt | undefined {
  for (const attempt of context.assignments ?? []) {
    if (attempt.executionId !== context.executionId) continue
    if (attempt.laneId !== lane.id) continue
    if (attempt.generation !== context.authorization.generation) continue
    if (attempt.attemptState !== 'confirmed') continue
    if (attempt.endedAt !== undefined) continue
    if (attempt.fingerprint !== lane.fingerprint) continue
    if (typeof attempt.confirmedAt !== 'number' || !Number.isFinite(attempt.confirmedAt)) {
      continue
    }
    if (attempt.startedAt !== undefined && attempt.confirmedAt < attempt.startedAt) continue
    return attempt
  }
  return undefined
}

function obligationCoveredByLane(
  obligation: ObligationRecord,
  lane: ExecutionLane,
  units: readonly ExecutableUnit[],
  inventoryIds: ReadonlySet<string>,
): boolean {
  const coverageEntries = [
    ...lane.taskCoverage,
    ...(lane.child === undefined ? [] : lane.child.taskIds),
  ]
  if (coverageEntries.includes(obligation.id)) return true
  if (obligation.kind === 'task') {
    if (coverageEntries.includes(obligation.taskId ?? '')) {
      const unit = units.find((item) => item.id === obligation.unitId)
      const change = unit?.change ?? unit?.id
      if (
        lane.unitId === obligation.unitId ||
        (change !== undefined && lane.id.startsWith(`${change}#`)) ||
        lane.child?.parentPlanKey.startsWith(`${change ?? ''}#`) === true
      ) {
        return true
      }
    }
    return false
  }
  if (obligation.kind === 'outcome') {
    return (
      lane.unitId === obligation.outcomeId || coverageEntries.includes(obligation.outcomeId ?? '')
    )
  }
  if (obligation.kind === 'derived') {
    return inventoryIds.has(obligation.id) && coverageEntries.includes(obligation.id)
  }
  return false
}

/**
 * Independently validate an assessment result against the accepted outcome
 * inventory, frozen trigger capture, revision/input identity and partition
 * rules. Stale, partial or unsupported conclusions never clear review debt.
 */
export function validateAssessmentResult(
  context: AssessmentContext,
  value: unknown,
): AssessmentValidationOutcome {
  const shapeIssue = assessmentShapeIssue(value)
  if (shapeIssue !== null) {
    return {
      ok: false,
      error: assessmentError('INVALID_ASSESSMENT', shapeIssue, {
        executionId: context.executionId,
        retryable: true,
      }),
    }
  }
  const result = value as AssessmentResult
  const authorization = context.authorization
  const executionId = context.executionId
  if (
    result.scopeRevision !== authorization.scopeRevision ||
    result.scopeRevision !== contextScopeRevision(context)
  ) {
    return {
      ok: false,
      error: assessmentError(
        'STALE_REVISION',
        `assessment revision ${String(result.scopeRevision)} does not match current scope revision ${String(authorization.scopeRevision)}`,
        {
          executionId,
          details: {
            assessmentRevision: result.scopeRevision,
            currentRevision: authorization.scopeRevision,
          },
        },
      ),
    }
  }
  if (result.inputDigest !== context.inputDigest) {
    return {
      ok: false,
      error: assessmentError(
        'STALE_INPUT',
        'assessment input digest does not match the frozen assessment snapshot',
        {
          executionId,
          retryable: true,
          details: { resultDigest: result.inputDigest, currentDigest: context.inputDigest },
        },
      ),
    }
  }
  if (result.assessmentId !== context.assessmentId) {
    return {
      ok: false,
      error: assessmentError(
        'STALE_INPUT',
        `assessment ${result.assessmentId} does not match the current attempt ${context.assessmentId}`,
        {
          executionId,
          retryable: true,
          details: {
            resultAssessmentId: result.assessmentId,
            expectedAssessmentId: context.assessmentId,
          },
        },
      ),
    }
  }
  const captured = new Map<string, AssessmentTrigger>()
  for (const trigger of context.capturedTriggers) {
    if (trigger.executionId !== executionId) {
      return {
        ok: false,
        error: assessmentError(
          'STALE_INPUT',
          `captured trigger ${trigger.triggerId} belongs to another execution`,
          {
            executionId,
            details: {
              triggerId: trigger.triggerId,
              triggerExecutionId: trigger.executionId,
            },
          },
        ),
      }
    }
    if (trigger.scopeRevision !== authorization.scopeRevision) {
      return {
        ok: false,
        error: assessmentError(
          'STALE_REVISION',
          `captured trigger ${trigger.triggerId} belongs to superseded scope revision ${String(trigger.scopeRevision)}`,
          { executionId, details: { triggerId: trigger.triggerId } },
        ),
      }
    }
    if (captured.has(trigger.triggerId)) {
      return {
        ok: false,
        error: assessmentError(
          'INVALID_ASSESSMENT',
          `captured triggers repeat identity ${trigger.triggerId}`,
          { executionId, details: { triggerId: trigger.triggerId } },
        ),
      }
    }
    captured.set(trigger.triggerId, trigger)
  }
  const resultTriggerIds = new Set(result.triggerIds)
  if (resultTriggerIds.size !== result.triggerIds.length) {
    return {
      ok: false,
      error: assessmentError('PARTIAL_COVERAGE', 'assessment repeats trigger identities', {
        executionId,
        details: { triggerIds: result.triggerIds },
      }),
    }
  }
  const missingTriggers = [...captured.keys()].filter((id) => !resultTriggerIds.has(id))
  const extraTriggers = result.triggerIds.filter((id) => !captured.has(id))
  if (missingTriggers.length > 0) {
    return {
      ok: false,
      error: assessmentError(
        'PARTIAL_COVERAGE',
        `assessment does not cover captured triggers: ${missingTriggers.join(', ')}`,
        { executionId, details: { missingTriggers } },
      ),
    }
  }
  if (extraTriggers.length > 0) {
    return {
      ok: false,
      error: assessmentError(
        'STALE_INPUT',
        `assessment includes triggers outside the frozen capture: ${extraTriggers.join(', ')}`,
        { executionId, details: { extraTriggers } },
      ),
    }
  }

  const inventory = acceptedObligations(
    authorization,
    context.units,
    context.derivedObligations ?? [],
  )
  const inventoryById = new Map(inventory.map((item) => [item.id, item]))
  const inventoryIds = new Set(inventoryById.keys())
  const coveredSet = new Set(result.coveredObligations)
  const missingObligations = [...inventoryIds].filter((id) => !coveredSet.has(id))
  const unknownObligations = result.coveredObligations.filter((id) => !inventoryIds.has(id))
  if (missingObligations.length > 0 || unknownObligations.length > 0) {
    return {
      ok: false,
      error: assessmentError(
        'PARTIAL_COVERAGE',
        missingObligations.length > 0
          ? `assessment omits accepted obligations: ${missingObligations.slice(0, 20).join(', ')}`
          : `assessment names unknown obligations: ${unknownObligations.slice(0, 20).join(', ')}`,
        {
          executionId,
          details: {
            missingObligations: missingObligations.slice(0, 50),
            unknownObligations: unknownObligations.slice(0, 50),
          },
        },
      ),
    }
  }

  const settled = new Set((context.settledObligations ?? []).filter((id) => inventoryIds.has(id)))
  const remaining = inventory.filter((item) => !settled.has(item.id))

  // Constraints must be concrete, supported and target remaining obligations.
  const validConstraints = new Map<string, string>()
  const serialClaims: { obligationId: string; reason: string }[] = []
  for (const constraint of result.retainedConstraints) {
    const obligation = inventoryById.get(constraint.obligationId)
    if (obligation === undefined) {
      return {
        ok: false,
        error: assessmentError(
          'UNCOVERED_WORK',
          `retained constraint names unknown obligation ${constraint.obligationId}`,
          { executionId, details: { obligationId: constraint.obligationId } },
        ),
      }
    }
    if (
      unsupportedSerialClaim(constraint.reason, constraint.releaseCondition, obligation, context)
    ) {
      serialClaims.push({ obligationId: constraint.obligationId, reason: constraint.reason })
      continue
    }
    if (!validConstraints.has(constraint.obligationId)) {
      validConstraints.set(constraint.obligationId, constraint.releaseCondition)
    }
  }
  if (serialClaims.length > 0) {
    return {
      ok: false,
      error: assessmentError(
        'UNSUPPORTED_SERIAL_CLAIM',
        `assessment retains unsupported serial or capacity explanation for ${serialClaims.map((item) => item.obligationId).join(', ')}`,
        {
          executionId,
          details: { claims: serialClaims.slice(0, 20) },
        },
      ),
    }
  }
  for (const [obligationId] of validConstraints) {
    if (!remaining.some((item) => item.id === obligationId)) {
      return {
        ok: false,
        error: assessmentError(
          'STALE_INPUT',
          `retained constraint targets settled or already handled obligation ${obligationId}`,
          { executionId, details: { obligationId } },
        ),
      }
    }
  }

  // Validate proposed partitions independently.
  const partitions = validateProposedPartitions({
    executionId,
    scopeRevision: authorization.scopeRevision,
    authorization,
    units: context.units,
    ...(context.settledObligations === undefined
      ? {}
      : { settledObligations: context.settledObligations }),
    ...(context.lanes === undefined ? {} : { lanes: context.lanes }),
    ...(context.assignments === undefined ? {} : { assignments: context.assignments }),
    ...(context.partitionDependencies === undefined
      ? {}
      : { partitionDependencies: context.partitionDependencies }),
    ...(context.sharedOutputs === undefined ? {} : { sharedOutputs: context.sharedOutputs }),
    ...(context.sharedOutputPaths === undefined
      ? {}
      : { sharedOutputPaths: context.sharedOutputPaths }),
    ...(context.verifiedRelinquishments === undefined
      ? {}
      : { verifiedRelinquishments: context.verifiedRelinquishments }),
    ...(context.partitionParents === undefined
      ? {}
      : { partitionParents: context.partitionParents }),
    ...(context.knownTargets === undefined ? {} : { knownTargets: context.knownTargets }),
    proposed: result.proposedPartitions,
  })

  const acceptedChildren = partitions.accepted

  const coveredIds = new Set<string>()
  for (const child of acceptedChildren) {
    const unit = unitForPlanKey(context.units, child.parentPlanKey)
    for (const taskId of child.taskIds) {
      if (inventoryIds.has(taskId)) coveredIds.add(taskId)
      if (unit !== undefined) {
        const id = taskObligationId(unit.id, taskId)
        if (inventoryIds.has(id)) coveredIds.add(id)
      }
    }
    for (const deliverable of child.deliverableSubsets) {
      for (const candidate of [deliverable, outcomeObligationId(deliverable)]) {
        if (inventoryIds.has(candidate) && inventoryById.get(candidate)?.kind === 'outcome') {
          coveredIds.add(candidate)
        }
      }
    }
  }

  for (const lane of context.lanes ?? []) {
    if (lane.executionId !== executionId) continue
    const isAssignableRoute = ASSIGNABLE_ROUTE_STATES.has(lane.state)
    const isExecuting = EXECUTING_STATES.has(lane.state)
    const hasConfirmed = confirmedAttemptForLane(context, lane) !== undefined
    if (!isAssignableRoute && !(isExecuting && hasConfirmed)) continue
    if (isAssignableRoute && isExecuting) continue
    for (const obligation of remaining) {
      if (confirmedIdsCanCover(obligation, lane, context.units, inventoryIds)) {
        coveredIds.add(obligation.id)
      }
    }
  }

  const explicitGaps: AssessmentCoverageGap[] = []
  const explicitGapIds = new Set<string>()
  for (const entry of result.uncovered) {
    const parsed = parseUncoveredObligation(entry, inventoryIds)
    if (parsed === null) {
      return {
        ok: false,
        error: assessmentError(
          'UNCOVERED_WORK',
          `uncovered entry does not name a known obligation: ${entry.slice(0, 160)}`,
          { executionId, details: { entry: entry.slice(0, 160) } },
        ),
      }
    }
    if (parsed.reason.length === 0) {
      return {
        ok: false,
        error: assessmentError(
          'UNCOVERED_WORK',
          `uncovered entry for ${parsed.obligationId} must include a reason`,
          { executionId, details: { obligationId: parsed.obligationId } },
        ),
      }
    }
    explicitGapIds.add(parsed.obligationId)
    explicitGaps.push({
      obligationId: parsed.obligationId,
      reason: parsed.reason,
      source: 'uncovered',
    })
  }

  const rejectedGaps: AssessmentCoverageGap[] = []
  const rejectedGapIds = new Set<string>()
  for (const rejected of partitions.rejected) {
    const child = result.proposedPartitions.find((item) => item.childId === rejected.childId)
    if (child === undefined) continue
    const unit = unitForPlanKey(context.units, child.parentPlanKey)
    const codes = [...new Set(rejected.issues.map((item) => item.code))].join(', ')
    for (const taskId of child.taskIds) {
      const id = unit === undefined ? taskId : taskObligationId(unit.id, taskId)
      if (!inventoryIds.has(id)) continue
      rejectedGapIds.add(id)
      rejectedGaps.push({
        obligationId: id,
        reason: `partition ${rejected.childId} withheld (${codes})`,
        source: 'rejected_partition',
      })
    }
    if (unit !== undefined) {
      for (const outcome of authorization.outcomes) {
        if (unit.id === outcome.id || unit.change === outcome.id) {
          const id = outcomeObligationId(outcome.id)
          if (inventoryIds.has(id)) rejectedGapIds.add(id)
        }
      }
    }
  }

  // Outcome obligations follow their linked unit's task obligations.
  const accounted = new Set<string>([
    ...coveredIds,
    ...validConstraints.keys(),
    ...explicitGapIds,
    ...rejectedGapIds,
  ])
  let changed = true
  while (changed) {
    changed = false
    for (const obligation of remaining) {
      if (obligation.kind !== 'outcome' || accounted.has(obligation.id)) continue
      const outcomeId = obligation.outcomeId ?? ''
      const linkedUnits = context.units.filter(
        (unit) => unit.id === outcomeId || unit.change === outcomeId,
      )
      if (linkedUnits.length === 0) continue
      const linkedTasks = linkedUnits.flatMap((unit) =>
        unit.tasks.map((taskId) => taskObligationId(unit.id, taskId)),
      )
      if (linkedTasks.length === 0) continue
      if (linkedTasks.every((id) => accounted.has(id))) {
        accounted.add(obligation.id)
        coveredIds.add(obligation.id)
        changed = true
      }
    }
  }

  const unaccounted = remaining.filter((obligation) => !accounted.has(obligation.id))
  if (unaccounted.length > 0) {
    const claimsEmpty =
      result.proposedPartitions.length === 0 &&
      result.retainedConstraints.length === 0 &&
      result.uncovered.length === 0 &&
      partitions.rejected.length === 0
    return {
      ok: false,
      error: claimsEmpty
        ? assessmentError(
            'EMPTY_REMAINDER_UNPROVEN',
            `assessment claims an empty remainder while obligations remain incomplete: ${unaccounted
              .slice(0, 20)
              .map((item) => item.id)
              .join(', ')}`,
            {
              executionId,
              details: { remainingObligations: unaccounted.slice(0, 50).map((item) => item.id) },
            },
          )
        : assessmentError(
            'UNCOVERED_WORK',
            `assessment leaves unfinished obligations without route, assignment, constraint or gap: ${unaccounted
              .slice(0, 20)
              .map((item) => item.id)
              .join(', ')}`,
            {
              executionId,
              details: { unaccountedObligations: unaccounted.slice(0, 50).map((item) => item.id) },
            },
          ),
    }
  }

  const missingDeliverablesByKey = new Map<string, MissingDeliverable>()
  for (const [planKey, parent] of Object.entries(context.partitionParents ?? {})) {
    if (parent.planKey !== planKey || parent.requiredDeliverables === undefined) continue
    const covered = new Set(
      acceptedChildren
        .filter((child) => child.parentPlanKey === planKey)
        .flatMap((child) => child.deliverableSubsets),
    )
    for (const deliverable of parent.requiredDeliverables) {
      if (covered.has(deliverable)) continue
      missingDeliverablesByKey.set(`${planKey}\u0000${deliverable}`, {
        parentPlanKey: planKey,
        deliverable,
      })
    }
  }
  for (const missing of partitions.missingDeliverables) {
    missingDeliverablesByKey.set(`${missing.parentPlanKey}\u0000${missing.deliverable}`, missing)
  }
  const missingDeliverableGaps: AssessmentCoverageGap[] = []
  const missingDeliverables: string[] = []
  for (const missing of missingDeliverablesByKey.values()) {
    if (!missingDeliverables.includes(missing.deliverable)) {
      missingDeliverables.push(missing.deliverable)
    }
    const outcomeId = [missing.deliverable, outcomeObligationId(missing.deliverable)].find(
      (id) => inventoryById.get(id)?.kind === 'outcome',
    )
    missingDeliverableGaps.push({
      obligationId: outcomeId ?? `deliverable:${missing.parentPlanKey}:${missing.deliverable}`,
      reason: `required deliverable ${missing.deliverable} of partition parent ${missing.parentPlanKey} is not covered by an accepted child`,
      source: 'missing_deliverable',
      deliverable: missing.deliverable,
      parentPlanKey: missing.parentPlanKey,
    })
  }

  const gapsById = new Map<string, AssessmentCoverageGap>()
  for (const gap of [...explicitGaps, ...rejectedGaps, ...missingDeliverableGaps]) {
    if (coveredIds.has(gap.obligationId) && gap.source === 'rejected_partition') {
      continue
    }
    if (!gapsById.has(gap.obligationId)) gapsById.set(gap.obligationId, gap)
  }
  for (const obligationId of [...gapsById.keys()]) {
    if (gapsById.get(obligationId)?.source === 'missing_deliverable') continue
    const obligation = inventoryById.get(obligationId)
    if (obligation?.kind !== 'outcome') continue
    if (coveredIds.has(obligationId)) gapsById.delete(obligationId)
    else if (!remaining.some((item) => item.id === obligationId)) gapsById.delete(obligationId)
  }
  const coverageGaps = [...gapsById.values()]

  return {
    ok: true,
    assessment: result,
    acceptedPartitions: acceptedChildren,
    rejectedPartitions: partitions.rejected,
    ordering: partitions.ordering,
    coverageGaps,
    complete: coverageGaps.length === 0,
    remainingObligationIds: remaining.map((item) => item.id),
    examinedObligationIds: [...inventoryIds],
    coverageRatio: inventory.length === 0 ? 1 : coveredSet.size / inventory.length,
    missingDeliverables,
  }
}

function contextScopeRevision(context: AssessmentContext): number {
  return context.scopeRevision ?? context.authorization.scopeRevision
}

function confirmedIdsCanCover(
  obligation: ObligationRecord,
  lane: ExecutionLane,
  units: readonly ExecutableUnit[],
  inventoryIds: ReadonlySet<string>,
): boolean {
  return obligationCoveredByLane(obligation, lane, units, inventoryIds)
}

/** Synchronous empty-remainder assessment: no planner is started. */
export function recordEmptyRemainderAssessment(
  context: AssessmentContext,
):
  | { readonly ok: true; readonly assessment: AssessmentResult }
  | { readonly ok: false; readonly error: AssessmentError } {
  const authorization = context.authorization
  if (contextScopeRevision(context) !== authorization.scopeRevision) {
    return {
      ok: false,
      error: assessmentError('STALE_REVISION', 'context revision does not match authorization', {
        executionId: context.executionId,
      }),
    }
  }
  const inventory = acceptedObligations(
    authorization,
    context.units,
    context.derivedObligations ?? [],
  )
  const inventoryIds = new Set(inventory.map((item) => item.id))
  const settled = new Set((context.settledObligations ?? []).filter((id) => inventoryIds.has(id)))
  const remaining = inventory.filter((item) => !settled.has(item.id))
  if (remaining.length > 0) {
    return {
      ok: false,
      error: assessmentError(
        'EMPTY_REMAINDER_UNPROVEN',
        `completed reconciliation still has unfinished obligations: ${remaining
          .slice(0, 20)
          .map((item) => item.id)
          .join(', ')}`,
        {
          executionId: context.executionId,
          retryable: false,
          details: { remainingObligations: remaining.slice(0, 50).map((item) => item.id) },
        },
      ),
    }
  }
  const seenTriggerIds = new Set<string>()
  for (const trigger of context.capturedTriggers) {
    if (trigger.executionId !== context.executionId) {
      return {
        ok: false,
        error: assessmentError(
          'STALE_INPUT',
          `captured trigger ${trigger.triggerId} belongs to another execution`,
          {
            executionId: context.executionId,
            details: { triggerId: trigger.triggerId, triggerExecutionId: trigger.executionId },
          },
        ),
      }
    }
    if (trigger.scopeRevision !== authorization.scopeRevision) {
      return {
        ok: false,
        error: assessmentError(
          'STALE_REVISION',
          `captured trigger ${trigger.triggerId} belongs to superseded scope revision`,
          { executionId: context.executionId, details: { triggerId: trigger.triggerId } },
        ),
      }
    }
    if (seenTriggerIds.has(trigger.triggerId)) {
      return {
        ok: false,
        error: assessmentError(
          'INVALID_ASSESSMENT',
          `captured triggers repeat identity ${trigger.triggerId}`,
          { executionId: context.executionId, details: { triggerId: trigger.triggerId } },
        ),
      }
    }
    seenTriggerIds.add(trigger.triggerId)
  }
  return {
    ok: true,
    assessment: {
      assessmentId: context.assessmentId,
      triggerIds: context.capturedTriggers.map((trigger) => trigger.triggerId),
      scopeRevision: authorization.scopeRevision,
      inputDigest: context.inputDigest,
      coveredObligations: inventory.map((item) => item.id),
      proposedPartitions: [],
      retainedConstraints: [],
      alternatives: ['independent_reconciliation_empty_remainder'],
      bottlenecks: [],
      actions: [],
      releaseConditions: [],
      uncovered: [],
      nextReviewAt: null,
    },
  }
}

// ---------------------------------------------------------------------------
// Assessment trigger, deadline and suspension state
// ---------------------------------------------------------------------------

export interface AssessmentSuspension {
  readonly reason: 'owner_decision' | 'external_wait'
  readonly releaseCondition: string
  readonly since: number
  readonly evidenceRef?: string
}

export interface AssessmentCapture {
  readonly captureId: string
  readonly executionId: string
  readonly scopeRevision: number
  readonly triggerIds: readonly string[]
  readonly capturedAt: number
  readonly inputDigest: string
}

export interface AssessmentSchedule {
  readonly executionId: string
  readonly scopeRevision: number
  readonly intervalSeconds: number
  readonly initiatedCount: number
  readonly expiryCount: number
  readonly triggerOrdinal: number
  readonly lastInitiatedAt: number | null
  readonly lastValidatedAt: number | null
  readonly nextAssessmentAt: number | null
  readonly triggers: readonly AssessmentTrigger[]
  readonly pendingTriggerIds: readonly string[]
  readonly captured: readonly AssessmentCapture[]
  readonly coveredTriggerIds: readonly string[]
  readonly suspended: AssessmentSuspension | null
  readonly terminal: 'stopped' | 'completed' | null
}

export function createAssessmentSchedule(input: {
  readonly executionId: string
  readonly scopeRevision: number
  readonly intervalSeconds?: number
}): AssessmentSchedule {
  const intervalSeconds =
    input.intervalSeconds ?? CONTINUOUS_EXECUTION_DEFAULTS.assessmentIntervalSeconds
  if (
    !Number.isSafeInteger(intervalSeconds) ||
    intervalSeconds < ASSESSMENT_INTERVAL_LIMITS.min ||
    intervalSeconds > ASSESSMENT_INTERVAL_LIMITS.max
  ) {
    throw new Error(
      `assessmentIntervalSeconds must be an integer from ${String(ASSESSMENT_INTERVAL_LIMITS.min)} through ${String(ASSESSMENT_INTERVAL_LIMITS.max)}`,
    )
  }
  if (!Number.isSafeInteger(input.scopeRevision) || input.scopeRevision < 0) {
    throw new Error('scopeRevision must be a non-negative integer')
  }
  return {
    executionId: input.executionId,
    scopeRevision: input.scopeRevision,
    intervalSeconds,
    initiatedCount: 0,
    expiryCount: 0,
    triggerOrdinal: 0,
    lastInitiatedAt: null,
    lastValidatedAt: null,
    nextAssessmentAt: null,
    triggers: [],
    pendingTriggerIds: [],
    captured: [],
    coveredTriggerIds: [],
    suspended: null,
    terminal: null,
  }
}

export interface RecordTriggerInput {
  readonly triggerId?: string
  readonly kind: AssessmentTriggerKind
  readonly observedAt: number
  readonly scopeRevision?: number
}

export interface RecordTriggerOutcome {
  readonly schedule: AssessmentSchedule
  readonly accepted: boolean
  readonly reason?: 'terminal' | 'duplicate' | 'stale_revision' | 'invalid'
  readonly trigger?: AssessmentTrigger
  readonly shouldInitiate: boolean
}

function uniqueTriggerId(schedule: AssessmentSchedule, base: string): string {
  if (!schedule.triggers.some((trigger) => trigger.triggerId === base)) return base
  let suffix = 2
  while (schedule.triggers.some((trigger) => trigger.triggerId === `${base}:${String(suffix)}`)) {
    suffix += 1
  }
  return `${base}:${String(suffix)}`
}

export function recordAssessmentTrigger(
  schedule: AssessmentSchedule,
  input: RecordTriggerInput,
): RecordTriggerOutcome {
  if (schedule.terminal !== null) {
    return { schedule, accepted: false, reason: 'terminal', shouldInitiate: false }
  }
  const scopeRevision = input.scopeRevision ?? schedule.scopeRevision
  if (scopeRevision !== schedule.scopeRevision) {
    return { schedule, accepted: false, reason: 'stale_revision', shouldInitiate: false }
  }
  if (!Number.isFinite(input.observedAt) || input.observedAt < 0) {
    return { schedule, accepted: false, reason: 'invalid', shouldInitiate: false }
  }
  let triggerId = input.triggerId
  if (triggerId === undefined) {
    let ordinal = schedule.triggerOrdinal + 1
    let candidate = `${schedule.executionId}:${input.kind}:${String(ordinal)}`
    while (schedule.triggers.some((trigger) => trigger.triggerId === candidate)) {
      ordinal += 1
      candidate = `${schedule.executionId}:${input.kind}:${String(ordinal)}`
    }
    triggerId = candidate
  } else if (schedule.triggers.some((trigger) => trigger.triggerId === triggerId)) {
    return { schedule, accepted: false, reason: 'duplicate', shouldInitiate: false }
  }
  const trigger: AssessmentTrigger = {
    triggerId,
    executionId: schedule.executionId,
    kind: input.kind,
    observedAt: input.observedAt,
    scopeRevision,
  }
  return {
    schedule: {
      ...schedule,
      triggerOrdinal: schedule.triggerOrdinal + 1,
      triggers: [...schedule.triggers, trigger],
      pendingTriggerIds: [...schedule.pendingTriggerIds, triggerId],
    },
    accepted: true,
    trigger,
    shouldInitiate: schedule.suspended === null,
  }
}

function appendTrigger(
  schedule: AssessmentSchedule,
  kind: AssessmentTriggerKind,
  observedAt: number,
  triggerId: string,
): AssessmentSchedule {
  const trigger: AssessmentTrigger = {
    triggerId,
    executionId: schedule.executionId,
    kind,
    observedAt,
    scopeRevision: schedule.scopeRevision,
  }
  return {
    ...schedule,
    triggerOrdinal: schedule.triggerOrdinal + 1,
    triggers: [...schedule.triggers, trigger],
    pendingTriggerIds: [...schedule.pendingTriggerIds, triggerId],
  }
}

export interface CaptureAssessmentOutcome {
  readonly schedule: AssessmentSchedule
  readonly capture: AssessmentCapture | null
  readonly triggers: readonly AssessmentTrigger[]
}

/**
 * Freeze all triggers recorded before this snapshot, plus a due quiet-interval
 * expiry. A distinct initiation moves the next quiet deadline one interval
 * forward, anchored to the due time for expiries so polling cannot push it back.
 */
export function captureAssessmentInputs(
  schedule: AssessmentSchedule,
  now: number,
  input: { readonly inputDigest: string; readonly assessmentId?: string },
): CaptureAssessmentOutcome {
  if (schedule.terminal !== null || schedule.suspended !== null) {
    return { schedule, capture: null, triggers: [] }
  }
  let next = schedule
  let expiryDueAt: number | null = null
  if (next.nextAssessmentAt !== null && now >= next.nextAssessmentAt) {
    expiryDueAt = next.nextAssessmentAt
    const expiryId = uniqueTriggerId(
      next,
      `${next.executionId}:progress_expiry:${String(next.expiryCount + 1)}`,
    )
    next = appendTrigger(next, 'progress_expiry', expiryDueAt, expiryId)
    next = { ...next, expiryCount: next.expiryCount + 1 }
  }
  if (next.pendingTriggerIds.length === 0) {
    return { schedule: next, capture: null, triggers: [] }
  }
  const pendingSet = new Set(next.pendingTriggerIds)
  const triggers = next.triggers.filter((trigger) => pendingSet.has(trigger.triggerId))
  const triggerIds = triggers.map((trigger) => trigger.triggerId)
  const capture: AssessmentCapture = {
    captureId:
      input.assessmentId ?? `${next.executionId}:assessment:${String(next.initiatedCount + 1)}`,
    executionId: next.executionId,
    scopeRevision: next.scopeRevision,
    triggerIds,
    capturedAt: now,
    inputDigest: input.inputDigest,
  }
  const anchor = expiryDueAt ?? now
  next = {
    ...next,
    initiatedCount: next.initiatedCount + 1,
    lastInitiatedAt: now,
    nextAssessmentAt: anchor + next.intervalSeconds * 1_000,
    pendingTriggerIds: [],
    captured: [...next.captured, capture],
  }
  return { schedule: next, capture, triggers }
}

/** Clear captured trigger debt only when the assessment validated. */
export function completeAssessment(
  schedule: AssessmentSchedule,
  assessment: Pick<AssessmentResult, 'triggerIds'>,
  validation: { readonly ok: boolean; readonly complete: boolean },
  now: number,
): AssessmentSchedule {
  if (schedule.terminal !== null || !validation.ok || !validation.complete) return schedule
  const covered = new Set([...schedule.coveredTriggerIds, ...assessment.triggerIds])
  const pendingTriggerIds = schedule.pendingTriggerIds.filter((id) => !covered.has(id))
  const captured = schedule.captured.filter(
    (capture) => !capture.triggerIds.every((id) => covered.has(id)),
  )
  const coveredTriggerIds = schedule.triggers
    .map((trigger) => trigger.triggerId)
    .filter((id) => covered.has(id))
  return {
    ...schedule,
    coveredTriggerIds,
    pendingTriggerIds,
    captured,
    lastValidatedAt: now,
  }
}

export type SuspensionWorkKind =
  | 'owner_decision'
  | 'external_wait'
  | 'internal_queue'
  | 'unexplored_split'
  | 'active_assignment'
  | 'close'
  | 'other'

export interface SuspensionRequest {
  readonly reason: 'owner_decision' | 'external_wait'
  readonly remainingWork: readonly SuspensionWorkKind[]
  readonly releaseCondition: string
  readonly verified: boolean
  readonly evidenceRef?: string
}

export interface SuspendAssessmentOutcome {
  readonly schedule: AssessmentSchedule
  readonly suspended: boolean
  readonly reason?: string
}

/**
 * Suspend the quiet timer only for one Host-verified sole wait. An internal
 * queue, unexplored split or any concurrent work cannot justify suspension.
 */
export function suspendAssessment(
  schedule: AssessmentSchedule,
  request: SuspensionRequest,
  now: number,
): SuspendAssessmentOutcome {
  if (schedule.terminal !== null) {
    return { schedule, suspended: false, reason: 'execution is terminal' }
  }
  if (request.verified !== true) {
    return { schedule, suspended: false, reason: 'wait is not Host-verified' }
  }
  if (request.remainingWork.length !== 1 || request.remainingWork[0] !== request.reason) {
    return {
      schedule,
      suspended: false,
      reason:
        'only a single authenticated owner decision or verified external wait may suspend assessment',
    }
  }
  if (request.releaseCondition.trim().length === 0) {
    return { schedule, suspended: false, reason: 'release condition is required' }
  }
  const uncovered = schedule.triggers.filter(
    (trigger) => !schedule.coveredTriggerIds.includes(trigger.triggerId),
  )
  if (uncovered.length > 0) {
    return {
      schedule,
      suspended: false,
      reason: 'an outstanding assessment obligation cannot be suspended',
    }
  }
  return {
    schedule: {
      ...schedule,
      suspended: {
        reason: request.reason,
        releaseCondition: request.releaseCondition,
        since: now,
        ...(request.evidenceRef === undefined ? {} : { evidenceRef: request.evidenceRef }),
      },
      nextAssessmentAt: null,
    },
    suspended: true,
  }
}

export interface ReleaseSuspensionOutcome {
  readonly schedule: AssessmentSchedule
  readonly capture: AssessmentCapture | null
  readonly trigger: AssessmentTrigger | null
  readonly triggers: readonly AssessmentTrigger[]
}

/** Authorized release immediately reassesses and rearms an active execution. */
export function releaseAssessmentSuspension(
  schedule: AssessmentSchedule,
  input: {
    readonly now: number
    readonly inputDigest: string
    readonly triggerId?: string
    readonly kind?: AssessmentTriggerKind
    readonly assessmentId?: string
  },
): ReleaseSuspensionOutcome {
  if (schedule.terminal !== null || schedule.suspended === null) {
    return { schedule, capture: null, trigger: null, triggers: [] }
  }
  const kind =
    input.kind ??
    (schedule.suspended.reason === 'owner_decision' ? 'goal_change' : 'resource_release')
  let next: AssessmentSchedule = { ...schedule, suspended: null }
  let trigger: AssessmentTrigger | null = null
  const existing =
    input.triggerId === undefined
      ? undefined
      : next.triggers.find((item) => item.triggerId === input.triggerId)
  if (existing !== undefined && !next.coveredTriggerIds.includes(existing.triggerId)) {
    // A release event already recorded during suspension is reused once.
    trigger = existing
    if (!next.pendingTriggerIds.includes(existing.triggerId)) {
      next = { ...next, pendingTriggerIds: [...next.pendingTriggerIds, existing.triggerId] }
    }
  } else {
    const triggerId =
      input.triggerId === undefined
        ? uniqueTriggerId(next, `${next.executionId}:release:${String(next.triggerOrdinal + 1)}`)
        : existing === undefined
          ? input.triggerId
          : uniqueTriggerId(next, input.triggerId)
    next = appendTrigger(next, kind, input.now, triggerId)
    trigger = next.triggers.find((item) => item.triggerId === triggerId) ?? null
  }
  const captured = captureAssessmentInputs(next, input.now, {
    inputDigest: input.inputDigest,
    ...(input.assessmentId === undefined ? {} : { assessmentId: input.assessmentId }),
  })
  return {
    schedule: captured.schedule,
    capture: captured.capture,
    trigger,
    triggers: captured.triggers,
  }
}

export function disarmAssessmentSchedule(
  schedule: AssessmentSchedule,
  terminal: 'stopped' | 'completed',
): AssessmentSchedule {
  if (schedule.terminal !== null) return schedule
  return {
    ...schedule,
    terminal,
    suspended: null,
    nextAssessmentAt: null,
  }
}

export interface AssessmentOverdue {
  readonly executionId: string
  readonly oldestTriggerId: string
  readonly oldestObservedAt: number
  readonly overdueSince: number
  readonly uncoveredTriggerIds: readonly string[]
  readonly outstandingCoverage: readonly string[]
  readonly cause: string
  readonly boundedRecovery: {
    readonly action: string
    readonly maxAttempts: number
    readonly retryAfterMs: number
  }
}

export type AssessmentCoverageState = 'disarmed' | 'suspended' | 'validated' | 'pending' | 'overdue'

export interface AssessmentStatus {
  readonly state: AssessmentCoverageState
  readonly executionId: string
  readonly uncoveredTriggerIds: readonly string[]
  readonly oldestUncoveredAt: number | null
  readonly nextAssessmentAt: number | null
  readonly nextReviewAt: number | null
  readonly overdue: AssessmentOverdue | null
  readonly suspension: AssessmentSuspension | null
  readonly initiatedCount: number
  readonly lastInitiatedAt: number | null
  readonly lastValidatedAt: number | null
}

export function evaluateAssessmentStatus(
  schedule: AssessmentSchedule,
  now: number,
  options: { readonly cause?: string } = {},
): AssessmentStatus {
  const uncovered = schedule.triggers.filter(
    (trigger) => !schedule.coveredTriggerIds.includes(trigger.triggerId),
  )
  const uncoveredTriggerIds = uncovered.map((trigger) => trigger.triggerId)
  let oldest: AssessmentTrigger | undefined
  for (const trigger of uncovered) {
    if (oldest === undefined || trigger.observedAt < oldest.observedAt) oldest = trigger
  }
  const oldestUncoveredAt = oldest?.observedAt ?? null
  if (schedule.terminal !== null) {
    return {
      state: 'disarmed',
      executionId: schedule.executionId,
      uncoveredTriggerIds,
      oldestUncoveredAt,
      nextAssessmentAt: null,
      nextReviewAt: null,
      overdue: null,
      suspension: null,
      initiatedCount: schedule.initiatedCount,
      lastInitiatedAt: schedule.lastInitiatedAt,
      lastValidatedAt: schedule.lastValidatedAt,
    }
  }
  if (schedule.suspended !== null) {
    return {
      state: 'suspended',
      executionId: schedule.executionId,
      uncoveredTriggerIds,
      oldestUncoveredAt,
      nextAssessmentAt: null,
      nextReviewAt: null,
      overdue: null,
      suspension: schedule.suspended,
      initiatedCount: schedule.initiatedCount,
      lastInitiatedAt: schedule.lastInitiatedAt,
      lastValidatedAt: schedule.lastValidatedAt,
    }
  }
  let state: AssessmentCoverageState = 'validated'
  let overdue: AssessmentOverdue | null = null
  if (oldest !== undefined && oldestUncoveredAt !== null) {
    if (now - oldestUncoveredAt >= ASSESSMENT_OVERDUE_AFTER_MS) {
      state = 'overdue'
      overdue = {
        executionId: schedule.executionId,
        oldestTriggerId: oldest.triggerId,
        oldestObservedAt: oldestUncoveredAt,
        overdueSince: oldestUncoveredAt + ASSESSMENT_OVERDUE_AFTER_MS,
        uncoveredTriggerIds,
        outstandingCoverage: uncoveredTriggerIds,
        cause:
          options.cause ??
          (schedule.captured.length > 0 ? 'assessment_in_flight' : 'assessment_not_initiated'),
        boundedRecovery: {
          action: 'retry_bounded_assessment',
          maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
          retryAfterMs: ASSESSMENT_RECONCILE_AFTER_MS,
        },
      }
    } else {
      state = 'pending'
    }
  }
  return {
    state,
    executionId: schedule.executionId,
    uncoveredTriggerIds,
    oldestUncoveredAt,
    nextAssessmentAt: schedule.nextAssessmentAt,
    nextReviewAt: schedule.nextAssessmentAt,
    overdue,
    suspension: null,
    initiatedCount: schedule.initiatedCount,
    lastInitiatedAt: schedule.lastInitiatedAt,
    lastValidatedAt: schedule.lastValidatedAt,
  }
}

export function assessmentSummaryFields(
  schedule: AssessmentSchedule,
  now: number,
  options: { readonly cause?: string } = {},
): {
  readonly assessmentsDue: readonly AssessmentTrigger[]
  readonly lastAssessmentAt?: number
  readonly nextAssessmentAt: number | null
  readonly status: AssessmentStatus
} {
  const status = evaluateAssessmentStatus(schedule, now, options)
  return {
    assessmentsDue: schedule.triggers.filter(
      (trigger) => !schedule.coveredTriggerIds.includes(trigger.triggerId),
    ),
    ...(schedule.lastInitiatedAt === null ? {} : { lastAssessmentAt: schedule.lastInitiatedAt }),
    nextAssessmentAt:
      status.state === 'disarmed' || status.state === 'suspended'
        ? null
        : schedule.nextAssessmentAt,
    status,
  }
}

/** Expose the lane prerequisite type for scheduler adapters building lanes. */
export type { LanePrerequisite }
