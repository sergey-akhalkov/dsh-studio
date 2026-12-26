import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentRunEndInfo, SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { AssignmentAttempt } from './execution/contracts.js'
import type {
  AssignmentMetadata,
  AssignmentSubmission,
  AssignmentSubmissionAck,
} from './execution/dispatch.js'
import type {
  RuntimeOccupant,
  RuntimeOccupantKind,
  RuntimeOccupantPhase,
  RuntimeOccupantRole,
} from './execution/scheduler.js'
import { exactStartTag } from './lanes.js'
import { ConfigError, ProviderStartError, type ReviewSubagentRunner } from './review.js'
import { buildReviewNotice, deliverReviewNotice } from './review-notice.js'
import { cyberPolicyDiagnostic } from './review-policy.js'
import {
  preserveReviewRoleThread,
  type ReviewRoleKey,
  type ReviewRoleThread,
  readReviewRole,
  restoreReviewRoleThread,
  reviewRoleFingerprint,
  writeReviewRole,
} from './review-roles.js'

/**
 * Adapt the DSH subagent runtime to the engine's runner. A parent-delivered
 * review is cataloged and the service notifies the model; a caller-delivered
 * review leaves no catalog entry and receives no service notice, so the engine
 * forwards one structured notice per published activation. Cancellation after
 * publication stops the child with `dispose()`, because the start signal no
 * longer governs a published activation.
 *
 * A review request that names its stable unit runs on a durable review role:
 * the first round starts a native child and persists its identity, and a later
 * round of the same unit/reviewer/owning root continues that same child and its
 * provider thread instead of starting a fresh one. Only a continuable provider
 * continues; an external provider keeps the per-activation path.
 */

interface PendingTeardown {
  dispose(): Promise<void>
  /** The in-flight or last dispose attempt; a failure is retried on the next wait. */
  attempt?: Promise<void>
  error?: unknown
  done?: boolean
}

interface StartWaiter {
  resolve(at: number): void
  reject(error: unknown): void
}

interface RoleState {
  readonly workspace: string
  readonly key: ReviewRoleKey
  readonly fingerprint: string
  readonly childId: string
  readonly cwd: string
  /** The validated child-to-thread entry stored with the unit. */
  readonly thread?: ReviewRoleThread
}

/**
 * The provider's trusted thread evidence. The runtime seam is schema-agnostic,
 * so a provider that reuses review threads carries these extra result fields;
 * a runtime without them yields none and the record stays inferred-or-omitted.
 */
function threadMetadataOf(value: unknown): {
  threadId?: string
  threadReuse?: 'resumed' | 'created'
} {
  if (typeof value !== 'object' || value === null) return {}
  const record = value as { threadId?: unknown; threadReuse?: unknown }
  // The shared record validator rejects a blank id; never forward evidence a
  // later reader would have to reject. Both fields are omitted together, and a
  // nonblank handle is preserved verbatim (it is opaque provider data).
  if (typeof record.threadId !== 'string' || record.threadId.trim() === '') return {}
  if (record.threadReuse !== 'resumed' && record.threadReuse !== 'created') return {}
  return { threadId: record.threadId, threadReuse: record.threadReuse }
}

/**
 * Structured output moved out of the DSH 0.4 subagent result contract. Keep
 * accepting the legacy provider field when a runtime supplies it, and recover
 * the requested JSON from the final assistant text on runtimes that do not.
 */
function structuredResultOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  return (value as { structured?: unknown }).structured
}

function schemaPrompt(prompt: string, schema: unknown): string {
  return `${prompt}\n\nReturn the final result as one JSON value that conforms to this JSON Schema. Output only the JSON value, with no Markdown fence or surrounding text.\n${JSON.stringify(schema)}`
}

function parseStructuredText(text: string | undefined): unknown {
  if (text === undefined) return undefined
  let candidate = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(candidate)
  if (fenced?.[1] !== undefined) candidate = fenced[1].trim()
  try {
    return JSON.parse(candidate)
  } catch {
    // A model may wrap the only JSON value in a short sentence. Try the outer
    // object or array before reporting that no structured result exists.
  }
  const values: unknown[] = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = 0; index < candidate.length; index += 1) {
    const char = candidate[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (depth > 0 && char === '"') {
      inString = true
      continue
    }
    if (char === '{' || char === '[') {
      if (depth === 0) start = index
      depth += 1
      continue
    }
    if ((char === '}' || char === ']') && depth > 0) {
      depth -= 1
      if (depth !== 0) continue
      try {
        values.push(JSON.parse(candidate.slice(start, index + 1)))
      } catch {
        // Ignore prose braces that do not form a JSON container.
      }
      start = -1
    }
  }
  // An example followed by a different final value is ambiguous. Never pick
  // the first object just because it parses.
  return values.length === 1 ? values[0] : undefined
}

/**
 * A local provider is continuable under either DSH declaration: the legacy
 * `prepareContinuable()` method or DSH 0.3's `continuable = true` flag.
 */
export function isContinuableProvider(provider: unknown): boolean {
  if (provider === null || provider === undefined) return false
  const candidate = provider as { prepareContinuable?: unknown; continuable?: unknown }
  return candidate.continuable === true || typeof candidate.prepareContinuable === 'function'
}

/** The final text of one child settlement, joined for the review verdict. */
function textOf(
  blocks: readonly { readonly type: string; readonly text?: string }[] | undefined,
): string {
  return (blocks ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text ?? '')
    .join('\n')
    .trim()
}

interface TurnEvidenceObserver {
  /**
   * The trusted native diagnostic of the turn that consumed `messageId` in
   * `childId`, when its committed ending carries an explicit CYBER_POLICY code.
   */
  evidence(childId: string, messageId: string | undefined): string | undefined
  /**
   * Pin the accepted request to its child session and message id. Events for
   * other sessions are discarded from then on.
   */
  bind(childId: string, messageId: string | undefined): void
  /** The settlement of the accepted request's activation, when observed. */
  ended(): Promise<SubagentRunEndInfo>
  dispose(): void
}

type EventHub = {
  on(event: string, listener: (...args: any[]) => void): (() => boolean) | void
}

/**
 * Resolve the root event hub for an Agent across Cordis versions. Cordis 4.1
 * exposes the root context as `ctx.root`; 4.2+ moved it to
 * `Symbol.for("cordis.root")` and rejects the legacy property read.
 */
export function eventRootOf(agent: Agent): EventHub | undefined {
  const agentCtx = (agent as { ctx?: unknown }).ctx
  if (typeof agentCtx !== 'object' || agentCtx === null) return undefined
  const context = agentCtx as { [key: symbol]: unknown; root?: unknown }
  const symbolRoot = context[Symbol.for('cordis.root')]
  if (symbolRoot !== undefined && symbolRoot !== null) return symbolRoot as EventHub
  try {
    return (context.root ?? agentCtx) as EventHub
  } catch {
    return agentCtx as EventHub
  }
}

