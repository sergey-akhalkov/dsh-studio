import { createHash } from 'node:crypto'
import {
  exactStartTag,
  LANE_ID,
  type LaneStartTag,
  PLAN_LANE_ID,
  planLaneTag,
  startTagsOf,
} from '../lanes.js'
import type {
  AssignmentAttempt,
  ExecutionChild,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionState,
  LaneMode,
} from './contracts.js'

/**
 * Assignment identity, runtime observations and the authenticated start
 * binding shared by the Workflows and goal-continuity start resolvers.
 * Activation itself lives in the subagent adapter; every fact that could
 * establish work ownership is recorded here before submission.
 */

export const ACTIVE_ATTEMPT_STATES: ReadonlySet<AssignmentAttempt['attemptState']> = new Set([
  'intent',
  'submitted',
  'accepted',
  'confirmed',
])

const TERMINAL_LANE_STATES: ReadonlySet<ExecutionState> = new Set([
  'stopping',
  'stopped',
  'completed',
  'failed',
])

export class AssignmentValidationError extends Error {
  override readonly name = 'AssignmentValidationError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export interface AssignmentMetadata {
  readonly assignmentId: string
  readonly executionId: string
  readonly laneId: string
  readonly tag: string
  readonly fingerprint: string
  readonly parentSessionId: string
  readonly root: string
  readonly generation: number
  readonly owner: string
  readonly mode: LaneMode
  readonly scope: readonly string[]
  readonly checkpointId: string
  readonly originTurn: number
  readonly parentPlanKey?: string
  readonly childId?: string
  readonly runId?: string
  readonly existingChildId?: string
  readonly existingRunId?: string
  readonly partitionFingerprint?: string
  readonly provider?: string
}

/** The attempt record plus the delivery/identity fields kept beside the contract. */
export interface AssignmentAttemptRecord extends AssignmentAttempt {
  readonly metadata?: AssignmentMetadata
  readonly messageId?: string
  readonly deliveryId?: string
  readonly acceptedAt?: number
  readonly owner?: string
  readonly scope?: readonly string[]
  readonly checkpointId?: string
  readonly originTurn?: number
  readonly parentPlanKey?: string
  readonly childFingerprint?: string
}

export interface AssignmentBinding {
  readonly bindingId: string
  readonly executionId: string
  readonly scopeRevision: number
  readonly rootSessionId: string
  readonly originTurn: number
  readonly checkpointId: string
  readonly laneId: string
  readonly parentPlanKey?: string
  readonly child?: ExecutionChild
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: LaneMode
  readonly fingerprint: string
  readonly assignmentId: string
  readonly root: string
  readonly generation: number
  readonly tag: string
  readonly tagKind: LaneStartTag['kind']
  readonly attemptState?: AssignmentAttempt['attemptState']
  readonly runtimeChildId?: string
  readonly runId?: string
}

export interface AssignmentBindingInput {
  readonly executionId: string
  readonly assignmentId: string
  readonly scopeRevision: number
  readonly rootSessionId: string
  readonly originTurn: number
  readonly checkpointId?: string
  readonly laneId: string
  readonly parentPlanKey?: string
  readonly child?: ExecutionChild
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: LaneMode
  readonly fingerprint: string
  readonly root: string
  readonly generation: number
  readonly attemptState?: AssignmentAttempt['attemptState']
  readonly runtimeChildId?: string
  readonly runId?: string
}

/** The deterministic checkpoint id of an originating root turn. */
export function checkpointIdFor(sessionId: string, turn: number): string {
  const digest = createHash('sha256').update(`${sessionId}:${turn}`).digest('hex').slice(0, 8)
  return `checkpoint-${turn}-${digest}`
}

/**
 * The one exact tag of a managed lane. Plan lanes and execution children of a
 * plan lane use `lane-tag: <change>#<n>`; every ad-hoc lane keeps its
 * checkpoint tag. The execution child identity lives in the binding, not here.
 */
