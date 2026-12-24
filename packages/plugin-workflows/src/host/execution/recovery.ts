import type {
  AssessmentResult,
  AssessmentTrigger,
  AssignmentAttempt,
  CapacityWait,
  ChangeLeadAssignment,
  CompletionBoundary,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionState,
  ExecutionSummary,
  LaneState,
} from './contracts.js'
import { executionIdFor } from './contracts.js'
import { isExecutionStopped } from './stop.js'

/**
 * Conservative crash reconciliation. Callers provide verified Host, runtime,
 * Git/worktree, review, integration and parent observations; this module never
 * assumes that an absent observation or elapsed time released a writer. It
 * returns the reconciled registry plus explicit successor, lead and bounded
 * integration actions for the scheduler to admit under its normal reservations.
 */

export const DEFAULT_MAX_RECOVERY_ATTEMPTS = 3
export const DEFAULT_MAX_LEAD_ATTEMPTS = 3
export const DEFAULT_MAX_INTEGRATION_ATTEMPTS = 3
export const RECOVERY_OVERDUE_MS = 60_000

export interface RecoveryOptions {
  readonly maxRecoveryAttempts?: number
  readonly maxLeadAttempts?: number
  readonly maxIntegrationAttempts?: number
  readonly overdueMs?: number
}

export type RuntimeChildStatus = 'running' | 'exited' | 'failed' | 'unknown'

export interface RuntimeChildObservation {
  readonly childId?: string
  readonly parentSessionId: string
  readonly runId?: string
  readonly status: RuntimeChildStatus
  readonly root?: string
  readonly assignmentId?: string
  readonly tag?: string
  readonly fingerprint?: string
  readonly accepted?: boolean
  readonly acceptedAt?: number
  readonly startedAt?: number
  readonly endedAt?: number
  readonly failure?: string
  readonly contextExhausted?: boolean
  readonly coldResumeSupported?: boolean
  readonly resident?: boolean
}

export type WorktreeStatus = 'verified' | 'foreign' | 'missing' | 'unreadable'

export interface WorktreeObservation {
  readonly root: string
  readonly status: WorktreeStatus
  readonly branch?: string
  readonly head?: string
  readonly baseRevision?: string
  readonly dirtyPaths?: readonly string[]
  readonly ownerLaneId?: string
  readonly ownerExecutionId?: string
  readonly error?: string
}

export type ReviewVerdict = 'PASS' | 'FINDINGS' | 'ERROR' | 'pending' | 'unreadable'

export interface ReviewEvidence {
  readonly unitId: string
  readonly laneId?: string
  readonly taskIds: readonly string[]
  readonly verdict: ReviewVerdict
  readonly verified: boolean
  readonly reviewedRevision?: string
  readonly currentRevision?: string
  readonly runId?: string
  readonly settled?: boolean
  readonly digest?: string
}

export interface WorkerReportObservation {
  readonly assignmentId: string
  readonly verified: boolean
  readonly head?: string
  readonly completedTaskIds?: readonly string[]
  readonly remainingTaskIds?: readonly string[]
  readonly changedPaths?: readonly string[]
  readonly verification?: readonly { readonly command: string; readonly passed: boolean }[]
  readonly outstandingReviewIds?: readonly string[]
  readonly nextAction?: string
  readonly contextExhausted?: boolean
  readonly failure?: string
}

export interface AuthorizationObservation {
  readonly valid: boolean
  readonly authorizationId?: string
  readonly rootSessionId?: string
  readonly repositoryId?: string
  readonly workspaceId?: string
  readonly scopeRevision?: number
  readonly generation?: number
  readonly completion?: CompletionBoundary
  readonly parallel?: boolean
  readonly reason?: string
}

export type ParentState = 'resident' | 'idle' | 'offline' | 'unknown'

export type ParentRestoration =
  | 'not_needed'
  | 'available'
  | 'restored'
  | 'unsupported'
  | 'failed'
  | 'unknown'

export interface ParentObservation {
  readonly rootSessionId: string
  readonly state: ParentState
  readonly identityVerified: boolean
  readonly restoration?: ParentRestoration
  readonly continuationAllowed?: boolean
  readonly continuationReason?: string
  readonly activeTurn?: boolean
}

export type LeadObligationState =
  | 'pending'
  | 'delivering'
  | 'accepted'
  | 'completed'
  | 'failed'
  | 'blocked'

export type LeadObligationKind =
  | 'semantic_decision'
  | 'partition_acceptance'
  | 'handoff_verification'
  | 'task_tick'
  | 'document_reconciliation'
  | 'correction_decision'
  | 'integration_decision'
  | 'recovery'
  | 'other'

export interface LeadObligation {
  readonly obligationId: string
  readonly executionId?: string
  readonly kind: LeadObligationKind
  readonly state: LeadObligationState
  readonly laneId?: string
  readonly inputDigest?: string
  readonly attempts?: number
  readonly maxAttempts?: number
  readonly releaseCondition?: string
  readonly reason?: string
}

export type IntegrationStatus = 'pending' | 'running' | 'completed' | 'failed' | 'unknown'

export interface IntegrationEvidence {
  readonly integrationId: string
  readonly executionId?: string
  readonly target: string
  readonly laneIds?: readonly string[]
  readonly inputDigests: readonly string[]
  readonly resultRevision?: string
  readonly status: IntegrationStatus
  readonly verified: boolean
  readonly attempts?: number
  readonly maxAttempts?: number
  readonly reason?: string
}

export interface RecoveryAssessmentInput {
  readonly currentInputDigest?: string
  readonly recoveryTrigger?: AssessmentTrigger
  readonly overdueMs?: number
}

export interface RecoveryInput {
  readonly registry: ExecutionRegistryState
  readonly executionId: string
  readonly now: number
  readonly authorization: AuthorizationObservation
  readonly runtime: readonly RuntimeChildObservation[]
  readonly worktrees: Readonly<Record<string, WorktreeObservation>>
  readonly reviews?: readonly ReviewEvidence[]
  readonly reports?: Readonly<Record<string, WorkerReportObservation>>
  readonly parent?: ParentObservation
  readonly leadObligations?: readonly LeadObligation[]
  readonly integrations?: readonly IntegrationEvidence[]
  readonly assessment?: RecoveryAssessmentInput
  readonly options?: RecoveryOptions
}

export interface AssessmentObligationInput {
  readonly executionId: string
  readonly scopeRevision: number
  readonly triggers: readonly AssessmentTrigger[]
  readonly assessments: readonly AssessmentResult[]
  readonly active: boolean
  readonly now: number
  readonly nextAssessmentAt?: number | null
  readonly currentInputDigest?: string
  readonly recoveryTrigger?: AssessmentTrigger
  readonly overdueMs?: number
}

export interface AssessmentRecovery {
  readonly pendingTriggerIds: readonly string[]
  readonly oldestObservedAt?: number
  readonly overdue: boolean
  readonly overdueSince?: number
  readonly nextAssessmentAt?: number | null
  readonly preservedTriggerIds: readonly string[]
  readonly recoveryTriggerAdded: boolean
}