const CANDIDATE_LIMIT = 256

interface TurnClaim {
  readonly childId: string
  readonly messageId: string
  readonly turn: number
  readonly epoch: number
  readonly seq: number
}

interface TurnEnding {
  readonly childId: string
  readonly turn: number
  readonly epoch: number
  readonly diagnostic: string
}

interface RunStart {
  readonly childId: string
  readonly epoch: number
  readonly runId?: string
}

interface EndObservation {
  readonly childId: string
  readonly epoch: number
  readonly runId?: string
  readonly seq: number
  readonly info: SubagentRunEndInfo
  readonly bound: boolean
}

/**
 * Request-scoped observation of the child's committed turn endings. It keeps
 * only correlation ids (child, message, turn, residency epoch) and the bounded
 * policy diagnostic; no prompt, output, command, or transcript content is read.
 * Before acceptance the candidates are bounded; after acceptance only the
 * accepted child's message, turn, and activation epoch are retained.
 */
function observeTurnEvidence(
  ctx: EventHub | undefined,
  endCtx?: EventHub,
  initialChildId?: string,
): TurnEvidenceObserver {
  let resolveEnded: (info: SubagentRunEndInfo) => void = () => undefined
  const endedPromise = new Promise<SubagentRunEndInfo>((resolve) => {
    resolveEnded = resolve
  })
  if (
    (ctx === undefined || typeof ctx.on !== 'function') &&
    (endCtx === undefined || typeof endCtx.on !== 'function')
  ) {
    return {
      evidence: () => undefined,
      bind: () => undefined,
      ended: () => endedPromise,
      dispose: () => undefined,
    }
  }
  let boundChild: string | undefined = initialChildId
  let boundMessage: string | undefined
  let bound = false
  const epochs = new Map<string, number>()
  const starts: RunStart[] = []
  const claims: TurnClaim[] = []
  const endings: TurnEnding[] = []
  const ends: EndObservation[] = []
  let pinned: TurnClaim | undefined
  let diagnostic: string | undefined
  let sequence = 0
  let endSettled = false
  const disposers: Array<() => boolean | void> = []
  const register = (hub: EventHub, event: string, listener: (...args: any[]) => void): void => {
    const off = hub.on(event, listener)
    if (typeof off === 'function') disposers.push(off)
  }
  const runIdOf = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value : undefined
  const runIdFor = (childId: string, epoch: number): string | undefined => {
    for (let index = starts.length - 1; index >= 0; index -= 1) {
      const candidate = starts[index]
      if (candidate !== undefined && candidate.childId === childId && candidate.epoch === epoch) {
        return candidate.runId
      }
    }
    return undefined
  }
  const endMatches = (candidate: EndObservation): boolean => {
    if (candidate.childId !== boundChild || boundMessage === undefined) return false
    if (pinned !== undefined) {
      if (candidate.epoch !== pinned.epoch || candidate.seq <= pinned.seq) return false
      const expectedRunId = runIdFor(candidate.childId, pinned.epoch)
      if (
        candidate.runId !== undefined &&
        expectedRunId !== undefined &&
        candidate.runId !== expectedRunId
      ) {
        return false
      }
      return true
    }
    // With no claim for the accepted message, a settlement is attributable only
    // when the runtime emitted no native run start to distinguish activations.
    if (!candidate.bound) return false
    return !starts.some((start) => start.childId === candidate.childId)
  }
  const settleEnd = (candidate: EndObservation): void => {
    if (endSettled) return
    endSettled = true
    resolveEnded(candidate.info)
  }
  const maybeSettleEnd = (): void => {
    if (endSettled) return
    for (const candidate of ends) {
      if (endMatches(candidate)) {
        settleEnd(candidate)
        return
      }
    }
  }
  const pinClaim = (childId: string, messageId: string): void => {
    if (pinned !== undefined || boundChild !== childId || boundMessage !== messageId) return
    for (let index = claims.length - 1; index >= 0; index -= 1) {
      const candidate = claims[index]
      if (
        candidate === undefined ||
        candidate.childId !== childId ||
        candidate.messageId !== messageId
      ) {
        continue
      }
      pinned = candidate
      for (let endingIndex = endings.length - 1; endingIndex >= 0; endingIndex -= 1) {
        const ending = endings[endingIndex]
        if (
          ending !== undefined &&
          ending.childId === candidate.childId &&
          ending.turn === candidate.turn &&
          ending.epoch === candidate.epoch
        ) {
          diagnostic = ending.diagnostic
          break
        }
      }
      maybeSettleEnd()
      return
    }
  }
  const pruneToChild = <T extends { readonly childId: string }>(items: T[], childId: string) => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index]?.childId !== childId) items.splice(index, 1)
    }
  }

  if (ctx !== undefined && typeof ctx.on === 'function') {
    register(ctx, 'subagent/start', (info: { id?: unknown; runId?: unknown }) => {
      const childId = String(info?.id ?? '')
      if (childId === '' || (boundChild !== undefined && childId !== boundChild)) return
      if (!epochs.has(childId) && epochs.size >= CANDIDATE_LIMIT) {
        const oldest = epochs.keys().next().value
        if (oldest !== undefined) epochs.delete(oldest)
      }
      const epoch = (epochs.get(childId) ?? 0) + 1
      epochs.set(childId, epoch)
      sequence += 1
      const runId = runIdOf(info?.runId)
      starts.push({
        childId,
        epoch,
        ...(runId === undefined ? {} : { runId }),
      })
      if (starts.length > CANDIDATE_LIMIT) starts.shift()
      // Keep earlier epochs' bounded candidates: a new residency of the same
      // durable child must not erase the matching evidence for our own request.
    })
    register(
      ctx,
      'agent/inbox/claimed',
      (payload: { agent?: { id?: unknown }; message?: { id?: unknown }; turn?: unknown }) => {
        const childId = String(payload?.agent?.id ?? '')
        const messageId = typeof payload?.message?.id === 'string' ? payload.message.id : undefined
        const turn = typeof payload?.turn === 'number' ? payload.turn : undefined
        if (childId === '' || messageId === undefined || turn === undefined) return
        if (boundChild !== undefined && childId !== boundChild) return
        if (pinned !== undefined) return
        sequence += 1
        claims.push({
          childId,
          messageId,
          turn,
          epoch: epochs.get(childId) ?? 0,
          seq: sequence,
        })
        if (claims.length > CANDIDATE_LIMIT) claims.shift()
        if (bound && childId === boundChild && messageId === boundMessage) {
          pinClaim(childId, messageId)
        }
      },
    )
    register(
      ctx,
      'session/event',
      (
        session: { id?: unknown },
        event: {
          type?: unknown
          data?: {
            turn?: unknown
            reason?: { kind?: unknown; error?: { code?: unknown; status?: unknown } }
          }
        },
      ) => {
        if (event?.type !== 'turn/end' || event.data?.reason?.kind !== 'error') return
        const code = event.data.reason.error?.code
        if (code !== 'CYBER_POLICY') return
        const childId = String(session?.id ?? '')
        const turn = typeof event.data.turn === 'number' ? event.data.turn : undefined
        if (childId === '' || turn === undefined) return
        if (boundChild !== undefined && childId !== boundChild) return
        const policyDiagnostic = cyberPolicyDiagnostic(code, event.data.reason.error?.status)
        if (policyDiagnostic === undefined) return
        sequence += 1
        const epoch = epochs.get(childId) ?? 0
        if (pinned !== undefined) {
          if (childId === boundChild && turn === pinned.turn && epoch === pinned.epoch) {
            diagnostic = policyDiagnostic
          }
          return
        }
        endings.push({ childId, turn, epoch, diagnostic: policyDiagnostic })
        if (endings.length > CANDIDATE_LIMIT) endings.shift()
      },
    )
  }
  if (endCtx !== undefined && typeof endCtx.on === 'function') {
    register(endCtx, 'subagent/end', (info: SubagentRunEndInfo) => {
      const childId = String(info?.id ?? '')
      if (childId === '' || (boundChild !== undefined && childId !== boundChild)) return
      const runId = runIdOf((info as { readonly runId?: unknown }).runId)
      sequence += 1
      ends.push({
        childId,
        epoch: epochs.get(childId) ?? 0,
        ...(runId === undefined ? {} : { runId }),
        seq: sequence,
        info,
        bound,
      })
      if (ends.length > CANDIDATE_LIMIT) ends.shift()
      if (bound) maybeSettleEnd()
    })
  }
  return {
    bind(childId, messageId) {
      boundChild = childId
      boundMessage = messageId
      bound = true
      pruneToChild(claims, childId)
      pruneToChild(endings, childId)
      pruneToChild(starts, childId)
      pruneToChild(ends, childId)
      for (const key of [...epochs.keys()]) {
        if (key !== childId) epochs.delete(key)
      }
      if (messageId !== undefined) pinClaim(childId, messageId)
    },
    evidence(childId, messageId) {
      if (!bound || messageId === undefined) return undefined
      if (childId !== boundChild || messageId !== boundMessage) return undefined
      pinClaim(childId, messageId)
      return pinned === undefined ? undefined : diagnostic
    },
    ended() {
      return endedPromise
    },
    dispose() {
      for (const off of disposers.splice(0)) {
        try {
          off()
        } catch {
          // Disposal is best effort; correlation state is discarded below.
        }
      }
      claims.length = 0
      endings.length = 0
      ends.length = 0
      starts.length = 0
      epochs.clear()
    },
  }
}

