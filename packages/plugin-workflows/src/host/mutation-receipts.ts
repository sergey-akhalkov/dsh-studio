import { randomUUID } from 'node:crypto'
import { acceptedReceipt, type RunPhase, submittedReceipt } from './runtime/contracts.js'

/** The tool mutations that return a submitted receipt before background admission. */
export type WorkflowsMutationOperation = 'start' | 'resume' | 'cancel'

/** Accepted run phases plus the terminal interrupted state of a tracked run. */
export type WorkflowsMutationPhase = RunPhase | 'interrupted'

/**
 * The dedupe and receipt-lookup partition of one mutation: a requestId is
 * idempotent only inside one workspace and session.
 */
export interface WorkflowsMutationScope {
  readonly workspace: string
  readonly session: string
}

interface WorkflowsMutationReceiptFields {
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly phase: WorkflowsMutationPhase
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
  readonly phase: WorkflowsMutationPhase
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
  /** Workspace and session that own requestId and its receipt. */
  readonly scope: WorkflowsMutationScope
  readonly operation: WorkflowsMutationOperation
  /** Stable identity of the requested operation; an id reused for another request is refused. */
  readonly fingerprint: string
  /** Runs off the tool call path; resolves only once admission is durable. */
  admit(signal: AbortSignal): Promise<WorkflowsMutationAdmission>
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
const RUN_PHASES: readonly WorkflowsMutationPhase[] = [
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
]
const PHASE_RANK: Readonly<Record<WorkflowsMutationPhase, number>> = {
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
  interrupted: 7,
}
const TERMINAL_PHASES: ReadonlySet<WorkflowsMutationPhase> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])

interface MutationEntry {
  readonly key: string
  readonly scope: WorkflowsMutationScope
  readonly requestId: string
  readonly operation: WorkflowsMutationOperation
  readonly fingerprint: string
  readonly admit: (signal: AbortSignal) => Promise<WorkflowsMutationAdmission>
  readonly controller: AbortController
  state: 'queued' | 'running' | 'settled'
  /** The timer has actually entered admit; before that no side effect can exist. */
  admitting: boolean
  /** Cancellation was requested; a running admission settles before the receipt says cancelled. */
  cancelRequested: boolean
  cancelReason?: string
  /** The linked run became terminal before admission published accepted. */
  terminalRun: boolean
  receipt: WorkflowsMutationReceipt
}

/**
 * Bounded in-memory receipt and background-admission queue for `workflows`
 * start/resume/cancel. Enqueue is synchronous; admission runs afterwards on a
 * timer, and an accepted/durable receipt is published only for a live request
 * whose admission succeeded. Cancellation and stop abort the signal passed to
 * admit; a running request is never reported cancelled while its admission could
 * still persist a side effect.
 */
