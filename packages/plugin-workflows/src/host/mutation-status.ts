/**
 * Pure projection of a durable workflows mutation receipt: which phase the
 * request is in, whether it is durable and pending, why it is still waiting,
 * and which cancellation path exists. No I/O and no DSH imports, so the Host
 * and the Client read the same receipt shape without trusting its fields.
 */

export const WORKFLOWS_MUTATION_PHASES = [
  'queued',
  'accepted',
  'admitted',
  'preparing-inputs',
  'snapshot-ready',
  'activating',
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const

export type WorkflowsMutationPhase = (typeof WORKFLOWS_MUTATION_PHASES)[number]
export type WorkflowsMutationStatus = 'submitted' | 'accepted' | 'cancelled' | 'failed'
export type WorkflowsMutationOperation = 'start' | 'resume' | 'cancel'

const STATUSES: ReadonlySet<string> = new Set(['submitted', 'accepted', 'cancelled', 'failed'])
const OPERATIONS: ReadonlySet<string> = new Set(['start', 'resume', 'cancel'])
const PHASES: ReadonlySet<string> = new Set(WORKFLOWS_MUTATION_PHASES)
const TERMINAL_PHASES: ReadonlySet<WorkflowsMutationPhase> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
const MAX_ID_LENGTH = 200
const MAX_REASON_LENGTH = 600

/** The subset of a mutation receipt the Client needs, validated at the boundary. */
export interface WorkflowsMutationReceiptView {
  readonly ok: boolean
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly status: WorkflowsMutationStatus
  readonly durable: boolean
  readonly phase: WorkflowsMutationPhase
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

function boundedText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maximum) return undefined
  return value
}

/**
 * Validate one receipt-shaped projection. Inconsistent combinations (a
 * submitted receipt claiming durability, an accepted receipt without a run, a
 * failed receipt with ok true) are refused rather than rendered.
 */
export function parseMutationReceipt(value: unknown): WorkflowsMutationReceiptView | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const requestId = boundedText(record.requestId, MAX_ID_LENGTH)
  const status = record.status
  const operation = record.operation
  const phase = record.phase
  const durable = record.durable
  const ok = record.ok
  if (
    requestId === undefined ||
    typeof status !== 'string' ||
    !STATUSES.has(status) ||
    typeof operation !== 'string' ||
    !OPERATIONS.has(operation) ||
    typeof phase !== 'string' ||
    !PHASES.has(phase) ||
    typeof durable !== 'boolean' ||
    typeof ok !== 'boolean'
  ) {
    return undefined
  }
  if (ok !== (status !== 'failed') || durable !== (status === 'accepted')) return undefined
  if (status === 'submitted' && phase !== 'queued') return undefined
  if (status === 'cancelled' && phase !== 'cancelled') return undefined
  if (status === 'failed' && phase !== 'failed') return undefined
  if (status === 'accepted' && phase === 'queued') return undefined
  const runId = record.runId === undefined ? undefined : boundedText(record.runId, MAX_ID_LENGTH)
  if (record.runId !== undefined && runId === undefined) return undefined
  if (status === 'accepted' && runId === undefined) return undefined
  const stepId = record.stepId === undefined ? undefined : boundedText(record.stepId, MAX_ID_LENGTH)
  if (record.stepId !== undefined && stepId === undefined) return undefined
  const reason =
    record.reason === undefined ? undefined : boundedText(record.reason, MAX_REASON_LENGTH)
  if (record.reason !== undefined && reason === undefined) return undefined
  if (status === 'failed' && reason === undefined) return undefined
  return {
    ok,
    requestId,
    operation: operation as WorkflowsMutationOperation,
    status: status as WorkflowsMutationStatus,
    durable,
    phase: phase as WorkflowsMutationPhase,
    ...(runId === undefined ? {} : { runId }),
    ...(stepId === undefined ? {} : { stepId }),
    ...(reason === undefined ? {} : { reason }),
  }
}

/** Which cancellation path a receipt exposes; `request` has no run id yet. */
export type MutationCancelAvailability = 'request' | 'run' | 'none'

/** The truthful render facts of one mutation receipt. */
export interface MutationStatusProjection {
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly status: WorkflowsMutationStatus
  readonly phase: WorkflowsMutationPhase
  readonly durable: boolean
  readonly pending: boolean
  readonly terminal: boolean
  /** Locale key for the phase label. */
  readonly phaseKey: string
  /** Locale key for why a pending request is still waiting. */
  readonly waitingReasonKey?: string
  readonly cancelAvailability: MutationCancelAvailability
  readonly cancelAvailable: boolean
  readonly reason?: string
  /** Elapsed time since a known start; absent when no truthful start exists. */
  readonly elapsedMs?: number
}

const PHASE_KEYS: Readonly<Record<WorkflowsMutationPhase, string>> = {
  queued: 'mutation.phase.queued',
  accepted: 'mutation.phase.accepted',
  admitted: 'mutation.phase.admitted',
  'preparing-inputs': 'mutation.phase.preparing-inputs',
  'snapshot-ready': 'mutation.phase.snapshot-ready',
  activating: 'mutation.phase.activating',
  running: 'mutation.phase.running',
  completed: 'mutation.phase.completed',
  failed: 'mutation.phase.failed',
  cancelled: 'mutation.phase.cancelled',
  interrupted: 'mutation.phase.interrupted',
}

const WAITING_REASON_KEYS: Readonly<Partial<Record<WorkflowsMutationPhase, string>>> = {
  queued: 'mutation.waiting.admission',
  accepted: 'mutation.waiting.preparation',
  admitted: 'mutation.waiting.preparation',
  'preparing-inputs': 'mutation.waiting.preparing-inputs',
  'snapshot-ready': 'mutation.waiting.activation',
  activating: 'mutation.waiting.activation-confirmation',
  running: 'mutation.waiting.reviewer',
}

/**
 * Project one parsed receipt. Elapsed time is computed only when the caller
 * supplies a finite start and clock, and only while the request is pending:
 * a receipt carries no end timestamp, so terminal elapsed time is unknown.
 */
export function projectMutationStatus(
  receipt: WorkflowsMutationReceiptView,
  clock?: { readonly startedAt?: number; readonly now?: number },
): MutationStatusProjection {
  const pending =
    receipt.status === 'submitted' ||
    (receipt.status === 'accepted' && !TERMINAL_PHASES.has(receipt.phase))
  const terminal = !pending
  const cancelAvailability: MutationCancelAvailability = !pending
    ? 'none'
    : receipt.status === 'submitted'
      ? 'request'
      : receipt.runId === undefined
        ? 'none'
        : 'run'
  const startedAt = clock?.startedAt
  const now = clock?.now
  const elapsedMs =
    pending &&
    typeof startedAt === 'number' &&
    Number.isFinite(startedAt) &&
    startedAt >= 0 &&
    typeof now === 'number' &&
    Number.isFinite(now) &&
    now >= startedAt
      ? now - startedAt
      : undefined
  const waitingReasonKey = pending ? WAITING_REASON_KEYS[receipt.phase] : undefined
  return {
    requestId: receipt.requestId,
    operation: receipt.operation,
    status: receipt.status,
    phase: receipt.phase,
    durable: receipt.durable,
    pending,
    terminal,
    phaseKey: PHASE_KEYS[receipt.phase],
    ...(waitingReasonKey === undefined ? {} : { waitingReasonKey }),
    cancelAvailability,
    cancelAvailable: cancelAvailability !== 'none',
    ...(receipt.reason === undefined ? {} : { reason: receipt.reason }),
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
  }
}