export interface AssessmentObligationResult {
  readonly pending: readonly AssessmentTrigger[]
  readonly summary: AssessmentRecovery
  readonly recoveryTriggerRejected?: 'execution_mismatch' | 'scope_revision_stale'
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function positiveOption(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function resolveOptions(options: RecoveryOptions | undefined): Required<RecoveryOptions> {
  return {
    maxRecoveryAttempts: positiveOption(
      options?.maxRecoveryAttempts,
      DEFAULT_MAX_RECOVERY_ATTEMPTS,
    ),
    maxLeadAttempts: positiveOption(options?.maxLeadAttempts, DEFAULT_MAX_LEAD_ATTEMPTS),
    maxIntegrationAttempts: positiveOption(
      options?.maxIntegrationAttempts,
      DEFAULT_MAX_INTEGRATION_ATTEMPTS,
    ),
    overdueMs:
      typeof options?.overdueMs === 'number' &&
      Number.isSafeInteger(options.overdueMs) &&
      options.overdueMs > 0
        ? options.overdueMs
        : RECOVERY_OVERDUE_MS,
  }
}

function rootKey(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function sameTriggerList(
  left: readonly AssessmentTrigger[],
  right: readonly AssessmentTrigger[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((trigger, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      trigger.triggerId === other.triggerId &&
      trigger.executionId === other.executionId &&
      trigger.kind === other.kind &&
      trigger.observedAt === other.observedAt &&
      trigger.scopeRevision === other.scopeRevision
    )
  })
}

function mergeTriggers(
  left: readonly AssessmentTrigger[],
  right: readonly AssessmentTrigger[],
): readonly AssessmentTrigger[] {
  const merged: AssessmentTrigger[] = []
  const seen = new Set<string>()
  for (const trigger of [...left, ...right]) {
    if (seen.has(trigger.triggerId)) continue
    seen.add(trigger.triggerId)
    merged.push(trigger)
  }
  return merged
}

/**
 * Reconcile assessment coverage against the captured triggers. A trigger stays
 * uncovered across retries and restarts until an assessment for the current
 * scope revision (and current input digest when supplied) names it. Deadlines
 * are never postponed; terminal or unauthorized executions disarm the timer.
 */
export function reconcileAssessmentObligations(
  input: AssessmentObligationInput,
): AssessmentObligationResult {
  const triggers = [...input.triggers]
  let recoveryTriggerAdded = false
  let recoveryTriggerRejected: AssessmentObligationResult['recoveryTriggerRejected']
  if (input.active && input.recoveryTrigger !== undefined) {
    const trigger = input.recoveryTrigger
    if (trigger.executionId !== input.executionId) {
      recoveryTriggerRejected = 'execution_mismatch'
    } else if (trigger.scopeRevision !== input.scopeRevision) {
      recoveryTriggerRejected = 'scope_revision_stale'
    } else if (!triggers.some((entry) => entry.triggerId === trigger.triggerId)) {
      triggers.push(trigger)
      recoveryTriggerAdded = true
    }
  }

  const covered = new Set<string>()
  for (const assessment of input.assessments) {
    if (assessment.scopeRevision !== input.scopeRevision) continue
    if (
      input.currentInputDigest !== undefined &&
      assessment.inputDigest !== input.currentInputDigest
    ) {
      continue
    }
    for (const triggerId of assessment.triggerIds) covered.add(triggerId)
  }
  const pending = triggers
    .filter(
      (trigger) =>
        trigger.scopeRevision === input.scopeRevision &&
        trigger.executionId === input.executionId &&
        !covered.has(trigger.triggerId),
    )
    .sort(
      (left, right) =>
        left.observedAt - right.observedAt || compareStrings(left.triggerId, right.triggerId),
    )
  const oldest = pending[0]
  const overdueMs = input.overdueMs ?? RECOVERY_OVERDUE_MS
  const overdue = input.active && oldest !== undefined && input.now - oldest.observedAt >= overdueMs
  return {
    pending,
    summary: {
      pendingTriggerIds: pending.map((trigger) => trigger.triggerId),
      ...(oldest === undefined ? {} : { oldestObservedAt: oldest.observedAt }),
      overdue,
      ...(oldest !== undefined && overdue ? { overdueSince: oldest.observedAt + overdueMs } : {}),
      nextAssessmentAt: input.active ? input.nextAssessmentAt : null,
      preservedTriggerIds: [...new Set(triggers.map((trigger) => trigger.triggerId))].sort(
        compareStrings,
      ),
      recoveryTriggerAdded,
    },
    ...(recoveryTriggerRejected === undefined ? {} : { recoveryTriggerRejected }),
  }
}

export type AssignmentRecoveryStatus =
  | 'live'
  | 'uncertain'
  | 'exited'
  | 'failed'
  | 'conflict'
  | 'ended'

export interface AssignmentRecovery {
  readonly assignmentId: string
  readonly laneId: string
  readonly previousState: AssignmentAttempt['attemptState']
  readonly state: AssignmentAttempt['attemptState']
  readonly status: AssignmentRecoveryStatus
  readonly released: boolean
  readonly childId?: string
  readonly runId?: string
  readonly observation?: RuntimeChildObservation
  readonly reason?: string
}

export type OutstandingReviewStatus = ReviewVerdict | 'missing' | 'stale'

export interface OutstandingReview {
  readonly unitId?: string
  readonly status: OutstandingReviewStatus
  readonly runId?: string
  readonly taskIds: readonly string[]
  readonly digest?: string
}

export type HandoffNextAction =
  | 'resume_worker'
  | 'replace_worker'
  | 'await_lead'
  | 'review'
  | 'correction'
  | 'integration'
  | 'none'
  | 'blocked'

export interface RecoveryHandoff {
  readonly executionId: string
  readonly laneId: string
  readonly unitId: string
  readonly fromAssignmentId: string
  readonly childId?: string
  readonly runId?: string
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly revision?: string
  readonly dirtyPaths: readonly string[]
  readonly changedPaths: readonly string[]
  readonly completedTasks: readonly string[]
  readonly remainingTasks: readonly string[]
  readonly evidence: readonly string[]
  readonly outstandingReviews: readonly OutstandingReview[]
  readonly nextAction: HandoffNextAction
  readonly reportMissing: boolean
  readonly contextExhausted: boolean
}

export interface LaneRecovery {
  readonly laneId: string
  readonly previousState: LaneState
  readonly state: LaneState
  readonly assignmentId?: string
  readonly worktree?: string
  readonly head?: string
  readonly dirtyPaths: readonly string[]
  readonly completedTasks: readonly string[]
  readonly remainingTasks: readonly string[]
  readonly outstandingReviews: readonly OutstandingReview[]
  readonly nextAction: HandoffNextAction
}

export type RecoveryBlockerCode =
  | 'execution_not_found'
  | 'authorization_invalid'
  | 'assignment_uncertain'
  | 'duplicate_writer'
  | 'worktree_unverified'
  | 'worktree_owned_by_other'
  | 'fingerprint_stale'
  | 'generation_stale'
  | 'recovery_budget_exhausted'
  | 'delegation_restricted'
  | 'parent_identity_unverified'
  | 'parent_unavailable'
  | 'parent_restoration_failed'
  | 'continuation_withheld'
  | 'lead_delivery_uncertain'
  | 'lead_retry_budget_exhausted'
  | 'integration_unverified'
  | 'integration_retry_budget_exhausted'
  | 'assessment_trigger_rejected'

export interface RecoveryBlocker {
  readonly code: RecoveryBlockerCode
  readonly scope: 'execution' | 'lane' | 'assignment' | 'obligation' | 'integration'
  readonly message: string
  readonly laneId?: string
  readonly assignmentId?: string
  readonly obligationId?: string
  readonly integrationId?: string
  readonly releaseCondition?: string
  readonly requiresOwner?: boolean
}

export type RecoveryAction =
  | {
      readonly kind: 'resume_worker'
      readonly executionId: string
      readonly laneId: string
      readonly fromAssignmentId: string
      readonly mode: 'cold_resume'
      readonly generation: number
      readonly handoff: RecoveryHandoff
    }
  | {
      readonly kind: 'replace_worker'
      readonly executionId: string
      readonly laneId: string
      readonly fromAssignmentId: string
      readonly mode: 'activation'
      readonly generation: number
      readonly handoff: RecoveryHandoff
    }
  | {
      readonly kind: 'lead'
      readonly executionId: string
      readonly obligationId: string
      readonly mode: 'deliver' | 'restore'
      readonly rootSessionId: string
      readonly generation: number
    }
  | {
      readonly kind: 'integration'
      readonly executionId: string
      readonly integrationId: string
      readonly mode: 'retry'
      readonly target: string
      readonly inputDigests: readonly string[]
      readonly generation: number
    }

export interface LeadObligationRecovery {
  readonly obligationId: string
  readonly state: LeadObligationState
  readonly driven: boolean
  readonly action?: 'deliver' | 'restore'
  readonly reason?: string
}

export interface IntegrationRecovery {
  readonly integrationId: string
  readonly status: IntegrationStatus
  readonly verified: boolean
  readonly credited: boolean
  readonly actionSelected: boolean
  readonly reason?: string
}

export interface ParentRecovery {
  readonly rootSessionId: string
  readonly observedRootSessionId?: string
  readonly identityVerified: boolean
  readonly state?: ParentState
  readonly deliverable: boolean
  readonly reason?: string
}

export interface RecoveryReport {
  readonly executionId: string
  readonly executionState: ExecutionState
  readonly authorizationValid: boolean
  readonly authorizationReason?: string
  readonly assignments: readonly AssignmentRecovery[]
  readonly lanes: readonly LaneRecovery[]
  readonly handoffs: readonly RecoveryHandoff[]
  readonly actions: readonly RecoveryAction[]
  readonly blockers: readonly RecoveryBlocker[]
  readonly preservedWorktrees: readonly string[]
  readonly preservedEvidence: readonly string[]
  readonly assessment: AssessmentRecovery
  readonly obligations: readonly LeadObligationRecovery[]
  readonly integrations: readonly IntegrationRecovery[]
  readonly invalidatedWaits: readonly string[]
  readonly parent?: ParentRecovery
}

export interface RecoveryResult {
  readonly registry: ExecutionRegistryState
  readonly report: RecoveryReport
}

interface VerifiedAuthorization {
  readonly valid: boolean
  readonly reason?: string
  readonly generation?: number
  readonly scopeRevision?: number
  readonly parallel: boolean
  readonly completion: CompletionBoundary
}

function verifyAuthorization(
  observation: AuthorizationObservation,
  execution: ExecutionSummary,
  record: ExecutionRegistryState['authorizations'][string] | undefined,
): VerifiedAuthorization {
  const invalid = (reason: string): VerifiedAuthorization => ({
    valid: false,
    reason,
    parallel: false,
    completion: 'implement',
  })
  if (record === undefined) return invalid('the authorization record is missing')
  if (observation.valid !== true) {
    return invalid(observation.reason ?? 'the authorization is not verified')
  }
  if (
    record.authorizationId !== execution.authorizationId ||
    record.rootSessionId !== execution.rootSessionId ||
    record.repositoryId !== execution.repositoryId ||
    record.workspaceId !== execution.workspaceId ||
    record.scopeRevision !== execution.scopeRevision
  ) {
    return invalid('the execution does not match its verified authorization record')
  }
  if (
    (observation.authorizationId !== undefined &&
      observation.authorizationId !== record.authorizationId) ||
    (observation.rootSessionId !== undefined &&
      observation.rootSessionId !== record.rootSessionId) ||
    (observation.repositoryId !== undefined && observation.repositoryId !== record.repositoryId) ||
    (observation.workspaceId !== undefined && observation.workspaceId !== record.workspaceId) ||
    (observation.scopeRevision !== undefined &&
      observation.scopeRevision !== record.scopeRevision) ||
    (observation.generation !== undefined && observation.generation !== record.generation) ||
    (observation.completion !== undefined && observation.completion !== record.completion) ||
    (observation.parallel !== undefined && observation.parallel !== record.parallel)
  ) {
    return invalid('the authorization observation does not match the verified record')
  }
  return {
    valid: true,
    generation: record.generation,
    scopeRevision: record.scopeRevision,
    parallel: record.parallel,
    completion: record.completion,
  }
}

const ACTIVE_ATTEMPT_STATES: ReadonlySet<AssignmentAttempt['attemptState']> = new Set([
  'intent',
  'submitted',
  'accepted',
  'confirmed',
])

function isActiveAttempt(attempt: AssignmentAttempt): boolean {
  return ACTIVE_ATTEMPT_STATES.has(attempt.attemptState)
}

function attemptTime(attempt: AssignmentAttempt): number {
  return attempt.startedAt ?? attempt.confirmedAt ?? attempt.endedAt ?? -1
}

function compareAttempts(left: AssignmentAttempt, right: AssignmentAttempt): number {
  const leftActive = isActiveAttempt(left)
  const rightActive = isActiveAttempt(right)
  if (leftActive !== rightActive) return leftActive ? 1 : -1
  const time = attemptTime(left) - attemptTime(right)
  if (time !== 0) return time
  return compareStrings(left.assignmentId, right.assignmentId)
}

function sameAttempt(left: AssignmentAttempt, right: AssignmentAttempt): boolean {
  return (
    left.assignmentId === right.assignmentId &&
    left.executionId === right.executionId &&
    left.laneId === right.laneId &&
    left.kind === right.kind &&
    left.attemptState === right.attemptState &&
    left.parentSessionId === right.parentSessionId &&
    left.childId === right.childId &&
    left.runId === right.runId &&
    left.root === right.root &&
    left.fingerprint === right.fingerprint &&
    left.tag === right.tag &&
    left.generation === right.generation &&
    left.startedAt === right.startedAt &&
    left.confirmedAt === right.confirmedAt &&
    left.endedAt === right.endedAt &&
    left.failure === right.failure
  )
}

function observationMatchesAttempt(
  attempt: AssignmentAttempt,
  observation: RuntimeChildObservation,
  expectedRoot: string | undefined,
  attempts: readonly AssignmentAttempt[],
): boolean {
  if (observation.parentSessionId !== attempt.parentSessionId) return false
  const attemptStarted = attempt.startedAt ?? attempt.confirmedAt
  if (
    observation.startedAt !== undefined &&
    attemptStarted !== undefined &&
    observation.startedAt < attemptStarted
  ) {
    return false
  }
  if (observation.endedAt !== undefined) {
    if (attemptStarted !== undefined && observation.endedAt < attemptStarted) return false
  }
  if (observation.assignmentId !== undefined && observation.assignmentId !== attempt.assignmentId) {
    return false
  }
  if (
    observation.childId !== undefined &&
    attempt.childId !== undefined &&
    observation.childId !== attempt.childId
  ) {
    return false
  }
  if (
    observation.runId !== undefined &&
    attempt.runId !== undefined &&
    observation.runId !== attempt.runId
  ) {
    return false
  }
  if (observation.tag !== undefined && observation.tag !== attempt.tag) return false
  if (observation.fingerprint !== undefined && observation.fingerprint !== attempt.fingerprint) {
    return false
  }
  if (observation.root !== undefined) {
    if (attempt.root !== undefined && rootKey(observation.root) !== rootKey(attempt.root))
      return false
    if (expectedRoot !== undefined && rootKey(observation.root) !== rootKey(expectedRoot)) {
      return false
    }
  }
  const exactAssignment =
    observation.assignmentId !== undefined && observation.assignmentId === attempt.assignmentId
  if (!exactAssignment) {
    for (const other of attempts) {
      if (other.assignmentId === attempt.assignmentId) continue
      if (
        (observation.assignmentId !== undefined &&
          other.assignmentId === observation.assignmentId) ||
        (observation.childId !== undefined &&
          other.childId === observation.childId &&
          attempt.childId !== observation.childId) ||
        (observation.runId !== undefined &&
          other.runId === observation.runId &&
          attempt.runId !== observation.runId)
      ) {
        return false
      }
    }
  }
  const boundChild =
    observation.childId !== undefined &&
    attempt.childId !== undefined &&
    observation.childId === attempt.childId
  const sharedChild =
    observation.childId !== undefined &&
    attempts.some(
      (other) =>
        other.assignmentId !== attempt.assignmentId && other.childId === observation.childId,
    )
  const exactRun =
    observation.runId !== undefined &&
    attempt.runId !== undefined &&
    observation.runId === attempt.runId
  const exactStart =
    observation.startedAt !== undefined &&
    attempt.startedAt !== undefined &&
    observation.startedAt === attempt.startedAt &&
    (observation.runId === undefined ||
      attempt.runId === undefined ||
      observation.runId === attempt.runId)
  if (sharedChild && !exactAssignment && !exactRun && !exactStart) return false
  const tagged =
    observation.assignmentId === undefined &&
    observation.tag === attempt.tag &&
    observation.fingerprint === attempt.fingerprint &&
    observation.parentSessionId === attempt.parentSessionId &&
    observation.root !== undefined
  return exactAssignment || exactRun || boundChild || tagged
}

function observationStronglyMatchesAttempt(
  attempt: AssignmentAttempt,
  observation: RuntimeChildObservation,
): boolean {
  return (
    (observation.assignmentId !== undefined && observation.assignmentId === attempt.assignmentId) ||
    (observation.childId !== undefined &&
      attempt.childId !== undefined &&
      observation.childId === attempt.childId) ||
    (observation.runId !== undefined &&
      attempt.runId !== undefined &&
      observation.runId === attempt.runId)
  )
}

interface ObservationMatch {
  readonly observation?: RuntimeChildObservation
  readonly conflict: boolean
}

function matchObservation(
  attempt: AssignmentAttempt,
  observations: readonly RuntimeChildObservation[],
  expectedRoot: string | undefined,
  attempts: readonly AssignmentAttempt[],
): ObservationMatch {
  const matches = observations.filter((observation) =>
    observationMatchesAttempt(attempt, observation, expectedRoot, attempts),
  )
  if (matches.length === 0) return { conflict: false }
  const priority: Record<RuntimeChildStatus, number> = {
    running: 4,
    unknown: 3,
    failed: 2,
    exited: 1,
  }
  const ordered = [...matches].sort((left, right) => {
    const status = priority[right.status] - priority[left.status]
    if (status !== 0) return status
    return compareStrings(
      `${left.childId ?? ''}:${left.runId ?? ''}`,
      `${right.childId ?? ''}:${right.runId ?? ''}`,
    )
  })
  const activeish = matches.filter(
    (observation) => observation.status === 'running' || observation.status === 'unknown',
  )
  const distinctActive = new Set(
    activeish.map(
      (observation) =>
        `${observation.childId ?? ''}:${observation.runId ?? ''}:${observation.assignmentId ?? ''}`,
    ),
  )
  const conflict = activeish.length > 1 && distinctActive.size > 1
  return { observation: ordered[0], conflict }
}

function runningConfirmationError(
  attempt: AssignmentAttempt,
  observation: RuntimeChildObservation,
  expectedRoot: string | undefined,
): string | undefined {
  if (attempt.kind !== 'activation') {
    if (observation.assignmentId !== attempt.assignmentId) {
      return 'the continuation observation does not identify the new assignment'
    }
    if (observation.accepted !== true) {
      return 'the continuation has no verified acceptance for the new attempt'
    }
  }
  const childId = observation.childId ?? attempt.childId
  if (childId === undefined || childId === '') return 'runtime observation has no child identity'
  const runId = observation.runId ?? attempt.runId
  if (runId === undefined || runId === '') return 'runtime observation has no run identity'
  if (observation.accepted === false) return 'the runtime has not accepted the assignment'
  if (observation.root === undefined || observation.root === '') {
    return 'runtime observation has no working directory'
  }
  const expected = expectedRoot ?? attempt.root
  if (expected !== undefined && rootKey(observation.root) !== rootKey(expected)) {
    return 'runtime working directory does not match the reserved worktree'
  }
  if (observation.parentSessionId !== attempt.parentSessionId) {
    return 'runtime parent does not match the assignment parent'
  }
  return undefined
}

function withConfirmedIdentity(
  attempt: AssignmentAttempt,
  observation: RuntimeChildObservation,
  now: number,
): AssignmentAttempt {
  const childId = observation.childId ?? attempt.childId
  const runId = observation.runId ?? attempt.runId
  const startedAt = attempt.startedAt ?? observation.startedAt ?? observation.acceptedAt
  const confirmedAt = attempt.confirmedAt ?? observation.acceptedAt ?? now
  return {
    ...attempt,
    attemptState: 'confirmed',
    ...(childId === undefined ? {} : { childId }),
    ...(runId === undefined ? {} : { runId }),
    ...(attempt.root !== undefined
      ? { root: attempt.root }
      : observation.root === undefined
        ? {}
        : { root: observation.root }),
    ...(startedAt === undefined ? {} : { startedAt }),
    confirmedAt,
  }
}

function withReleasedIdentity(
  attempt: AssignmentAttempt,
  observation: RuntimeChildObservation,
  now: number,
  state: 'exited' | 'failed',
): AssignmentAttempt {
  const childId = attempt.childId ?? observation.childId
  const runId = attempt.runId ?? observation.runId
  const root = attempt.root ?? observation.root
  const startedAt = attempt.startedAt ?? observation.startedAt ?? observation.acceptedAt
  const confirmedAt = attempt.confirmedAt ?? observation.acceptedAt
  const failure =
    observation.failure ?? attempt.failure ?? (state === 'failed' ? 'worker failed' : undefined)
  return {
    ...attempt,
    attemptState: state,
    ...(childId === undefined ? {} : { childId }),
    ...(runId === undefined ? {} : { runId }),
    ...(root === undefined ? {} : { root }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(confirmedAt === undefined ? {} : { confirmedAt }),
    endedAt: observation.endedAt ?? now,
    ...(failure === undefined ? {} : { failure }),
  }
}

interface AttemptReconciliation {
  readonly attempt: AssignmentAttempt
  readonly report: AssignmentRecovery
}

function reconcileAttempt(
  attempt: AssignmentAttempt,
  lane: ExecutionLane | undefined,
  observations: readonly RuntimeChildObservation[],
  now: number,
  laneAttempts: readonly AssignmentAttempt[],
  generation: number,
): AttemptReconciliation {
  const expectedRoot = attempt.root ?? lane?.worktree
  const match = matchObservation(attempt, observations, expectedRoot, laneAttempts)
  const report = (
    next: AssignmentAttempt,
    status: AssignmentRecoveryStatus,
    released: boolean,
    reason?: string,
  ): AttemptReconciliation => ({
    attempt: next,
    report: {
      assignmentId: attempt.assignmentId,
      laneId: attempt.laneId,
      previousState: attempt.attemptState,
      state: next.attemptState,
      status,
      released,
      ...(next.childId === undefined ? {} : { childId: next.childId }),
      ...(next.runId === undefined ? {} : { runId: next.runId }),
      ...(match.observation === undefined ? {} : { observation: match.observation }),
      ...(reason === undefined ? {} : { reason }),
    },
  })

  if (isActiveAttempt(attempt)) {
    if (lane !== undefined && attempt.fingerprint !== lane.fingerprint) {
      return report(
        attempt,
        'uncertain',
        false,
        'the assignment fingerprint no longer matches the lane',
      )
    }
    if (attempt.generation !== generation) {
      return report(
        attempt,
        'uncertain',
        false,
        'the assignment belongs to a superseded authorization generation',
      )
    }
    if (
      lane?.worktree !== undefined &&
      attempt.root !== undefined &&
      rootKey(attempt.root) !== rootKey(lane.worktree)
    ) {
      return report(
        attempt,
        'uncertain',
        false,
        'the assignment root differs from the lane worktree',
      )
    }
  }

  if (!isActiveAttempt(attempt)) {
    if (match.observation === undefined) return report(attempt, 'ended', true)
    if (match.conflict) {
      return report(attempt, 'conflict', false, 'conflicting runtime observations for the child')
    }
    if (match.observation.status === 'running') {
      return report(
        attempt,
        'conflict',
        false,
        'the runtime reports the child active after its exit',
      )
    }
    if (match.observation.status === 'unknown') {
      return report(attempt, 'uncertain', false, 'the runtime cannot establish the child liveness')
    }
    return report(attempt, 'ended', true)
  }

  if (match.conflict) {
    return report(attempt, 'conflict', false, 'conflicting runtime observations for the child')
  }
  const observation = match.observation
  if (observation === undefined) {
    return report(attempt, 'uncertain', false, 'no matching runtime observation')
  }
  if (
    isActiveAttempt(attempt) &&
    !observationStronglyMatchesAttempt(attempt, observation) &&
    laneAttempts.some(
      (other) =>
        other.assignmentId !== attempt.assignmentId &&
        other.tag === attempt.tag &&
        other.fingerprint === attempt.fingerprint,
    )
  ) {
    return report(
      attempt,
      'uncertain',
      false,
      'the runtime event cannot be uniquely correlated with this assignment',
    )
  }
  if (observation.status === 'unknown') {
    return report(attempt, 'uncertain', false, 'the runtime cannot establish the child liveness')
  }
  if (observation.status === 'running') {
    const problem = runningConfirmationError(attempt, observation, expectedRoot)
    if (problem !== undefined) return report(attempt, 'uncertain', false, problem)
    const confirmed = withConfirmedIdentity(attempt, observation, now)
    return report(confirmed, 'live', false)
  }

  if (observation.status === 'exited') {
    const childId = attempt.childId ?? observation.childId
    if (childId === undefined) {
      return report(attempt, 'uncertain', false, 'exit observation has no child identity')
    }
    const exited = withReleasedIdentity(attempt, observation, now, 'exited')
    return report(exited, 'exited', true)
  }

  const childId = attempt.childId ?? observation.childId
  if (childId === undefined) {
    const exactFailure =
      observation.assignmentId === attempt.assignmentId ||
      (observation.tag === attempt.tag &&
        observation.fingerprint === attempt.fingerprint &&
        observation.parentSessionId === attempt.parentSessionId)
    if (!exactFailure) {
      return report(attempt, 'uncertain', false, 'failure observation has no child identity')
    }
    const failed = withReleasedIdentity(attempt, observation, now, 'failed')
    return report(failed, 'failed', true, observation.failure ?? 'activation failed before start')
  }
  const failed = withReleasedIdentity(attempt, observation, now, 'failed')
  return report(failed, 'failed', true, observation.failure)
}

interface WorktreeCheck {
  readonly ok: true
  readonly root: string
  readonly branch?: string
  readonly head: string
  readonly baseRevision?: string
  readonly dirtyPaths: readonly string[]
  readonly observation: WorktreeObservation
}

interface WorktreeFailure {
  readonly ok: false
  readonly code: 'worktree_unverified' | 'worktree_owned_by_other'
  readonly message: string
}

function verifyWorktree(
  lane: ExecutionLane,
  attempt: AssignmentAttempt,
  executionId: string,
  index: ReadonlyMap<string, WorktreeObservation>,
): WorktreeCheck | WorktreeFailure {
  const declaredRoot = lane.worktree
  const attemptRoot = attempt.root
  if (
    declaredRoot !== undefined &&
    attemptRoot !== undefined &&
    rootKey(declaredRoot) !== rootKey(attemptRoot)
  ) {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the assignment root differs from the lane worktree',
    }
  }
  const root = declaredRoot ?? attemptRoot
  if (root === undefined || root === '') {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the lane has no verified worktree root',
    }
  }
  const observation = index.get(rootKey(root))
  if (observation === undefined) {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'no worktree observation establishes the checkout',
    }
  }
  if (observation.root === '' || rootKey(observation.root) !== rootKey(root)) {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the observed worktree root does not match the reserved root',
    }
  }
  if (observation.status !== 'verified') {
    return {
      ok: false,
      code: observation.status === 'foreign' ? 'worktree_owned_by_other' : 'worktree_unverified',
      message:
        observation.error ??
        `the worktree is ${observation.status} and cannot be handed to a successor`,
    }
  }
  if (
    lane.mode === 'write' &&
    observation.ownerExecutionId !== undefined &&
    observation.ownerExecutionId !== executionId
  ) {
    return {
      ok: false,
      code: 'worktree_owned_by_other',
      message: 'the worktree is owned by another execution',
    }
  }
  if (
    lane.mode === 'write' &&
    observation.ownerLaneId !== undefined &&
    observation.ownerLaneId !== lane.id
  ) {
    return {
      ok: false,
      code: 'worktree_owned_by_other',
      message: 'the worktree is owned by another lane',
    }
  }
  if (lane.branch !== undefined && observation.branch !== lane.branch) {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the worktree branch does not match the lane branch',
    }
  }
  if (observation.head === undefined || observation.head.trim() === '') {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the worktree revision is unavailable',
    }
  }
  if (lane.baseRevision !== undefined && observation.baseRevision !== lane.baseRevision) {
    return {
      ok: false,
      code: 'worktree_unverified',
      message: 'the worktree base revision does not match the lane base',
    }
  }
  const dirtyPaths = [...new Set(observation.dirtyPaths ?? [])].sort(compareStrings)
  return {
    ok: true,
    root,
    ...(observation.branch === undefined ? {} : { branch: observation.branch }),
    head: observation.head,
    ...(observation.baseRevision === undefined ? {} : { baseRevision: observation.baseRevision }),
    dirtyPaths,
    observation,
  }
}

