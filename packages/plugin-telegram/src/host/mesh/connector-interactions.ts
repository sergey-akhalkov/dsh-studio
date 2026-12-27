/** Node-local authority for questions and approvals relayed through the Hub. */
import { randomBytes } from 'node:crypto'
import {
  type ApprovalOutcomeLike,
  type ApprovalRequestLike,
  type AskUserQuestionAnswerLike,
  type AskUserQuestionRequestLike,
  type BridgeLogger,
  NO_PROVIDER,
  type QuestionLike,
} from '../surfaces.js'
import {
  type InteractionDecision,
  type InteractionReport,
  type InteractionView,
  interactionKey,
  type MeshQuestion,
} from './protocol.js'

/** Minimal RPC surface needed by a Connector: calls always target the active Hub. */
export interface HubRpc {
  call<T>(
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<T>
}

export interface ConnectorInteractionsOptions {
  readonly hub: HubRpc
  readonly nodeId: string
  readonly questionTtlMs: number
  readonly approvalWaitMs: number
  readonly now?: () => number
  readonly randomHex?: (length: number) => string
  readonly titleFor?: (sessionId: string) => string | undefined
  readonly logger?: BridgeLogger
}

interface LocalPending {
  readonly key: string
  readonly report: InteractionReport
  readonly kind: 'question' | 'approval'
  reported: boolean
  readonly decision: Promise<InteractionDecision>
  readonly resolve: (decision: InteractionDecision) => void
  readonly reject: (error: unknown) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly onAbort?: () => void
  readonly signal?: AbortSignal
  settled: boolean
  close?: Closing
}

interface Closing {
  readonly report: InteractionReport
  readonly state: 'closed' | 'expired'
  readonly outcomeText: string
}

function defaultRandomHex(length: number): string {
  return randomBytes(Math.ceil(length / 2))
    .toString('hex')
    .slice(0, length)
}

function serializeQuestion(question: QuestionLike): MeshQuestion {
  return {
    id: question.id,
    question: question.question,
    ...(question.detail === undefined ? {} : { detail: question.detail }),
    ...(question.header === undefined ? {} : { header: question.header }),
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      ...(option.description === undefined ? {} : { description: option.description }),
    })),
    multiSelect: question.multiSelect === true,
    approvalIntent: question.intent?.kind === 'approval',
  }
}

function questionAnswerText(answer: AskUserQuestionAnswerLike): string {
  return answer.answers
    .map((item) => item.custom ?? (item.selected.join(', ') || '(no selection)'))
    .join('; ')
}

/** Owns the local waiter; the Hub only proposes a decision and never executes on the node. */
export class ConnectorInteractions {
  private readonly pending = new Map<string, LocalPending>()
  private readonly closing = new Map<string, Closing>()
  private readonly now: () => number
  private readonly randomHex: (length: number) => string
  private stopped = false

  constructor(private readonly options: ConnectorInteractionsOptions) {
    this.now = options.now ?? Date.now
    this.randomHex = options.randomHex ?? defaultRandomHex
  }

  /** Relay one user question while racing Telegram against the local GUI answerer. */
  async onQuestion(
    request: AskUserQuestionRequestLike,
    downstream: () => Promise<AskUserQuestionAnswerLike>,
  ): Promise<AskUserQuestionAnswerLike> {
    let local: Promise<AskUserQuestionAnswerLike>
    try {
      local = downstream()
    } catch (error) {
      local = Promise.reject(error)
    }
    void local.catch(() => undefined)
    const signal = request.signal
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (request.agent === undefined || this.stopped) return local
    const pending = this.offer(
      request.agent.session.id,
      { kind: 'question', questions: request.questions.map(serializeQuestion) },
      this.options.questionTtlMs,
      signal,
    )
    return await this.raceQuestion(pending, local)
  }

  /** Relay one approval; an answer first in the GUI or Telegram wins. */
  async onApproval(
    request: ApprovalRequestLike,
    downstream: () => Promise<ApprovalOutcomeLike>,
  ): Promise<ApprovalOutcomeLike> {
    let local: Promise<ApprovalOutcomeLike>
    try {
      local = downstream()
    } catch (error) {
      local = Promise.reject(error)
    }
    void local.catch(() => undefined)
    const signal = request.signal
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (this.stopped) return local
    const pending = this.offer(
      request.agent.session.id,
      {
        kind: 'approval',
        toolName: request.toolName,
        ...(request.reason === undefined && request.displayReason?.en === undefined
          ? {}
          : { reason: request.reason ?? request.displayReason?.en }),
      },
      this.options.approvalWaitMs,
      signal,
    )
    return await this.raceApproval(pending, local)
  }

