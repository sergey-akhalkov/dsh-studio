import { randomUUID } from 'node:crypto'
import { acceptedReceipt, type RunPhase, submittedReceipt } from './runtime/contracts.js'

/** The tool mutations that return a submitted receipt before background admission. */
export type WorkflowsMutationOperation = 'start' | 'resume' | 'cancel'

interface WorkflowsMutationReceiptFields {
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly phase: RunPhase
  readonly durable: boolean
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

export interface WorkflowsMutationSubmittedReceipt extends WorkflowsMutationReceiptFields {
  readonly ok: true
  readonly status: 'submitted'
  readonly durable: false
  readonly phase: 'queued'
}

export interface WorkflowsMutationAcceptedReceipt extends WorkflowsMutationReceiptFields {
  readonly ok: true
  readonly status: 'accepted'
  readonly durable: true
  readonly phase: RunPhase
  readonly runId: string
}

export interface WorkflowsMutationCancelledReceipt extends WorkflowsMutationReceiptFields {
  readonly ok: true
  readonly status: 'cancelled'
  readonly durable: false
  readonly phase: 'cancelled'
  readonly reason?: string
}

export interface WorkflowsMutationFailedReceipt extends WorkflowsMutationReceiptFields {
  readonly ok: false
  readonly status: 'failed'
  readonly durable: false
  readonly phase: 'failed'
  readonly reason: string
}

export type WorkflowsMutationReceipt =
  | WorkflowsMutationSubmittedReceipt
  | WorkflowsMutationAcceptedReceipt
  | WorkflowsMutationCancelledReceipt
  | WorkflowsMutationFailedReceipt

export interface WorkflowsMutationAdmissionAccepted {
  readonly status: 'accepted'
  readonly runId: string
  readonly phase?: RunPhase
  readonly stepId?: string
}

export interface WorkflowsMutationAdmissionRefused {
  /** `stale` is a failure: an outdated admission result is never reported accepted. */
  readonly status: 'failed' | 'stale' | 'cancelled'
  readonly reason: string
}

export type WorkflowsMutationAdmission =
  | WorkflowsMutationAdmissionAccepted
  | WorkflowsMutationAdmissionRefused

export interface WorkflowsQueuedMutation {
  /** Retry identity. Omitted allocates a fresh one-time id; a reused id joins its existing request. */
  readonly requestId?: string
  readonly operation: WorkflowsMutationOperation
  /** Stable identity of the requested operation; an id reused for another request is refused. */
  readonly fingerprint: string
  /** Runs off the tool call path; resolves only once admission is durable. */
  admit(): Promise<WorkflowsMutationAdmission>
}

export type WorkflowsMutationEnqueueRejectionReason =
  | 'queue_full'
  | 'stopped'
  | 'request_conflict'
  | 'invalid_mutation'

export type WorkflowsMutationEnqueueResult =
  | {
      readonly ok: true
      readonly receipt: WorkflowsMutationReceipt
      /** True when this call joined an already submitted request instead of queuing new work. */
      readonly joined: boolean
    }
  | {
      readonly ok: false
      readonly reason: WorkflowsMutationEnqueueRejectionReason
      readonly retryable: boolean
      readonly message: string
    }

export interface WorkflowMutationQueueOptions {
  readonly maxConcurrent?: number
  /** Maximum submitted-but-not-settled requests; queued and running both count. */
  readonly maxPending?: number
  readonly maxReceipts?: number
  readonly idFactory?: () => string
}

const DEFAULT_MAX_CONCURRENT = 4
const DEFAULT_MAX_PENDING = 128
const DEFAULT_MAX_RECEIPTS = 1024
const MAX_REQUEST_ID_LENGTH = 200
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u
const MAX_REASON_LENGTH = 600
const OPERATIONS: ReadonlySet<string> = new Set(['start', 'resume', 'cancel'])
const RUN_PHASES: readonly RunPhase[] = [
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
]
const PHASE_RANK: Readonly<Record<RunPhase, number>> = {
  queued: 0,
  accepted: 1,
  admitted: 2,
  'preparing-inputs': 3,
  'snapshot-ready': 4,
  activating: 5,
  running: 6,
  completed: 7,
  failed: 7,
  cancelled: 7,
}
const TERMINAL_PHASES: ReadonlySet<RunPhase> = new Set(['completed', 'failed', 'cancelled'])

interface MutationEntry {
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly fingerprint: string
  readonly admit: () => Promise<WorkflowsMutationAdmission>
  state: 'queued' | 'running' | 'settled'
  cancelled: boolean
  receipt: WorkflowsMutationReceipt
}

/**
 * Bounded in-memory receipt and background-admission queue for `workflows`
 * start/resume/cancel. Enqueue is synchronous; admission runs afterwards on a
 * timer, and an accepted/durable receipt is published only for a live request
 * whose admission succeeded.
 */
export class WorkflowMutationQueue {
  private readonly maxConcurrent: number
  private readonly maxPending: number
  private readonly maxReceipts: number
  private readonly idFactory: () => string
  private readonly entries = new Map<string, MutationEntry>()
  private readonly queue: MutationEntry[] = []
  private readonly running = new Set<MutationEntry>()
  private readonly listeners = new Set<(receipt: WorkflowsMutationReceipt) => void>()
  private stopped = false