function reviewAppliesToLane(review: ReviewEvidence, lane: ExecutionLane): boolean {
  if (review.laneId !== undefined) return review.laneId === lane.id
  return review.taskIds.some((taskId) => lane.taskCoverage.includes(taskId))
}

function reviewIsCurrent(review: ReviewEvidence, head: string | undefined): boolean {
  if (
    review.reviewedRevision !== undefined &&
    head !== undefined &&
    review.reviewedRevision !== head
  ) {
    return false
  }
  if (
    review.currentRevision !== undefined &&
    head !== undefined &&
    review.currentRevision !== head
  ) {
    return false
  }
  if (
    review.reviewedRevision !== undefined &&
    review.currentRevision !== undefined &&
    review.reviewedRevision !== review.currentRevision
  ) {
    return false
  }
  return true
}

interface LaneReviewSummary {
  readonly applicable: readonly ReviewEvidence[]
  readonly currentPass: readonly ReviewEvidence[]
  readonly findings: readonly ReviewEvidence[]
  readonly passCovered: ReadonlySet<string>
  readonly outstanding: readonly OutstandingReview[]
}

function classifyReviews(
  lane: ExecutionLane,
  reviews: readonly ReviewEvidence[],
  head: string | undefined,
): LaneReviewSummary {
  const applicable = reviews.filter((review) => reviewAppliesToLane(review, lane))
  const currentPass: ReviewEvidence[] = []
  const findings: ReviewEvidence[] = []
  const outstanding: OutstandingReview[] = []
  for (const review of applicable) {
    const current = reviewIsCurrent(review, head)
    const settled = review.settled !== false
    if (review.verified && settled && current && review.verdict === 'PASS') {
      currentPass.push(review)
      continue
    }
    if (review.verified && settled && current && review.verdict === 'FINDINGS') {
      findings.push(review)
    }
    let status: OutstandingReviewStatus
    if (review.settled === false || review.verdict === 'pending') status = 'pending'
    else if (!review.verified || review.verdict === 'unreadable') status = 'unreadable'
    else if (!current) status = 'stale'
    else status = review.verdict
    outstanding.push({
      unitId: review.unitId,
      status,
      ...(review.runId === undefined ? {} : { runId: review.runId }),
      taskIds: [...review.taskIds],
      ...(review.digest === undefined ? {} : { digest: review.digest }),
    })
  }
  const passCovered = new Set<string>()
  for (const review of currentPass) {
    for (const taskId of review.taskIds) passCovered.add(taskId)
  }
  const represented = new Set(outstanding.flatMap((review) => review.taskIds))
  const missingTasks = lane.taskCoverage.filter(
    (taskId) => !passCovered.has(taskId) && !represented.has(taskId),
  )
  if (missingTasks.length > 0 || (lane.taskCoverage.length === 0 && applicable.length === 0)) {
    outstanding.push({ status: 'missing', taskIds: missingTasks })
  }
  return { applicable, currentPass, findings, passCovered, outstanding }
}