  private offer(
    sessionId: string,
    payload: InteractionReport['payload'],
    ttlMs: number,
    signal?: AbortSignal,
  ): LocalPending {
    const callRef = this.randomHex(16)
    const copyId = this.randomHex(6)
    const createdAt = this.now()
    const report: InteractionReport = {
      nodeId: this.options.nodeId,
      sessionId,
      callRef,
      copyId,
      payload,
      createdAt,
      expiresAt: createdAt + ttlMs,
    }
    let resolveDecision!: (decision: InteractionDecision) => void
    let rejectDecision!: (error: unknown) => void
    const decision = new Promise<InteractionDecision>((resolve, reject) => {
      resolveDecision = resolve
      rejectDecision = reject
    })
    void decision.catch(() => undefined)
    const key = interactionKey(this.options.nodeId, callRef)
    const pending: LocalPending = {
      key,
      report,
      kind: payload.kind,
      reported: false,
      decision,
      resolve: resolveDecision,
      reject: rejectDecision,
      settled: false,
      timer: setTimeout(() => {
        this.timeout(
          pending,
          payload.kind === 'question'
            ? 'Question expired without an answer.'
            : 'Approval expired without an answer.',
        )
      }, ttlMs),
      ...(signal === undefined
        ? {}
        : {
            signal,
            onAbort: () => {
              this.cancel(pending, signal.reason)
            },
          }),
    }
    pending.timer.unref?.()
    this.pending.set(key, pending)
    if (signal !== undefined && pending.onAbort !== undefined) {
      signal.addEventListener('abort', pending.onAbort, { once: true })
    }
    return pending
  }

  private retire(pending: LocalPending): void {
    if (pending.settled) return
    pending.settled = true
    clearTimeout(pending.timer)
    if (pending.signal !== undefined && pending.onAbort !== undefined) {
      pending.signal.removeEventListener('abort', pending.onAbort)
    }
    this.pending.delete(pending.key)
  }

  private close(pending: LocalPending, state: 'closed' | 'expired', outcomeText: string): void {
    const closing = { report: pending.report, state, outcomeText }
    pending.close = closing
    if (pending.reported) this.closing.set(pending.key, closing)
  }

  private timeout(pending: LocalPending, text: string): void {
    if (pending.settled) return
    this.close(pending, 'expired', text)
    pending.reject(
      pending.kind === 'question'
        ? new Error('telegram question expired')
        : new Error('telegram approval expired'),
    )
  }

  private cancel(pending: LocalPending, reason: unknown): void {
    if (pending.settled) return
    this.close(pending, 'closed', 'Closed without an answer.')
    pending.reject(reason)
  }

  private async raceQuestion(
    pending: LocalPending,
    local: Promise<AskUserQuestionAnswerLike>,
  ): Promise<AskUserQuestionAnswerLike> {
    let localSettled = false
    let localError: unknown
    const remoteSettled = false
    const localOutcome = local.then(
      (value) => {
        localSettled = true
        return { kind: 'local' as const, value }
      },
      (error: unknown) => {
        localSettled = true
        localError = error
        return { kind: 'local-error' as const, error }
      },
    )
    try {
      for (;;) {
        const racers: Promise<
          | { kind: 'local'; value: AskUserQuestionAnswerLike }
          | { kind: 'local-error'; error: unknown }
          | { kind: 'remote'; value: InteractionDecision }
          | { kind: 'remote-error'; error: unknown }
        >[] = []
        if (!localSettled) racers.push(localOutcome)
        if (!remoteSettled) {
          racers.push(
            pending.decision.then(
              (value) => ({ kind: 'remote' as const, value }),
              (error: unknown) => ({ kind: 'remote-error' as const, error }),
            ),
          )
        }
        if (racers.length === 0) throw localError ?? NO_PROVIDER
        const first = await Promise.race(racers)
        if (first.kind === 'local') {
          this.retire(pending)
          this.close(pending, 'closed', 'Answered in the GUI.')
          return first.value
        }
        if (first.kind === 'local-error') {
          localError = first.error
          continue
        }
        if (first.kind === 'remote-error') {
          throw first.error
        }
        if (first.value.kind === 'question') {
          this.retire(pending)
          return first.value.answer
        }
      }
    } catch (error) {
      if (error instanceof Error && /^telegram question (expired|closed)$/.test(error.message)) {
        throw NO_PROVIDER
      }
      if (!pending.settled) {
        this.retire(pending)
        const remote = await pending.decision.catch(() => undefined)
        if (remote?.kind === 'question') return remote.answer
      }
      throw error
    }
  }

