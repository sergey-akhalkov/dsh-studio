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
  readonly closedReason?: 'cancelled' | 'timed-out' | 'unavailable'
  readonly decision?: BridgeDecision
}

export interface BridgeQuestionRequest {
  readonly id: string
  readonly kind: 'question'
  readonly sessionId: string
  readonly requestId: string
  readonly questions: readonly unknown[]
  readonly callId?: string
  readonly wait?: { readonly callId?: string; readonly timed?: boolean }
  readonly timeout?: unknown
  readonly createdAt: number
  readonly expiresAt?: number
  readonly status: 'pending' | 'answered' | 'closed'
  readonly closedReason?: 'cancelled' | 'timed-out' | 'unavailable'
  readonly decision?: BridgeDecision
}

export type BridgeInteraction = BridgeApprovalRequest | BridgeQuestionRequest

export interface BridgeEvent {
  readonly seq: number
  readonly type: 'opened' | 'decided' | 'closed'
  readonly interaction: BridgeInteraction
}

export interface BridgeSnapshot {
  readonly cursor: number
  readonly incarnation: string
  readonly interactions: readonly BridgeInteraction[]
}

export interface BridgeEventPage {
  readonly events: readonly BridgeEvent[]
  readonly cursor: number
  readonly reset: boolean
  readonly incarnation: string
  readonly interactions?: readonly BridgeInteraction[]
}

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
  timer?: ReturnType<typeof setTimeout>
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function randomId(prefix: string): string {
  return `${prefix}-${randomBytes(12).toString('hex')}`
}

function valueKey(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text
  } catch {
    return String(value)
  }
}

function abortReason(reason: unknown): 'cancelled' | 'timed-out' {
  if (typeof reason === 'object' && reason !== null) {
    const code = 'code' in reason ? String((reason as { code?: unknown }).code) : ''
    const name = reason instanceof Error ? reason.name : ''
    const message = reason instanceof Error ? reason.message : ''
    if (code.includes('TIMED_OUT') || name === 'TimeoutError' || /timed? ?out/i.test(message)) {
      return 'timed-out'
    }
  }
  return 'cancelled'
}

function timeoutDeadline(timeout: unknown, now: number): number | undefined {
  if (typeof timeout !== 'object' || timeout === null) return undefined
  const record = timeout as Record<string, unknown>
  for (const field of ['deadlineAt', 'expiresAt'] as const) {
    const value = record[field]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  const remaining = record.remainingMs
  if (typeof remaining === 'number' && Number.isFinite(remaining) && remaining >= 0) {
    return now + Math.max(0, remaining)
  }
  return undefined
}

function validateQuestionValue(view: BridgeQuestionRequest, value: unknown): readonly unknown[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('answers' in value) ||
    !Array.isArray((value as { answers?: unknown }).answers)
  ) {
    throw new BridgeError('invalid-decision', 'question value must carry an answers array')
  }
  const answers = (value as { answers: readonly unknown[] }).answers
  const questions = view.questions.filter(
    (item): item is Record<string, unknown> =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
  )
  const byId = new Map<string, Record<string, unknown>>()
  for (const [index, question] of questions.entries()) {
    const id = typeof question.id === 'string' ? question.id : `__question_${String(index)}`
    if (byId.has(id)) throw new BridgeError('invalid-decision', 'question ids are not unique')
    byId.set(id, question)
  }
  if (answers.length !== byId.size) {
    throw new BridgeError('invalid-decision', 'every question needs exactly one answer')
  }
  const seen = new Set<string>()
  const validated: unknown[] = []
  for (const raw of answers) {
    if (typeof raw !== 'object' || raw === null) {
      throw new BridgeError('invalid-decision', 'each answer must be an object')
    }
    const answer = raw as Record<string, unknown>
    const id = answer.id
    if (typeof id !== 'string' || !byId.has(id) || seen.has(id)) {
      throw new BridgeError('invalid-decision', 'answer id is unknown or duplicated')
    }
    seen.add(id)
    const question = byId.get(id)
    if (question === undefined) {
      throw new BridgeError('invalid-decision', 'answer id is unknown or duplicated')
    }
    if (
      !Array.isArray(answer.selected) ||
      answer.selected.some((item) => typeof item !== 'string')
    ) {
      throw new BridgeError('invalid-decision', 'selected answers must be strings')
    }
    const selected = answer.selected as string[]
    if (answer.custom !== undefined && typeof answer.custom !== 'string') {
      throw new BridgeError('invalid-decision', 'custom answer must be text')
    }
    const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
    const options = Array.isArray(question.options)
      ? question.options
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === 'object' && item !== null && 'label' in item,
          )
          .map((item) => String(item.label))
      : undefined
    if (options !== undefined) {
      if (selected.some((label) => !options.includes(label))) {
        throw new BridgeError('invalid-decision', 'selected label is not a question option')
      }
    }
    if (selected.length > 1 && question.multiSelect !== true) {
      throw new BridgeError('invalid-decision', 'single-select question received several options')
    }
    if (selected.length === 0 && custom === '') {
      throw new BridgeError('invalid-decision', 'each question requires an answer')
    }
    validated.push({
      id,
      selected: [...selected],
      ...(custom === '' ? {} : { custom }),
    })
  }
  return validated
}