export function hostSubagentRunner(runtime: SubagentRuntime, agent: Agent): ReviewSubagentRunner {
  const pendingTeardowns: PendingTeardown[] = []
  let startState: 'idle' | 'started' | 'failed' = 'idle'
  let startError: unknown
  /** The confirmed activation time of the most recent attempt. */
  let startedAt: number | undefined
  const startWaiters: StartWaiter[] = []
  // The owning review unit is bound to its subagent tree root, not to a
  // delegate that happened to invoke the review tool. DSH publishes
  // `subagent/end` on the root scope, so settlement and cancellation both
  // address that root while admission may still come from the delegate.
  const rootAgent = ((): Agent => {
    try {
      return runtime.rootOf?.(agent) ?? agent
    } catch {
      return agent
    }
  })()
  const owner = String(rootAgent.id)
  const eventRoot = eventRootOf(rootAgent)

  const settleStart = (error?: unknown): void => {
    startState = error === undefined ? 'started' : 'failed'
    startError = error
    if (startState === 'started') startedAt = Date.now()
    for (const waiter of startWaiters.splice(0)) {
      if (startState === 'started') waiter.resolve(startedAt ?? Date.now())
      else waiter.reject(error)
    }
  }
  const stoppedBeforeDispatch = (reviewer: string | undefined, provider: string): ConfigError =>
    new ConfigError(
      `review target "${reviewer ?? provider}" (provider "${provider}") was stopped before the reviewer was dispatched; no reviewer started`,
    )

  /** Run one dispose attempt and remember whether it confirmed the teardown. */
  const teardown = (item: PendingTeardown): Promise<void> => {
    item.error = undefined
    item.done = false
    let pending: Promise<void>
    try {
      pending = item.dispose()
    } catch (error) {
      item.error = error
      return Promise.resolve()
    }
    const attempt = pending.then(
      () => {
        item.done = true
      },
      (error: unknown) => {
        item.error = error
      },
    )
    item.attempt = attempt
    return attempt
  }

  /** The stable role key of a review request; absent for a non-review caller. */
  const roleKeyOf = (request: {
    readonly reviewer?: string
    readonly provider: string
    readonly role?: { readonly unit: string }
  }): ReviewRoleKey | undefined =>
    request.role === undefined
      ? undefined
      : { unit: request.role.unit, reviewer: request.reviewer ?? request.provider, owner }

  /** Resolve the role identity a review request names, when its provider is continuable. */
  const roleTargetOf = (
    request: {
      readonly provider: string
      readonly reviewer?: string
      readonly model?: string
      readonly reasoningEffort?: string
      readonly agentOptions?: Readonly<Record<string, unknown>>
      readonly cwd?: string
      readonly role?: { readonly workspace: string; readonly unit: string }
    },
    provider: unknown,
  ): { workspace: string; key: ReviewRoleKey; fingerprint: string; cwd: string } | undefined => {
    if (request.role === undefined || request.cwd === undefined) return undefined
    if (!isContinuableProvider(provider)) return undefined
    const key = roleKeyOf(request)
    if (key === undefined) return undefined
    return {
      workspace: request.role.workspace,
      key,
      fingerprint: reviewRoleFingerprint(request),
      cwd: request.cwd,
    }
  }

  return {
    // Resolves only after the most recent target actually started; a failed
    // activation rejects with its cause so the queue can classify and retry it.
    awaitStart: () =>
      startState === 'started'
        ? Promise.resolve(startedAt)
        : startState === 'failed'
          ? Promise.reject(startError)
          : new Promise<number>((resolve, reject) => {
              startWaiters.push({ resolve, reject })
            }),
    // A dispose failure is preserved, never swallowed: the scheduler keeps the
    // queue slot, conversation key, and snapshot in quarantine until a later
    // call confirms the child is gone.
    waitForTeardown: async () => {
      let failure: unknown
      for (const item of [...pendingTeardowns]) {
        if (item.attempt !== undefined) await item.attempt
        if (item.done !== true) await teardown(item)
        if (item.done === true) {
          const index = pendingTeardowns.indexOf(item)
          if (index >= 0) pendingTeardowns.splice(index, 1)
        } else if (failure === undefined) {
          failure = item.error ?? new Error('the reviewer child could not be torn down')
        }
      }
      if (failure !== undefined) throw failure
    },
    run: async (request, signal) => {
      startState = 'idle'
      startError = undefined
      startedAt = undefined
      const assessmentRequest = request as typeof request & {
        readonly readOnly?: boolean
        readonly reviewAuthority?: boolean
        readonly delegation?: string
        readonly bounds?: { readonly maxOutputTokens: number }
        readonly maxOutputTokens?: number
      }
      const assessmentLaunch =
        assessmentRequest.readOnly !== undefined ||
        assessmentRequest.reviewAuthority !== undefined ||
        assessmentRequest.delegation !== undefined ||
        assessmentRequest.bounds !== undefined
      if (assessmentLaunch) {
        const bounds = assessmentRequest.bounds
        const maxTokens = bounds?.maxOutputTokens ?? assessmentRequest.maxOutputTokens
        const requestedMaxTokens = assessmentRequest.agentOptions?.maxTokens
        const validBound =
          typeof maxTokens === 'number' &&
          Number.isSafeInteger(maxTokens) &&
          maxTokens > 0 &&
          (requestedMaxTokens === undefined ||
            (typeof requestedMaxTokens === 'number' &&
              Number.isFinite(requestedMaxTokens) &&
              requestedMaxTokens > 0))
        if (
          assessmentRequest.readOnly !== true ||
          assessmentRequest.reviewAuthority !== false ||
          assessmentRequest.delegation !== 'none' ||
          !validBound ||
          request.reviewer !== undefined ||
          request.role !== undefined
        ) {
          const error = new ConfigError(
            'bounded assessment launch refused: read-only, no review authority, no delegation, and a finite effective output token bound are required at the launch boundary',
          )
          settleStart(error)
          throw error
        }
      }
      const controller = signal ?? new AbortController().signal
      const stopped = (): boolean => controller.aborted || request.cancelled?.() === true
      // A missing provider is a run-time review failure with the target id and
      // the recovery action, not the provider's bare "no provider" message. A
      // runtime that cannot list providers skips the pre-check and lets the
      // start surface its own error.
      let provider: unknown
      if (typeof runtime.getProvider === 'function') {
        provider = runtime.getProvider(request.provider)
        if (provider === undefined) {
          const subject =
            request.reviewer === undefined
              ? `provider "${request.provider}"`
              : `review target "${request.reviewer}" (provider "${request.provider}")`
          const error = new ConfigError(
            `${subject} is not registered; install or enable that provider, or set reviewers.${request.reviewer ?? '<target>'}.provider in the workflows row, then re-run`,
          )
          settleStart(error)
          throw error
        }
        if (
          assessmentLaunch &&
          (provider as { readonly capabilities?: { readonly agentOptions?: boolean } } | undefined)
            ?.capabilities?.agentOptions !== true
        ) {
          const error = new ConfigError(
            `bounded assessment launch refused: provider "${request.provider}" cannot enforce the effective output token limit, read-only and no-delegation restrictions`,
          )
          settleStart(error)
          throw error
        }
      } else if (assessmentLaunch) {
        const error = new ConfigError(
          'bounded assessment launch refused: the runtime cannot verify provider capabilities for the effective output token limit, read-only and no-delegation restrictions',
        )
        settleStart(error)
        throw error
      }
      const role = roleTargetOf(request, provider)
      // A changed reviewer configuration or a moved checkout is a different
      // child: the record must always name the configuration that ran. The
      // codex-cli route also needs its stored thread entry: a partial entry
      // written before the first settlement would otherwise continue a child
      // with no thread to resume.
      const stored =
        role === undefined
          ? undefined
          : await readReviewRole(role.workspace, role.key).catch(() => undefined)
      if (role !== undefined && stopped()) {
        const error = stoppedBeforeDispatch(request.reviewer, request.provider)
        settleStart(error)
        throw error
      }
      const needsStoredThread =
        typeof request.agentOptions?.provider === 'string' &&
        request.agentOptions.provider === 'codex-cli'
      // The stored thread must belong to this child and this checkout; a
      // well-formed entry naming another child would restore a thread the
      // Codex adapter cannot resume for the reviewer.
      const storedThread =
        stored !== undefined &&
        stored.thread !== undefined &&
        stored.thread.sessionId === stored.childId &&
        stored.thread.cwd === role?.cwd
          ? stored.thread
          : undefined
      const subject =
        request.reviewer === undefined
          ? `provider "${request.provider}"`
          : `review target "${request.reviewer}" (provider "${request.provider}")`
      if (
        role !== undefined &&
        stored !== undefined &&
        stored.fingerprint === role.fingerprint &&
        stored.cwd === role.cwd &&
        (!needsStoredThread || storedThread !== undefined) &&
        typeof runtime.sendMessage === 'function'
      ) {
        try {
          return await continueRole(
            {
              ...role,
              childId: stored.childId,
              ...(storedThread === undefined ? {} : { thread: storedThread }),
            },
            request.prompt,
            request.provider,
            controller,
            stopped,
          )
        } catch (error) {
          if (stopped()) throw error
          // Only a proven-missing or unusable stored child starts fresh: the
          // spec's recovery case. A capacity or live protocol failure fails the
          // round and keeps the stored child, so a retry can continue it.
          const code =
            typeof error === 'object' && error !== null
              ? (error as { code?: unknown }).code
              : undefined
          const message = error instanceof Error ? error.message : String(error)
          const catalogAbsent =
            code === 'UNAUTHORIZED' && message.includes('absent from its creator catalog')
          if (code !== 'NOT_RESUMABLE' && code !== 'DUPLICATE_CHILD' && !catalogAbsent) {
            settleStart(error)
            throw error
          }
        }
      }
      const options = {
        ...(request.agentOptions ?? {}),
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: request.reasoningEffort }),
        ...(assessmentLaunch && assessmentRequest.bounds !== undefined
          ? {
              maxTokens: Math.min(
                typeof request.agentOptions?.maxTokens === 'number'
                  ? request.agentOptions.maxTokens
                  : assessmentRequest.bounds.maxOutputTokens,
                assessmentRequest.bounds.maxOutputTokens,
              ),
            }
          : {}),
      }
      // A review role child is a cataloged native subagent in every display
      // mode: its row is the execution surface the owner reads and stops, and
      // later rounds continue that same row. Parent delivery supplies exactly
      // one native notice, so the engine never forwards a second one.
      const delivery = role === undefined ? (request.delivery ?? 'caller') : 'parent'
      if (role !== undefined && stopped()) {
        const error = stoppedBeforeDispatch(request.reviewer, request.provider)
        settleStart(error)
        throw error
      }
      let activation: Awaited<ReturnType<SubagentRuntime['startActivation']>>
      // An activation that never resolves still owns the review slot and
      // snapshot: track it as a pending teardown until it settles.
      let resolveActivation: (value: typeof activation) => void = () => undefined
      let rejectActivation: (error: unknown) => void = () => undefined
      const activationGate = new Promise<typeof activation>((resolve, reject) => {
        resolveActivation = resolve
        rejectActivation = reject
      })
      const unresolved: PendingTeardown = {
        dispose: async () => {
          const value = await activationGate.catch(() => undefined)
          await value?.dispose()
        },
      }
      pendingTeardowns.push(unresolved)
      void activationGate.catch(() => undefined)
      // Request-scoped observation starts before activation so a fast failure
      // committed before the activation receipt resolves is still correlated.
      const evidence = observeTurnEvidence(eventRoot)
      try {
        const activationSpec = {
          provider: request.provider,
          label: (request.label ?? `workflows ${request.provider}`).slice(0, 120),
          // A role child is created under the owning root, not the invoking
          // delegate: DSH delivers the settlement notice to the direct parent,
          // which must survive the delegate that happened to start the review.
          parent: role === undefined ? agent : rootAgent,
          prompt: [
            {
              type: 'text',
              text:
                request.schema === undefined
                  ? request.prompt
                  : schemaPrompt(request.prompt, request.schema),
            },
          ],
          ...(Object.keys(options).length === 0 ? {} : { agentOptions: options as never }),
          ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
          signal: controller,
          delivery,
          ...(assessmentLaunch
            ? {
                readOnly: true,
                reviewAuthority: false,
                delegation: 'none',
                toolFilter: { allow: [] },
                maxDepth: 0,
              }
            : {}),
        }
        activation = await runtime.startActivation(activationSpec as never)
        evidence.bind(
          String(activation.childId),
          activation.messageId === undefined ? undefined : String(activation.messageId),
        )
        resolveActivation(activation)
        ;(
          request as unknown as { readonly onChildStarted?: (childId: string) => void }
        ).onChildStarted?.(String(activation.childId))
        unresolved.dispose = () => activation.dispose()
      } catch (error) {
        evidence.dispose()
        rejectActivation(error)
        // Keep the untruncated provider cause for classification and the
        // public message bounded and actionable; the classifier honors a
        // retry-after hint carried on either.
        const providerMessage = error instanceof Error ? error.message : String(error)
        const hint =
          typeof error === 'object' && error !== null
            ? ((error as { retryAfterMs?: unknown }).retryAfterMs ??
              (error as { retryAfter?: unknown }).retryAfter)
            : undefined
        const retryAfterMs =
          typeof hint === 'number' && Number.isFinite(hint) && hint > 0
            ? Math.round(hint)
            : undefined
        const failure = new ProviderStartError(
          `${subject} could not start: ${providerMessage.slice(0, 300)}; check reviewers.${request.reviewer ?? '<target>'} against provider "${request.provider}", then re-run the review`,
          providerMessage,
          retryAfterMs,
        )
        settleStart(failure)
        throw failure
      }
      settleStart()
      const childId = String(activation.childId)
      if (role !== undefined && request.role !== undefined) {
        // Persist the child identity before the verdict: a host restart must be
        // able to continue this unit's role child. Persistence is best effort.
        await writeReviewRole(role.workspace, {
          ...role.key,
          provider: request.provider,
          fingerprint: role.fingerprint,
          childId,
          name: activation.name,
          cwd: role.cwd,
          updatedAt: new Date().toISOString(),
        }).catch(() => undefined)
      }
      // A published activation outlives the start signal: cancellation must
      // dispose the child explicitly, whether the abort arrived before or
      // after publication. Teardown is fire-and-forget here; failures stay
      // pending for `waitForTeardown` to retry.
      // The activation's pending item is the one teardown path: before it
      // resolves it holds the slot; after, it disposes the child once.
      const item = unresolved
      const stop = (): void => {
        if (!pendingTeardowns.includes(item)) pendingTeardowns.push(item)
        void teardown(item)
      }
      if (controller.aborted) stop()
      else controller.addEventListener('abort', stop, { once: true })
      // Caller delivery has no service notice; the engine forwards one per
      // published activation. A role child is parent-delivered and needs none.
      const noticeIdentity = delivery === 'caller' ? request.notice : undefined
      // Forwarding is best effort and can never change the activation outcome:
      // a delivery exception is caught here, never handed to the result caller.
      const forward = (facts: Parameters<typeof buildReviewNotice>[2]): void => {
        if (noticeIdentity === undefined) return
        try {
          deliverReviewNotice(agent, buildReviewNotice(childId, noticeIdentity, facts), childId)
        } catch {
          // The workflow classifier owns the provider failure; a notice is not it.
        }
      }
      // One outer try/finally: the abort listener is removed on fulfillment,
      // rejection, and a throwing notice build alike, so a settled child is
      // never disposed by a later cancellation.
      try {
        let result: Awaited<typeof activation.result>
        try {
          result = await activation.result
        } catch (error) {
          // A rejected activation still notifies its activation, but the notice
          // never carries the raw exception: the workflow classifier owns that.
          // The original rejection is rethrown unchanged even if forwarding fails.
          forward(undefined)
          throw error
        }
        const text = result.output
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
          .trim()
        const messageId =
          activation.messageId === undefined ? undefined : String(activation.messageId)
        const diagnostic =
          result.stopReason === 'completed'
            ? undefined
            : (evidence.evidence(childId, messageId) ?? result.diagnostic)
        if (noticeIdentity !== undefined) {
          forward({
            ...noticeIdentity,
            stopReason: result.stopReason,
            ...(text === '' ? {} : { text }),
            ...(diagnostic === undefined ? {} : { diagnostic }),
          })
        }
        const nativeStructured = structuredResultOf(result)
        const structured =
          nativeStructured !== undefined
            ? nativeStructured
            : request.schema === undefined
              ? undefined
              : parseStructuredText(text)
        return {
          childId,
          completed: result.stopReason === 'completed',
          ...(text === '' ? {} : { text }),
          ...(structured === undefined ? {} : { result: structured }),
          ...(diagnostic === undefined ? {} : { error: diagnostic }),
          ...threadMetadataOf(result),
        }
      } finally {
        evidence.dispose()
        controller.removeEventListener('abort', stop)
        if (role !== undefined) {
          // Keep the unit's provider thread before the disposable checkout is
          // removed; losing it costs continuity, never the verdict.
          await preserveReviewRoleThread(role.workspace, role.key, childId, role.cwd).catch(
            () => undefined,
          )
        }
      }
    },
  }

  /** Continue one unit's durable child and translate its settlement into a result. */
  async function continueRole(
    role: RoleState,
    prompt: string,
    provider: string,
    controller: AbortSignal,
    stopped: () => boolean,
  ): Promise<{
    childId: string
    completed: boolean
    text?: string
    error?: string
    threadId?: string
    threadReuse?: 'resumed' | 'created'
  }> {
    const childId = role.childId
    const target = childId as SessionId
    const before = role.thread
    // The disposable checkout is rebuilt at the unit's stable path: put the
    // stored thread into it before the child resumes.
    if (before !== undefined) await restoreReviewRoleThread(role.cwd, before).catch(() => undefined)
    // Register before sendMessage so claims, committed endings, and the
    // activation's settlement emitted before admission resolves are retained
    // for correlation with the accepted message. The target child is already
    // known, so unrelated sessions' events are discarded from the start.
    const evidence = observeTurnEvidence(eventRoot, rootAgent.ctx as unknown as EventHub, childId)
    if (stopped()) {
      evidence.dispose()
      const error = stoppedBeforeDispatch(role.key.reviewer, provider)
      settleStart(error)
      throw error
    }
    let settled = false
    // The settlement must belong to the activation that consumed the accepted
    // prompt. A closing manual follow-up can settle after this listener is
    // registered but before admission; that end is stale and is ignored.
    let accepted = false
    let interrupted = false
    const stop = (): void => {
      if (interrupted) return
      interrupted = true
      try {
        runtime.interrupt(target, { kind: 'ancestor', agent: rootAgent })
      } catch {
        // A child that already settled needs no interrupt.
      }
    }
    // The round's teardown waits on admission first: a prompt rejected before
    // acceptance can never settle, so its teardown releases immediately rather
    // than holding the review slot and snapshot until a host restart.
    let admission: Promise<unknown> | undefined
    const item: PendingTeardown = {
      dispose: async () => {
        stop()
        if (admission === undefined) return
        const outcome = await admission.then(
          () => 'accepted' as const,
          () => 'rejected' as const,
        )
        if (outcome === 'rejected') return
        await evidence.ended().catch(() => undefined)
      },
    }
    pendingTeardowns.push(item)
    if (controller.aborted) stop()
    else controller.addEventListener('abort', stop, { once: true })
    try {
      admission = runtime.sendMessage(agent, target, [{ type: 'text', text: prompt }], {
        signal: controller,
      })
      const delivered = await admission
      accepted = true
      evidence.bind(childId, String(delivered))
      settleStart()
      const ended = await evidence.ended()
      settled = true
      const text = textOf(ended.lastAssistantMessage)
      const endedDiagnostic = (ended as { readonly diagnostic?: unknown }).diagnostic
      const diagnostic =
        evidence.evidence(childId, String(delivered)) ??
        (typeof endedDiagnostic === 'string' ? endedDiagnostic : undefined)
      // The settled turn already wrote its provider thread into the checkout.
      await preserveReviewRoleThread(role.workspace, role.key, childId, role.cwd).catch(
        () => undefined,
      )
      // A native continuation cannot prove which thread the adapter used for
      // this turn: the cached entry may name a thread the adapter rejected (a
      // changed route, a failed resume, a transient store read). Omit the
      // attempt-specific fields rather than publish unconfirmed provenance; the
      // cached mapping still drives continuity and the caller's records stay
      // evidence-free for thread reuse.
      return {
        childId,
        completed: ended.stopReason === 'completed',
        ...(text === '' ? {} : { text }),
        ...(diagnostic === undefined ? {} : { error: diagnostic }),
      }
    } catch (error) {
      // A pre-acceptance failure is an unusable stored child: the caller starts
      // a fresh one. A failure after acceptance is a live round failure.
      if (!accepted) throw error
      const providerMessage = error instanceof Error ? error.message : String(error)
      const failure = new ProviderStartError(
        `review target "${role.key.reviewer}" (provider "${provider}") was interrupted while continuing review-unit child ${childId}: ${providerMessage.slice(0, 300)}; the review failed instead of starting a fresh child`,
        providerMessage,
      )
      settleStart(failure)
      throw failure
    } finally {
      evidence.dispose()
      controller.removeEventListener('abort', stop)
      // A settled round needs no teardown wait; an accepted prompt that is
      // still running is held until its settlement confirms. Nothing else can
      // settle this round, so its listener is removed and no hold remains.
      const held = accepted && interrupted && !settled
      if (!held) {
        const index = pendingTeardowns.indexOf(item)
        if (index >= 0) pendingTeardowns.splice(index, 1)
      }
    }
  }
}

