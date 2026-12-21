/**
 * Shared contracts for the continuous execution scheduler. The Host and all
 * execution modules import only this file for cross-module shapes; the
 * composite TypeScript project includes it through `src/host`.
 */

export const CONTINUOUS_EXECUTION_DEFAULTS = {
  enabled: false,
  maxWriteLanes: 8,
  assessmentIntervalSeconds: 900,
} as const

export const ASSESSMENT_INTERVAL_LIMITS = { min: 1, max: 900 } as const

export interface ContinuousExecutionConfig {
  readonly enabled: boolean
  readonly maxWriteLanes: number
  readonly assessmentIntervalSeconds: number
}

export type CompletionBoundary = 'implement' | 'archive' | 'integrate'

export type ExecutionState =
  | 'planning'
  | 'running'
  | 'blocked'
  | 'recovering'
  | 'stopping'
  | 'stopped'
  | 'completed'
  | 'failed'

export type LaneState =
  | 'planned'
  | 'ready'
  | 'capacity_wait'
  | 'reserved'
  | 'preparing'
  | 'starting'
  | 'running'
  | 'blocked'
  | 'awaiting_review'
  | 'needs_correction'
  | 'awaiting_integration'
  | 'recovering'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type LaneMode = 'read' | 'write'

export type ScopeInput =
  | { readonly kind: 'changes'; readonly changes: readonly string[] }
  | { readonly kind: 'active_changes' }
  | { readonly kind: 'task'; readonly description: string; readonly paths: readonly string[] }

export type AuthorizedOutcome = {
  readonly id: string
  readonly description: string
}

export type AuthorizationSourceKind =
  | 'direct_owner_event'
  | 'structured_owner_action'
  | 'authenticated_clarification'

export interface AuthorizationRecord {
  readonly authorizationId: string
  readonly sourceKind: AuthorizationSourceKind
  readonly sourceEventId: string
  readonly rootSessionId: string
  readonly originTurn: number
  readonly repositoryId: string
  readonly workspaceId: string
  readonly goalEpoch?: string
  readonly scopeRevision: number
  readonly scopeKind: ScopeInput['kind']
  readonly outcomeDigest: string
  readonly outcomes: readonly AuthorizedOutcome[]
  readonly units: readonly string[]
  readonly allowedPaths: Readonly<Record<string, readonly string[]>>
  readonly planDigest?: string
  readonly completion: CompletionBoundary
  readonly parallel: boolean
  readonly generation: number
}

export interface ExecutableUnit {
  readonly id: string
  readonly change?: string
  readonly tasks: readonly string[]
  readonly paths: readonly string[]
}

export interface ExecutionChild {
  readonly childId: string
  readonly parentPlanKey: string
  readonly parentHeadingFingerprint: string
  readonly partitionRevision: number
  readonly taskIds: readonly string[]
  readonly deliverableSubsets: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  readonly fingerprint: string
}

export interface ExecutionLane {
  readonly id: string
  readonly executionId: string
  readonly unitId: string
  readonly kind: 'plan' | 'adhoc' | 'child' | 'lead'
  readonly state: LaneState
  readonly owner?: string
  readonly taskCoverage: readonly string[]
  readonly paths: readonly string[]
  readonly mode: LaneMode
  readonly dependencies: readonly string[]
  readonly fingerprint: string
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly child?: ExecutionChild
  readonly capacityWait?: CapacityWait
}

export interface AssignmentAttempt {
  readonly assignmentId: string
  readonly executionId: string
  readonly laneId: string
  readonly kind: 'activation' | 'continuation' | 'cold_resume'
  readonly attemptState: 'intent' | 'submitted' | 'accepted' | 'confirmed' | 'failed' | 'exited'
  readonly parentSessionId: string
  readonly childId?: string
  readonly runId?: string
  readonly root?: string
  readonly fingerprint: string
  readonly tag: string
  readonly generation: number
  readonly startedAt?: number
  readonly confirmedAt?: number
  readonly endedAt?: number
  readonly failure?: string
}