  constructor(options: WorkflowMutationQueueOptions = {}) {
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING
    const requestedReceipts = options.maxReceipts ?? DEFAULT_MAX_RECEIPTS
    if (!positiveInteger(this.maxConcurrent)) {
      throw new RangeError('maxConcurrent must be a positive integer')
    }
    if (!positiveInteger(this.maxPending)) {
      throw new RangeError('maxPending must be a positive integer')
    }
    if (!positiveInteger(requestedReceipts)) {
      throw new RangeError('maxReceipts must be a positive integer')
    }
    this.maxReceipts = Math.max(requestedReceipts, this.maxPending)
    this.idFactory = options.idFactory ?? (() => `req_${randomUUID()}`)
  }

  /** Synchronously submit a mutation; admission never starts inside this call. */
  enqueue(mutation: WorkflowsQueuedMutation): WorkflowsMutationEnqueueResult {
    if (this.stopped) {
      return rejected('stopped', true, 'the workflows mutation queue is stopped')
    }
    if (
      typeof mutation !== 'object' ||
      mutation === null ||
      !OPERATIONS.has(mutation.operation) ||
      typeof mutation.fingerprint !== 'string' ||
      mutation.fingerprint.length === 0 ||
      typeof mutation.admit !== 'function'
    ) {
      return rejected('invalid_mutation', false, 'the workflow mutation request is malformed')
    }
    const operation = mutation.operation
    const requestId = mutation.requestId ?? this.idFactory()
    if (!validRequestId(requestId)) {
      return rejected('invalid_mutation', false, 'requestId must be a bounded plain identity')
    }
    const existing = this.entries.get(requestId)
    if (existing !== undefined) {
      if (existing.operation !== operation || existing.fingerprint !== mutation.fingerprint) {
        return rejected(
          'request_conflict',
          false,
          `requestId "${requestId}" is already bound to a different workflow mutation`,
        )
      }
      return { ok: true, receipt: existing.receipt, joined: true }
    }
    if (this.queue.length + this.running.size >= this.maxPending) {
      return rejected(
        'queue_full',
        true,
        `the workflows mutation queue is full (${String(this.maxPending)}); retry shortly`,
      )
    }
    this.reserveReceiptSlot()
    const receipt = submittedFor(requestId, operation)
    const entry: MutationEntry = {
      requestId,
      operation,
      fingerprint: mutation.fingerprint,
      admit: () => mutation.admit(),
      state: 'queued',
      cancelled: false,
      receipt,
    }
    this.entries.set(requestId, entry)
    this.queue.push(entry)
    this.emit(receipt)
    this.schedule()
    return { ok: true, receipt, joined: false }
  }

  /** Latest receipt for one request identity, or undefined when unknown or evicted. */
  receipt(requestId: string): WorkflowsMutationReceipt | undefined {
    return this.entries.get(requestId)?.receipt
  }