/** A managed assignment submission failure with a stable classifier code. */
export class SubagentAssignmentError extends Error {
  override readonly name = 'SubagentAssignmentError'
  readonly code: string
  readonly retryable: boolean

  constructor(code: string, message: string, retryable = false) {
    super(message)
    this.code = code
    this.retryable = retryable
  }
}

export interface CapturedAssignmentStart extends AssignmentMetadata {
  readonly kind: AssignmentAttempt['kind']
  readonly status: 'submitting' | 'accepted' | 'failed'
  readonly label?: string
  readonly parentAgentId: string
  readonly messageId?: string
  readonly deliveryId?: string
  readonly acceptedAt?: number
  readonly error?: string
}

const capturedAssignmentStarts = new WeakMap<object, Map<string, CapturedAssignmentStart>>()

function capturedMap(runtime: SubagentRuntime): Map<string, CapturedAssignmentStart> {
  let map = capturedAssignmentStarts.get(runtime)
  if (map === undefined) {
    map = new Map()
    capturedAssignmentStarts.set(runtime, map)
  }
  return map
}

/** The exact assignment metadata captured before the runtime was called. */
export function capturedAssignmentStart(
  runtime: SubagentRuntime,
  assignmentId: string,
): CapturedAssignmentStart | undefined {
  const value = capturedMap(runtime).get(assignmentId)
  return value === undefined ? undefined : { ...value }
}