export interface CapacityWait {
  readonly laneId: string
  readonly executionId: string
  readonly scopeRevision: number
  readonly ownerSessionId: string
  readonly workspaceId: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly requiredResource: 'writing' | 'runtime_child' | 'resource'
  readonly effectiveLimit: number
  readonly occupyingReservationIds: readonly string[]
  readonly firstWaitingAt: number
  readonly releaseCondition: string
}

export type ExecutionReservationState =
  | 'reserved'
  | 'active'
  | 'parked'
  | 'relinquished'
  | 'transferred'

/** One durable repository reservation shared by the registry, scheduler and recovery. */
export interface ExecutionReservation {
  readonly id: string
  readonly executionId: string
  readonly laneId: string
  readonly ownerSessionId: string
  readonly workspaceId: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly paths: readonly string[]
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly scopeRevision: number
  readonly generation: number
  readonly writingLimit: number
  readonly state: ExecutionReservationState
  readonly parentReservationId?: string
  readonly childReservationIds?: readonly string[]
  readonly child?: ExecutionChild
  readonly createdAt: number
  readonly updatedAt: number
}

export type AssignmentKind = AssignmentAttempt['kind']

export type ContinuationStatus =
  | 'eligible'
  | 'withheld'
  | 'submitted'
  | 'accepted'
  | 'confirmed'
  | 'exited'
  | 'failed'

/** A worker continuation request for resident reuse, cold resume or replacement. */
export interface ContinuationRequest {
  readonly continuationId: string
  readonly executionId: string
  readonly laneId: string
  readonly kind: AssignmentKind
  readonly parentSessionId: string
  readonly rootSessionId: string
  readonly childId?: string
  readonly runId?: string
  readonly worktree?: string
  readonly provider?: string
  readonly fingerprint: string
  readonly generation: number
  readonly scopeRevision: number
  readonly requestedAt: number
  readonly releaseCondition?: string
}

export interface ContinuationDecision {
  readonly continuationId: string
  readonly status: ContinuationStatus
  readonly kind?: AssignmentKind
  readonly reason?: string
  readonly releaseRequired: boolean
  readonly assignmentId?: string
  readonly childId?: string
  readonly runId?: string
}

/** A lead-return continuation: the only route that wakes lead-exclusive work. */
export interface LeadContinuationRequest {
  readonly obligationId: string
  readonly executionId: string
  readonly rootSessionId: string
  readonly kind:
    | 'semantic_decision'
    | 'partition_acceptance'
    | 'handoff_verification'
    | 'task_tick'
    | 'document_reconciliation'
    | 'correction_decision'
    | 'integration_decision'
    | 'recovery'
    | 'other'
  readonly laneId?: string
  readonly inputDigest?: string
  readonly attempts: number
  readonly maxAttempts: number
  readonly generation: number
  readonly requestedAt: number
  readonly releaseCondition?: string
}

export interface LeadContinuationDecision {
  readonly obligationId: string
  readonly status: 'deliver' | 'restore' | 'withheld' | 'completed' | 'blocked'
  readonly rootSessionId?: string
  readonly reason?: string
  readonly executionId: string
}

export type ChangeLeadPhase =
  | 'planned'
  | 'implementing'
  | 'reviewing'
  | 'integrating'
  | 'archiving'
  | 'delivered'
  | 'blocked'

export type ChangeLeadState =
  | 'active'
  | 'parked'
  | 'suspended'
  | 'replaced'
  | 'stopped'
  | 'delivered'

export type DeliveryMilestone =
  | 'implementing'
  | 'prepared_for_verification'
  | 'ready_for_merge'
  | 'merged'

export type ChangeDependencyKind = 'contract' | 'implementation' | 'completion'

/** One explicit prerequisite between authorized changes. */
export interface ChangeDependency {
  readonly id: string
  readonly change: string
  readonly predecessor: string
  readonly kind: ChangeDependencyKind
  readonly prerequisite: string
  /** Pinned input revision, updated to the applied revision after reconciliation. */
  readonly requiredRevision?: string
  /** Last confirmed revision of this input adopted by the consumer. */
  readonly appliedRevision?: string
}