function uniqueIntegrations(
  integrations: readonly IntegrationEvidence[] | undefined,
  executionId: string,
): readonly IntegrationEvidence[] {
  const groups = new Map<string, IntegrationEvidence[]>()
  for (const integration of integrations ?? []) {
    if (integration.executionId !== undefined && integration.executionId !== executionId) continue
    const list = groups.get(integration.integrationId) ?? []
    list.push(integration)
    groups.set(integration.integrationId, list)
  }
  const selected: IntegrationEvidence[] = []
  for (const [integrationId, entries] of groups) {
    if (entries.length === 1 && entries[0] !== undefined) {
      selected.push(entries[0])
      continue
    }
    const maxAttempts = Math.max(...entries.map((entry) => entry.attempts ?? 0))
    const latest = entries.filter((entry) => (entry.attempts ?? 0) === maxAttempts)
    const identities = new Set(
      latest.map(
        (entry) =>
          `${entry.status}\u0000${entry.verified ? '1' : '0'}\u0000${entry.target}\u0000${[...entry.inputDigests].sort(compareStrings).join('\u0000')}`,
      ),
    )
    const first = latest[0]
    if (first === undefined) continue
    if (identities.size > 1) {
      selected.push({
        ...first,
        integrationId,
        status: 'unknown',
        verified: false,
        reason: 'conflicting integration observations for the latest attempt',
      })
    } else {
      selected.push({ ...first, integrationId })
    }
  }
  return selected.sort((left, right) => compareStrings(left.integrationId, right.integrationId))
}

function preservedWorktreesFor(
  registry: ExecutionRegistryState,
  executionId: string,
  execution: ExecutionSummary | undefined,
): readonly string[] {
  const roots = new Set<string>()
  for (const lane of Object.values(registry.lanes)) {
    if (lane.executionId === executionId && lane.worktree !== undefined && lane.worktree !== '') {
      roots.add(lane.worktree)
    }
  }
  for (const assignment of Object.values(registry.assignments)) {
    if (
      assignment.executionId === executionId &&
      assignment.root !== undefined &&
      assignment.root !== ''
    ) {
      roots.add(assignment.root)
    }
  }
  for (const lane of execution?.lanes ?? []) {
    if (lane.executionId === executionId && lane.worktree !== undefined && lane.worktree !== '') {
      roots.add(lane.worktree)
    }
  }
  return [...roots].sort(compareStrings)
}

function preservedEvidenceFor(
  registry: ExecutionRegistryState,
  executionId: string,
  input: RecoveryInput,
): readonly string[] {
  const refs = new Set<string>()
  for (const lane of Object.values(registry.lanes)) {
    if (lane.executionId === executionId) refs.add(`lane:${lane.id}:${lane.state}`)
  }
  for (const assignment of Object.values(registry.assignments)) {
    if (assignment.executionId === executionId) {
      refs.add(`assignment:${assignment.assignmentId}:${assignment.attemptState}`)
    }
  }
  for (const trigger of registry.triggers[executionId] ?? []) {
    refs.add(`trigger:${trigger.triggerId}`)
  }
  for (const assessment of registry.assessments[executionId] ?? []) {
    refs.add(`assessment:${assessment.assessmentId}`)
  }
  for (const bottleneck of registry.bottlenecks[executionId] ?? []) {
    refs.add(`bottleneck:${bottleneck.id}`)
  }
  for (const review of input.reviews ?? []) {
    if (review.verified) refs.add(`review:${review.unitId}:${review.verdict}`)
  }
  for (const integration of uniqueIntegrations(input.integrations, executionId)) {
    refs.add(`integration:${integration.integrationId}:${integration.status}`)
  }
  return [...refs].sort(compareStrings)
}

function terminalAssessment(
  input: RecoveryInput,
  execution: ExecutionSummary,
  active: boolean,
  options: Required<RecoveryOptions>,
): AssessmentObligationResult {
  return reconcileAssessmentObligations({
    executionId: input.executionId,
    scopeRevision: execution.scopeRevision,
    triggers: input.registry.triggers[input.executionId] ?? [],
    assessments: input.registry.assessments[input.executionId] ?? [],
    active,
    now: input.now,
    nextAssessmentAt: execution.nextAssessmentAt,
    ...(input.assessment?.currentInputDigest === undefined
      ? {}
      : { currentInputDigest: input.assessment.currentInputDigest }),
    overdueMs: input.assessment?.overdueMs ?? options.overdueMs,
  })
}

/**
 * Reconcile one execution after a crash or restart and return the next durable
 * registry plus recovery actions. The input state is never mutated.
 */