function sessionIdOf(event: { readonly agent?: { readonly id?: unknown } }): string | undefined {
  return isNonEmptyString(event.agent?.id) ? event.agent.id : undefined
}

/** In-memory pending-interaction store for one Host process. */
export class PendingInteractionBridge {
  readonly incarnation = randomBytes(8).toString('hex')
  private readonly records = new Map<string, BridgeRecord>()
  private readonly watches = new Map<string, number>()
  private readonly events: BridgeEvent[] = []
  private readonly receipts = new Map<
    string,
    { readonly fingerprint: string; readonly interaction: BridgeInteraction }
  >()
  private eventSeq = 0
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
    const expiresAt = timeoutDeadline(event.timeout, this.now())
    const view: BridgeQuestionRequest = {
      id,
      kind: 'question',
      sessionId,
      requestId: id,
      questions,
      ...(isNonEmptyString(event.wait?.callId) ? { callId: event.wait.callId } : {}),
      ...(event.wait === undefined
        ? {}
        : {
            wait: {
              ...(isNonEmptyString(event.wait.callId) ? { callId: event.wait.callId } : {}),
              ...(typeof event.wait.timed === 'boolean' ? { timed: event.wait.timed } : {}),
            },
          }),
      ...(event.timeout === undefined ? {} : { timeout: event.timeout }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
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

  /** Consistent baseline for a session view: pending snapshot plus a stream cursor. */
  snapshot(sessionId?: string): BridgeSnapshot {
    return {
      cursor: this.eventSeq,
      incarnation: this.incarnation,
      interactions: this.list(sessionId),
    }
  }

  /** Interaction changes after a cursor, or an explicit reset when the cursor is unusable. */
  eventsSince(
    cursor: number | undefined,
    sessionId?: string,
    incarnation?: string,
  ): BridgeEventPage {
    if (cursor === undefined) {
      return {
        events: [],
        cursor: this.eventSeq,
        reset: false,
        incarnation: this.incarnation,
      }
    }
    if (!Number.isFinite(cursor) || cursor < 0) {
      throw new BridgeError('invalid-cursor', 'interaction cursor is invalid')
    }
    const oldest = this.events[0]?.seq
    if (
      incarnation !== this.incarnation ||
      cursor > this.eventSeq ||
      (oldest !== undefined && cursor < oldest - 1)
    ) {
      return {
        events: this.events.filter(
          (event) => sessionId === undefined || event.interaction.sessionId === sessionId,
        ),
        cursor: this.eventSeq,
        reset: true,
        incarnation: this.incarnation,
        interactions: this.list(sessionId),
      }
    }
    return {
      events: this.events.filter(
        (event) =>
          event.seq > cursor &&
          (sessionId === undefined || event.interaction.sessionId === sessionId),
      ),
      cursor: this.eventSeq,
      reset: false,
      incarnation: this.incarnation,
    }
  }

  /** Return the recorded answer for an idempotent addressed retry. */
  receipt(requestId: string): BridgeInteraction | undefined {
    const receipt = this.receipts.get(requestId)
    return receipt === undefined ? undefined : copyInteraction(receipt.interaction)
  }

  /** Deliver the first valid answer to the original waiting DSH request. */
  decide(
    interactionId: string,
    value: unknown,
    source: 'local-owner-ui' | 'remote-owner',
    requestId?: string,
  ): BridgeInteraction {
    const fingerprint = `${interactionId}\u0000${valueKey(value)}\u0000${source}`
    if (requestId !== undefined) {
      const previous = this.receipts.get(requestId)
      if (previous !== undefined) {
        if (previous.fingerprint !== fingerprint) {
          throw new BridgeError(
            'request-id-conflict',
            'decision request id was already used for another decision',
          )
        }
        return copyInteraction(previous.interaction)
      }
    }
    const record = this.records.get(interactionId)
    if (record === undefined) {
      throw new BridgeError('interaction-not-found', 'the pending interaction does not exist')
    }
    if (
      record.view.status === 'pending' &&
      record.view.expiresAt !== undefined &&
      this.now() >= record.view.expiresAt
    ) {
      this.close(interactionId, 'timed-out')
      throw new BridgeError('interaction-timed-out', 'the pending interaction timed out')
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
    } else {
      validateQuestionValue(record.view, value)
    }
    const answered: BridgeInteraction = {
      ...record.view,
      status: 'answered' as const,
      decision: { value: value as BridgeDecisionValue, source, decidedAt: this.now() },
    } as BridgeInteraction
    record.view = answered
    this.detachAbort(record)
    if (requestId !== undefined) {
      this.receipts.set(requestId, { fingerprint, interaction: answered })
      if (this.receipts.size > 512) {
        const first = this.receipts.keys().next().value
        if (first !== undefined) this.receipts.delete(first)
      }
    }
    this.emit('decided', answered)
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
    const withReason =
      record.view.kind === 'approval'
        ? ({ ...closed, closedReason: reason } as BridgeInteraction)
        : ({ ...closed, closedReason: reason } as BridgeInteraction)
    record.view = withReason
    this.detachAbort(record)
    this.emit('closed', withReason)
    if (record.view.kind === 'approval') {
      record.resolve(reason === 'cancelled' ? 'cancelled' : 'unavailable')
    } else {
      record.reject(
        new Error(reason === 'timed-out' ? 'the question timed out' : `the question was ${reason}`),
      )
    }
    return copyInteraction(withReason)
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
          this.close(view.id, abortReason(signal.reason))
        }
      }
      record.onAbort = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
    }
    if (view.expiresAt !== undefined) {
      const delay = Math.max(0, view.expiresAt - this.now())
      const timer = setTimeout(() => {
        const current = this.records.get(view.id)
        if (current?.view.status === 'pending') this.close(view.id, 'timed-out')
      }, delay)
      timer.unref?.()
      record.timer = timer
    }
    this.records.set(view.id, record)
    this.emit('opened', view)
    if (this.records.size > 256) {
      const oldest = [...this.records.entries()].find(([, item]) => item.view.status !== 'pending')
      if (oldest !== undefined) this.records.delete(oldest[0])
    }
  }

  private detachAbort(record: BridgeRecord): void {
    if (record.signal !== undefined && record.onAbort !== undefined) {
      record.signal.removeEventListener('abort', record.onAbort)
    }
    if (record.timer !== undefined) {
      clearTimeout(record.timer)
      record.timer = undefined
    }
  }

  private emit(type: BridgeEvent['type'], interaction: BridgeInteraction): void {
    this.eventSeq += 1
    this.events.push({ seq: this.eventSeq, type, interaction: copyInteraction(interaction) })
    if (this.events.length > 512) this.events.shift()
  }
}

function copyInteraction(view: BridgeInteraction): BridgeInteraction {
  return {
    ...view,
    ...(view.kind === 'question' ? { questions: [...view.questions] } : {}),
    ...(view.decision === undefined ? {} : { decision: { ...view.decision } }),
  }
}