export interface ChangeDeliveryState {
  readonly milestone: DeliveryMilestone
  readonly baseRevision?: string
  /** Confirmed contract revision; distinct from implementationRevision when pinned separately. */
  readonly contractRevision?: string
  readonly implementationRevision?: string
  readonly archivedRevision?: string
  readonly archivedPath?: string
  readonly mergedRevision?: string
  readonly verificationBatchId?: string
  readonly verificationRevision?: string
  readonly verificationInputDigest?: string
  readonly outstanding: readonly string[]
}

/** Logical accountable ownership of one change across physical lead sessions. */
export interface ChangeLeadAssignment {
  readonly assignmentId: string
  readonly change: string
  readonly repositoryId: string
  readonly rootExecutionId: string
  readonly rootSessionId: string
  readonly canonicalWorkspace: string
  readonly branch: string
  readonly generation: number
  readonly leadSessionId?: string
  readonly state: ChangeLeadState
  readonly phase: ChangeLeadPhase
  /** Whether the lead currently holds a repository writing reservation directly. */
  readonly writing: boolean
  /** The tool call currently holding the direct-write reservation. */
  readonly writingCallId?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly sessionReleasedAt?: number
  readonly stoppedByExecutionId?: string
  readonly completedOperations: readonly string[]
  readonly obligations: readonly string[]
  readonly delivery: ChangeDeliveryState
}

export interface IntegrationBatchCandidate {
  readonly change: string
  readonly workspace: string
  readonly branch: string
  readonly head: string
  readonly obligations?: readonly string[]
  readonly verificationInputs?: Readonly<Record<string, string>>
}

export interface IntegrationBatchVerification {
  readonly exitCode: number
  readonly verifiedRevision: string
  readonly verifiedBaseHead: string
  readonly verifiedHeads: Readonly<Record<string, string>>
  readonly coveredInputDigest: string
  readonly checkedAt: number
  readonly output?: string
}

export interface IntegrationBatchFailure {
  readonly exitCode: number
  readonly reason: string
  readonly failedAt: number
  readonly failedChanges?: readonly string[]
}

export interface IntegrationBatchRecord {
  readonly batchId: string
  readonly targetBaseRef: string
  readonly targetBaseHead: string
  readonly candidates: readonly IntegrationBatchCandidate[]
  readonly frozenRevision: string
  readonly status: 'frozen' | 'verifying' | 'passed' | 'failed'
  readonly gateRequests: number
  readonly verification?: IntegrationBatchVerification
  readonly failure?: IntegrationBatchFailure
  readonly createdAt: number
  readonly updatedAt: number
}

export type ChangeLeadOperation =
  | 'handoff'
  | 'task_tick'
  | 'review_request'
  | 'findings_repair'
  | 'integration_review'
  | 'archive'
  | 'report_merge_ready'
  | 'integration_merge'
  | 'merge_authorize'
  | 'owner_approval'
  | 'scope_expand'

export type ChangeLeadAuthorityDecision =
  | {
      readonly allowed: true
      readonly assignmentId: string
      readonly change: string
      readonly generation: number
    }
  | {
      readonly allowed: false
      readonly code:
        | 'ROOT_ONLY'
        | 'FOREIGN_CHANGE'
        | 'FOREIGN_WORKSPACE'
        | 'STALE_GENERATION'
        | 'INACTIVE_ASSIGNMENT'
        | 'SELF_GRANTED_AUTHORITY'
      readonly reason: string
    }

