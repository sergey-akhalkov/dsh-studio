/** Shared wire contracts for the zero-latency Workflows runtime. No I/O in this module. */

export const RUNTIME_CONTRACT_VERSION = 1
export const MAX_EVENT_PAYLOAD_BYTES = 4096
export const MAX_EVENT_TEXT_LENGTH = 1024

export type RuntimePriority = 0 | 1 | 2 | 3 | 4

export const PRIORITY = {
  requiredEvent: 0,
  gateOrCancel: 1,
  admissionOrPublish: 2,
  snapshotOrDigest: 3,
  reconciliationOrRetention: 4,
} as const satisfies Record<string, RuntimePriority>

export type WorkflowEventKind =
  | 'session/opened'
  | 'turn/started'
  | 'step/started'
  | 'tool/requested'
  | 'tool/completed'
  | 'workspace/invalidated'
  | 'owner/intent'
  | 'owner/milestone'
  | 'record/submitted'
  | 'turn/stopping'
  | 'run/requested'
  | 'run/admitted'
  | 'inputs/prepared'
  | 'reviewer/activated'
  | 'reviewer/completed'
  | 'evidence/published'
  | 'gate/requested'
  | 'gate/invalidated'
  | 'lease/expired'
  | 'recovery/requested'
  | 'timer/due'

export type CompactPrimitive = string | number | boolean | null
export type CompactPayload = Readonly<
  Record<string, CompactPrimitive | readonly CompactPrimitive[]>
>

export interface WorkflowEvent {
  readonly v: typeof RUNTIME_CONTRACT_VERSION
  readonly eventId: string
  readonly producerId: string
  readonly producerEpoch: number
  readonly sequence: number
  readonly workspaceId: string
  readonly sessionId?: string
  readonly turnId?: string
  readonly stepId?: string
  readonly kind: WorkflowEventKind
  readonly observedAt: number
  readonly payload: CompactPayload
  /** Required events may only be shed after invalidating protected authority. */
  readonly mandatory?: boolean
  /** Events with the same identity are applied at most once. */
  readonly dedupeKey?: string
}

export type EventStage =
  | 'observed'
  | 'submitted'
  | 'persisted'
  | 'applied'
  | 'effects-scheduled'
  | 'settled'

export interface AreaWatermarks {
  readonly observedSequence: number
  readonly persistedSequence: number
  readonly appliedSequence: number
  readonly settledSequence: number
}

export interface JournalRecord {
  readonly position: number
  readonly event: WorkflowEvent
  readonly persistedAt: number
  readonly checksum?: string
}

export interface JournalCheckpoint {
  readonly area: string
  readonly throughSequence: number
  readonly position: number
  readonly savedAt: number
  readonly appliedThrough: Readonly<Record<string, number>>
}

export type ProtectedOperation =
  | 'archive'
  | 'managed-merge'
  | 'goal-completion'
  | 'workflows-start'
  | 'workflows-resume'
  | 'workflows-cancel'
  | 'workflows-update'
  | 'workflows-note'
  | 'workflows-evidence'
  | 'workflows-adopt'
  | 'workflows-execution'

export type GateVerdict = 'ALLOW' | 'DENY' | 'PENDING'

export interface DecisionBoundaries {
  readonly runtimeEpoch: number
  readonly workspaceGeneration: number
  readonly definitionsRevision: string
  readonly storeRevision: string
  readonly changeRevision: string
  readonly evidenceRevision: string
  readonly ownerFrontier: number
  readonly evaluatedThrough: number
}

export interface PreparedDecision {
  readonly scopeId: string
  readonly operation: ProtectedOperation
  readonly verdict: GateVerdict
  readonly reason: string
  readonly boundaries: DecisionBoundaries
  readonly operationFingerprint: string
  readonly expiresAt: number
  readonly authorizationId?: string
}

export interface GateRequest {
  readonly scopeId: string
  readonly operation: ProtectedOperation
  readonly operationFingerprint: string
  readonly boundaries: DecisionBoundaries
  readonly now: number
}

export interface MutationReceipt {
  readonly ok: true
  readonly requestId: string
  readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed'
  readonly durable: boolean
  readonly phase: RunPhase
  readonly runId?: string
  readonly reason?: string
}

export type RunPhase =
  | 'queued'
  | 'accepted'
  | 'admitted'
  | 'preparing-inputs'
  | 'snapshot-ready'
  | 'activating'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface RuntimeLease {
  readonly ownerId: string
  readonly epoch: number
  readonly expiresAt: number
  readonly storeRevision: string
}