export function assignmentTagFor(input: {
  readonly laneId: string
  readonly parentPlanKey?: string
  readonly checkpointId: string
}): { readonly tag: string; readonly tagKind: LaneStartTag['kind'] } {
  const identity = input.parentPlanKey ?? input.laneId
  if (PLAN_LANE_ID.test(identity)) {
    const [change, n] = identity.split('#')
    const position = Number(n)
    if (change === undefined || !Number.isSafeInteger(position) || position <= 0) {
      throw new AssignmentValidationError(
        'INVALID_TAG',
        `lane identity "${identity}" is not a plan lane`,
      )
    }
    return { tag: planLaneTag(change, { n: position }), tagKind: 'plan' }
  }
  if (!LANE_ID.test(identity)) {
    throw new AssignmentValidationError('INVALID_TAG', `lane identity "${identity}" is not legal`)
  }
  return { tag: `checkpoint-lane: ${input.checkpointId}/${identity}`, tagKind: 'checkpoint' }
}

/** Record the standalone binding before a managed start is submitted. */
export function createStandaloneBinding(input: AssignmentBindingInput): AssignmentBinding {
  if (input.executionId === '' || input.assignmentId === '') {
    throw new AssignmentValidationError(
      'INVALID_BINDING',
      'a binding needs an execution and assignment id',
    )
  }
  if (!Number.isSafeInteger(input.originTurn) || input.originTurn < 0) {
    throw new AssignmentValidationError(
      'INVALID_BINDING',
      'a binding needs a non-negative origin turn',
    )
  }
  if (input.rootSessionId === '' || input.owner === '' || input.root === '') {
    throw new AssignmentValidationError(
      'INVALID_BINDING',
      'a binding needs root session, owner and verified root',
    )
  }
  if (input.fingerprint === '' || (input.mode !== 'read' && input.mode !== 'write')) {
    throw new AssignmentValidationError(
      'INVALID_BINDING',
      'a binding needs a fingerprint and lane mode',
    )
  }
  if (input.scope.some((path) => typeof path !== 'string' || path.trim() === '')) {
    throw new AssignmentValidationError('INVALID_BINDING', 'a binding scope contains an empty path')
  }
  if (input.child !== undefined) {
    if (!LANE_ID.test(input.child.childId)) {
      throw new AssignmentValidationError(
        'INVALID_BINDING',
        `execution child id "${input.child.childId}" is not legal`,
      )
    }
    if (input.parentPlanKey !== undefined && input.parentPlanKey !== input.child.parentPlanKey) {
      throw new AssignmentValidationError(
        'INVALID_BINDING',
        'the child partition does not belong to the bound parent plan key',
      )
    }
    if (
      input.child.fingerprint === '' ||
      input.child.mode !== input.mode ||
      input.child.parentPlanKey === ''
    ) {
      throw new AssignmentValidationError(
        'INVALID_BINDING',
        'the execution child binding is incomplete',
      )
    }
    if (!samePathSet(input.scope, input.child.paths)) {
      throw new AssignmentValidationError(
        'INVALID_BINDING',
        'the execution child paths differ from the binding scope',
      )
    }
  }
  const checkpointId = input.checkpointId ?? checkpointIdFor(input.rootSessionId, input.originTurn)
  if (checkpointId !== checkpointIdFor(input.rootSessionId, input.originTurn)) {
    throw new AssignmentValidationError(
      'INVALID_BINDING',
      'the binding carries a mismatched checkpoint id',
    )
  }
  const parentPlanKey = input.child?.parentPlanKey ?? input.parentPlanKey
  const { tag, tagKind } = assignmentTagFor({
    laneId: input.laneId,
    ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
    checkpointId,
  })
  const parsed = exactStartTag(tag)
  if (parsed === undefined || parsed.kind !== tagKind || parsed.text !== tag) {
    throw new AssignmentValidationError(
      'INVALID_TAG',
      `the managed tag "${tag}" is not exactly one legal tag`,
    )
  }
  return {
    bindingId: `${input.executionId}:${input.laneId}:${input.assignmentId}`,
    executionId: input.executionId,
    scopeRevision: input.scopeRevision,
    rootSessionId: input.rootSessionId,
    originTurn: input.originTurn,
    checkpointId,
    laneId: input.laneId,
    ...(parentPlanKey === undefined ? {} : { parentPlanKey }),
    ...(input.child === undefined ? {} : { child: input.child }),
    owner: input.owner,
    scope: [...input.scope],
    mode: input.mode,
    fingerprint: input.fingerprint,
    assignmentId: input.assignmentId,
    root: input.root,
    generation: input.generation,
    tag,
    tagKind,
    ...(input.attemptState === undefined ? {} : { attemptState: input.attemptState }),
    ...(input.runtimeChildId === undefined ? {} : { runtimeChildId: input.runtimeChildId }),
    ...(input.runId === undefined ? {} : { runId: input.runId }),
  }
}