function foldedWorkspace(value: string): string {
  const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

const ROOT_ONLY_CHANGE_LEAD_OPERATIONS: ReadonlySet<ChangeLeadOperation> = new Set([
  'integration_merge',
  'merge_authorize',
  'owner_approval',
  'scope_expand',
])

/**
 * Host-side authority check for delegated lead operations. Authority comes only
 * from the persisted assignment record and its current generation; a claimed
 * role name, prompt or self-report never grants it.
 */
export function authorizeChangeLeadOperation(
  assignment: ChangeLeadAssignment | undefined,
  request: {
    readonly change: string
    readonly workspace?: string
    readonly generation: number
    readonly operation: ChangeLeadOperation
    readonly claimedRole?: 'root' | 'change_lead' | 'worker' | 'reviewer'
  },
): ChangeLeadAuthorityDecision {
  if (ROOT_ONLY_CHANGE_LEAD_OPERATIONS.has(request.operation)) {
    return {
      allowed: false,
      code: 'ROOT_ONLY',
      reason: `operation "${request.operation}" remains root-only and cannot be delegated to a Change Lead`,
    }
  }
  if (request.claimedRole === 'worker' || request.claimedRole === 'reviewer') {
    return {
      allowed: false,
      code: 'SELF_GRANTED_AUTHORITY',
      reason: `a ${request.claimedRole} cannot claim Change Lead authority`,
    }
  }
  if (assignment === undefined) {
    return {
      allowed: false,
      code: 'SELF_GRANTED_AUTHORITY',
      reason: 'no authenticated Change Lead assignment exists for this operation',
    }
  }
  if (assignment.change !== request.change) {
    return {
      allowed: false,
      code: 'FOREIGN_CHANGE',
      reason: `assignment "${assignment.assignmentId}" belongs to change "${assignment.change}", not "${request.change}"`,
    }
  }
  if (request.generation !== assignment.generation) {
    return {
      allowed: false,
      code: 'STALE_GENERATION',
      reason: `Change Lead generation ${String(request.generation)} is stale; current generation is ${String(assignment.generation)}`,
    }
  }
  if (
    request.workspace !== undefined &&
    foldedWorkspace(request.workspace) !== foldedWorkspace(assignment.canonicalWorkspace)
  ) {
    return {
      allowed: false,
      code: 'FOREIGN_WORKSPACE',
      reason: `operation ran in a foreign workspace; change "${assignment.change}" is owned in its canonical workspace`,
    }
  }
  if (assignment.state !== 'active') {
    return {
      allowed: false,
      code: 'INACTIVE_ASSIGNMENT',
      reason: `Change Lead assignment "${assignment.assignmentId}" is ${assignment.state}, not active`,
    }
  }
  return {
    allowed: true,
    assignmentId: assignment.assignmentId,
    change: assignment.change,
    generation: assignment.generation,
  }
}

export interface ChangeLeadRuntimeCapabilityInput {
  readonly runtimeAvailable: boolean
  readonly maxDepth?: number | null
  readonly maxActiveSubagents?: number | null
  readonly supportsNestedDelegation?: boolean
  readonly supportsCancellation?: boolean
  readonly supportsSafeContinuation?: boolean
}

export interface ChangeLeadRuntimeCapability {
  readonly hierarchical: boolean
  readonly managed: boolean
  readonly fallback: 'managed' | 'manual'
  readonly maxDepth: number | null
  readonly maxActiveSubagents: number | null
  readonly missing: readonly string[]
  readonly reason?: string
}

/** Fail closed on runtime evidence before advertising managed nested delegation. */
export function evaluateChangeLeadCapability(
  input: ChangeLeadRuntimeCapabilityInput,
): ChangeLeadRuntimeCapability {
  const maxDepth =
    typeof input.maxDepth === 'number' && Number.isSafeInteger(input.maxDepth)
      ? input.maxDepth
      : null
  const maxActiveSubagents =
    typeof input.maxActiveSubagents === 'number' && Number.isSafeInteger(input.maxActiveSubagents)
      ? input.maxActiveSubagents
      : null
  const missing: string[] = []
  if (!input.runtimeAvailable) missing.push('runtime_unavailable')
  if (input.supportsNestedDelegation === false || maxDepth === null || maxDepth < 2) {
    missing.push('nested_delegation_unsupported')
  }
  if (maxActiveSubagents === null || maxActiveSubagents < 2) {
    missing.push('shared_active_child_limit_insufficient')
  }
  if (input.supportsCancellation !== true) missing.push('cancellation_unverified')
  const hierarchical =
    input.runtimeAvailable &&
    input.supportsNestedDelegation !== false &&
    maxDepth !== null &&
    maxDepth >= 2 &&
    maxActiveSubagents !== null &&
    maxActiveSubagents >= 2
  const safeContinuation = input.supportsSafeContinuation === true
  if (!safeContinuation) missing.push('safe_continuation_unsupported')
  const managed = hierarchical && input.supportsCancellation === true && safeContinuation
  return {
    hierarchical,
    managed,
    fallback: managed ? 'managed' : 'manual',
    maxDepth,
    maxActiveSubagents,
    missing,
    ...(missing.length === 0
      ? {}
      : {
          reason: `managed nested Change Lead execution is unavailable (${missing.join(', ')}); preserve obligations on the supported manual path`,
        }),
  }
}

export interface HandoffCheck {
  readonly command: string
  readonly passed: boolean
  readonly result?: string
}

/** A worker's verified report handed exclusively to its accountable lead. */
export interface ExecutionHandoffReport {
  readonly laneId: string
  readonly planKey: string
  readonly change: string
  readonly childId?: string
  readonly sectionKey?: string
  readonly owner: string
  readonly worktree: string
  readonly branch: string
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly completedTaskIds: readonly string[]
  readonly changedPaths: readonly string[]
  readonly checks: readonly HandoffCheck[]
  readonly planFingerprint?: string
  readonly relinquished: boolean
}

export interface ExecutionHandoffRecord {
  readonly handoffId: string
  readonly change: string
  readonly planKey: string
  readonly laneId: string
  readonly childId?: string
  readonly laneKey: string
  readonly sectionKey: string
  readonly owner: string
  readonly leadSessionId: string
  readonly worktree: string
  readonly canonicalRoot: string
  readonly branch: string
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly tickRevision?: string
  readonly completedTaskIds: readonly string[]
  readonly checkedTaskIds?: readonly string[]
  readonly planShapeDigest: string
  readonly tickDigest: string
  readonly changedPaths: readonly string[]
  readonly checks: readonly HandoffCheck[]
  readonly status: 'active' | 'released'
  readonly createdAt: number
  readonly updatedAt: number
  readonly releasedAt?: number
}

export type ExecutionActionKind =
  | 'admit_worker'
  | 'continue_worker'
  | 'replace_worker'
  | 'defer_capacity'
  | 'request_assessment'
  | 'deliver_lead_obligation'
  | 'request_review'
  | 'route_findings'
  | 'integrate'
  | 'stop'
  | 'none'

/** One reviewed next action proposed by planning, scheduling, review or recovery. */
export interface ExecutionAction {
  readonly actionId: string
  readonly executionId: string
  readonly kind: ExecutionActionKind
  readonly reason: string
  readonly laneId?: string
  readonly assignmentId?: string
  readonly obligationId?: string
  readonly reviewUnitId?: string
  readonly generation: number
  readonly scopeRevision: number
  readonly createdAt: number
  readonly releaseCondition?: string
  readonly requiresOwner?: boolean
}

export type AssessmentTriggerKind =
  | 'intake'
  | 'turn_close'
  | 'checkpoint'
  | 'worker_end'
  | 'review_result'
  | 'resource_release'
  | 'dependency_change'
  | 'integration_transition'
  | 'goal_change'
  | 'scope_revision'
  | 'recovery'
  | 'progress_expiry'

export interface AssessmentTrigger {
  readonly triggerId: string
  readonly executionId: string
  readonly kind: AssessmentTriggerKind
  readonly observedAt: number
  readonly scopeRevision: number
}

export interface AssessmentResult {
  readonly assessmentId: string
  readonly triggerIds: readonly string[]
  readonly scopeRevision: number
  readonly inputDigest: string
  readonly coveredObligations: readonly string[]
  readonly proposedPartitions: readonly ExecutionChild[]
  readonly retainedConstraints: readonly {
    readonly obligationId: string
    readonly reason: string
    readonly releaseCondition: string
  }[]
  readonly alternatives: readonly string[]
  readonly bottlenecks: readonly BottleneckRecord[]
  readonly actions: readonly string[]
  readonly releaseConditions: readonly string[]
  readonly uncovered: readonly string[]
  readonly nextReviewAt: number | null
  readonly suspension?: 'owner_decision' | 'external_wait'
}

export interface BottleneckRecord {
  readonly id: string
  readonly cause: string
  readonly executionId: string
  readonly affectedLanes: readonly string[]
  readonly firstObservedAt: number
  readonly lastProgressAt?: number
  readonly owner: string
  readonly attemptedRemedies: readonly string[]
  readonly expectedReleaseCondition: string
  readonly observedOutcome?: string
  readonly nextReviewAt: number
}

export interface CoverageReference {
  readonly executionId: string
  readonly scopeRevision: number
  readonly snapshotGeneration: number
  readonly inventoryDigest: string
  readonly queuedCount: number
  readonly queuedDigest: string
  readonly liveOverflowCount: number
  readonly liveOverflowDigest: string
  readonly remainingCount: number
  readonly remainingDigest: string
}

export interface GateSnapshot {
  readonly executionId: string
  readonly authorizationId: string
  readonly rootSessionId: string
  readonly workspaceId: string
  readonly repositoryId: string
  readonly scopeRevision: number
  readonly generation: number
  readonly registryGeneration: number
  readonly writingLimit: number
  readonly runtimeLimit: number
  readonly liveAssignments: readonly AssignmentAttempt[]
  readonly pendingAttempts: readonly AssignmentAttempt[]
  readonly capacityWaits: readonly CapacityWait[]
  readonly coverage: CoverageReference
  readonly assessmentDue: readonly AssessmentTrigger[]
}

export type ExecutionFailureCode =
  | 'SCOPE_NOT_AUTHORIZED'
  | 'SCOPE_INCOMPLETE'
  | 'SCOPE_REVISION_STALE'
  | 'OWNER_DECISION_REQUIRED'
  | 'EXECUTION_NOT_FOUND'
  | 'EXECUTION_STOPPED'
  | 'ASSIGNMENT_CONFLICT'
  | 'CAPABILITY_UNAVAILABLE'
  | 'INTERNAL_ERROR'

export interface ExecutionError {
  readonly code: ExecutionFailureCode
  readonly message: string
  readonly executionId: string | null
  readonly laneId: string | null
  readonly retryable: boolean
  readonly requiresOwner: boolean
  readonly details?: Readonly<Record<string, unknown>>
}

export type ExecutionResponse<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: ExecutionError }