export interface HostProjectionDelta {
  readonly workspaceId: string
  readonly runtimeEpoch: number
  readonly definitionsRevision?: string
  readonly storeRevision?: string
  readonly decisions?: readonly PreparedDecision[]
  readonly invalidatedScopes?: readonly string[]
  readonly poisonedEventIds?: readonly string[]
  readonly resolvedEventIds?: readonly string[]
  readonly definitionsState?: DefinitionsState
  readonly leases?: readonly RuntimeLease[]
}

export interface DefinitionsState {
  readonly state: 'idle' | 'loading' | 'ready' | 'empty' | 'failed'
  readonly revision: string
  readonly error?: string
}

export interface RuntimeMetricsSnapshot {
  readonly eventPersistLatencyMs: number
  readonly eventApplyLatencyMs: number
  readonly oldestPendingMs: number
  readonly historyLoadMs: number
  readonly historyVerifyMs: number
  readonly singleflightJoinCount: number
  readonly gitStatusMs: number
  readonly gitDigestMs: number
  readonly snapshotQueueWaitMs: number
  readonly snapshotCopyMs: number
  readonly snapshotCacheHitRatio: number
  readonly leaseWaitMs: number
  readonly schedulerQueueWaitMs: number
}

export interface HandlerSpan {
  readonly handler: string
  readonly ownWorkMs: number
  readonly excludedNextMs: number
  readonly excludedGuardMs: number
  readonly budgetMs: number
  readonly exceeded: boolean
  readonly at: number
}

/** Pure structural check; it never inspects the filesystem. */
export function validateWorkflowEvent(value: unknown): WorkflowEvent | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const event = value as Record<string, unknown>
  if (event.v !== RUNTIME_CONTRACT_VERSION) return undefined
  if (!nonEmptyString(event.eventId) || !nonEmptyString(event.producerId)) return undefined
  if (!nonNegativeInteger(event.producerEpoch) || !nonNegativeInteger(event.sequence))
    return undefined
  if (!nonEmptyString(event.workspaceId) || typeof event.kind !== 'string') return undefined
  if (typeof event.observedAt !== 'number' || !Number.isFinite(event.observedAt)) return undefined
  if (event.sessionId !== undefined && !nonEmptyString(event.sessionId)) return undefined
  if (event.turnId !== undefined && !nonEmptyString(event.turnId)) return undefined
  if (event.stepId !== undefined && !nonEmptyString(event.stepId)) return undefined
  if (typeof event.payload !== 'object' || event.payload === null || Array.isArray(event.payload))
    return undefined
  if (!compactPayload(event.payload as Record<string, unknown>)) return undefined
  if (event.dedupeKey !== undefined && !nonEmptyString(event.dedupeKey)) return undefined
  return event as unknown as WorkflowEvent
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_EVENT_TEXT_LENGTH
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function compactPayload(payload: Record<string, unknown>): payload is CompactPayload {
  for (const [key, value] of Object.entries(payload)) {
    if (key.length === 0 || key.length > 128) return false
    if (Array.isArray(value)) {
      if (value.length > 128) return false
      if (!value.every((entry) => compactPrimitive(entry))) return false
    } else if (!compactPrimitive(value)) return false
  }
  return true
}

function compactPrimitive(value: unknown): value is CompactPrimitive {
  if (value === null) return true
  if (typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.length <= MAX_EVENT_TEXT_LENGTH
}

/** Returns false for absent, expired, or boundary-mismatched decisions. */
export function preparedDecisionAllows(
  decision: PreparedDecision | undefined,
  request: GateRequest,
): boolean {
  if (decision === undefined) return false
  if (decision.verdict !== 'ALLOW') return false
  if (decision.expiresAt <= request.now) return false
  if (decision.scopeId !== request.scopeId || decision.operation !== request.operation) return false
  if (decision.operationFingerprint !== request.operationFingerprint) return false
  if (decision.authorizationId === undefined || decision.authorizationId === '') return false
  const expected = request.boundaries
  const actual = decision.boundaries
  return (
    actual.runtimeEpoch === expected.runtimeEpoch &&
    actual.workspaceGeneration === expected.workspaceGeneration &&
    actual.definitionsRevision === expected.definitionsRevision &&
    actual.storeRevision === expected.storeRevision &&
    actual.changeRevision === expected.changeRevision &&
    actual.evidenceRevision === expected.evidenceRevision &&
    actual.ownerFrontier === expected.ownerFrontier &&
    actual.evaluatedThrough >= expected.evaluatedThrough
  )
}

export function submittedReceipt(requestId: string, runId?: string): MutationReceipt {
  return {
    ok: true,
    requestId,
    status: 'submitted',
    durable: false,
    phase: 'queued',
    ...(runId === undefined ? {} : { runId }),
  }
}

export function acceptedReceipt(
  requestId: string,
  runId: string,
  phase: RunPhase,
): MutationReceipt {
  return { ok: true, requestId, status: 'accepted', durable: true, phase, runId }
}