export interface SubmitAssignmentRequest {
  readonly runtime: SubagentRuntime
  readonly parent: Agent
  readonly root?: Agent
  readonly submission: AssignmentSubmission
  readonly signal?: AbortSignal
  readonly provider?: string
  readonly label?: string
  readonly delivery?: 'parent' | 'caller'
  readonly agentOptions?: Readonly<Record<string, unknown>>
  /** The caller's verified residency observation; a mismatch is refused, not recharged. */
  readonly resident?: boolean
  readonly now?: () => number
}

function assignmentError(error: unknown): { code?: string; message: string } {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; message?: unknown }
    return {
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      message: typeof record.message === 'string' ? record.message : String(error),
    }
  }
  return { message: String(error) }
}

/**
 * Submit one persisted assignment through the DSH subagent runtime. Activation,
 * resident continuation and cold resume keep distinct attempt kinds; the exact
 * tag and assignment metadata are captured before the runtime is called.
 */
export async function submitAssignment(
  request: SubmitAssignmentRequest,
): Promise<AssignmentSubmissionAck> {
  const { runtime, parent, submission } = request
  const parsed = exactStartTag(submission.tag)
  if (parsed === undefined || parsed.text !== submission.tag) {
    throw new SubagentAssignmentError(
      'INVALID_TAG',
      `the managed tag "${submission.tag}" is not exactly one legal tag`,
    )
  }
  if (
    submission.binding.tag !== submission.tag ||
    submission.metadata.tag !== submission.tag ||
    submission.metadata.assignmentId !== submission.attempt.assignmentId ||
    submission.metadata.root !== submission.root ||
    submission.root === ''
  ) {
    throw new SubagentAssignmentError(
      'INVALID_ASSIGNMENT',
      'the assignment metadata does not match its binding',
    )
  }
  if (
    submission.attempt.attemptState !== 'intent' &&
    submission.attempt.attemptState !== 'submitted'
  ) {
    throw new SubagentAssignmentError(
      'INVALID_ATTEMPT_STATE',
      `assignment ${submission.attempt.assignmentId} is not pending submission`,
    )
  }
  const parentAgentId = String(parent.session.id)
  if (parentAgentId !== submission.ownerSessionId) {
    throw new SubagentAssignmentError(
      'WRONG_PARENT',
      'a managed assignment must be submitted by the authorized root session',
    )
  }
  if (request.root !== undefined) {
    const rootOf = (runtime as unknown as { rootOf?: (agent: Agent) => Agent }).rootOf
    if (typeof rootOf === 'function') {
      let actual: Agent
      try {
        actual = rootOf.call(runtime, parent)
      } catch (error) {
        throw new SubagentAssignmentError(
          'WRONG_PARENT',
          `the managed parent is not a live tree root: ${assignmentError(error).message}`,
        )
      }
      if (
        String((actual as { id?: unknown }).id ?? '') !==
        String((request.root as { id?: unknown }).id ?? '')
      ) {
        throw new SubagentAssignmentError(
          'WRONG_PARENT',
          'the managed parent belongs to a different subagent tree',
        )
      }
    }
  }
  const now = request.now ?? Date.now
  const map = capturedMap(runtime)
  const kind = submission.kind
  const label = (request.label ?? submission.tag).slice(0, 120)
  const provider = kind === 'activation' ? (request.provider ?? submission.provider ?? '') : ''
  const providerSpec =
    provider !== '' && typeof runtime.getProvider === 'function'
      ? runtime.getProvider(provider)
      : undefined
  const reservedChildId =
    kind === 'activation' && providerSpec !== undefined && isContinuableProvider(providerSpec)
      ? randomUUID()
      : undefined
  const initial: CapturedAssignmentStart = {
    ...submission.metadata,
    ...(reservedChildId === undefined ? {} : { childId: reservedChildId }),
    kind,
    status: 'submitting',
    label,
    parentAgentId,
    ...(submission.runId === undefined ? {} : { runId: submission.runId }),
  }
  const fail = (error: unknown): never => {
    const detail = assignmentError(error)
    map.set(submission.attempt.assignmentId, {
      ...(map.get(submission.attempt.assignmentId) ?? initial),
      status: 'failed',
      error: detail.message,
    })
    throw error
  }
  if (kind === 'activation') {
    if (provider === '') {
      throw new SubagentAssignmentError(
        'PROVIDER_REQUIRED',
        'a fresh assignment needs a subagent provider',
      )
    }
    if (typeof runtime.startActivation !== 'function') {
      throw new SubagentAssignmentError(
        'UNSUPPORTED_CAPABILITY',
        'the runtime cannot start an activation',
      )
    }
    if (typeof runtime.getProvider === 'function' && runtime.getProvider(provider) === undefined) {
      throw new SubagentAssignmentError(
        'PROVIDER_UNAVAILABLE',
        `subagent provider "${provider}" is not registered`,
      )
    }
    const signal = request.signal ?? new AbortController().signal
    if (signal.aborted) {
      throw new SubagentAssignmentError(
        'EXECUTION_STOPPED',
        'the activation was aborted before it was submitted',
      )
    }
    map.set(submission.attempt.assignmentId, initial)
    let activation: Awaited<ReturnType<SubagentRuntime['startActivation']>>
    try {
      activation = await runtime.startActivation({
        provider,
        label,
        parent,
        ...(reservedChildId === undefined ? {} : { childId: reservedChildId as SessionId }),
        prompt: [{ type: 'text', text: submission.prompt }],
        cwd: submission.root,
        signal,
        delivery: request.delivery ?? 'parent',
        ...(request.agentOptions === undefined || Object.keys(request.agentOptions).length === 0
          ? {}
          : { agentOptions: request.agentOptions as never }),
      } as Parameters<SubagentRuntime['startActivation']>[0])
    } catch (error) {
      return fail(error)
    }
    const childId = String(activation.childId)
    if (reservedChildId !== undefined && childId !== reservedChildId) {
      throw new SubagentAssignmentError(
        'CHILD_MISMATCH',
        'the runtime started a child other than the reserved managed identity',
      )
    }
    if (signal.aborted) {
      try {
        if (typeof runtime.interrupt === 'function') {
          runtime.interrupt(childId as never, { kind: 'user' })
        } else {
          void Promise.resolve((activation as { dispose?: () => unknown }).dispose?.()).catch(
            () => undefined,
          )
        }
      } catch {
        // The runtime refused the cancellation; the Host's post-ack check retries.
      }
      map.set(submission.attempt.assignmentId, {
        ...initial,
        status: 'failed',
        error: 'the activation was aborted while it was being submitted',
      })
      throw new SubagentAssignmentError(
        'EXECUTION_STOPPED',
        'the activation was aborted while it was being submitted; the child was cancelled',
      )
    }
    const messageId = activation.messageId === undefined ? undefined : String(activation.messageId)
    // The submission owns the activation from publication; its result is observed by the Host.
    try {
      void Promise.resolve(activation.result).catch(() => undefined)
    } catch {
      // A non-promise result is not this adapter's observation channel.
    }
    map.set(submission.attempt.assignmentId, {
      ...initial,
      status: 'accepted',
      childId,
      ...(messageId === undefined ? {} : { messageId, deliveryId: messageId }),
      acceptedAt: now(),
    })
    return {
      assignmentId: submission.attempt.assignmentId,
      kind,
      childId,
      accepted: true,
      ...(messageId === undefined ? {} : { messageId, deliveryId: messageId }),
    }
  }
  const childId = submission.childId ?? submission.metadata.existingChildId ?? ''
  if (childId === '') {
    throw new SubagentAssignmentError(
      'CHILD_REQUIRED',
      `a ${kind} assignment needs its existing child id`,
    )
  }
  if (kind === 'continuation' && (submission.runId === undefined || submission.runId === '')) {
    throw new SubagentAssignmentError(
      'RUN_REQUIRED',
      'a resident continuation must record the existing run id',
    )
  }
  if (kind === 'continuation' && request.resident === false) {
    throw new SubagentAssignmentError(
      'NOT_RESIDENT',
      'the target child is not resident; use a cold resume or fresh activation',
    )
  }
  if (kind === 'cold_resume' && request.resident === true) {
    throw new SubagentAssignmentError(
      'ALREADY_RESIDENT',
      'the target child is resident; reuse it as a continuation',
    )
  }
  if (typeof runtime.sendMessage !== 'function') {
    throw new SubagentAssignmentError(
      'CONTINUATION_UNSUPPORTED',
      'the runtime cannot continue an existing child',
    )
  }
  const signal = request.signal ?? new AbortController().signal
  map.set(submission.attempt.assignmentId, initial)
  let messageId: string
  try {
    const delivered = await runtime.sendMessage(
      parent,
      childId as SessionId,
      [{ type: 'text', text: submission.prompt }],
      { signal },
    )
    messageId = String(delivered)
  } catch (error) {
    return fail(error)
  }
  const accepted: CapturedAssignmentStart = {
    ...initial,
    status: 'accepted',
    childId,
    messageId,
    deliveryId: messageId,
    acceptedAt: now(),
  }
  map.set(submission.attempt.assignmentId, accepted)
  return {
    assignmentId: submission.attempt.assignmentId,
    kind,
    childId,
    accepted: true,
    messageId,
    deliveryId: messageId,
    ...(submission.runId === undefined ? {} : { runId: submission.runId }),
  }
}