export interface ExecutionSummary {
  readonly executionId: string
  readonly authorizationId: string
  readonly rootSessionId: string
  readonly workspaceId: string
  readonly repositoryId: string
  readonly scopeRevision: number
  readonly state: ExecutionState
  readonly completion: CompletionBoundary
  readonly parallel: boolean
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly assessmentIntervalSeconds: number
  readonly outcomes: readonly AuthorizedOutcome[]
  readonly units: readonly ExecutableUnit[]
  readonly lanes: readonly ExecutionLane[]
  readonly assessmentsDue: readonly AssessmentTrigger[]
  readonly lastAssessmentAt?: number
  readonly nextAssessmentAt?: number | null
  readonly bottleneckIds: readonly string[]
  readonly generation: number
  readonly cancellationGeneration: number
}

export interface ExecutionRegistryState {
  readonly version: 1
  readonly generation: number
  readonly executions: Readonly<Record<string, ExecutionSummary>>
  readonly authorizations: Readonly<Record<string, AuthorizationRecord>>
  readonly lanes: Readonly<Record<string, ExecutionLane>>
  readonly assignments: Readonly<Record<string, AssignmentAttempt>>
  readonly triggers: Readonly<Record<string, readonly AssessmentTrigger[]>>
  readonly assessments: Readonly<Record<string, readonly AssessmentResult[]>>
  readonly bottlenecks: Readonly<Record<string, readonly BottleneckRecord[]>>
  readonly waits: Readonly<Record<string, CapacityWait>>
  readonly stopped: Readonly<Record<string, { readonly generation: number; readonly at: number }>>
  readonly changeLeads?: Readonly<Record<string, ChangeLeadAssignment>>
  readonly changeDependencies?: Readonly<Record<string, ChangeDependency>>
  readonly integrationBatches?: Readonly<Record<string, IntegrationBatchRecord>>
}