/** Carry the confirmed delivery identity onto the binding without changing its scope. */
export function updateBindingAttempt(
  binding: AssignmentBinding,
  attempt: Pick<AssignmentAttempt, 'attemptState' | 'childId' | 'runId'>,
): AssignmentBinding {
  return {
    ...binding,
    attemptState: attempt.attemptState,
    ...(attempt.childId === undefined ? {} : { runtimeChildId: attempt.childId }),
    ...(attempt.runId === undefined ? {} : { runId: attempt.runId }),
  }
}

export interface AssignmentSubmission {
  readonly attempt: AssignmentAttemptRecord
  readonly metadata: AssignmentMetadata
  readonly binding: AssignmentBinding
  readonly executionId: string
  readonly laneId: string
  readonly ownerSessionId: string
  readonly checkpointId: string
  readonly originTurn: number
  readonly kind: AssignmentAttempt['kind']
  readonly tag: string
  readonly prompt: string
  readonly root: string
  readonly mode: LaneMode
  readonly scope: readonly string[]
  readonly fingerprint: string
  readonly childId?: string
  readonly runId?: string
  readonly provider?: string
  readonly child?: ExecutionChild
  readonly parentPlanKey?: string
}

export interface AssignmentSubmissionAck {
  readonly assignmentId: string
  readonly kind: AssignmentAttempt['kind']
  readonly childId: string
  readonly accepted: boolean
  readonly runId?: string
  readonly messageId?: string
  readonly deliveryId?: string
}

export interface RuntimeAssignmentObservation {
  readonly childId: string
  readonly runId?: string
  readonly parentSessionId?: string
  readonly cwd?: string
  readonly root?: string
  readonly accepted?: boolean
  readonly active?: boolean
  readonly exited?: boolean
  readonly stopReason?: string
  readonly assignmentId?: string
  readonly messageId?: string
  readonly deliveryId?: string
  readonly tag?: string
  readonly provider?: string
}

export interface AssignmentObservationOutcome {
  readonly action: 'confirmed' | 'exited' | 'ignored' | 'rejected'
  readonly assignmentId?: string
  readonly childId: string
  readonly reason?: string
}

export interface ObservationContext {
  readonly now: number
  readonly rootSessionId?: string
  readonly laneFingerprint?: string
  readonly root?: string
}

export interface RuntimeObservationResult {
  readonly outcome: AssignmentObservationOutcome
  readonly updated?: AssignmentAttemptRecord
  readonly binding?: AssignmentBinding
}