interface ResidentEntryShape {
  readonly childId?: unknown
  readonly runId?: unknown
  readonly provider?: unknown
  readonly root?: { readonly id?: unknown }
  readonly accepted?: unknown
  readonly closing?: unknown
  readonly kind?: unknown
}

interface RuntimeManagerShape {
  readonly resident?: ReadonlyMap<string, ResidentEntryShape>
  readonly materializations?: ReadonlySet<{ readonly root?: { readonly id?: unknown } }>
}

function isOccupancyMap(value: unknown): value is ReadonlyMap<string, ResidentEntryShape> {
  return (
    value instanceof Map ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { get?: unknown }).get === 'function' &&
      typeof (value as { entries?: unknown }).entries === 'function')
  )
}

function isOccupancySet(
  value: unknown,
): value is ReadonlySet<{ readonly root?: { readonly id?: unknown } }> {
  return (
    value instanceof Set ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { has?: unknown }).has === 'function' &&
      typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function')
  )
}

function runtimeManager(runtime: SubagentRuntime): RuntimeManagerShape | undefined {
  const manager = (runtime as unknown as { manager?: RuntimeManagerShape }).manager
  if (manager === null || typeof manager !== 'object') return undefined
  if (!isOccupancyMap(manager.resident) || !isOccupancySet(manager.materializations))
    return undefined
  return manager
}

