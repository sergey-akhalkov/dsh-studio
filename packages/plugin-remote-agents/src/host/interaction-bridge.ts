/**
 * Bridges the real DSH approval and user-question waterfalls into pending
 * interactions a remote session view can display and answer.
 *
 * The bridge claims a request only while a plugin view watches that session;
 * otherwise it delegates to the next answerer so native UI keeps working.
 */
import { randomBytes } from 'node:crypto'

export type BridgeApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type BridgeDecisionValue = string | { readonly answers: readonly unknown[] }

export interface BridgeErrorShape {
  readonly code: string
  readonly message: string
}

export class BridgeError extends Error {
  override readonly name = 'BridgeError'

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface ApprovalEventLike {
  readonly agent?: { readonly id?: unknown }
  readonly toolName?: unknown
  readonly callId?: unknown
  readonly reason?: unknown
  readonly displayReason?: unknown
  readonly signal?: AbortSignal
}

export interface QuestionEventLike {
  readonly agent?: { readonly id?: unknown }
  readonly questions?: unknown
  readonly signal?: AbortSignal
  readonly wait?: { readonly callId?: unknown; readonly timed?: unknown }
  readonly timeout?: unknown
}

export interface BridgeApprovalRequest {
  readonly id: string
  readonly kind: 'approval'
  readonly sessionId: string
  readonly requestId: string
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly displayReason?: unknown
  readonly createdAt: number
  readonly expiresAt?: number
  readonly status: 'pending' | 'answered' | 'closed'
  readonly decision?: BridgeDecision
}

export interface BridgeQuestionRequest {
  readonly id: string
  readonly kind: 'question'
  readonly sessionId: string
  readonly requestId: string
  readonly questions: readonly unknown[]
  readonly callId?: string
  readonly timeout?: unknown
  readonly createdAt: number
  readonly expiresAt?: number
  readonly status: 'pending' | 'answered' | 'closed'
  readonly decision?: BridgeDecision
}

export type BridgeInteraction = BridgeApprovalRequest | BridgeQuestionRequest

export interface BridgeDecision {
  readonly value: BridgeDecisionValue
  readonly source: 'local-owner-ui' | 'remote-owner'
  readonly decidedAt: number
}

interface BridgeRecord {
  view: BridgeInteraction
  resolve(value: unknown): void
  reject(error: Error): void
  readonly signal?: AbortSignal
  onAbort?: () => void
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function randomId(prefix: string): string {
  return `${prefix}-${randomBytes(12).toString('hex')}`
}

function sessionIdOf(event: { readonly agent?: { readonly id?: unknown } }): string | undefined {
  return isNonEmptyString(event.agent?.id) ? event.agent.id : undefined
}

/** In-memory pending-interaction store for one Host process. */
export class PendingInteractionBridge {
  private readonly records = new Map<string, BridgeRecord>()
  private readonly watches = new Map<string, number>()
  private readonly now: () => number
  private disposed = false

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  /** Watch a session for this view; the returned disposer removes one watch. */
  watch(sessionId: string): () => void {
    const count = (this.watches.get(sessionId) ?? 0) + 1
    this.watches.set(sessionId, count)
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.watches.get(sessionId) ?? 0
      if (current <= 1) this.watches.delete(sessionId)
      else this.watches.set(sessionId, current - 1)
    }
  }

  isWatched(sessionId: string): boolean {
    return (this.watches.get(sessionId) ?? 0) > 0
  }

  /** Answer the DSH approval waterfall; delegates when this session is not watched. */
  async handleApproval(
    event: ApprovalEventLike,
    next: () => Promise<BridgeApprovalOutcome>,
  ): Promise<BridgeApprovalOutcome> {
    const sessionId = sessionIdOf(event)
    if (this.disposed || sessionId === undefined || !this.isWatched(sessionId)) {
      return await next()
    }
    if (event.signal?.aborted === true) return 'cancelled'
    const id = randomId('approval')
    const view: BridgeApprovalRequest = {
      id,
      kind: 'approval',
      sessionId,
      requestId: id,
      toolName: isNonEmptyString(event.toolName) ? event.toolName : 'tool',
      ...(isNonEmptyString(event.callId) ? { callId: event.callId } : {}),
      ...(isNonEmptyString(event.reason) ? { reason: event.reason } : {}),
      ...(event.displayReason === undefined ? {} : { displayReason: event.displayReason }),
      createdAt: this.now(),
      status: 'pending',
    }
    return await new Promise<BridgeApprovalOutcome>((resolve) => {
      const reject = (error: Error): void => {
        resolve('unavailable')
        void error
      }
      this.addRecord(view, (value) => resolve(value as BridgeApprovalOutcome), reject, event.signal)
    })
  }