export function recoverExecution(input: RecoveryInput): RecoveryResult {
  const { registry, executionId, now } = input
  const options = resolveOptions(input.options)
  const execution = registry.executions[executionId]
  const authRecord =
    execution === undefined ? undefined : registry.authorizations[execution.authorizationId]
  const blockers: RecoveryBlocker[] = []
  const blockerKeys = new Set<string>()
  const addBlocker = (blocker: RecoveryBlocker): void => {
    const key = [
      blocker.code,
      blocker.scope,
      blocker.laneId ?? '',
      blocker.assignmentId ?? '',
      blocker.obligationId ?? '',
      blocker.integrationId ?? '',
      blocker.message,
    ].join('|')
    if (blockerKeys.has(key)) return
    blockerKeys.add(key)
    blockers.push(blocker)
  }

  if (execution === undefined) {
    return {
      registry,
      report: {
        executionId,
        executionState: 'failed',
        authorizationValid: false,
        authorizationReason: 'the execution is missing from the registry',
        assignments: [],
        lanes: [],
        handoffs: [],
        actions: [],
        blockers: [
          {
            code: 'execution_not_found',
            scope: 'execution',
            message: `execution "${executionId}" is missing from the registry`,
          },
        ],
        preservedWorktrees: preservedWorktreesFor(registry, executionId, undefined),
        preservedEvidence: preservedEvidenceFor(registry, executionId, input),
        assessment: {
          pendingTriggerIds: [],
          overdue: false,
          nextAssessmentAt: null,
          preservedTriggerIds: [],
          recoveryTriggerAdded: false,
        },
        obligations: [],
        integrations: [],
        invalidatedWaits: [],
      },
    }
  }

  const authorization = verifyAuthorization(input.authorization, execution, authRecord)
  const stopped = isExecutionStopped(registry, executionId)
  const terminal = execution.state === 'completed' || execution.state === 'failed'

  const preserved = {
    preservedWorktrees: preservedWorktreesFor(registry, executionId, execution),
    preservedEvidence: preservedEvidenceFor(registry, executionId, input),
  }

  const earlyObligations = (input.leadObligations ?? [])
    .filter(
      (obligation) =>
        obligation.executionId === undefined || obligation.executionId === executionId,
    )
    .map<LeadObligationRecovery>((obligation) => ({
      obligationId: obligation.obligationId,
      state: obligation.state,
      driven: false,
      reason: stopped
        ? 'execution_stopped'
        : terminal
          ? 'execution_terminal'
          : 'authorization_invalid',
    }))
  const earlyIntegrations = uniqueIntegrations(
    input.integrations,
    executionId,
  ).map<IntegrationRecovery>((integration) => ({
    integrationId: integration.integrationId,
    status: integration.status,
    verified: integration.verified,
    credited: false,
    actionSelected: false,
    reason: stopped
      ? 'execution_stopped'
      : terminal
        ? 'execution_terminal'
        : 'authorization_invalid',
  }))

  if (stopped) {
    const assessment = terminalAssessment(input, execution, false, options)
    return {
      registry,
      report: {
        executionId,
        executionState: 'stopped',
        authorizationValid: authorization.valid,
        ...(authorization.reason === undefined
          ? {}
          : { authorizationReason: authorization.reason }),
        assignments: [],
        lanes: [],
        handoffs: [],
        actions: [],
        blockers: [],
        ...preserved,
        assessment: assessment.summary,
        obligations: earlyObligations,
        integrations: earlyIntegrations,
        invalidatedWaits: [],
      },
    }
  }

  if (terminal) {
    let nextRegistry = registry
    if (execution.nextAssessmentAt !== null && execution.nextAssessmentAt !== undefined) {
      nextRegistry = {
        ...registry,
        generation: registry.generation + 1,
        executions: {
          ...registry.executions,
          [executionId]: { ...execution, nextAssessmentAt: null },
        },
      }
    }
    const assessment = terminalAssessment(input, execution, false, options)
    return {
      registry: nextRegistry,
      report: {
        executionId,
        executionState: execution.state,
        authorizationValid: authorization.valid,
        ...(authorization.reason === undefined
          ? {}
          : { authorizationReason: authorization.reason }),
        assignments: [],
        lanes: [],
        handoffs: [],
        actions: [],
        blockers: [],
        ...preserved,
        assessment: assessment.summary,
        obligations: earlyObligations,
        integrations: earlyIntegrations,
        invalidatedWaits: [],
      },
    }
  }

  if (!authorization.valid) {
    addBlocker({
      code: 'authorization_invalid',
      scope: 'execution',
      message: authorization.reason ?? 'the execution authorization is not verified',
      releaseCondition: 'verified current authorization for this execution',
      requiresOwner: true,
    })
    let nextRegistry = registry
    if (execution.state !== 'blocked' || execution.nextAssessmentAt !== null) {
      nextRegistry = {
        ...registry,
        generation: registry.generation + 1,
        executions: {
          ...registry.executions,
          [executionId]: { ...execution, state: 'blocked', nextAssessmentAt: null },
        },
      }
    }
    const assessment = terminalAssessment(input, execution, false, options)
    return {
      registry: nextRegistry,
      report: {
        executionId,
        executionState: 'blocked',
        authorizationValid: false,
        ...(authorization.reason === undefined
          ? {}
          : { authorizationReason: authorization.reason }),
        assignments: [],
        lanes: [],
        handoffs: [],
        actions: [],
        blockers,
        ...preserved,
        assessment: assessment.summary,
        obligations: earlyObligations,
        integrations: earlyIntegrations,
        invalidatedWaits: [],
      },
    }
  }

  const generation = authorization.generation ?? 0
  const observations = input.runtime
  const worktreeIndex = new Map<string, WorktreeObservation>()
  for (const [key, observation] of Object.entries(input.worktrees)) {
    worktreeIndex.set(rootKey(key), observation)
    if (observation.root !== '') worktreeIndex.set(rootKey(observation.root), observation)
  }
  const executionLanes = Object.values(registry.lanes)
    .filter((lane) => lane.executionId === executionId)
    .sort((left, right) => compareStrings(left.id, right.id))
  const currentHeadForLane = (
    laneId: string,
    override?: { readonly laneId: string; readonly head: string },
  ): string | undefined => {
    if (override !== undefined && override.laneId === laneId) return override.head
    const lane = executionLanes.find((entry) => entry.id === laneId)
    if (lane === undefined || lane.worktree === undefined) return undefined
    const observation = worktreeIndex.get(rootKey(lane.worktree))
    if (
      observation === undefined ||
      observation.status !== 'verified' ||
      observation.root === '' ||
      rootKey(observation.root) !== rootKey(lane.worktree) ||
      observation.head === undefined ||
      observation.head.trim() === ''
    ) {
      return undefined
    }
    return observation.head
  }
  const integrationLaneIds = (integration: IntegrationEvidence): string[] =>
    [...new Set(integration.laneIds ?? executionLanes.map((lane) => lane.id))].sort(compareStrings)
  const integrationCoversCurrentInputs = (integration: IntegrationEvidence): boolean => {
    if (integration.target.trim() === '') return false
    const covered = integrationLaneIds(integration)
    if (covered.length === 0) return false
    const heads: string[] = []
    for (const laneId of covered) {
      const head = currentHeadForLane(laneId)
      if (head === undefined) return false
      heads.push(head)
    }
    const expected = [...new Set(heads)].sort(compareStrings)
    const actual = [...new Set(integration.inputDigests)].sort(compareStrings)
    return (
      expected.length === actual.length && expected.every((head, index) => head === actual[index])
    )
  }
  const integrationIsOutstanding = (integration: IntegrationEvidence): boolean =>
    integration.status !== 'completed' || !integration.verified
  const integrationMatchesCurrentObligation = (candidate: IntegrationEvidence): boolean => {
    const covered = integrationLaneIds(candidate)
    if (covered.length === 0) return false
    for (const other of integrations) {
      if (
        other.integrationId === candidate.integrationId ||
        other.target !== candidate.target ||
        !integrationIsOutstanding(other)
      ) {
        continue
      }
      const otherLanes = integrationLaneIds(other)
      if (!otherLanes.some((laneId) => covered.includes(laneId))) continue
      if (
        otherLanes.length !== covered.length ||
        otherLanes.some((laneId, index) => laneId !== covered[index]) ||
        !integrationCoversCurrentInputs(other)
      ) {
        return false
      }
    }
    return true
  }

  const executionAssignments = Object.values(registry.assignments)
    .filter((assignment) => assignment.executionId === executionId)
    .sort((left, right) => compareStrings(left.assignmentId, right.assignmentId))
  const assignmentReports: AssignmentRecovery[] = []
  const updatedAttempts = new Map<string, AssignmentAttempt>()
  const nextAssignments: Record<string, AssignmentAttempt> = { ...registry.assignments }
  let assignmentsMutated = false
  const originalLaneAttempts = new Map<string, AssignmentAttempt[]>()
  for (const attempt of executionAssignments) {
    const list = originalLaneAttempts.get(attempt.laneId) ?? []
    list.push(attempt)
    originalLaneAttempts.set(attempt.laneId, list)
  }

  for (const attempt of executionAssignments) {
    const lane =
      registry.lanes[attempt.laneId] ??
      executionLanes.find((candidate) => candidate.id === attempt.laneId)
    const laneForAttempt = lane?.executionId === executionId ? lane : undefined
    const reconciled = reconcileAttempt(
      attempt,
      laneForAttempt,
      observations,
      now,
      originalLaneAttempts.get(attempt.laneId) ?? [attempt],
      generation,
    )
    updatedAttempts.set(attempt.assignmentId, reconciled.attempt)
    assignmentReports.push(reconciled.report)
    if (!sameAttempt(attempt, reconciled.attempt)) {
      assignmentsMutated = true
      nextAssignments[attempt.assignmentId] = reconciled.attempt
    }
    if (isActiveAttempt(attempt) && laneForAttempt !== undefined) {
      if (attempt.fingerprint !== laneForAttempt.fingerprint) {
        addBlocker({
          code: 'fingerprint_stale',
          scope: 'lane',
          laneId: laneForAttempt.id,
          assignmentId: attempt.assignmentId,
          message: 'the assignment fingerprint no longer matches the lane',
          releaseCondition: 'reconciliation of the changed lane plan and ownership',
          requiresOwner: true,
        })
      }
      if (attempt.generation !== generation) {
        addBlocker({
          code: 'generation_stale',
          scope: 'lane',
          laneId: laneForAttempt.id,
          assignmentId: attempt.assignmentId,
          message: 'the assignment belongs to a superseded authorization generation',
          releaseCondition: 'reconciliation under the current verified authorization generation',
          requiresOwner: true,
        })
      }
      if (
        laneForAttempt.worktree !== undefined &&
        attempt.root !== undefined &&
        rootKey(attempt.root) !== rootKey(laneForAttempt.worktree)
      ) {
        addBlocker({
          code: 'worktree_unverified',
          scope: 'lane',
          laneId: laneForAttempt.id,
          assignmentId: attempt.assignmentId,
          message: 'the assignment root differs from the lane worktree',
          releaseCondition: 'a verified worktree root matching the reserved lane worktree',
        })
      }
    }
  }

  const updatedLanes = new Map<string, ExecutionLane>()
  for (const lane of executionLanes) updatedLanes.set(lane.id, lane)
  const laneReports: LaneRecovery[] = []
  const handoffs: RecoveryHandoff[] = []
  const actions: RecoveryAction[] = []
  const nextLanes: Record<string, ExecutionLane> = { ...registry.lanes }
  let lanesMutated = false
  let nextTriggers = registry.triggers
  let triggersMutated = false

  const reportByAssignment = new Map(
    assignmentReports.map((report) => [report.assignmentId, report]),
  )
  const laneAttempts = new Map<string, AssignmentAttempt[]>()
  for (const attempt of executionAssignments) {
    const list = laneAttempts.get(attempt.laneId) ?? []
    list.push(updatedAttempts.get(attempt.assignmentId) ?? attempt)
    laneAttempts.set(attempt.laneId, list)
  }

  const activeLanes = new Set<string>()
  const activeRootOwners = new Map<string, Set<string>>()
  for (const lane of executionLanes) {
    const attempts = laneAttempts.get(lane.id) ?? []
    const active = attempts.filter((attempt) => {
      const status = reportByAssignment.get(attempt.assignmentId)?.status
      return status === 'live' || status === 'uncertain' || status === 'conflict'
    })
    if (active.length === 0) continue
    activeLanes.add(lane.id)
    for (const attempt of active) {
      const root = attempt.root ?? lane.worktree
      if (root === undefined || root === '') continue
      const owners = activeRootOwners.get(rootKey(root)) ?? new Set<string>()
      owners.add(lane.id)
      activeRootOwners.set(rootKey(root), owners)
    }
  }

  const duplicateLanes = new Set<string>()
  for (const lane of executionLanes) {
    if (!activeLanes.has(lane.id)) continue
    const active = (laneAttempts.get(lane.id) ?? []).filter((attempt) => {
      const status = reportByAssignment.get(attempt.assignmentId)?.status
      return status === 'live' || status === 'uncertain' || status === 'conflict'
    })
    if (active.length > 1) {
      duplicateLanes.add(lane.id)
      addBlocker({
        code: 'duplicate_writer',
        scope: 'lane',
        laneId: lane.id,
        message: 'multiple active assignment attempts exist for one lane',
        releaseCondition: 'verified release or reconciliation of the conflicting attempts',
        requiresOwner: true,
      })
    }
    const roots = new Set<string>()
    for (const attempt of active) {
      const root = attempt.root ?? lane.worktree
      if (root !== undefined && root !== '') roots.add(rootKey(root))
    }
    for (const root of roots) {
      const owners = activeRootOwners.get(root)
      if (owners !== undefined && owners.size > 1) {
        duplicateLanes.add(lane.id)
        addBlocker({
          code: 'duplicate_writer',
          scope: 'lane',
          laneId: lane.id,
          message: 'another active lane claims the same writing worktree',
          releaseCondition: 'verified exclusive ownership transfer of the worktree',
          requiresOwner: true,
        })
      }
    }
  }

  for (const report of assignmentReports) {
    if (report.status === 'uncertain') {
      addBlocker({
        code: 'assignment_uncertain',
        scope: 'assignment',
        laneId: report.laneId,
        assignmentId: report.assignmentId,
        message: report.reason ?? 'the runtime cannot establish whether the assignment is live',
        releaseCondition: 'verified runtime release or confirmation of the assignment',
      })
    }
    if (report.status === 'conflict') {
      addBlocker({
        code: 'duplicate_writer',
        scope: 'assignment',
        laneId: report.laneId,
        assignmentId: report.assignmentId,
        message: report.reason ?? 'conflicting live observations exist for this assignment',
        releaseCondition: 'verified release and reconciliation of the conflicting children',
        requiresOwner: true,
      })
    }
  }

  const claimedRecoveryRoots = new Set<string>()
  const creditedIntegrationIds = new Set<string>()
  const reviews = input.reviews ?? []
  const integrations = uniqueIntegrations(input.integrations, executionId)

  for (const lane of executionLanes) {
    const attempts = laneAttempts.get(lane.id) ?? []
    const active = attempts.filter((attempt) => {
      const status = reportByAssignment.get(attempt.assignmentId)?.status
      return status === 'live' || status === 'uncertain' || status === 'conflict'
    })

    if (active.length > 0) {
      let state: LaneState = 'running'
      if (
        duplicateLanes.has(lane.id) ||
        active.some((attempt) => {
          const report = reportByAssignment.get(attempt.assignmentId)
          return report?.status !== 'live'
        })
      ) {
        state = 'recovering'
      }
      const latestActive = active.sort(compareAttempts).at(-1)
      const root = latestActive?.root ?? lane.worktree
      const worktree = root === undefined ? undefined : worktreeIndex.get(rootKey(root))
      if (worktree !== undefined && worktree.status !== 'verified') {
        addBlocker({
          code: worktree.status === 'foreign' ? 'worktree_owned_by_other' : 'worktree_unverified',
          scope: 'lane',
          laneId: lane.id,
          ...(latestActive === undefined ? {} : { assignmentId: latestActive.assignmentId }),
          message: worktree.error ?? `the worktree is ${worktree.status} for an active assignment`,
          releaseCondition: 'a verified worktree owned by this assignment',
        })
        state = 'recovering'
      }
      if (
        lane.mode === 'write' &&
        worktree !== undefined &&
        ((worktree.ownerExecutionId !== undefined && worktree.ownerExecutionId !== executionId) ||
          (worktree.ownerLaneId !== undefined && worktree.ownerLaneId !== lane.id))
      ) {
        addBlocker({
          code: 'worktree_owned_by_other',
          scope: 'lane',
          laneId: lane.id,
          message: 'the observed worktree ownership belongs to another owner',
          releaseCondition: 'verified exclusive worktree ownership',
          requiresOwner: true,
        })
        state = 'recovering'
      }
      const updatedLane: ExecutionLane = state === lane.state ? lane : { ...lane, state }
      if (updatedLane !== lane) {
        updatedLanes.set(lane.id, updatedLane)
        lanesMutated = true
        nextLanes[lane.id] = updatedLane
      }
      laneReports.push({
        laneId: lane.id,
        previousState: lane.state,
        state,
        ...(latestActive === undefined ? {} : { assignmentId: latestActive.assignmentId }),
        ...(root === undefined ? {} : { worktree: root }),
        dirtyPaths: [...new Set(worktree?.dirtyPaths ?? [])].sort(compareStrings),
        completedTasks: [],
        remainingTasks: [...lane.taskCoverage],
        outstandingReviews: [],
        nextAction: state === 'running' ? 'none' : 'await_lead',
      })
      continue
    }

    const latest = [...attempts].sort(compareAttempts).at(-1)
    if (latest === undefined) {
      laneReports.push({
        laneId: lane.id,
        previousState: lane.state,
        state: lane.state,
        dirtyPaths: [],
        completedTasks: [],
        remainingTasks: [...lane.taskCoverage],
        outstandingReviews: [],
        nextAction: 'none',
      })
      continue
    }

    let preBlocked = false
    const root = lane.worktree ?? latest.root
    const rootToken = root === undefined ? undefined : rootKey(root)
    if (latest.fingerprint !== lane.fingerprint) {
      preBlocked = true
      addBlocker({
        code: 'fingerprint_stale',
        scope: 'lane',
        laneId: lane.id,
        assignmentId: latest.assignmentId,
        message: 'the assignment fingerprint no longer matches the lane',
        releaseCondition: 'reconciliation of the changed lane plan and ownership',
        requiresOwner: true,
      })
    }
    if (latest.generation !== generation) {
      preBlocked = true
      addBlocker({
        code: 'generation_stale',
        scope: 'lane',
        laneId: lane.id,
        assignmentId: latest.assignmentId,
        message: 'the assignment belongs to a superseded authorization generation',
        releaseCondition: 'reconciliation under the current verified authorization generation',
        requiresOwner: true,
      })
    }
    if (rootToken !== undefined) {
      const activeOwners = activeRootOwners.get(rootToken)
      if (activeOwners !== undefined && [...activeOwners].some((owner) => owner !== lane.id)) {
        preBlocked = true
        addBlocker({
          code: 'duplicate_writer',
          scope: 'lane',
          laneId: lane.id,
          message: 'a live or uncertain writer still owns the worktree',
          releaseCondition: 'verified release of the live worktree owner',
          requiresOwner: true,
        })
      }
      if (claimedRecoveryRoots.has(rootToken)) {
        preBlocked = true
        addBlocker({
          code: 'duplicate_writer',
          scope: 'lane',
          laneId: lane.id,
          message: 'another lane already selected a recovery action for this worktree',
          releaseCondition: 'verified exclusive ownership transfer of the worktree',
          requiresOwner: true,
        })
      }
    }

    const observationForDirty = root === undefined ? undefined : worktreeIndex.get(rootKey(root))
    const worktree = verifyWorktree(lane, latest, executionId, worktreeIndex)
    if (!worktree.ok) {
      addBlocker({
        code: worktree.code,
        scope: 'lane',
        laneId: lane.id,
        assignmentId: latest.assignmentId,
        message: worktree.message,
        releaseCondition: 'a verified worktree owned by this lane with a readable revision',
        requiresOwner: worktree.code === 'worktree_owned_by_other',
      })
      const state: LaneState = 'blocked'
      if (state !== lane.state) {
        const updatedLane = { ...lane, state }
        updatedLanes.set(lane.id, updatedLane)
        lanesMutated = true
        nextLanes[lane.id] = updatedLane
      }
      laneReports.push({
        laneId: lane.id,
        previousState: lane.state,
        state,
        assignmentId: latest.assignmentId,
        ...(root === undefined ? {} : { worktree: root }),
        dirtyPaths: [...new Set(observationForDirty?.dirtyPaths ?? [])].sort(compareStrings),
        completedTasks: [],
        remainingTasks: [...lane.taskCoverage],
        outstandingReviews: [],
        nextAction: 'blocked',
      })
      continue
    }

    const reviewSummary = classifyReviews(lane, reviews, worktree.head)
    const reportObs = input.reports?.[latest.assignmentId]
    const reportVerified =
      reportObs !== undefined &&
      reportObs.verified === true &&
      (reportObs.head === undefined || reportObs.head === worktree.head)
    const completedSet = new Set<string>()
    if (reportVerified) {
      for (const taskId of reportObs.completedTaskIds ?? []) {
        if (lane.taskCoverage.includes(taskId)) completedSet.add(taskId)
      }
    }
    for (const taskId of reviewSummary.passCovered) {
      if (lane.taskCoverage.includes(taskId)) completedSet.add(taskId)
    }
    if (reportVerified) {
      for (const taskId of reportObs.remainingTaskIds ?? []) {
        if (lane.taskCoverage.includes(taskId)) completedSet.delete(taskId)
      }
    }
    const completedTasks = lane.taskCoverage.filter((taskId) => completedSet.has(taskId))
    const remainingTasks = lane.taskCoverage.filter((taskId) => !completedSet.has(taskId))
    const passCoversAll =
      lane.taskCoverage.length > 0
        ? lane.taskCoverage.every((taskId) => reviewSummary.passCovered.has(taskId))
        : reviewSummary.currentPass.length > 0
    const laneIntegrations = integrations.filter(
      (integration) => integration.laneIds === undefined || integration.laneIds.includes(lane.id),
    )
    const currentIntegrationTargets = new Set(
      laneIntegrations
        .filter((integration) => integration.status !== 'completed' || !integration.verified)
        .map((integration) => integration.target),
    )
    const completedIntegration = laneIntegrations.find(
      (integration) =>
        integration.status === 'completed' &&
        integration.verified &&
        integrationCoversCurrentInputs(integration) &&
        integrationMatchesCurrentObligation(integration) &&
        (currentIntegrationTargets.size === 0 || currentIntegrationTargets.has(integration.target)),
    )
    if (completedIntegration !== undefined) {
      creditedIntegrationIds.add(completedIntegration.integrationId)
    }
    const contextExhausted =
      reportObs?.contextExhausted === true ||
      reportByAssignment.get(latest.assignmentId)?.observation?.contextExhausted === true
    const childId =
      latest.childId ?? reportByAssignment.get(latest.assignmentId)?.observation?.childId
    const runId = latest.runId ?? reportByAssignment.get(latest.assignmentId)?.observation?.runId
    const dirtyPaths = worktree.dirtyPaths
    const changedPaths = [...new Set(reportVerified ? (reportObs.changedPaths ?? []) : [])].sort(
      compareStrings,
    )
    const evidence = [
      `assignment:${latest.assignmentId}:${latest.attemptState}`,
      `worktree:${worktree.root}`,
      `revision:${worktree.head}`,
      ...(worktree.branch === undefined ? [] : [`branch:${worktree.branch}`]),
      ...(dirtyPaths.length === 0 ? [] : [`dirty:${dirtyPaths.length}`]),
      ...(reportVerified ? [`report:${latest.assignmentId}`] : []),
      ...reviewSummary.applicable.map((review) => `review:${review.unitId}:${review.verdict}`),
    ]

    const staleOrOwnershipBlocked = preBlocked
    const standalone = lane.kind === 'adhoc' && lane.taskCoverage.length === 0
    const standaloneConfirmed =
      passCoversAll ||
      (reportVerified &&
        reportObs?.contextExhausted !== true &&
        reportObs?.failure === undefined &&
        (reportObs?.remainingTaskIds ?? []).length === 0)

    let nextAction: HandoffNextAction
    let laneState: LaneState
    let wantsWorker = false
    if (reviewSummary.findings.length > 0) {
      nextAction = staleOrOwnershipBlocked ? 'blocked' : 'correction'
      laneState = staleOrOwnershipBlocked ? 'blocked' : 'needs_correction'
    } else if (remainingTasks.length > 0 || (standalone && !standaloneConfirmed)) {
      wantsWorker = true
      nextAction = 'blocked'
      laneState = 'blocked'
    } else if (passCoversAll) {
      if (completedIntegration !== undefined) {
        nextAction = staleOrOwnershipBlocked ? 'blocked' : 'none'
        laneState = staleOrOwnershipBlocked ? 'blocked' : 'completed'
      } else if (laneIntegrations.length > 0) {
        nextAction = staleOrOwnershipBlocked ? 'blocked' : 'integration'
        laneState = staleOrOwnershipBlocked ? 'blocked' : 'awaiting_integration'
      } else if (authorization.completion === 'implement') {
        nextAction = staleOrOwnershipBlocked ? 'blocked' : 'none'
        laneState = staleOrOwnershipBlocked ? 'blocked' : 'completed'
      } else {
        nextAction = staleOrOwnershipBlocked ? 'blocked' : 'integration'
        laneState = staleOrOwnershipBlocked ? 'blocked' : 'awaiting_integration'
      }
    } else {
      nextAction = staleOrOwnershipBlocked ? 'blocked' : 'review'
      laneState = staleOrOwnershipBlocked ? 'blocked' : 'awaiting_review'
    }

    if (wantsWorker && !staleOrOwnershipBlocked) {
      const endedCount = attempts.filter(
        (attempt) => attempt.attemptState === 'exited' || attempt.attemptState === 'failed',
      ).length
      const priorRecoveries = Math.max(0, endedCount - 1)
      if (priorRecoveries >= options.maxRecoveryAttempts) {
        addBlocker({
          code: 'recovery_budget_exhausted',
          scope: 'lane',
          laneId: lane.id,
          assignmentId: latest.assignmentId,
          message: 'the bounded recovery attempts for this lane are exhausted',
          releaseCondition: 'owner decision or renewed recovery budget for this lane',
          requiresOwner: true,
        })
        laneState = 'blocked'
        nextAction = 'blocked'
      } else if (!authorization.parallel) {
        addBlocker({
          code: 'delegation_restricted',
          scope: 'lane',
          laneId: lane.id,
          message: 'authorization forbids delegating implementation workers in recovery',
          releaseCondition: 'authorization permitting a successor implementation worker',
          requiresOwner: true,
        })
        laneState = 'blocked'
        nextAction = 'blocked'
      } else {
        const canColdResume =
          reportByAssignment.get(latest.assignmentId)?.observation?.coldResumeSupported === true &&
          childId !== undefined
        const actionKind = canColdResume ? 'resume_worker' : 'replace_worker'
        nextAction = actionKind
        laneState = 'recovering'
        const baseHandoff: RecoveryHandoff = {
          executionId,
          laneId: lane.id,
          unitId: lane.unitId,
          fromAssignmentId: latest.assignmentId,
          ...(childId === undefined ? {} : { childId }),
          ...(runId === undefined ? {} : { runId }),
          worktree: worktree.root,
          ...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
          ...(worktree.baseRevision === undefined ? {} : { baseRevision: worktree.baseRevision }),
          revision: worktree.head,
          dirtyPaths: [...dirtyPaths],
          changedPaths,
          completedTasks,
          remainingTasks,
          evidence,
          outstandingReviews: reviewSummary.outstanding,
          nextAction,
          reportMissing: !reportVerified,
          contextExhausted,
        }
        handoffs.push(baseHandoff)
        if (canColdResume) {
          actions.push({
            kind: 'resume_worker',
            executionId,
            laneId: lane.id,
            fromAssignmentId: latest.assignmentId,
            mode: 'cold_resume',
            generation,
            handoff: baseHandoff,
          })
        } else {
          actions.push({
            kind: 'replace_worker',
            executionId,
            laneId: lane.id,
            fromAssignmentId: latest.assignmentId,
            mode: 'activation',
            generation,
            handoff: baseHandoff,
          })
        }
        if (rootToken !== undefined) claimedRecoveryRoots.add(rootToken)
      }
    }

    if (!wantsWorker || laneState === 'blocked') {
      const baseHandoff: RecoveryHandoff = {
        executionId,
        laneId: lane.id,
        unitId: lane.unitId,
        fromAssignmentId: latest.assignmentId,
        ...(childId === undefined ? {} : { childId }),
        ...(runId === undefined ? {} : { runId }),
        worktree: worktree.root,
        ...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
        ...(worktree.baseRevision === undefined ? {} : { baseRevision: worktree.baseRevision }),
        revision: worktree.head,
        dirtyPaths: [...dirtyPaths],
        changedPaths,
        completedTasks,
        remainingTasks,
        evidence,
        outstandingReviews: reviewSummary.outstanding,
        nextAction,
        reportMissing: !reportVerified,
        contextExhausted,
      }
      handoffs.push(baseHandoff)
    }

    if (laneState !== lane.state) {
      const updatedLane = { ...lane, state: laneState }
      updatedLanes.set(lane.id, updatedLane)
      lanesMutated = true
      nextLanes[lane.id] = updatedLane
    }
    laneReports.push({
      laneId: lane.id,
      previousState: lane.state,
      state: laneState,
      assignmentId: latest.assignmentId,
      worktree: worktree.root,
      head: worktree.head,
      dirtyPaths: [...dirtyPaths],
      completedTasks,
      remainingTasks,
      outstandingReviews: reviewSummary.outstanding,
      nextAction,
    })
  }

  const integrationReports: IntegrationRecovery[] = []
  const integrationActionIds = new Set<string>()
  for (const integration of integrations) {
    let actionSelected = false
    let credited = false
    let reason: string | undefined
    if (integration.status === 'completed') {
      if (integration.verified) {
        credited = creditedIntegrationIds.has(integration.integrationId)
        if (!credited) {
          reason = 'the completed integration does not match the current lane inputs and target'
        }
      } else {
        reason = 'the completed integration evidence is not verified'
        addBlocker({
          code: 'integration_unverified',
          scope: 'integration',
          integrationId: integration.integrationId,
          message: reason,
          releaseCondition: 'verified integration evidence for the current inputs',
        })
      }
    } else if (integration.status === 'failed') {
      if (!integration.verified) {
        reason = 'the failed integration evidence is not verified'
        addBlocker({
          code: 'integration_unverified',
          scope: 'integration',
          integrationId: integration.integrationId,
          message: reason,
          releaseCondition: 'verified integration evidence for the current inputs',
        })
      } else {
        if (!integrationCoversCurrentInputs(integration)) {
          reason = 'the failed integration inputs are not current'
          integrationReports.push({
            integrationId: integration.integrationId,
            status: integration.status,
            verified: integration.verified,
            credited,
            actionSelected,
            ...(reason === undefined ? {} : { reason }),
          })
          continue
        }
        const attempts = integration.attempts ?? 0
        const maxAttempts = integration.maxAttempts ?? options.maxIntegrationAttempts
        if (attempts >= maxAttempts) {
          reason = 'the bounded integration retry budget is exhausted'
          addBlocker({
            code: 'integration_retry_budget_exhausted',
            scope: 'integration',
            integrationId: integration.integrationId,
            message: reason,
            releaseCondition: 'owner decision or renewed integration retry budget',
            requiresOwner: true,
          })
        } else if (!integrationActionIds.has(integration.integrationId)) {
          integrationActionIds.add(integration.integrationId)
          actionSelected = true
          actions.push({
            kind: 'integration',
            executionId,
            integrationId: integration.integrationId,
            mode: 'retry',
            target: integration.target,
            inputDigests: [...integration.inputDigests],
            generation,
          })
        }
      }
    } else if (integration.status === 'unknown') {
      reason = 'the integration state is unverified'
      addBlocker({
        code: 'integration_unverified',
        scope: 'integration',
        integrationId: integration.integrationId,
        message: reason,
        releaseCondition: 'verified integration settlement for the current inputs',
      })
    }
    integrationReports.push({
      integrationId: integration.integrationId,
      status: integration.status,
      verified: integration.verified,
      credited,
      actionSelected,
      ...(reason === undefined ? {} : { reason }),
    })
  }

  const relevantObligations = (input.leadObligations ?? []).filter(
    (obligation) => obligation.executionId === undefined || obligation.executionId === executionId,
  )
  const obligations: LeadObligationRecovery[] = []
  const parentObs = input.parent
  const parentIdentityVerified =
    parentObs?.identityVerified === true &&
    parentObs.rootSessionId === execution.rootSessionId &&
    execution.rootSessionId === authRecord?.rootSessionId
  const parentMode = (():
    | 'deliver'
    | 'restore'
    | 'busy'
    | 'identity'
    | 'withheld'
    | 'restoration_failed'
    | 'unavailable' => {
    if (parentObs === undefined) return 'unavailable'
    if (!parentIdentityVerified) return 'identity'
    if (parentObs.continuationAllowed === false) return 'withheld'
    if (parentObs.state === 'offline') {
      if (parentObs.restoration === 'available') return 'restore'
      if (parentObs.restoration === 'restored') {
        return parentObs.activeTurn === true ? 'busy' : 'deliver'
      }
      if (parentObs.restoration === 'failed') return 'restoration_failed'
      return 'unavailable'
    }
    if (parentObs.state === 'resident' || parentObs.state === 'idle') {
      return parentObs.activeTurn === true ? 'busy' : 'deliver'
    }
    return 'unavailable'
  })()
  const parentReason = ((): string | undefined => {
    if (parentObs === undefined) return 'the owning parent observation is missing'
    if (parentMode === 'identity')
      return 'the parent identity does not match the verified execution root'
    if (parentMode === 'withheld') return parentObs.continuationReason ?? 'continuation is withheld'
    if (parentMode === 'busy') return 'the lead already has an active turn'
    if (parentMode === 'restoration_failed') return 'the verified parent restoration failed'
    if (parentMode === 'unavailable') {
      if (parentObs.state === 'offline')
        return 'the parent is offline without a verified restoration route'
      return 'the parent context is unavailable or unverified'
    }
    return undefined
  })()
  const hasDriveableObligation = relevantObligations.some((obligation) => {
    if (obligation.state !== 'pending' && obligation.state !== 'failed') return false
    const attempts = obligation.attempts ?? 0
    const maxAttempts = obligation.maxAttempts ?? options.maxLeadAttempts
    return attempts < maxAttempts
  })
  if (hasDriveableObligation) {
    if (parentMode === 'identity') {
      addBlocker({
        code: 'parent_identity_unverified',
        scope: 'obligation',
        message: parentReason ?? 'the parent identity is not verified',
        releaseCondition: 'verified authorized root parent context',
        requiresOwner: true,
      })
    } else if (parentMode === 'withheld') {
      addBlocker({
        code: 'continuation_withheld',
        scope: 'obligation',
        message: parentReason ?? 'continuation is withheld',
        releaseCondition:
          parentObs?.continuationReason ?? 'a permitted lead continuation opportunity',
      })
    } else if (parentMode === 'restoration_failed') {
      addBlocker({
        code: 'parent_restoration_failed',
        scope: 'obligation',
        message: parentReason ?? 'parent restoration failed',
        releaseCondition: 'a verified restoration route for the authorized root parent',
      })
    } else if (parentMode === 'unavailable') {
      addBlocker({
        code: 'parent_unavailable',
        scope: 'obligation',
        message: parentReason ?? 'the parent is unavailable',
        releaseCondition: 'a verified resident, restored, or restorable authorized parent',
      })
    }
  }

  let leadActionEmitted = false
  const deliveryInFlight = relevantObligations.some(
    (obligation) => obligation.state === 'delivering',
  )
  for (const obligation of relevantObligations) {
    if (
      obligation.state === 'completed' ||
      obligation.state === 'accepted' ||
      obligation.state === 'blocked'
    ) {
      obligations.push({
        obligationId: obligation.obligationId,
        state: obligation.state,
        driven: false,
        ...(obligation.reason === undefined ? {} : { reason: obligation.reason }),
      })
      continue
    }
    if (obligation.state === 'delivering') {
      addBlocker({
        code: 'lead_delivery_uncertain',
        scope: 'obligation',
        obligationId: obligation.obligationId,
        message: 'the prior lead delivery is still in flight or its outcome is unverified',
        releaseCondition: 'observed lead acceptance or settlement of the prior delivery',
      })
      obligations.push({
        obligationId: obligation.obligationId,
        state: 'delivering',
        driven: false,
        reason: 'delivery outcome is unverified; refusing a duplicate lead turn',
      })
      continue
    }
    const attempts = obligation.attempts ?? 0
    const maxAttempts = obligation.maxAttempts ?? options.maxLeadAttempts
    if (attempts >= maxAttempts) {
      addBlocker({
        code: 'lead_retry_budget_exhausted',
        scope: 'obligation',
        obligationId: obligation.obligationId,
        message: 'the bounded lead delivery attempts are exhausted',
        releaseCondition: 'owner decision or renewed lead delivery budget',
        requiresOwner: true,
      })
      obligations.push({
        obligationId: obligation.obligationId,
        state: 'blocked',
        driven: false,
        reason: 'lead retry budget exhausted',
      })
      continue
    }
    if (deliveryInFlight) {
      obligations.push({
        obligationId: obligation.obligationId,
        state: obligation.state,
        driven: false,
        reason: 'another lead delivery is awaiting settlement',
      })
      continue
    }
    if (leadActionEmitted) {
      obligations.push({
        obligationId: obligation.obligationId,
        state: obligation.state,
        driven: false,
        reason: 'another lead action is already selected in this pass',
      })
      continue
    }
    if (parentMode !== 'deliver' && parentMode !== 'restore') {
      obligations.push({
        obligationId: obligation.obligationId,
        state: obligation.state,
        driven: false,
        ...(parentReason === undefined ? {} : { reason: parentReason }),
      })
      continue
    }
    const actionMode = parentMode === 'restore' ? 'restore' : 'deliver'
    actions.push({
      kind: 'lead',
      executionId,
      obligationId: obligation.obligationId,
      mode: actionMode,
      rootSessionId: execution.rootSessionId,
      generation,
    })
    leadActionEmitted = true
    obligations.push({
      obligationId: obligation.obligationId,
      state: obligation.state,
      driven: true,
      action: actionMode,
    })
  }

  const parentRecovery: ParentRecovery | undefined =
    parentObs === undefined && relevantObligations.length === 0
      ? undefined
      : {
          rootSessionId: execution.rootSessionId,
          ...(parentObs === undefined ? {} : { observedRootSessionId: parentObs.rootSessionId }),
          identityVerified: parentIdentityVerified,
          ...(parentObs === undefined ? {} : { state: parentObs.state }),
          deliverable: parentMode === 'deliver',
          ...(parentReason === undefined ? {} : { reason: parentReason }),
        }

  const baseTriggers = mergeTriggers(registry.triggers[executionId] ?? [], execution.assessmentsDue)
  const assessmentInput: AssessmentObligationInput = {
    executionId,
    scopeRevision: execution.scopeRevision,
    triggers: baseTriggers,
    assessments: registry.assessments[executionId] ?? [],
    active: true,
    now,
    nextAssessmentAt: execution.nextAssessmentAt,
    ...(input.assessment?.currentInputDigest === undefined
      ? {}
      : { currentInputDigest: input.assessment.currentInputDigest }),
    ...(input.assessment?.recoveryTrigger === undefined
      ? {}
      : { recoveryTrigger: input.assessment.recoveryTrigger }),
    overdueMs: input.assessment?.overdueMs ?? options.overdueMs,
  }
  const reconciliation = reconcileAssessmentObligations(assessmentInput)
  if (reconciliation.recoveryTriggerRejected !== undefined) {
    addBlocker({
      code: 'assessment_trigger_rejected',
      scope: 'execution',
      message: `the recovery assessment trigger was rejected: ${reconciliation.recoveryTriggerRejected}`,
      releaseCondition: 'a recovery trigger for the current execution scope revision',
    })
  }
  const addedTrigger =
    reconciliation.summary.recoveryTriggerAdded && input.assessment?.recoveryTrigger !== undefined
      ? input.assessment.recoveryTrigger
      : undefined
  const finalTriggers = addedTrigger === undefined ? baseTriggers : [...baseTriggers, addedTrigger]
  if (!sameTriggerList(registry.triggers[executionId] ?? [], finalTriggers)) {
    nextTriggers = {
      ...registry.triggers,
      [executionId]: finalTriggers,
    }
    triggersMutated = true
  }

  const invalidatedWaits: string[] = []
  const nextWaits: Record<string, CapacityWait> = { ...registry.waits }
  let waitsMutated = false
  for (const [key, wait] of Object.entries(registry.waits)) {
    if (wait.executionId !== executionId) continue
    const lane = registry.lanes[wait.laneId]
    const valid =
      lane !== undefined &&
      lane.executionId === executionId &&
      lane.state === 'capacity_wait' &&
      lane.fingerprint === wait.fingerprint &&
      lane.mode === wait.mode &&
      wait.scopeRevision === execution.scopeRevision &&
      wait.ownerSessionId === execution.rootSessionId &&
      wait.workspaceId === execution.workspaceId
    if (!valid) {
      waitsMutated = true
      delete nextWaits[key]
      invalidatedWaits.push(key)
    }
  }
  invalidatedWaits.sort(compareStrings)

  let summaryLanes = execution.lanes
  if (lanesMutated) {
    let changed = false
    const synced = execution.lanes.map((lane) => {
      const updated = updatedLanes.get(lane.id)
      if (updated === undefined || updated === lane) return lane
      changed = true
      return updated
    })
    if (changed) summaryLanes = synced
  }
  const anyRecovering = laneReports.some((report) => report.state === 'recovering')
  const workerAction = actions.some(
    (action) => action.kind === 'resume_worker' || action.kind === 'replace_worker',
  )
  let nextExecutionState: ExecutionState = execution.state
  if (anyRecovering || workerAction) {
    nextExecutionState = 'recovering'
  } else if (
    laneReports.some((report) =>
      [
        'running',
        'awaiting_review',
        'needs_correction',
        'awaiting_integration',
        'completed',
      ].includes(report.state),
    ) ||
    actions.length > 0
  ) {
    nextExecutionState = 'running'
  } else if (execution.state === 'recovering') {
    nextExecutionState = 'running'
  } else if (execution.state === 'planning') {
    nextExecutionState = 'planning'
  }
  const nextAssessmentAt = execution.nextAssessmentAt
  const assessmentsDueChanged = !sameTriggerList(execution.assessmentsDue, finalTriggers)
  let nextSummary: ExecutionSummary = execution
  if (
    nextExecutionState !== execution.state ||
    nextAssessmentAt !== execution.nextAssessmentAt ||
    summaryLanes !== execution.lanes ||
    assessmentsDueChanged
  ) {
    nextSummary = {
      ...execution,
      state: nextExecutionState,
      ...(nextAssessmentAt === execution.nextAssessmentAt ? {} : { nextAssessmentAt }),
      ...(summaryLanes === execution.lanes ? {} : { lanes: summaryLanes }),
      ...(assessmentsDueChanged ? { assessmentsDue: finalTriggers } : {}),
    }
  }
  let nextExecutions = registry.executions
  let summaryChanged = false
  if (nextSummary !== execution) {
    nextExecutions = { ...registry.executions, [executionId]: nextSummary }
    summaryChanged = true
  }

  let nextRegistry = registry
  if (assignmentsMutated || lanesMutated || triggersMutated || waitsMutated || summaryChanged) {
    nextRegistry = {
      ...registry,
      generation: registry.generation + 1,
      executions: summaryChanged ? nextExecutions : registry.executions,
      ...(assignmentsMutated ? { assignments: nextAssignments } : {}),
      ...(lanesMutated ? { lanes: nextLanes } : {}),
      ...(triggersMutated ? { triggers: nextTriggers } : {}),
      ...(waitsMutated ? { waits: nextWaits } : {}),
    }
  }

  return {
    registry: nextRegistry,
    report: {
      executionId,
      executionState: nextExecutionState,
      authorizationValid: true,
      assignments: [...assignmentReports].sort((left, right) =>
        compareStrings(left.assignmentId, right.assignmentId),
      ),
      lanes: [...laneReports].sort((left, right) => compareStrings(left.laneId, right.laneId)),
      handoffs,
      actions,
      blockers,
      ...preserved,
      assessment: reconciliation.summary,
      obligations,
      integrations: integrationReports,
      invalidatedWaits,
      ...(parentRecovery === undefined ? {} : { parent: parentRecovery }),
    },
  }
}