export const EMPTY_EXECUTION_REGISTRY: ExecutionRegistryState = {
  version: 1,
  generation: 0,
  executions: {},
  authorizations: {},
  lanes: {},
  assignments: {},
  triggers: {},
  assessments: {},
  bottlenecks: {},
  waits: {},
  stopped: {},
}

export interface ContinuousExecutionConfigIssue {
  readonly field: string
  readonly message: string
}

/** Validate and resolve the continuousExecution config block; fail loud on bad values. */
export function resolveContinuousExecutionConfig(
  value: unknown,
):
  | { readonly ok: true; readonly config: ContinuousExecutionConfig }
  | { readonly ok: false; readonly issue: ContinuousExecutionConfigIssue } {
  if (value === undefined) {
    return {
      ok: true,
      config: { ...CONTINUOUS_EXECUTION_DEFAULTS },
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      issue: {
        field: 'continuousExecution',
        message: 'workflows continuousExecution must be an object',
      },
    }
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'enabled' && key !== 'maxWriteLanes' && key !== 'assessmentIntervalSeconds') {
      return {
        ok: false,
        issue: {
          field: `continuousExecution.${key}`,
          message: `workflows continuousExecution has unknown field "${key}"`,
        },
      }
    }
  }
  const enabled = record.enabled ?? CONTINUOUS_EXECUTION_DEFAULTS.enabled
  if (typeof enabled !== 'boolean') {
    return {
      ok: false,
      issue: {
        field: 'continuousExecution.enabled',
        message: 'workflows continuousExecution.enabled must be a boolean',
      },
    }
  }
  const maxWriteLanes = record.maxWriteLanes ?? CONTINUOUS_EXECUTION_DEFAULTS.maxWriteLanes
  if (
    typeof maxWriteLanes !== 'number' ||
    !Number.isSafeInteger(maxWriteLanes) ||
    maxWriteLanes < 1
  ) {
    return {
      ok: false,
      issue: {
        field: 'continuousExecution.maxWriteLanes',
        message: 'workflows continuousExecution.maxWriteLanes must be a positive integer',
      },
    }
  }
  const assessmentIntervalSeconds =
    record.assessmentIntervalSeconds ?? CONTINUOUS_EXECUTION_DEFAULTS.assessmentIntervalSeconds
  if (
    typeof assessmentIntervalSeconds !== 'number' ||
    !Number.isSafeInteger(assessmentIntervalSeconds) ||
    assessmentIntervalSeconds < ASSESSMENT_INTERVAL_LIMITS.min ||
    assessmentIntervalSeconds > ASSESSMENT_INTERVAL_LIMITS.max
  ) {
    return {
      ok: false,
      issue: {
        field: 'continuousExecution.assessmentIntervalSeconds',
        message:
          'workflows continuousExecution.assessmentIntervalSeconds must be an integer from 1 through 900',
      },
    }
  }
  return {
    ok: true,
    config: { enabled, maxWriteLanes, assessmentIntervalSeconds },
  }
}

/** Stable execution identity from the authorized record and root session. */
export function executionIdFor(
  authorization: Pick<AuthorizationRecord, 'authorizationId'>,
): string {
  return `exec-${authorization.authorizationId}`
}