  /** Subscribe to submitted, accepted, progress, failed, and cancelled receipts. */
  subscribe(listener: (receipt: WorkflowsMutationReceipt) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Advance an already durable accepted request to a later explicit phase.
   * Never turns an unsettled, failed, or cancelled request into accepted.
   */
  progress(requestId: string, phase: RunPhase): boolean {
    const entry = this.entries.get(requestId)
    if (entry === undefined) return false
    const current = entry.receipt
    if (current.status !== 'accepted') return false
    if (!RUN_PHASES.includes(phase)) return false
    if (TERMINAL_PHASES.has(current.phase)) return false
    if (phase === current.phase) return true
    if (PHASE_RANK[phase] < PHASE_RANK[current.phase]) return false
    const next: WorkflowsMutationAcceptedReceipt = Object.freeze({ ...current, phase })
    entry.receipt = next
    this.emit(next)
    return true
  }

  /**
   * Cancel a submitted request before it becomes durable. An admission already
   * in flight cannot publish accepted after this call; a durable accepted
   * request or a terminal failure is left unchanged.
   */
  cancelRequest(
    requestId: string,
    reason = 'cancelled by the host',
  ): WorkflowsMutationReceipt | undefined {
    const entry = this.entries.get(requestId)
    if (entry === undefined) return undefined
    if (entry.receipt.status === 'cancelled') return entry.receipt
    if (entry.receipt.status !== 'submitted') return undefined
    const cancelled = cancelledFor(requestId, entry.operation, reason)
    entry.cancelled = true
    entry.receipt = cancelled
    if (entry.state === 'queued') {
      const index = this.queue.indexOf(entry)
      if (index >= 0) this.queue.splice(index, 1)
      entry.state = 'settled'
    }
    this.emit(cancelled)
    return cancelled
  }

  /** Stop admission (host dispose/restart): pending requests cancel and late results are ignored. */
  stop(reason = 'stopped'): void {
    if (this.stopped) return
    this.stopped = true
    const pending = this.queue.splice(0)
    for (const entry of pending) {
      if (entry.receipt.status !== 'submitted') continue
      const cancelled = cancelledFor(entry.requestId, entry.operation, reason)
      entry.cancelled = true
      entry.receipt = cancelled
      entry.state = 'settled'
      this.emit(cancelled)
    }
    for (const entry of [...this.running]) {
      if (entry.receipt.status !== 'submitted') continue
      const cancelled = cancelledFor(entry.requestId, entry.operation, reason)
      entry.cancelled = true
      entry.receipt = cancelled
      this.emit(cancelled)
    }
  }

  private reserveReceiptSlot(): void {
    if (this.entries.size < this.maxReceipts) return
    for (const [id, entry] of this.entries) {
      if (entry.state !== 'settled') continue
      this.entries.delete(id)
      return
    }
  }

  private schedule(): void {
    if (this.stopped) return
    while (this.running.size < this.maxConcurrent && this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry === undefined) return
      if (entry.state !== 'queued' || entry.cancelled) continue
      entry.state = 'running'
      this.running.add(entry)
      // A timer starts admission after the tool call returns, never in its own-work span.
      setTimeout(() => {
        void this.run(entry)
      }, 0)
    }
  }

  private async run(entry: MutationEntry): Promise<void> {
    try {
      if (this.stopped || entry.cancelled) return
      let outcome: WorkflowsMutationAdmission
      try {
        outcome = await entry.admit()
      } catch (error) {
        outcome = {
          status: 'failed',
          reason: reasonText(
            error instanceof Error ? error.message : String(error),
            'admission failed',
          ),
        }
      }
      if (this.stopped || entry.cancelled) return
      const receipt = this.receiptForOutcome(entry, outcome)
      entry.receipt = receipt
      this.emit(receipt)
    } finally {
      entry.state = 'settled'
      this.running.delete(entry)
      this.schedule()
    }
  }