/** Whether the runtime's residency tables are readable; an unreadable runtime must withhold admission. */
export function subagentRuntimeObservable(runtime: SubagentRuntime): boolean {
  return runtimeManager(runtime) !== undefined
}

export function capturedAssignmentIdForChild(
  runtime: SubagentRuntime,
  childId: string,
): string | undefined {
  for (const [assignmentId, captured] of capturedMap(runtime)) {
    if (captured.status !== 'submitting' && captured.status !== 'accepted') continue
    if (captured.childId === childId) return assignmentId
  }
  return undefined
}

/**
 * Observe actual child occupancy from the DSH runtime's residency table. The
 * adapter reads the private manager shape defensively; an unavailable runtime
 * manager returns no occupants, so callers must check `subagentRuntimeObservable`
 * and withhold new activations rather than treating an unreadable runtime as empty.
 */
export function observeSubagentRuntime(
  runtime: SubagentRuntime,
  treeId?: string,
  roleOf?: (member: {
    readonly childId?: string
    readonly runId?: string
    readonly assignmentId?: string
  }) => RuntimeOccupantRole,
): RuntimeOccupant[] {
  const manager = runtimeManager(runtime)
  if (manager === undefined) return []
  const occupants: RuntimeOccupant[] = []
  for (const [key, entry] of manager.resident ?? []) {
    const childId = typeof entry.childId === 'string' ? entry.childId : key
    const runId = entry.runId === undefined ? undefined : String(entry.runId)
    const occupantTreeId = entry.root?.id === undefined ? '' : String(entry.root.id)
    if (treeId !== undefined && occupantTreeId !== '' && occupantTreeId !== treeId) continue
    const kind: RuntimeOccupantKind =
      entry.kind === 'external' ? 'external' : entry.kind === 'local' ? 'local' : 'unknown'
    const closing = entry.closing !== undefined && entry.closing !== null
    const accepted = entry.accepted === true
    const phase: RuntimeOccupantPhase = closing
      ? accepted
        ? 'cleanup'
        : 'stopping'
      : accepted
        ? 'resident'
        : 'pending'
    const assignmentId = capturedAssignmentIdForChild(runtime, childId)
    occupants.push({
      occupantId: `subagent:${childId}:${runId ?? 'pending'}`,
      treeId: occupantTreeId === '' ? (treeId ?? '') : occupantTreeId,
      role:
        roleOf?.({
          childId,
          ...(runId === undefined ? {} : { runId }),
          ...(assignmentId === undefined ? {} : { assignmentId }),
        }) ?? 'other',
      kind,
      phase,
      ...(assignmentId === undefined ? {} : { assignmentId }),
      childId,
      ...(runId === undefined ? {} : { runId }),
    })
  }
  let index = 0
  for (const item of manager.materializations ?? []) {
    ++index
    const occupantTreeId = item.root?.id === undefined ? '' : String(item.root.id)
    if (treeId !== undefined && occupantTreeId !== '' && occupantTreeId !== treeId) continue
    occupants.push({
      occupantId: `materializing:${occupantTreeId}:${index}`,
      treeId: occupantTreeId === '' ? (treeId ?? '') : occupantTreeId,
      role: roleOf?.({}) ?? 'other',
      kind: 'unknown',
      phase: 'materializing',
    })
  }
  return occupants
}

/** Whether a continuable child is resident and available for a new assignment. */
export function residentSubagent(
  runtime: SubagentRuntime,
  treeId: string,
  childId: string,
): boolean {
  const manager = runtimeManager(runtime)
  const entry = manager?.resident?.get(childId)
  if (entry === undefined) return false
  if (entry.kind !== 'local') return false
  if (entry.accepted !== true) return false
  if (entry.closing !== undefined && entry.closing !== null) return false
  const occupantTreeId = entry.root?.id === undefined ? '' : String(entry.root.id)
  return occupantTreeId === treeId
}