  /** Answer the DSH user-questions waterfall; delegates when this session is not watched. */
  async handleQuestion(
    event: QuestionEventLike,
    next: () => Promise<{ readonly answers: readonly unknown[] }>,
  ): Promise<{ readonly answers: readonly unknown[] }> {
    const sessionId = sessionIdOf(event)
    if (this.disposed || sessionId === undefined || !this.isWatched(sessionId)) {
      return await next()
    }
    if (event.signal?.aborted === true) {
      throw event.signal.reason instanceof Error
        ? event.signal.reason
        : new Error('the question was cancelled')
    }
    const questions = Array.isArray(event.questions) ? event.questions : []
    const id = randomId('question')
    const view: BridgeQuestionRequest = {
      id,
      kind: 'question',
      sessionId,
      requestId: id,
      questions,
      ...(isNonEmptyString(event.wait?.callId) ? { callId: event.wait.callId } : {}),
      ...(event.timeout === undefined ? {} : { timeout: event.timeout }),
      createdAt: this.now(),
      status: 'pending',
    }
    return await new Promise<{ readonly answers: readonly unknown[] }>((resolve, reject) => {
      this.addRecord(view, resolve as (value: unknown) => void, reject, event.signal)
    })
  }

  /** Pending and recently closed interactions, optionally for one session. */
  list(sessionId?: string): readonly BridgeInteraction[] {
    const result: BridgeInteraction[] = []
    for (const record of this.records.values()) {
      if (sessionId !== undefined && record.view.sessionId !== sessionId) continue
      result.push(copyInteraction(record.view))
    }
    return result.sort((left, right) => left.createdAt - right.createdAt)
  }

  /** Pending interactions for one session. */
  pending(sessionId?: string): readonly BridgeInteraction[] {
    return this.list(sessionId).filter((item) => item.status === 'pending')
  }

  get(interactionId: string): BridgeInteraction | undefined {
    const record = this.records.get(interactionId)
    return record === undefined ? undefined : copyInteraction(record.view)
  }

  /** Deliver the first valid answer to the original waiting DSH request. */
  decide(
    interactionId: string,
    value: unknown,
    source: 'local-owner-ui' | 'remote-owner',
  ): BridgeInteraction {
    const record = this.records.get(interactionId)
    if (record === undefined) {
      throw new BridgeError('interaction-not-found', 'the pending interaction does not exist')
    }
    if (record.view.status !== 'pending') {
      throw new BridgeError('interaction-closed', 'the pending interaction is already closed')
    }
    if (value === undefined || value === null) {
      throw new BridgeError('invalid-decision', 'a decision value is required')
    }
    if (record.view.kind === 'approval') {
      if (value !== 'allowed-once' && value !== 'rejected') {
        throw new BridgeError('invalid-decision', 'approval value must be allowed-once or rejected')
      }
    } else if (
      typeof value !== 'object' ||
      value === null ||
      !('answers' in value) ||
      !Array.isArray((value as { answers?: unknown }).answers)
    ) {
      throw new BridgeError('invalid-decision', 'question value must carry an answers array')
    }
    const answered: BridgeInteraction = {
      ...record.view,
      status: 'answered' as const,
      decision: { value: value as BridgeDecisionValue, source, decidedAt: this.now() },
    } as BridgeInteraction
    record.view = answered
    this.detachAbort(record)
    if (record.view.kind === 'approval') {
      record.resolve(value === 'allowed-once' ? 'allowed-once' : 'rejected')
    } else {
      record.resolve({ answers: [...(value as { answers: readonly unknown[] }).answers] })
    }
    return copyInteraction(answered)
  }

  /** Close a pending interaction without applying its action. */
  close(
    interactionId: string,
    reason: 'cancelled' | 'unavailable' | 'timed-out',
  ): BridgeInteraction {
    const record = this.records.get(interactionId)
    if (record === undefined) {
      throw new BridgeError('interaction-not-found', 'the pending interaction does not exist')
    }
    if (record.view.status !== 'pending') return copyInteraction(record.view)
    const closed = { ...record.view, status: 'closed' as const } as BridgeInteraction
    record.view = closed
    this.detachAbort(record)
    if (record.view.kind === 'approval') {
      record.resolve(reason === 'cancelled' ? 'cancelled' : 'unavailable')
    } else {
      record.reject(new Error(`the question was ${reason}`))
    }
    return copyInteraction(closed)
  }

  dispose(): void {
    this.disposed = true
    for (const id of [...this.records.keys()]) {
      const record = this.records.get(id)
      if (record?.view.status === 'pending') this.close(id, 'unavailable')
    }
    this.watches.clear()
  }

  private addRecord(
    view: BridgeInteraction,
    resolve: (value: unknown) => void,
    reject: (error: Error) => void,
    signal?: AbortSignal,
  ): void {
    const record: BridgeRecord = {
      view,
      resolve,
      reject,
      ...(signal === undefined ? {} : { signal }),
    }
    if (signal !== undefined) {
      const onAbort = (): void => {
        const current = this.records.get(view.id)
        if (current?.view.status === 'pending') {
          this.close(view.id, 'cancelled')
        }
      }
      record.onAbort = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
    }
    this.records.set(view.id, record)
    if (this.records.size > 256) {
      const oldest = [...this.records.entries()].find(([, item]) => item.view.status !== 'pending')
      if (oldest !== undefined) this.records.delete(oldest[0])
    }
  }

  private detachAbort(record: BridgeRecord): void {
    if (record.signal !== undefined && record.onAbort !== undefined) {
      record.signal.removeEventListener('abort', record.onAbort)
    }
  }
}

function copyInteraction(view: BridgeInteraction): BridgeInteraction {
  return {
    ...view,
    ...(view.kind === 'question' ? { questions: [...view.questions] } : {}),
    ...(view.decision === undefined ? {} : { decision: { ...view.decision } }),
  }
}