export type ChangeLeadRecoveryAction =
  | {
      readonly kind: 'replace_lead'
      readonly change: string
      readonly previousGeneration: number
      readonly generation: number
      readonly leadSessionId: string
    }
  | {
      readonly kind: 'resume_lead'
      readonly change: string
      readonly generation: number
      readonly mode: 'cold_resume' | 'restore'
      readonly coldResumeSupported: boolean
    }
  | {
      readonly kind: 'authorize_resume'
      readonly change: string
      readonly authorizationId: string
      readonly executionId: string
    }
  | { readonly kind: 'none'; readonly reason: string }

export interface ChangeLeadRecoveryInput {
  readonly assignment: ChangeLeadAssignment
  /** Generation the caller believes is current; mismatch is stale authority. */
  readonly expectedGeneration?: number
  readonly now: number
  readonly runtime: readonly RuntimeChildObservation[]
  readonly worktrees: Readonly<Record<string, WorktreeObservation>>
  readonly reviews?: readonly ReviewEvidence[]
  readonly integrations?: readonly IntegrationEvidence[]
  readonly completedOperations?: readonly string[]
  readonly outstandingObligations?: readonly string[]
  readonly authorization?: AuthorizationObservation
  readonly replacementLeadSessionId?: string
  readonly confirmedPriorInactive?: boolean
}