export class WorkflowMutationQueue {
  private readonly maxConcurrent: number
  private readonly maxPending: number
  private readonly maxReceipts: number
  private readonly idFactory: () => string
  private readonly entries = new Map<string, MutationEntry>()
  private readonly queue: MutationEntry[] = []
  private readonly running = new Set<MutationEntry>()
  private readonly listeners = new Set<
    (receipt: WorkflowsMutationReceipt, scope: WorkflowsMutationScope) => void
  >()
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
      typeof mutation.admit !== 'function' ||
      !validScope(mutation.scope)
    ) {
      return rejected('invalid_mutation', false, 'the workflow mutation request is malformed')
    }
    const operation = mutation.operation
    const scope: WorkflowsMutationScope = Object.freeze({
      workspace: mutation.scope.workspace,
      session: mutation.scope.session,
    })
    const requestId = mutation.requestId ?? this.idFactory()
    if (!validRequestId(requestId)) {
      return rejected('invalid_mutation', false, 'requestId must be a bounded plain identity')
    }
    const key = entryKey(scope, requestId)
    const existing = this.entries.get(key)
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
    if (!this.reserveReceiptSlot()) {
      return rejected(
        'queue_full',
        true,
        `the workflows mutation queue is full (${String(this.maxReceipts)} receipts); retry shortly`,
      )
    }
    const receipt = submittedFor(requestId, operation)
    const entry: MutationEntry = {
      key,
      scope,
      requestId,
      operation,
      fingerprint: mutation.fingerprint,
      admit: (signal) => mutation.admit(signal),
      controller: new AbortController(),
      state: 'queued',
      admitting: false,
      cancelRequested: false,
      terminalRun: false,
      receipt,
    }
    this.entries.set(key, entry)
    this.queue.push(entry)
    this.emit(receipt, scope)
    this.schedule()
    return { ok: true, receipt, joined: false }
  }

  /** Latest receipt for one workspace/session request identity, or undefined when unknown or evicted. */
  receipt(scope: WorkflowsMutationScope, requestId: string): WorkflowsMutationReceipt | undefined {
    return this.entries.get(entryKey(scope, requestId))?.receipt
  }

  /**
   * Retained pending and terminal receipts of one workspace/session scope,
   * oldest first. Eviction drops the oldest terminal receipt first and the
   * receipt bound caps the list; no queue internals leave the queue.
   */
  list(scope: WorkflowsMutationScope): readonly WorkflowsMutationReceipt[] {
    const receipts: WorkflowsMutationReceipt[] = []
    for (const entry of this.entries.values()) {
      if (entry.scope.workspace === scope.workspace && entry.scope.session === scope.session) {
        receipts.push(entry.receipt)
      }
    }
    return receipts
  }

  /** Subscribe to submitted, accepted, progress, failed, and cancelled receipts. */
  subscribe(
    listener: (receipt: WorkflowsMutationReceipt, scope: WorkflowsMutationScope) => void,
  ): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Advance an already durable accepted request to a later explicit phase.
   * Never turns an unsettled, failed, or cancelled request into accepted; a run
   * that is already terminal while its request is still submitted settles the
   * request as cancelled or failed instead.
   */
  progress(
    scope: WorkflowsMutationScope,
    requestId: string,
    phase: WorkflowsMutationPhase,
    reason?: string,
  ): boolean {
    const entry = this.entries.get(entryKey(scope, requestId))
    if (entry === undefined) return false
    const current = entry.receipt
    if (!RUN_PHASES.includes(phase)) return false
    if (current.status === 'submitted') {
      if (phase !== 'cancelled' && phase !== 'failed') return false
      this.settleSubmittedRun(entry, phase, reason)
      return true
    }
    if (current.status !== 'accepted') return false
    if (TERMINAL_PHASES.has(current.phase)) return false
    if (phase === current.phase) return true
    if (PHASE_RANK[phase] < PHASE_RANK[current.phase]) return false
    const next: WorkflowsMutationAcceptedReceipt = Object.freeze({ ...current, phase })
    entry.receipt = next
    this.emit(next, entry.scope)
    return true
  }

  /**
   * Cancel a submitted request before it becomes durable. A queued request is
   * cancelled at once; a running admission receives an aborted signal and its
   * receipt becomes cancelled only once admission settles without a durable
   * side effect. A durable accepted request or terminal failure is unchanged.
   */
  cancelRequest(
    scope: WorkflowsMutationScope,
    requestId: string,
    reason = 'cancelled by the host',
  ): WorkflowsMutationReceipt | undefined {
    const entry = this.entries.get(entryKey(scope, requestId))
    if (entry === undefined) return undefined
    if (entry.receipt.status === 'cancelled') return entry.receipt
    if (entry.receipt.status !== 'submitted') return undefined
    if (entry.terminalRun) return entry.receipt
    entry.cancelRequested = true
    if (entry.cancelReason === undefined) entry.cancelReason = reasonText(reason, 'cancelled')
    this.abort(entry, entry.cancelReason)
    if (!entry.admitting) {
      if (entry.state === 'queued') {
        const index = this.queue.indexOf(entry)
        if (index >= 0) this.queue.splice(index, 1)
      }
      entry.state = 'settled'
      const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason)
      entry.receipt = cancelled
      this.emit(cancelled, entry.scope)
      return cancelled
    }
    return entry.receipt
  }

  /** Stop admission (host dispose/restart): queued requests cancel; in-flight ones abort and settle. */
  stop(reason = 'stopped'): void {
    if (this.stopped) return
    this.stopped = true
    const pending = this.queue.splice(0)
    for (const entry of pending) {
      if (entry.receipt.status !== 'submitted') continue
      entry.cancelRequested = true
      if (entry.cancelReason === undefined) entry.cancelReason = reasonText(reason, 'stopped')
      this.abort(entry, entry.cancelReason)
      if (!entry.admitting) {
        entry.state = 'settled'
        const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason)
        entry.receipt = cancelled
        this.emit(cancelled, entry.scope)
      }
    }
    for (const entry of [...this.running]) {
      if (entry.receipt.status !== 'submitted') continue
      entry.cancelRequested = true
      if (entry.cancelReason === undefined) entry.cancelReason = reasonText(reason, 'stopped')
      this.abort(entry, entry.cancelReason)
      if (entry.admitting) continue
      entry.state = 'settled'
      const cancelled = cancelledFor(entry.requestId, entry.operation, entry.cancelReason)
      entry.receipt = cancelled
      this.emit(cancelled, entry.scope)
    }
  }

  private abort(entry: MutationEntry, reason: string): void {
    if (!entry.controller.signal.aborted) entry.controller.abort(new Error(reason))
  }

  private reserveReceiptSlot(): boolean {
    if (this.entries.size < this.maxReceipts) return true
    for (const [id, entry] of this.entries) {
      if (!terminalReceipt(entry.receipt)) continue
      this.entries.delete(id)
      return true
    }
    return false
  }

  private schedule(): void {
    if (this.stopped) return
    while (this.running.size < this.maxConcurrent && this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry === undefined) return
      if (entry.state !== 'queued' || entry.receipt.status !== 'submitted') continue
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
      if (entry.receipt.status !== 'submitted') return
      if (this.stopped || entry.cancelRequested) {
        this.publishCancelled(entry, entry.cancelReason ?? 'cancelled')
        return
      }
      entry.admitting = true
      let outcome: WorkflowsMutationAdmission
      try {
        outcome = await entry.admit(entry.controller.signal)
      } catch (error) {
        outcome = {
          status: 'failed',
          reason: reasonText(
            error instanceof Error ? error.message : String(error),
            'admission failed',
          ),
        }
      }
      if (entry.terminalRun || entry.receipt.status !== 'submitted') return
      if (outcome.status === 'accepted') {
        // A durable side effect is never reported cancelled: if admission
        // already committed, its accepted result is the truthful receipt.
        const receipt = this.receiptForOutcome(entry, outcome)
        entry.receipt = receipt
        this.emit(receipt, entry.scope)
        return
      }
      if (this.stopped || entry.cancelRequested) {
        const fallback = outcome.status === 'cancelled' ? outcome.reason : undefined
        this.publishCancelled(
          entry,
          entry.cancelReason ?? fallback ?? 'the admission was cancelled',
        )
        return
      }
      const receipt = this.receiptForOutcome(entry, outcome)
      entry.receipt = receipt
      this.emit(receipt, entry.scope)
    } finally {
      entry.state = 'settled'
      this.running.delete(entry)
      this.schedule()
    }
  }

  private publishCancelled(entry: MutationEntry, reason: string): void {
    const cancelled = cancelledFor(entry.requestId, entry.operation, reason)
    entry.receipt = cancelled
    this.emit(cancelled, entry.scope)
  }

  private settleSubmittedRun(
    entry: MutationEntry,
    phase: 'cancelled' | 'failed',
    reason?: string,
  ): void {
    const fallback =
      phase === 'cancelled'
        ? 'the linked run was cancelled before admission finished'
        : 'the linked run failed before admission finished'
    const settledReason = reasonText(reason, fallback)
    entry.terminalRun = true
    entry.cancelRequested = true
    if (entry.cancelReason === undefined) entry.cancelReason = settledReason
    if (!entry.admitting) {
      if (entry.state === 'queued') {
        const index = this.queue.indexOf(entry)
        if (index >= 0) this.queue.splice(index, 1)
      }
      entry.state = 'settled'
    }
    this.abort(entry, settledReason)
    const receipt =
      phase === 'cancelled'
        ? cancelledFor(entry.requestId, entry.operation, settledReason)
        : failedFor(entry.requestId, entry.operation, settledReason)
    entry.receipt = receipt
    this.emit(receipt, entry.scope)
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
      !RUN_PHASES.includes(phase as WorkflowsMutationPhase) ||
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
      phase as WorkflowsMutationPhase,
      stepId as string | undefined,
    )
  }

  private emit(receipt: WorkflowsMutationReceipt, scope: WorkflowsMutationScope): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(receipt, scope)
      } catch {
        // Receipt observers never change admission or hide a failure.
      }
    }
  }
}

function entryKey(scope: WorkflowsMutationScope, requestId: string): string {
  return JSON.stringify([scope.workspace, scope.session, requestId])
}

function validScope(value: unknown): value is WorkflowsMutationScope {
  if (typeof value !== 'object' || value === null) return false
  const scope = value as { readonly workspace?: unknown; readonly session?: unknown }
  return (
    typeof scope.workspace === 'string' &&
    scope.workspace.length > 0 &&
    typeof scope.session === 'string' &&
    scope.session.length > 0
  )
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
  phase: WorkflowsMutationPhase,
  stepId?: string,
): WorkflowsMutationAcceptedReceipt {
  const base = acceptedReceipt(requestId, runId, phase as RunPhase)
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

function terminalReceipt(receipt: WorkflowsMutationReceipt): boolean {
  if (receipt.status === 'cancelled' || receipt.status === 'failed') return true
  return receipt.status === 'accepted' && TERMINAL_PHASES.has(receipt.phase)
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