function foldPath(value: string): string {
  const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function sameRoot(left: string, right: string): boolean {
  return foldPath(left) === foldPath(right)
}

function normalizePath(value: string): string {
  const unified = value.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function samePathSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const a = [...left].map(normalizePath).sort()
  const b = [...right].map(normalizePath).sort()
  return a.every((value, index) => value === b[index])
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const a = [...left].sort()
  const b = [...right].sort()
  return a.every((value, index) => value === b[index])
}

function sameChild(left: ExecutionChild, right: ExecutionChild): boolean {
  return (
    left.childId === right.childId &&
    left.parentPlanKey === right.parentPlanKey &&
    left.parentHeadingFingerprint === right.parentHeadingFingerprint &&
    left.partitionRevision === right.partitionRevision &&
    left.mode === right.mode &&
    left.fingerprint === right.fingerprint &&
    sameStringSet(left.taskIds, right.taskIds) &&
    sameStringSet(left.deliverableSubsets, right.deliverableSubsets) &&
    samePathSet(left.paths, right.paths)
  )
}

export interface ManagedStartQuery {
  readonly args: Readonly<Record<string, unknown>>
  readonly rootSessionId: string
  readonly turn?: number
  readonly state: ExecutionRegistryState
  readonly bindings: readonly AssignmentBinding[]
  readonly ordinaryLane?: {
    readonly owner?: string
    readonly fingerprint: string
    readonly mode: LaneMode
    readonly scope?: readonly string[]
    readonly root?: string
  }
  readonly assignmentId?: string
  readonly checkpointId?: string
}

export interface ManagedStartEvidence {
  readonly executionId: string
  readonly assignmentId: string
  readonly laneId: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: LaneMode
  readonly fingerprint: string
  readonly root: string
  readonly tag: string
  readonly tagKind: LaneStartTag['kind']
  readonly checkpointId: string
  readonly originTurn: number
  readonly parentPlanKey?: string
  readonly child?: ExecutionChild
  readonly runtimeChildId?: string
  readonly runId?: string
  readonly attemptState: AssignmentAttempt['attemptState']
}

/**
 * Resolve the authenticated managed binding a worker start names. The ordinary
 * plan or checkpoint record stays authoritative: when present and
 * contradictory, the binding cannot assign the lane. A stale attempt, wrong
 * root, parent, owner, fingerprint or partition resolves nothing.
 */
export function resolveManagedStart(query: ManagedStartQuery): ManagedStartEvidence | undefined {
  const tags = startTagsOf(query.args)
  if (tags.length !== 1) return undefined
  const startTag = tags[0] as LaneStartTag
  const valid: ManagedStartEvidence[] = []
  for (const binding of query.bindings) {
    if (binding.tag !== startTag.text) continue
    if (query.assignmentId !== undefined && binding.assignmentId !== query.assignmentId) continue
    if (binding.rootSessionId !== query.rootSessionId) continue
    if (query.turn !== undefined && binding.originTurn !== query.turn) continue
    if (binding.checkpointId !== checkpointIdFor(binding.rootSessionId, binding.originTurn))
      continue
    if (query.checkpointId !== undefined && binding.checkpointId !== query.checkpointId) continue
    let expectedTag: { tag: string; tagKind: LaneStartTag['kind'] }
    try {
      expectedTag = assignmentTagFor({
        laneId: binding.laneId,
        ...(binding.parentPlanKey === undefined ? {} : { parentPlanKey: binding.parentPlanKey }),
        checkpointId: binding.checkpointId,
      })
    } catch {
      continue
    }
    if (expectedTag.tag !== binding.tag || expectedTag.tagKind !== binding.tagKind) continue
    const execution = query.state.executions[binding.executionId]
    if (execution === undefined) continue
    if (execution.scopeRevision !== binding.scopeRevision) continue
    if (execution.generation !== binding.generation) continue
    if (query.state.stopped[execution.executionId] !== undefined) continue
    if (TERMINAL_LANE_STATES.has(execution.state)) continue
    if (execution.rootSessionId !== binding.rootSessionId) continue
    const authorization = query.state.authorizations[execution.authorizationId]
    if (authorization === undefined) continue
    if (authorization.rootSessionId !== binding.rootSessionId) continue
    if (authorization.scopeRevision !== binding.scopeRevision) continue
    if (authorization.generation !== binding.generation) continue
    const assignment = query.state.assignments[binding.assignmentId]
    if (assignment === undefined) continue
    if (assignment.executionId !== binding.executionId) continue
    if (assignment.laneId !== binding.laneId) continue
    if (assignment.fingerprint !== binding.fingerprint) continue
    if (assignment.tag !== binding.tag) continue
    if (assignment.generation !== binding.generation) continue
    if (assignment.parentSessionId !== binding.rootSessionId) continue
    if (assignment.attemptState === 'failed' || assignment.attemptState === 'exited') continue
    if (binding.attemptState !== undefined && binding.attemptState !== assignment.attemptState)
      continue
    if (binding.runtimeChildId !== undefined && assignment.childId !== binding.runtimeChildId)
      continue
    if (binding.runId !== undefined && assignment.runId !== binding.runId) continue
    const lane = execution.lanes.find((entry) => entry.id === binding.laneId)
    if (lane === undefined) continue
    if (lane.state === 'completed' || lane.state === 'cancelled' || lane.state === 'failed')
      continue
    if (lane.owner !== binding.owner) continue
    if (lane.fingerprint !== binding.fingerprint) continue
    if (lane.mode !== binding.mode) continue
    if (!samePathSet(lane.paths, binding.scope)) continue
    if (lane.worktree !== undefined && !sameRoot(lane.worktree, binding.root)) continue
    if (assignment.root !== undefined && !sameRoot(assignment.root, binding.root)) continue
    if (binding.child !== undefined) {
      if (lane.child === undefined || !sameChild(lane.child, binding.child)) continue
    } else if (lane.child !== undefined) {
      continue
    }
    if (query.ordinaryLane !== undefined) {
      const ordinary = query.ordinaryLane
      if (ordinary.fingerprint !== binding.fingerprint) continue
      if (ordinary.mode !== binding.mode) continue
      if (ordinary.owner !== undefined && ordinary.owner !== binding.owner) continue
      if (ordinary.scope !== undefined && !samePathSet(ordinary.scope, binding.scope)) continue
      if (ordinary.root !== undefined && !sameRoot(ordinary.root, binding.root)) continue
    }
    valid.push({
      executionId: binding.executionId,
      assignmentId: binding.assignmentId,
      laneId: binding.laneId,
      owner: binding.owner,
      scope: [...binding.scope],
      mode: binding.mode,
      fingerprint: binding.fingerprint,
      root: binding.root,
      tag: binding.tag,
      tagKind: binding.tagKind,
      checkpointId: binding.checkpointId,
      originTurn: binding.originTurn,
      ...(binding.parentPlanKey === undefined ? {} : { parentPlanKey: binding.parentPlanKey }),
      ...(binding.child === undefined ? {} : { child: binding.child }),
      ...(binding.runtimeChildId === undefined ? {} : { runtimeChildId: binding.runtimeChildId }),
      ...(binding.runId === undefined ? {} : { runId: binding.runId }),
      attemptState: assignment.attemptState,
    })
  }
  return valid.length === 1 ? valid[0] : undefined
}

export interface WorkflowsStartTarget {
  readonly callId: ''
  readonly change: string
  readonly laneKey: string
  readonly planTag?: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly scope: readonly string[]
  readonly cwd?: string
  readonly managed: ManagedStartEvidence
}

export interface GoalContinuityStartTarget {
  readonly callId: ''
  readonly tag: LaneStartTag
  readonly laneKey: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly scope: readonly string[]
  readonly cwd?: string
  readonly managed: ManagedStartEvidence
}

function managedLaneKey(managed: ManagedStartEvidence): string {
  return managed.child?.childId ?? managed.parentPlanKey ?? managed.laneId
}

/** The shape the Workflows `laneStartTarget` resolver consumes for managed work. */
export function resolveWorkflowsStartTarget(
  query: ManagedStartQuery,
): WorkflowsStartTarget | undefined {
  const managed = resolveManagedStart(query)
  if (managed === undefined) return undefined
  const cwd = typeof query.args.cwd === 'string' ? query.args.cwd : undefined
  const tag = exactStartTag(managed.tag)
  const planTag =
    managed.tagKind === 'plan' &&
    tag !== undefined &&
    tag.change !== undefined &&
    tag.n !== undefined
      ? `${tag.change}#${String(tag.n)}`
      : undefined
  return {
    callId: '',
    change: tag?.kind === 'plan' ? (tag.change ?? '') : '',
    laneKey: managedLaneKey(managed),
    ...(planTag === undefined ? {} : { planTag }),
    fingerprint: managed.fingerprint,
    mode: managed.mode,
    scope: [...managed.scope],
    ...(cwd === undefined ? {} : { cwd }),
    managed,
  }
}

/** The shape goal-continuity's `laneStartOf` resolver consumes for managed work. */
export function resolveGoalContinuityStartTarget(
  query: ManagedStartQuery,
): GoalContinuityStartTarget | undefined {
  const managed = resolveManagedStart(query)
  if (managed === undefined) return undefined
  const tag = exactStartTag(managed.tag)
  if (tag === undefined) return undefined
  const cwd = typeof query.args.cwd === 'string' ? query.args.cwd : undefined
  return {
    callId: '',
    tag,
    laneKey: managedLaneKey(managed),
    fingerprint: managed.fingerprint,
    mode: managed.mode,
    scope: [...managed.scope],
    ...(cwd === undefined ? {} : { cwd }),
    managed,
  }
}

export function matchRuntimeObservationAttempt(
  attempts: Readonly<Record<string, AssignmentAttempt>>,
  observation: RuntimeAssignmentObservation,
): AssignmentAttemptRecord | undefined {
  const records = Object.values(attempts) as AssignmentAttemptRecord[]
  if (observation.assignmentId !== undefined) {
    const exact = records.find((attempt) => attempt.assignmentId === observation.assignmentId)
    if (exact === undefined) return undefined
    if (observation.tag !== undefined && exact.tag !== observation.tag) return undefined
    return exact
  }
  const correlated = records.filter(
    (attempt) =>
      (observation.tag !== undefined && attempt.tag === observation.tag) ||
      attempt.childId === observation.childId ||
      (observation.runId !== undefined && attempt.runId === observation.runId),
  )
  const active = correlated.filter((attempt) => ACTIVE_ATTEMPT_STATES.has(attempt.attemptState))
  if (active.length === 1) return active[0]
  if (active.length > 1) {
    const byChild = active.filter((attempt) => attempt.childId === observation.childId)
    if (byChild.length === 1) return byChild[0]
    return undefined
  }
  if (correlated.length === 1) return correlated[0]
  return undefined
}

/**
 * Reconcile one runtime observation against the durable attempts. A provider
 * acknowledgment is not confirmation; only matching parent, run, root,
 * acceptance and tag/fingerprint evidence confirms an assignment.
 */
export function applyRuntimeObservation(
  attempts: Readonly<Record<string, AssignmentAttempt>>,
  observation: RuntimeAssignmentObservation,
  context: ObservationContext,
): RuntimeObservationResult {
  const reject = (reason: string, assignmentId?: string): RuntimeObservationResult => ({
    outcome: {
      action: 'rejected',
      ...(assignmentId === undefined ? {} : { assignmentId }),
      childId: observation.childId,
      reason,
    },
  })
  const matched = matchRuntimeObservationAttempt(attempts, observation)
  if (matched === undefined) {
    return {
      outcome: { action: 'ignored', childId: observation.childId, reason: 'unmatched_observation' },
    }
  }
  const assignmentId = matched.assignmentId
  if (matched.attemptState === 'failed' || matched.attemptState === 'exited') {
    return {
      outcome: {
        action: 'ignored',
        assignmentId,
        childId: observation.childId,
        reason: 'attempt_terminal',
      },
    }
  }
  if (observation.tag !== undefined && observation.tag !== matched.tag) {
    return reject('tag_mismatch', assignmentId)
  }
  if (
    observation.parentSessionId !== undefined &&
    observation.parentSessionId !== matched.parentSessionId
  ) {
    return reject('wrong_parent', assignmentId)
  }
  if (context.rootSessionId !== undefined && context.rootSessionId !== matched.parentSessionId) {
    return reject('wrong_parent', assignmentId)
  }
  if (context.laneFingerprint !== undefined && context.laneFingerprint !== matched.fingerprint) {
    return reject('stale_fingerprint', assignmentId)
  }
  if (
    context.root !== undefined &&
    matched.root !== undefined &&
    !sameRoot(context.root, matched.root)
  ) {
    return reject('stale_root', assignmentId)
  }
  if (matched.childId !== undefined && matched.childId !== observation.childId) {
    return reject('wrong_child', assignmentId)
  }
  if (observation.assignmentId !== undefined && observation.assignmentId !== matched.assignmentId) {
    return reject('wrong_assignment', assignmentId)
  }
  const observedRoot = observation.cwd ?? observation.root
  const expectedRoot = matched.root ?? context.root
  if (observation.exited === true) {
    if (
      matched.runId !== undefined &&
      observation.runId !== undefined &&
      matched.runId !== observation.runId
    ) {
      return reject('stale_run', assignmentId)
    }
    if (
      matched.runId !== undefined &&
      (observation.runId === undefined || observation.runId === '')
    ) {
      return reject('missing_run', assignmentId)
    }
    if (
      observedRoot !== undefined &&
      observedRoot !== '' &&
      expectedRoot !== undefined &&
      !sameRoot(observedRoot, expectedRoot)
    ) {
      return reject('wrong_root', assignmentId)
    }
    if (
      matched.parentSessionId !== undefined &&
      observation.parentSessionId !== undefined &&
      observation.parentSessionId !== matched.parentSessionId
    ) {
      return reject('wrong_parent', assignmentId)
    }
    const updated: AssignmentAttemptRecord = {
      ...matched,
      attemptState: 'exited',
      endedAt: context.now,
      ...(matched.childId === undefined ? { childId: observation.childId } : {}),
      ...(matched.runId === undefined && observation.runId !== undefined
        ? { runId: observation.runId }
        : {}),
      ...(observation.stopReason === undefined ? {} : { failure: observation.stopReason }),
    }
    return {
      outcome: { action: 'exited', assignmentId, childId: observation.childId },
      updated,
    }
  }
  if (observedRoot === undefined || observedRoot === '') {
    return reject('missing_root', assignmentId)
  }
  if (expectedRoot === undefined || !sameRoot(observedRoot, expectedRoot)) {
    return reject('wrong_root', assignmentId)
  }
  if (observation.parentSessionId === undefined) {
    return reject('missing_parent', assignmentId)
  }
  if (observation.accepted !== true || observation.active === false) {
    return reject('not_accepted', assignmentId)
  }
  if (observation.runId === undefined || observation.runId === '') {
    return reject('missing_run', assignmentId)
  }
  if (matched.runId !== undefined && matched.runId !== observation.runId) {
    return reject('wrong_run', assignmentId)
  }
  if (matched.kind === 'continuation' && matched.runId === undefined) {
    return reject('missing_expected_run', assignmentId)
  }
  if (matched.kind === 'continuation') {
    if (observation.assignmentId !== matched.assignmentId) {
      return reject('missing_assignment_receipt', assignmentId)
    }
    const expectedDelivery = matched.deliveryId ?? matched.messageId
    const observedDelivery = observation.deliveryId ?? observation.messageId
    if (expectedDelivery === undefined || observedDelivery !== expectedDelivery) {
      return reject('missing_delivery_receipt', assignmentId)
    }
  }
  if (matched.kind === 'cold_resume') {
    const existingRunId = matched.metadata?.existingRunId
    if (existingRunId !== undefined && observation.runId === existingRunId) {
      return reject('stale_run', assignmentId)
    }
  }
  if (matched.attemptState === 'confirmed') {
    if (matched.childId === observation.childId && matched.runId === observation.runId) {
      return {
        outcome: {
          action: 'ignored',
          assignmentId,
          childId: observation.childId,
          reason: 'duplicate_confirmation',
        },
      }
    }
    return reject('conflicting_confirmation', assignmentId)
  }
  const metadata =
    matched.metadata === undefined
      ? undefined
      : {
          ...matched.metadata,
          childId: observation.childId,
          runId: observation.runId,
        }
  const updated: AssignmentAttemptRecord = {
    ...matched,
    attemptState: 'confirmed',
    childId: observation.childId,
    runId: observation.runId,
    confirmedAt: context.now,
    acceptedAt: matched.acceptedAt ?? context.now,
    startedAt: matched.startedAt ?? context.now,
    ...(metadata === undefined ? {} : { metadata }),
  }
  return {
    outcome: { action: 'confirmed', assignmentId, childId: observation.childId },
    updated,
  }
}

/** Whether a lane may receive a new attempt without duplicating an active owner. */
export function activeAttemptForLane(
  state: ExecutionRegistryState,
  executionId: string,
  laneId: string,
): AssignmentAttemptRecord | undefined {
  for (const attempt of Object.values(state.assignments) as AssignmentAttemptRecord[]) {
    if (attempt.executionId !== executionId || attempt.laneId !== laneId) continue
    if (ACTIVE_ATTEMPT_STATES.has(attempt.attemptState)) return attempt
  }
  return undefined
}

/** A lane's current fingerprint, mode or scope change invalidates its binding. */
export function bindingMatchesLane(binding: AssignmentBinding, lane: ExecutionLane): boolean {
  if (lane.id !== binding.laneId) return false
  if (lane.fingerprint !== binding.fingerprint) return false
  if (lane.mode !== binding.mode) return false
  if (lane.owner !== binding.owner) return false
  if (!samePathSet(lane.paths, binding.scope)) return false
  if (lane.worktree !== undefined && !sameRoot(lane.worktree, binding.root)) return false
  if (binding.child !== undefined) {
    if (lane.child === undefined || !sameChild(lane.child, binding.child)) return false
  } else if (lane.child !== undefined) {
    return false
  }
  return true
}