export interface ChangeLeadRecoveryReport {
  readonly assignmentId: string
  readonly change: string
  readonly generation: number
  readonly status: 'live' | 'paused' | 'resumable' | 'replaced' | 'blocked' | 'delivered'
  readonly worktreeVerified: boolean
  readonly head?: string
  readonly completedOperations: readonly string[]
  readonly outstandingObligations: readonly string[]
  readonly outstandingReviews: readonly OutstandingReview[]
  readonly recognizedReviews: readonly string[]
  readonly recognizedIntegrations: readonly string[]
  readonly blockers: readonly RecoveryBlocker[]
  readonly actions: readonly ChangeLeadRecoveryAction[]
}

export interface ChangeLeadRecoveryResult {
  readonly assignment: ChangeLeadAssignment
  readonly report: ChangeLeadRecoveryReport
}

function recoveryFoldPath(value: string): string {
  const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

/**
 * Reconcile one persisted logical Change Lead assignment with runtime
 * ownership, Git/worktree observation, completed operations, reviews and
 * integration evidence before resuming or replacing its physical session.
 */
export function recoverChangeLead(input: ChangeLeadRecoveryInput): ChangeLeadRecoveryResult {
  const { assignment } = input
  const blockers: RecoveryBlocker[] = []
  const actions: ChangeLeadRecoveryAction[] = []
  const completed = new Set<string>([
    ...assignment.completedOperations,
    ...(input.completedOperations ?? []),
  ])
  const outstanding = new Set<string>([
    ...assignment.obligations,
    ...assignment.delivery.outstanding,
    ...(input.outstandingObligations ?? []),
  ])
  const outstandingReviews: OutstandingReview[] = []
  const recognizedReviews: string[] = []
  const recognizedIntegrations: string[] = []
  let changed = false
  let next: ChangeLeadAssignment = assignment
  let status: ChangeLeadRecoveryReport['status'] = 'live'
  let worktreeVerified = false
  let head: string | undefined

  const stale =
    input.expectedGeneration !== undefined && input.expectedGeneration !== assignment.generation
  if (stale) {
    blockers.push({
      code: 'generation_stale',
      scope: 'assignment',
      assignmentId: assignment.assignmentId,
      message: `claimed generation ${String(input.expectedGeneration)} is stale; current generation is ${String(assignment.generation)}`,
      requiresOwner: false,
    })
    status = 'blocked'
    actions.push({ kind: 'none', reason: 'stale generation cannot advance the change' })
  }

  const worktreeEntry = Object.entries(input.worktrees).find(
    ([root]) => recoveryFoldPath(root) === recoveryFoldPath(assignment.canonicalWorkspace),
  )?.[1]
  if (
    worktreeEntry === undefined ||
    worktreeEntry.status !== 'verified' ||
    recoveryFoldPath(worktreeEntry.root) !== recoveryFoldPath(assignment.canonicalWorkspace) ||
    (worktreeEntry.branch !== undefined && worktreeEntry.branch !== assignment.branch)
  ) {
    blockers.push({
      code: 'worktree_unverified',
      scope: 'assignment',
      assignmentId: assignment.assignmentId,
      message: 'the canonical Change Lead workspace is missing, foreign or unverified',
      requiresOwner: false,
    })
    if (status !== 'blocked') status = 'blocked'
    actions.push({ kind: 'none', reason: 'canonical workspace is not verified' })
  } else {
    worktreeVerified = true
    head = worktreeEntry.head
  }

  const observations = input.runtime.filter((entry) =>
    assignment.leadSessionId !== undefined
      ? entry.childId === assignment.leadSessionId
      : entry.assignmentId === assignment.assignmentId && entry.childId === undefined,
  )
  const live = observations.find((entry) => entry.status === 'running' || entry.resident === true)
  const uncertain = observations.find((entry) => entry.status === 'unknown')
  const ended = observations.find((entry) => entry.status === 'exited' || entry.status === 'failed')

  for (const review of input.reviews ?? []) {
    const current =
      review.verified &&
      review.verdict === 'PASS' &&
      (review.currentRevision === undefined ||
        review.reviewedRevision === undefined ||
        review.currentRevision === review.reviewedRevision)
    if (current) {
      recognizedReviews.push(review.unitId)
      completed.add(`review:${review.unitId}`)
    } else {
      completed.delete(`review:${review.unitId}`)
      outstandingReviews.push({
        unitId: review.unitId,
        status:
          review.reviewedRevision !== undefined &&
          review.currentRevision !== undefined &&
          review.reviewedRevision !== review.currentRevision
            ? 'stale'
            : review.verdict,
        ...(review.runId === undefined ? {} : { runId: review.runId }),
        taskIds: [...review.taskIds],
      })
      outstanding.add(`review:${review.unitId}`)
    }
  }

  for (const integration of input.integrations ?? []) {
    if (integration.status === 'completed' && integration.verified) {
      recognizedIntegrations.push(integration.integrationId)
      completed.add(`integration:${integration.integrationId}`)
      continue
    }
    outstanding.add(`integration:${integration.integrationId}`)
    if (integration.status === 'failed') {
      blockers.push({
        code: 'integration_unverified',
        scope: 'integration',
        integrationId: integration.integrationId,
        message:
          integration.reason ?? 'integration verification failed and remains returned to the lead',
        requiresOwner: false,
      })
    } else if (
      integration.status === 'running' ||
      integration.status === 'unknown' ||
      !integration.verified
    ) {
      blockers.push({
        code: 'integration_unverified',
        scope: 'integration',
        integrationId: integration.integrationId,
        message:
          'an integration operation has an uncertain outcome; reconcile actual evidence before retrying',
        releaseCondition: 'verify the integration result and persisted evidence',
        requiresOwner: false,
      })
      if (status !== 'blocked') status = 'blocked'
      actions.push({
        kind: 'none',
        reason: 'uncertain integration outcome requires reconciliation before retry',
      })
    }
  }

  const inactiveConfirmed =
    ended !== undefined ||
    input.confirmedPriorInactive === true ||
    (observations.length === 0 &&
      assignment.state !== 'active' &&
      assignment.state !== 'suspended' &&
      assignment.state !== 'stopped')

  if (!stale && worktreeVerified) {
    if (assignment.state === 'suspended' || assignment.state === 'stopped') {
      const authorization = input.authorization
      if (
        authorization?.valid === true &&
        authorization.authorizationId !== undefined &&
        authorization.authorizationId.trim() !== '' &&
        authorization.rootSessionId === assignment.rootSessionId
      ) {
        if (status === 'blocked') {
          actions.push({
            kind: 'none',
            reason: 'uncertain operation outcome requires reconciliation before resuming',
          })
        } else {
          const executionId = executionIdFor({ authorizationId: authorization.authorizationId })
          next = {
            ...next,
            state: 'active',
            rootExecutionId: executionId,
            updatedAt: input.now,
          }
          changed = true
          status = 'resumable'
          actions.push({
            kind: 'authorize_resume',
            change: assignment.change,
            authorizationId: authorization.authorizationId,
            executionId,
          })
        }
      } else {
        status = 'blocked'
        blockers.push({
          code: 'parent_unavailable',
          scope: 'obligation',
          assignmentId: assignment.assignmentId,
          message: 'the Change Lead was stopped by its owner and requires renewed authorization',
          requiresOwner: true,
        })
        actions.push({
          kind: 'none',
          reason: 'owner stop blocks continuation until authorized resume',
        })
      }
    } else if (assignment.state === 'delivered') {
      status = 'delivered'
      actions.push({ kind: 'none', reason: 'the change is already delivered by its lead' })
    } else if (live !== undefined) {
      status = 'live'
      actions.push({ kind: 'none', reason: 'the recorded lead session is still running' })
    } else if (uncertain !== undefined) {
      status = 'blocked'
      blockers.push({
        code: 'assignment_uncertain',
        scope: 'assignment',
        assignmentId: assignment.assignmentId,
        message: 'runtime ownership of the lead session is uncertain; reconcile before resuming',
        requiresOwner: false,
      })
      actions.push({ kind: 'none', reason: 'live occupant observation is ambiguous' })
    } else if (inactiveConfirmed) {
      if (status === 'blocked') {
        actions.push({
          kind: 'none',
          reason:
            'reconcile uncertain outstanding operations before resuming or replacing the lead',
        })
      } else if (input.replacementLeadSessionId !== undefined) {
        if (input.replacementLeadSessionId.trim() === '') {
          status = 'blocked'
          actions.push({ kind: 'none', reason: 'the replacement lead session is empty' })
        } else {
          const updated: ChangeLeadAssignment = {
            ...next,
            generation: assignment.generation + 1,
            leadSessionId: input.replacementLeadSessionId,
            state: 'active',
            writing: false,
            updatedAt: input.now,
          }
          const copy: Record<string, unknown> = { ...updated }
          delete copy.sessionReleasedAt
          delete copy.writingCallId
          next = copy as unknown as ChangeLeadAssignment
          changed = true
          status = 'replaced'
          actions.push({
            kind: 'replace_lead',
            change: assignment.change,
            previousGeneration: assignment.generation,
            generation: next.generation,
            leadSessionId: input.replacementLeadSessionId,
          })
        }
      } else if (assignment.state === 'active' || assignment.state === 'parked') {
        const coldResumeSupported = ended?.coldResumeSupported === true
        if (assignment.state === 'active') {
          const updated: ChangeLeadAssignment = {
            ...next,
            state: 'parked',
            writing: false,
            sessionReleasedAt: input.now,
            updatedAt: input.now,
          }
          const copy: Record<string, unknown> = { ...updated }
          delete copy.leadSessionId
          delete copy.writingCallId
          next = copy as unknown as ChangeLeadAssignment
          changed = true
        }
        status = 'resumable'
        actions.push({
          kind: 'resume_lead',
          change: assignment.change,
          generation: next.generation,
          mode: coldResumeSupported ? 'cold_resume' : 'restore',
          coldResumeSupported,
        })
      } else {
        status = 'paused'
        actions.push({ kind: 'none', reason: 'the logical assignment is parked and recoverable' })
      }
    }
  }

  const completedOperations = [...completed].sort(compareStrings)
  const outstandingObligations = [...outstanding]
    .filter((id) => !completed.has(id))
    .sort(compareStrings)
  if (
    !stale &&
    (next.delivery.outstanding.length !== outstandingObligations.length ||
      next.delivery.outstanding.some((id, index) => id !== outstandingObligations[index]) ||
      next.completedOperations.length !== completedOperations.length ||
      next.completedOperations.some((id, index) => id !== completedOperations[index]) ||
      next.obligations.length !== outstandingObligations.length ||
      next.obligations.some((id, index) => id !== outstandingObligations[index]))
  ) {
    next = {
      ...next,
      completedOperations,
      obligations: outstandingObligations,
      delivery: { ...next.delivery, outstanding: outstandingObligations },
      updatedAt: changed ? next.updatedAt : input.now,
    }
    changed = true
  }
  void changed
  return {
    assignment: next,
    report: {
      assignmentId: assignment.assignmentId,
      change: assignment.change,
      generation: next.generation,
      status,
      worktreeVerified,
      ...(head === undefined ? {} : { head }),
      completedOperations,
      outstandingObligations,
      outstandingReviews,
      recognizedReviews,
      recognizedIntegrations,
      blockers,
      actions,
    },
  }
}