  private async raceApproval(
    pending: LocalPending,
    local: Promise<ApprovalOutcomeLike>,
  ): Promise<ApprovalOutcomeLike> {
    let localSettled = false
    const localOutcome = local.then(
      (value) => {
        localSettled = true
        return { kind: 'local' as const, value }
      },
      () => {
        localSettled = true
        return { kind: 'local-error' as const }
      },
    )
    const remoteSettled = false
    try {
      for (;;) {
        const racers: Promise<
          | { kind: 'local'; value: ApprovalOutcomeLike }
          | { kind: 'local-error' }
          | { kind: 'remote'; value: InteractionDecision }
          | { kind: 'remote-error'; error: unknown }
        >[] = []
        if (!localSettled) racers.push(localOutcome)
        if (!remoteSettled) {
          racers.push(
            pending.decision.then(
              (value) => ({ kind: 'remote' as const, value }),
              (error: unknown) => ({ kind: 'remote-error' as const, error }),
            ),
          )
        }
        if (racers.length === 0) return 'unavailable'
        const first = await Promise.race(racers)
        if (first.kind === 'local') {
          if (first.value === 'unavailable') continue
          this.retire(pending)
          this.close(
            pending,
            'closed',
            first.value === 'allowed-once' ? 'Allowed once in the GUI.' : 'Rejected in the GUI.',
          )
          return first.value
        }
        if (first.kind === 'local-error') continue
        if (first.kind === 'remote-error') {
          throw first.error
        }
        if (first.value.kind === 'approval') {
          this.retire(pending)
          return first.value.outcome
        }
      }
    } catch (error) {
      if (
        pending.kind === 'approval' &&
        error instanceof Error &&
        /expired|closed|stopped/.test(error.message)
      ) {
        return 'unavailable'
      }
      throw error
    }
  }

  /** Drive report, decision polling and card-closing RPCs. Called by the Connector loop. */
  async sync(): Promise<void> {
    for (const [key, item] of [...this.closing]) {
      try {
        await this.options.hub.call<InteractionView>('hub.interactionClose', {
          nodeId: item.report.nodeId,
          callRef: item.report.callRef,
          state: item.state,
          outcomeText: item.outcomeText,
        })
        this.closing.delete(key)
      } catch (error) {
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined
        if (code === 'not-found' || code === 'forbidden') this.closing.delete(key)
        // Other errors mean a leader change or offline Hub; retry on the next tick.
      }
    }
    for (const pending of [...this.pending.values()]) {
      if (pending.settled) continue
      try {
        const view = pending.reported
          ? await this.options.hub.call<InteractionView>('hub.interactionPoll', {
              nodeId: pending.report.nodeId,
              callRef: pending.report.callRef,
            })
          : await this.options.hub.call<InteractionView>('hub.interactionReport', {
              report: pending.report,
              ...(() => {
                const title = this.options.titleFor?.(pending.report.sessionId)
                return title === undefined ? {} : { title }
              })(),
            })
        if (view.state === 'answered' && view.decision !== undefined) {
          const matches = view.decision.kind === pending.kind
          if (matches) {
            pending.resolve(view.decision)
            continue
          }
        }
        if (view.state === 'open') {
          if (pending.settled) {
            if (pending.close !== undefined) this.closing.set(pending.key, pending.close)
          } else {
            pending.reported = true
          }
          continue
        }
        if (view.state === 'expired' || view.state === 'closed') {
          this.retire(pending)
          pending.reject(
            new Error(
              pending.kind === 'question' ? 'telegram question closed' : 'telegram approval closed',
            ),
          )
        }
      } catch {
        // RPC/leader errors keep the offer local; the next tick retries safely.
      }
    }
  }

  /** Stop all local waiters. Pending cards are closed best-effort by the runtime loop. */
  stop(): void {
    this.stopped = true
    for (const pending of [...this.pending.values()]) {
      this.close(pending, 'closed', 'Plug-in unloaded before an answer.')
      clearTimeout(pending.timer)
      if (pending.signal !== undefined && pending.onAbort !== undefined) {
        pending.signal.removeEventListener('abort', pending.onAbort)
      }
      pending.settled = true
      this.pending.delete(pending.key)
      pending.reject(
        pending.kind === 'question' ? NO_PROVIDER : new Error('approval bridge stopped'),
      )
    }
  }
}

/** Outcome text stored with a Hub decision. */
export function interactionOutcomeText(decision: InteractionDecision): string {
  return decision.kind === 'approval'
    ? decision.outcome === 'allowed-once'
      ? 'Allowed once'
      : 'Rejected'
    : `Answered: ${questionAnswerText(decision.answer)}`
}