  private receiptForOutcome(
    entry: MutationEntry,
    outcome: WorkflowsMutationAdmission,
  ): WorkflowsMutationReceipt {
    if (typeof outcome !== 'object' || outcome === null) {
      return failedFor(entry.requestId, entry.operation, 'admission returned no result')
    }
    const value = outcome as unknown as Record<string, unknown>
    const status = value.status
    if (status === 'cancelled') {
      return cancelledFor(
        entry.requestId,
        entry.operation,
        reasonText(value.reason, 'the admission was cancelled'),
      )
    }
    if (status === 'failed' || status === 'stale') {
      return failedFor(
        entry.requestId,
        entry.operation,
        reasonText(
          value.reason,
          status === 'stale' ? 'the admission result was stale' : 'the admission failed',
        ),
      )
    }
    if (status !== 'accepted') {
      return failedFor(
        entry.requestId,
        entry.operation,
        'admission returned an unrecognized result',
      )
    }
    const runId = value.runId
    if (typeof runId !== 'string' || runId.trim() === '' || runId.length > MAX_REQUEST_ID_LENGTH) {
      return failedFor(entry.requestId, entry.operation, 'admission returned no durable run id')
    }
    const phase = value.phase === undefined ? 'admitted' : value.phase
    if (
      typeof phase !== 'string' ||
      !RUN_PHASES.includes(phase as RunPhase) ||
      phase === 'queued'
    ) {
      return failedFor(
        entry.requestId,
        entry.operation,
        `admission returned an invalid phase "${String(phase)}"`,
      )
    }
    const stepId = value.stepId
    if (
      stepId !== undefined &&
      (typeof stepId !== 'string' || stepId.trim() === '' || stepId.length > MAX_REQUEST_ID_LENGTH)
    ) {
      return failedFor(entry.requestId, entry.operation, 'admission returned an invalid step id')
    }
    return acceptedFor(
      entry.requestId,
      entry.operation,
      runId,
      phase as RunPhase,
      stepId as string | undefined,
    )
  }

  private emit(receipt: WorkflowsMutationReceipt): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(receipt)
      } catch {
        // Receipt observers never change admission or hide a failure.
      }
    }
  }
}

function submittedFor(
  requestId: string,
  operation: WorkflowsMutationOperation,
): WorkflowsMutationSubmittedReceipt {
  const base = submittedReceipt(requestId)
  return Object.freeze({
    ...base,
    ok: true,
    requestId: base.requestId,
    operation,
    status: 'submitted',
    durable: false,
    phase: 'queued',
  })
}

function acceptedFor(
  requestId: string,
  operation: WorkflowsMutationOperation,
  runId: string,
  phase: RunPhase,
  stepId?: string,
): WorkflowsMutationAcceptedReceipt {
  const base = acceptedReceipt(requestId, runId, phase)
  return Object.freeze({
    ...base,
    ok: true,
    requestId: base.requestId,
    operation,
    status: 'accepted',
    durable: true,
    phase,
    runId,
    ...(stepId === undefined ? {} : { stepId }),
  })
}

function cancelledFor(
  requestId: string,
  operation: WorkflowsMutationOperation,
  reason: string,
): WorkflowsMutationCancelledReceipt {
  return Object.freeze({
    ok: true,
    requestId,
    operation,
    status: 'cancelled',
    durable: false,
    phase: 'cancelled',
    reason: reasonText(reason, 'cancelled'),
  })
}

function failedFor(
  requestId: string,
  operation: WorkflowsMutationOperation,
  reason: string,
): WorkflowsMutationFailedReceipt {
  return Object.freeze({
    ok: false,
    requestId,
    operation,
    status: 'failed',
    durable: false,
    phase: 'failed',
    reason: reasonText(reason, 'admission failed'),
  })
}

function rejected(
  reason: WorkflowsMutationEnqueueRejectionReason,
  retryable: boolean,
  message: string,
): WorkflowsMutationEnqueueResult {
  return Object.freeze({ ok: false, reason, retryable, message })
}

function reasonText(value: unknown, fallback: string): string {
  const text = typeof value === 'string' && value.trim() !== '' ? value : fallback
  return text.length <= MAX_REASON_LENGTH ? text : `${text.slice(0, MAX_REASON_LENGTH - 1)}…`
}

function validRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    REQUEST_ID_PATTERN.test(value)
  )
}

function positiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}
