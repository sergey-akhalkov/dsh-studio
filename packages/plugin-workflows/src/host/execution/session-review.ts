import { createHash } from 'node:crypto'
import { redactPrivatePaths, redactText, redactValue } from '../redact.js'
import {
  EMPTY_SESSION_REVIEW_REGISTRY,
  type ExecutionRegistryState,
  type SessionReviewAction,
  type SessionReviewBottleneck,
  type SessionReviewFinding,
  type SessionReviewObligation,
  type SessionReviewObservationInput,
  type SessionReviewObservedSession,
  type SessionReviewRecord,
  type SessionReviewRedFlag,
  type SessionReviewRegistryState,
  type SessionReviewRemedyOutcome,
  type SessionReviewSemanticObligation,
  type SessionReviewSemanticResult,
  type SessionReviewSeverity,
  type SessionReviewUsage,
} from './contracts.js'
import { ASSESSMENT_BOUNDS } from './planning.js'

const LIMITS = {
  ownerRequest: 2_000,
  ownerRequestText: 16_000,
  ownerRequests: 20,
  description: 400,
  evidence: 300,
  summary: 600,
  text: 240,
  obligations: 200,
  reviews: 50,
  history: 50,
  redFlags: 100,
  findings: 100,
  actions: 100,
  bottlenecks: 100,
  decisions: 50,
} as const

function bounded(text: string, max: number): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= max ? single : `${single.slice(0, Math.max(0, max - 1))}…`
}

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function sanitizeSessionReviewTextDetailed(
  value: string,
  max: number,
): { readonly text: string; readonly truncated: boolean } {
  const redacted = redactPrivatePaths(redactText(value), 'marker').replace(/\s+/gu, ' ').trim()
  if (redacted.length <= max) return { text: redacted, truncated: false }
  return { text: `${redacted.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

/** Redact secrets and private absolute paths before review text is stored or sent. */
export function sanitizeSessionReviewText(value: string, max: number): string {
  return sanitizeSessionReviewTextDetailed(value, max).text
}

function sanitizeList(values: readonly unknown[] | undefined, max: number): readonly string[] {
  if (!Array.isArray(values)) return []
  const output: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = sanitizeSessionReviewText(value, LIMITS.evidence)
    if (text !== '' && !output.includes(text)) output.push(text)
    if (output.length >= max) break
  }
  return output
}

export function emptySessionReviewState(): SessionReviewRegistryState {
  return {
    sessions: {},
    reviews: {},
    history: {},
    redFlags: {},
    findings: {},
    actions: {},
    bottlenecks: {},
    ownerDecisions: {},
  }
}

export function sessionReviewState(state: ExecutionRegistryState): SessionReviewRegistryState {
  return state.sessionReviews ?? EMPTY_SESSION_REVIEW_REGISTRY
}

function cloneState(review: SessionReviewRegistryState | undefined): SessionReviewRegistryState {
  return structuredClone(review ?? EMPTY_SESSION_REVIEW_REGISTRY)
}

function treeSessions(
  review: SessionReviewRegistryState,
  rootSessionId: string,
): SessionReviewObservedSession[] {
  return Object.values(review.sessions)
    .filter((session) => session.rootSessionId === rootSessionId)
    .sort(
      (left, right) =>
        left.firstSeenAt - right.firstSeenAt || left.sessionId.localeCompare(right.sessionId),
    )
}

export interface SessionReviewMutation {
  readonly state: SessionReviewRegistryState
  readonly changed: boolean
  readonly session?: SessionReviewObservedSession
}

/**
 * Rebase persisted active clocks on the first touch after a Host restart. The
 * offline gap is not active work and is never added to accumulated time.
 */
export function rebaseSessionReviewClocks(
  state: SessionReviewRegistryState,
  now: number,
): SessionReviewRegistryState {
  let changed = false
  const sessions: Record<string, SessionReviewObservedSession> = {}
  for (const [id, session] of Object.entries(state.sessions)) {
    if (session.lastAccountedAt !== now) {
      changed = true
      sessions[id] = { ...session, lastAccountedAt: now, updatedAt: now }
    } else {
      sessions[id] = session
    }
  }
  return changed ? { ...state, sessions } : state
}

/**
 * Advance durable active time for every live session in a workspace. A due
 * threshold is recorded at its active-time boundary and is never pushed back by
 * later events or ordinary reconciliation.
 */
export function advanceSessionReviewClocks(
  state: SessionReviewRegistryState,
  now: number,
  intervalMs: number,
  onlyRootSessionId?: string,
): SessionReviewRegistryState {
  let changed = false
  const sessions: Record<string, SessionReviewObservedSession> = {}
  for (const [id, session] of Object.entries(state.sessions)) {
    if (onlyRootSessionId !== undefined && session.rootSessionId !== onlyRootSessionId) {
      sessions[id] = session
      continue
    }
    if (session.status !== 'active') {
      if (session.lastAccountedAt !== now) {
        changed = true
        sessions[id] = { ...session, lastAccountedAt: now }
      } else {
        sessions[id] = session
      }
      continue
    }
    const elapsed = Math.max(0, now - session.lastAccountedAt)
    const activeMs = session.activeMs + elapsed
    let nextDueActiveMs = session.nextDueActiveMs
    let due = session.due
    let dueSince = session.dueSince
    let crossed = false
    let iterations = 0
    while (activeMs >= nextDueActiveMs && iterations < 10_000) {
      iterations += 1
      due = true
      dueSince ??= now
      nextDueActiveMs += intervalMs
      crossed = true
    }
    if (
      elapsed !== 0 ||
      crossed ||
      session.lastAccountedAt !== now ||
      activeMs !== session.activeMs ||
      nextDueActiveMs !== session.nextDueActiveMs ||
      due !== session.due ||
      dueSince !== session.dueSince
    ) {
      changed = true
      sessions[id] = {
        ...session,
        activeMs,
        nextDueActiveMs,
        lastAccountedAt: now,
        due,
        ...(dueSince === undefined ? {} : { dueSince }),
        updatedAt: now,
      }
    } else {
      sessions[id] = session
    }
  }
  return changed ? { ...state, sessions } : state
}

function rootOf(review: SessionReviewRegistryState, sessionId: string): string | undefined {
  const current = review.sessions[sessionId]
  if (current === undefined) return undefined
  if (current.rootSessionId === sessionId) return sessionId
  return current.rootSessionId
}

function addObligation(
  review: SessionReviewRegistryState,
  sessionId: string,
  input: {
    readonly id?: string
    readonly description: string
    readonly requiresOwnerDecision?: boolean
    readonly owner?: string
    readonly nextAction?: string
  },
  now: number,
  source: SessionReviewObligation['source'],
): { readonly state: SessionReviewRegistryState; readonly session: SessionReviewObservedSession } {
  const session = review.sessions[sessionId]
  if (session === undefined) throw new Error(`session ${sessionId} is not observed`)
  const description = sanitizeSessionReviewText(input.description, LIMITS.description)
  if (description === '') return { state: review, session }
  const id =
    input.id !== undefined && input.id.trim() !== ''
      ? bounded(input.id, LIMITS.text)
      : `ob:${stableHash({ sessionId, description }).slice(0, 16)}`
  const existing = session.obligations.find((obligation) => obligation.id === id)
  const obligation: SessionReviewObligation = {
    id,
    sessionId,
    description,
    status: existing?.status ?? 'open',
    source: existing?.source ?? source,
    observedAt: existing?.observedAt ?? now,
    updatedAt: now,
    ...(existing?.completedAt === undefined ? {} : { completedAt: existing.completedAt }),
    ...(input.owner === undefined ? {} : { owner: bounded(redactText(input.owner), LIMITS.text) }),
    ...(input.nextAction === undefined
      ? {}
      : { nextAction: sanitizeSessionReviewText(input.nextAction, LIMITS.description) }),
    ...(input.requiresOwnerDecision === true ? { requiresOwnerDecision: true } : {}),
  }
  let obligations =
    existing === undefined
      ? [...session.obligations, obligation]
      : session.obligations.map((entry) => (entry.id === id ? obligation : entry))
  if (obligations.length > LIMITS.obligations) obligations = obligations.slice(-LIMITS.obligations)
  return {
    state: {
      ...review,
      sessions: {
        ...review.sessions,
        [sessionId]: { ...session, obligations, updatedAt: now },
      },
    },
    session: { ...session, obligations, updatedAt: now },
  }
}

/** Record a root prompt or a child session without requiring authorization or a goal. */
export function observeSessionReview(
  state: SessionReviewRegistryState,
  input: SessionReviewObservationInput,
  now: number,
  intervalMs: number,
): SessionReviewMutation {
  let review = cloneState(state)
  const parent = input.parentSessionId
  const rootSessionId =
    input.rootSessionId ??
    (parent === undefined ? input.sessionId : (rootOf(review, parent) ?? parent))
  const existing = review.sessions[input.sessionId]
  const parentSession = parent === undefined ? undefined : review.sessions[parent]
  const rootSession = review.sessions[rootSessionId]
  const role = input.role ?? (input.parentSessionId === undefined ? 'root' : 'subagent')
  const delegation =
    input.childDelegation ??
    existing?.childDelegation ??
    parentSession?.childDelegation ??
    rootSession?.childDelegation ??
    'allowed'
  const delegationSource =
    input.delegationSource ??
    existing?.delegationSource ??
    (input.childDelegation !== undefined
      ? 'direct_owner_event'
      : parentSession === undefined
        ? 'session_policy'
        : 'inherited')
  const ownerRequest =
    input.ownerRequest === undefined
      ? existing?.ownerRequest
      : sanitizeSessionReviewText(input.ownerRequest, LIMITS.ownerRequest)
  const ownerRequestDigest =
    ownerRequest === undefined ? existing?.ownerRequestDigest : stableHash(ownerRequest)
  const ownerRequestSourceEventId = input.requestEventId ?? existing?.ownerRequestSourceEventId
  const storedRequests = [...(existing?.ownerRequests ?? [])]
  let ownerRequestGap = existing?.ownerRequestGap
  if (input.ownerRequest !== undefined) {
    const detailed = sanitizeSessionReviewTextDetailed(input.ownerRequest, LIMITS.ownerRequestText)
    if (detailed.text !== '') {
      const digest = stableHash(detailed.text)
      const id = `request:${stableHash({ sessionId: input.sessionId, digest }).slice(0, 16)}`
      if (!storedRequests.some((request) => request.id === id)) {
        if (storedRequests.length >= LIMITS.ownerRequests) {
          ownerRequestGap = `owner requirement storage bound ${String(LIMITS.ownerRequests)} reached; an authenticated owner request for session ${input.sessionId} was not stored`
        } else {
          storedRequests.push({
            id,
            text: detailed.text,
            digest,
            observedAt: now,
            ...(input.requestEventId === undefined ? {} : { sourceEventId: input.requestEventId }),
            complete: !detailed.truncated,
          })
          if (detailed.truncated) {
            ownerRequestGap = `owner request ${id} for session ${input.sessionId} exceeded ${String(LIMITS.ownerRequestText)} characters and was stored incomplete`
          }
        }
      }
    }
  }
  const workspaceId = bounded(input.workspaceId, LIMITS.text)
  const repositoryId = bounded(input.repositoryId ?? input.workspaceId, LIMITS.text)
  const next: SessionReviewObservedSession = {
    ...(existing ?? {}),
    sessionId: input.sessionId,
    rootSessionId,
    ...(parent === undefined
      ? existing?.parentSessionId === undefined
        ? {}
        : { parentSessionId: existing.parentSessionId }
      : { parentSessionId: parent }),
    workspaceId,
    repositoryId,
    role,
    status:
      existing?.status === 'stopped' || existing?.status === 'completed'
        ? existing.status
        : 'active',
    activeMs: existing?.activeMs ?? 0,
    nextDueActiveMs: existing?.nextDueActiveMs ?? intervalMs,
    lastAccountedAt: existing?.lastAccountedAt ?? now,
    ...(ownerRequest === undefined ? {} : { ownerRequest }),
    ...(ownerRequestDigest === undefined ? {} : { ownerRequestDigest }),
    ...(ownerRequestSourceEventId === undefined ? {} : { ownerRequestSourceEventId }),
    ...(storedRequests.length === 0 ? {} : { ownerRequests: storedRequests }),
    ...(ownerRequestGap === undefined ? {} : { ownerRequestGap }),
    childDelegation: delegation,
    delegationSource,
    obligations: existing?.obligations ?? [],
    redFlagIds: existing?.redFlagIds ?? [],
    bottleneckIds: existing?.bottleneckIds ?? [],
    due: existing?.due ?? false,
    ...(existing?.dueSince === undefined ? {} : { dueSince: existing.dueSince }),
    ...(existing?.firstSeenAt === undefined
      ? { firstSeenAt: now }
      : { firstSeenAt: existing.firstSeenAt }),
    updatedAt: now,
    ...(existing?.lastProgressAt === undefined ? {} : { lastProgressAt: existing.lastProgressAt }),
    ...(existing?.lastMilestoneAt === undefined
      ? {}
      : { lastMilestoneAt: existing.lastMilestoneAt }),
    ...(existing?.lastReviewAt === undefined ? {} : { lastReviewAt: existing.lastReviewAt }),
    ...(existing?.nextReviewAt === undefined ? {} : { nextReviewAt: existing.nextReviewAt }),
    ...(existing?.tokens === undefined ? {} : { tokens: existing.tokens }),
    ...(existing?.lastActivityKind === undefined
      ? {}
      : { lastActivityKind: existing.lastActivityKind }),
  }
  const resumed: SessionReviewObservedSession =
    next.status === 'active' && existing?.status === 'paused'
      ? {
          ...next,
          status: 'active',
          lastAccountedAt: now,
          ...(next.nextReviewAt === null || next.due
            ? {}
            : { nextReviewAt: now + Math.max(0, next.nextDueActiveMs - next.activeMs) }),
        }
      : next
  const cleared =
    resumed.status === 'active' && resumed.pauseReason !== undefined
      ? (() => {
          const copy = { ...resumed }
          delete copy.pauseReason
          return copy
        })()
      : resumed
  review = {
    ...review,
    sessions: { ...review.sessions, [input.sessionId]: cleared },
  }
  if (input.obligations !== undefined) {
    for (const obligation of input.obligations) {
      review = addObligation(review, input.sessionId, obligation, now, 'owner_request').state
    }
  } else if (input.ownerRequest !== undefined) {
    const stored = sanitizeSessionReviewText(input.ownerRequest, LIMITS.ownerRequestText)
    const description = sanitizeSessionReviewText(stored, LIMITS.description)
    if (description !== '') {
      review = addObligation(
        review,
        input.sessionId,
        { id: `owner:${input.sessionId}:${stableHash(stored).slice(0, 12)}`, description },
        now,
        'owner_request',
      ).state
    }
  }
  const nextState = advanceSessionReviewClocks(review, now, intervalMs, rootSessionId)
  // A new ordinary prompt is an event, not a periodic timer; it does not make
  // an otherwise idle session due merely because time passed while paused.
  const session = nextState.sessions[input.sessionId]
  return { state: nextState, changed: true, ...(session === undefined ? {} : { session }) }
}

export interface SessionReviewActivityMutation {
  readonly state: SessionReviewRegistryState
  readonly changed: boolean
  readonly dueRoots: readonly string[]
}

/** Advance clocks, record progress/tokens, and pause only for verified owner waits. */
export function recordSessionReviewActivity(
  state: SessionReviewRegistryState,
  input: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly kind?: string
    readonly tokens?: {
      readonly input: number
      readonly output: number
      readonly unknown?: boolean
    }
    readonly progress?: boolean
    readonly waitingForOwner?: boolean
    readonly observedAt?: number
  },
  now: number,
  intervalMs: number,
): SessionReviewActivityMutation {
  let review = cloneState(state)
  const current = review.sessions[input.sessionId]
  if (current === undefined) {
    return { state: review, changed: false, dueRoots: [] }
  }
  if (current.workspaceId !== input.workspaceId && review.sessions[input.sessionId] === undefined) {
    return { state: review, changed: false, dueRoots: [] }
  }
  if (current.status === 'stopped' || current.status === 'completed') {
    return { state: review, changed: false, dueRoots: [] }
  }
  const at = input.observedAt ?? now
  review = advanceSessionReviewClocks(review, now, intervalMs, current.rootSessionId)
  const session = review.sessions[input.sessionId]
  if (session === undefined) return { state: review, changed: false, dueRoots: [] }
  const tokens =
    input.tokens === undefined
      ? session.tokens
      : {
          input: (session.tokens?.input ?? 0) + Math.max(0, input.tokens.input),
          output: (session.tokens?.output ?? 0) + Math.max(0, input.tokens.output),
          unknown: (session.tokens?.unknown ?? false) || input.tokens.unknown === true,
        }
  const root = session.rootSessionId
  const tree = treeSessions(review, root)
  let sessions: Record<string, SessionReviewObservedSession> = { ...review.sessions }
  if (input.waitingForOwner === true) {
    for (const entry of tree) {
      if (entry.status !== 'active') continue
      sessions[entry.sessionId] = {
        ...entry,
        status: 'paused',
        pauseReason: 'owner_decision',
        lastAccountedAt: now,
        updatedAt: at,
        ...(input.kind === undefined ? {} : { lastActivityKind: bounded(input.kind, 80) }),
      }
    }
  } else if (input.waitingForOwner === false) {
    for (const entry of tree) {
      if (entry.status !== 'paused' || entry.pauseReason !== 'owner_decision') continue
      const copy = {
        ...entry,
        status: 'active' as const,
        lastAccountedAt: now,
        updatedAt: at,
        ...(entry.nextReviewAt === null || entry.due
          ? {}
          : { nextReviewAt: now + Math.max(0, entry.nextDueActiveMs - entry.activeMs) }),
      }
      delete copy.pauseReason
      sessions[entry.sessionId] = copy
    }
    review = advanceSessionReviewClocks({ ...review, sessions }, now, intervalMs, root)
    sessions = { ...review.sessions }
  }
  const updated = sessions[input.sessionId]
  if (updated !== undefined) {
    sessions[input.sessionId] = {
      ...updated,
      ...(tokens === undefined ? {} : { tokens }),
      ...(input.progress === true ? { lastProgressAt: at } : {}),
      ...(input.kind === undefined ? {} : { lastActivityKind: bounded(input.kind, 80) }),
      lastMilestoneAt: at,
      updatedAt: at,
    }
  }
  review = { ...review, sessions }
  const dueRoots = [
    ...new Set(
      Object.values(sessions)
        .filter((entry) => entry.due && entry.status === 'active')
        .map((entry) => entry.rootSessionId),
    ),
  ].sort()
  return {
    state: review,
    changed: JSON.stringify(review) !== JSON.stringify(state),
    dueRoots,
  }
}

/** Pause only a verified sole owner wait and retain accumulated time/obligations. */
export function pauseSessionReview(
  state: SessionReviewRegistryState,
  rootSessionId: string,
  now: number,
  reason: 'owner_decision' | 'external_wait',
): SessionReviewRegistryState {
  const review = cloneState(state)
  const sessions: Record<string, SessionReviewObservedSession> = { ...review.sessions }
  for (const session of treeSessions(review, rootSessionId)) {
    if (session.status !== 'active') continue
    sessions[session.sessionId] = {
      ...session,
      status: 'paused',
      pauseReason: reason,
      lastAccountedAt: now,
      updatedAt: now,
    }
  }
  return { ...review, sessions }
}

/** Stop or complete a session and its subtree; pending records remain readable. */
export function closeSessionReview(
  state: SessionReviewRegistryState,
  sessionId: string,
  status: 'stopped' | 'completed',
  now: number,
  reason?: 'completion' | 'stop' | 'disabled',
): SessionReviewRegistryState {
  const review = cloneState(state)
  const current = review.sessions[sessionId]
  if (current === undefined) return review
  const rootIds = new Set(
    Object.values(review.sessions)
      .filter(
        (entry) =>
          entry.sessionId === sessionId ||
          entry.rootSessionId === sessionId ||
          entry.parentSessionId === sessionId,
      )
      .map((entry) => entry.sessionId),
  )
  // Include all descendants of a stopped/complete root.
  let grew = true
  while (grew) {
    grew = false
    for (const entry of Object.values(review.sessions)) {
      if (
        entry.parentSessionId !== undefined &&
        rootIds.has(entry.parentSessionId) &&
        !rootIds.has(entry.sessionId)
      ) {
        rootIds.add(entry.sessionId)
        grew = true
      }
    }
  }
  const sessions: Record<string, SessionReviewObservedSession> = { ...review.sessions }
  for (const id of rootIds) {
    const entry = sessions[id]
    if (entry === undefined) continue
    if (entry.status === 'stopped' || entry.status === 'completed') continue
    const { dueSince: _removedDueSince, ...rest } = entry
    void _removedDueSince
    const next: SessionReviewObservedSession = {
      ...rest,
      status,
      due: false,
      lastAccountedAt: now,
      updatedAt: now,
      ...(status === 'stopped' ? { stoppedAt: now } : { completedAt: now }),
      ...(reason === undefined ? {} : { pauseReason: reason }),
      nextReviewAt: null,
    }
    sessions[id] = next
  }
  const reviews: Record<string, SessionReviewRecord> = { ...review.reviews }
  for (const [id, record] of Object.entries(reviews)) {
    if (record.rootSessionId !== current.rootSessionId) continue
    if (record.status !== 'pending' && record.status !== 'overdue') continue
    reviews[id] = {
      ...record,
      status: 'stopped',
      error: 'session stopped or completed before validation',
    }
  }
  return { ...review, sessions, reviews }
}

/** Clear due flags after a review capture claimed every due session. */
export function claimDueSessions(
  state: SessionReviewRegistryState,
  rootSessionId: string,
  now: number,
): SessionReviewRegistryState {
  const review = cloneState(state)
  const sessions: Record<string, SessionReviewObservedSession> = { ...review.sessions }
  for (const session of treeSessions(review, rootSessionId)) {
    if (!session.due) continue
    const next = { ...session, due: false, updatedAt: now }
    delete next.dueSince
    sessions[session.sessionId] = next
  }
  return { ...review, sessions }
}

export interface SessionReviewCapture {
  readonly reviewId: string
  readonly rootSessionId: string
  readonly workspaceId: string
  readonly capturedAt: number
  readonly triggerSessionIds: readonly string[]
  readonly treeSessionIds: readonly string[]
  readonly cause: SessionReviewRecord['cause']
  readonly inputDigest: string
  readonly ownerRequests: readonly {
    readonly id: string
    readonly sessionId: string
    readonly sessionIdRoot: string
    readonly text: string
    readonly sourceEventId?: string
    readonly observedAt: number
  }[]
  readonly obligations: readonly {
    readonly id: string
    readonly sessionId: string
    readonly description: string
    readonly requiresOwnerDecision?: boolean
    readonly owner?: string
    readonly nextAction?: string
  }[]
  readonly sessions: readonly {
    readonly sessionId: string
    readonly parentSessionId?: string
    readonly role: SessionReviewObservedSession['role']
    readonly activeMs: number
    readonly due: boolean
    readonly status: SessionReviewObservedSession['status']
    readonly childDelegation: SessionReviewObservedSession['childDelegation']
  }[]
  readonly redFlags: readonly SessionReviewRedFlag[]
  readonly priorFindings: readonly SessionReviewFinding[]
  readonly priorActions: readonly SessionReviewAction[]
  readonly bottlenecks: readonly SessionReviewBottleneck[]
  readonly remedyOutcomes: readonly SessionReviewRemedyOutcome[]
  readonly capacity: {
    readonly activeSessions: number
    readonly pausedSessions: number
    readonly activeManagedLanes: number
    readonly capacityWaits: readonly string[]
  }
  readonly prompt: string
  readonly storedPreview: string
}

export type SessionReviewCaptureResult =
  | { readonly ok: true; readonly capture: SessionReviewCapture }
  | {
      readonly ok: false
      readonly reason: string
      readonly rootSessionId: string
      readonly inputDigest: string
      readonly triggerSessionIds: readonly string[]
    }

function nextReviewId(review: SessionReviewRegistryState, rootSessionId: string): string {
  const count = (review.history[rootSessionId] ?? []).length
  return `session-review:${rootSessionId}:${String(count + 1)}:${stableHash({ rootSessionId, count, at: Object.keys(review.reviews).length }).slice(0, 8)}`
}

/** Build a frozen, bounded, redacted full-tree review capture for one root tree. */
export function captureSessionReview(
  state: SessionReviewRegistryState,
  rootSessionId: string,
  now: number,
  options: {
    readonly executionState?: ExecutionRegistryState
    readonly reviewId?: string
    readonly triggerSessionIds?: readonly string[]
  } = {},
): SessionReviewCaptureResult {
  const tree = treeSessions(state, rootSessionId).filter(
    (session) => session.status !== 'stopped' && session.status !== 'completed',
  )
  const activeIds = new Set(
    tree.filter((session) => session.status === 'active').map((session) => session.sessionId),
  )
  const triggerSessionIds = (
    options.triggerSessionIds ??
    tree.filter((session) => session.due).map((session) => session.sessionId)
  ).filter((id) => activeIds.has(id))
  if (tree.length === 0 || triggerSessionIds.length === 0) {
    return {
      ok: false,
      reason: 'no active due session exists in this tree',
      rootSessionId,
      inputDigest: stableHash({ rootSessionId, triggerSessionIds }),
      triggerSessionIds,
    }
  }
  const obligations: Array<{
    id: string
    sessionId: string
    description: string
    requiresOwnerDecision?: boolean
    owner?: string
    nextAction?: string
  }> = []
  for (const session of tree) {
    for (const obligation of session.obligations) {
      if (obligation.status !== 'open') continue
      obligations.push({
        id: obligation.id,
        sessionId: obligation.sessionId ?? session.sessionId,
        description: sanitizeSessionReviewText(obligation.description, LIMITS.description),
        ...(obligation.requiresOwnerDecision === true ? { requiresOwnerDecision: true } : {}),
        ...(obligation.owner === undefined ? {} : { owner: obligation.owner }),
        ...(obligation.nextAction === undefined ? {} : { nextAction: obligation.nextAction }),
      })
    }
  }
  if (obligations.length > LIMITS.obligations) {
    return {
      ok: false,
      reason: `obligation inventory exceeds bound ${String(LIMITS.obligations)}; review remains overdue without a truncated inventory`,
      rootSessionId,
      inputDigest: stableHash({ rootSessionId, obligations: obligations.length }),
      triggerSessionIds,
    }
  }
  const workspaceId = tree[0]?.workspaceId ?? ''
  const treeSessionIds = new Set(tree.map((session) => session.sessionId))
  const incomplete = tree.find(
    (session) =>
      session.ownerRequestGap !== undefined ||
      (session.ownerRequests ?? []).some((request) => !request.complete),
  )
  if (incomplete !== undefined) {
    const gap =
      incomplete.ownerRequestGap ??
      `owner request for session ${incomplete.sessionId} was stored incomplete`
    return {
      ok: false,
      reason: `${gap}; review remains overdue with a visible coverage gap`,
      rootSessionId,
      inputDigest: stableHash({ rootSessionId, triggerSessionIds, gap }),
      triggerSessionIds,
    }
  }
  const ownerRequests = tree.flatMap((session) => {
    const requests =
      session.ownerRequests ??
      (session.ownerRequest === undefined
        ? []
        : [
            {
              id: `request:${stableHash({ sessionId: session.sessionId, digest: session.ownerRequestDigest ?? stableHash(session.ownerRequest) }).slice(0, 16)}`,
              text: session.ownerRequest,
              digest: session.ownerRequestDigest ?? stableHash(session.ownerRequest),
              observedAt: session.firstSeenAt,
              ...(session.ownerRequestSourceEventId === undefined
                ? {}
                : { sourceEventId: session.ownerRequestSourceEventId }),
              complete: true,
            },
          ])
    return requests.map((request) => ({
      id: request.id,
      sessionId: session.sessionId,
      sessionIdRoot: session.rootSessionId,
      text: request.text,
      observedAt: request.observedAt,
      ...(request.sourceEventId === undefined ? {} : { sourceEventId: request.sourceEventId }),
    }))
  })
  const redFlags = Object.values(state.redFlags)
    .filter(
      (flag) =>
        flag.active &&
        flag.rootSessionId === rootSessionId &&
        (flag.sessionId === undefined || treeSessionIds.has(flag.sessionId)),
    )
    .slice(-LIMITS.redFlags)
  const history = (state.history[rootSessionId] ?? []).slice(-5)
  const priorRecords = history
    .map((id) => state.reviews[id])
    .filter((record): record is SessionReviewRecord => record !== undefined)
  const priorFindingIds = new Set(priorRecords.flatMap((record) => record.findingIds))
  const priorActionIds = new Set(priorRecords.flatMap((record) => record.actionIds))
  const priorFindings = [...priorFindingIds]
    .map((id) => state.findings[id])
    .filter((entry): entry is SessionReviewFinding => entry !== undefined)
    .slice(-30)
  const priorActions = [...priorActionIds]
    .map((id) => state.actions[id])
    .filter((entry): entry is SessionReviewAction => entry !== undefined)
    .slice(-30)
  const bottlenecks = Object.values(state.bottlenecks)
    .filter(
      (entry) =>
        entry.status === 'open' &&
        (entry.rootSessionId === rootSessionId ||
          (entry.rootSessionId === undefined &&
            (entry.subject === rootSessionId ||
              tree.some((session) => session.sessionId === entry.subject) ||
              tree.some((session) => session.bottleneckIds.includes(entry.id))))),
    )
    .slice(-LIMITS.bottlenecks)
  const remedyOutcomes = priorRecords.flatMap((record) => record.remedyOutcomes).slice(-30)
  const executions =
    options.executionState === undefined ? [] : Object.values(options.executionState.executions)
  const treeExecutions = executions.filter((summary) => summary.rootSessionId === rootSessionId)
  // Shared capacity contributes aggregate occupancy only; waits must belong to this tree.
  const activeManagedLanes = executions
    .flatMap((summary) => summary.lanes)
    .filter((lane) => lane.state === 'running').length
  const waits = treeExecutions.flatMap((summary) =>
    summary.lanes.flatMap((lane) =>
      lane.capacityWait === undefined || !treeSessionIds.has(lane.capacityWait.ownerSessionId)
        ? []
        : [`${lane.id}: ${lane.capacityWait.releaseCondition}`],
    ),
  )
  const rawPayload = {
    rootSessionId,
    capturedAt: now,
    triggerSessionIds,
    treeSessionIds: tree.map((session) => session.sessionId),
    ownerRequests,
    obligations,
    sessions: tree.map((session) => ({
      sessionId: session.sessionId,
      ...(session.parentSessionId === undefined
        ? {}
        : { parentSessionId: session.parentSessionId }),
      role: session.role,
      activeMs: session.activeMs,
      due: session.due,
      status: session.status,
      childDelegation: session.childDelegation,
      ...(session.tokens === undefined ? {} : { tokens: session.tokens }),
      ...(session.lastProgressAt === undefined ? {} : { lastProgressAt: session.lastProgressAt }),
    })),
    redFlags,
    priorFindings,
    priorActions,
    bottlenecks,
    remedyOutcomes,
    capacity: {
      activeSessions: tree.filter((session) => session.status === 'active').length,
      pausedSessions: tree.filter((session) => session.status === 'paused').length,
      activeManagedLanes,
      capacityWaits: waits.slice(0, 20),
    },
  }
  const sanitized = redactValue(rawPayload) as typeof rawPayload
  const reviewId = options.reviewId ?? nextReviewId(state, rootSessionId)
  const digestPayload = {
    reviewId,
    rootSessionId,
    capturedAt: now,
    sessionIds: tree.map((session) => session.sessionId),
    ownerRequests: sanitized.ownerRequests,
    obligations: sanitized.obligations,
    activeMs: tree.map((session) => [session.sessionId, session.activeMs]),
    redFlags: redFlags.map((flag) => [flag.id, flag.fingerprint]),
  }
  const inputDigest = stableHash(digestPayload)
  const promptBody = `${JSON.stringify(sanitized)}\nReturn one JSON object with this exact shape:\n${JSON.stringify(
    {
      reviewId,
      inputDigest,
      summary: 'concise factual summary',
      coveredSessionIds: triggerSessionIds,
      obligations: obligations.map((obligation) => ({
        id: obligation.id,
        status: 'covered|completed|open|missing|unresolved',
        evidence: ['bounded evidence reference'],
        description: 'required when missing/unresolved',
        owner: 'responsible owner when open/missing',
        nextAction: 'concrete next action',
        requiresOwnerDecision: false,
      })),
      findings: [
        { severity: 'low|medium|high|critical', title: '', description: '', evidence: [''] },
      ],
      actions: [
        {
          kind: 'agent_steer|owner_clarification|dispatch_lane|no_action',
          description: '',
          owner: '',
          expectedEffect: '',
          verificationCriterion: '',
        },
      ],
      bottlenecks: [{ cause: '', description: '', subject: '' }],
      usage: { inputTokens: 0, outputTokens: 0, unknown: false },
    },
  )}`
  const prompt = [
    'You are a bounded read-only Session Execution Review assessor.',
    'Do not edit files, run mutating commands, launch agents, grant approvals, or claim review authority.',
    'Examine the complete owner request, every unfinished obligation of the whole root session tree, verified progress, parallelization opportunities, bottlenecks, and deterministic red flags.',
    'Every captured obligation must appear exactly once and status covered/completed requires evidence.',
    'Report missed work as missing or unresolved obligations; never invent authority. Keep the response concise.',
    'Frozen input:',
    promptBody,
  ].join('\n')
  if (prompt.length > ASSESSMENT_BOUNDS.maxInputCharacters) {
    return {
      ok: false,
      reason: `review input ${String(prompt.length)} exceeds bound ${String(ASSESSMENT_BOUNDS.maxInputCharacters)}; review remains overdue without truncating the inventory`,
      rootSessionId,
      inputDigest,
      triggerSessionIds,
    }
  }
  if (JSON.stringify(sanitized).length > ASSESSMENT_BOUNDS.maxInputCharacters) {
    return {
      ok: false,
      reason: 'serialized review input exceeds bound; review remains overdue without truncation',
      rootSessionId,
      inputDigest,
      triggerSessionIds,
    }
  }
  const storedPreview = sanitizeSessionReviewText(
    JSON.stringify({
      ...sanitized,
      redFlags: sanitized.redFlags.map((flag) => ({
        id: flag.id,
        kind: flag.kind,
        severity: flag.severity,
        subject: flag.subject,
        summary: flag.summary,
      })),
    }),
    4_000,
  )
  return {
    ok: true,
    capture: {
      reviewId,
      rootSessionId,
      workspaceId,
      capturedAt: now,
      triggerSessionIds: [...triggerSessionIds],
      treeSessionIds: tree.map((session) => session.sessionId),
      cause: triggerSessionIds.length > 1 ? 'coalesced' : 'timer',
      inputDigest,
      ownerRequests: sanitized.ownerRequests,
      obligations: sanitized.obligations,
      sessions: sanitized.sessions,
      redFlags: sanitized.redFlags,
      priorFindings: sanitized.priorFindings,
      priorActions: sanitized.priorActions,
      bottlenecks: sanitized.bottlenecks,
      remedyOutcomes: sanitized.remedyOutcomes,
      capacity: sanitized.capacity,
      prompt,
      storedPreview,
    },
  }
}

function normalizeSeverity(value: unknown): SessionReviewSeverity {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical'
    ? value
    : 'medium'
}

function scopedReviewId(prefix: string, reviewId: string, localId: string): string {
  const digest = createHash('sha256')
    .update(`${reviewId}\u0000${prefix}\u0000${localId}`)
    .digest('hex')
    .slice(0, 16)
  return `${prefix}:${digest}`
}

const VALID_OBLIGATION_STATUS = new Set<SessionReviewSemanticObligation['status']>([
  'covered',
  'completed',
  'open',
  'missing',
  'unresolved',
])

const VALID_ACTION_KINDS = new Set<SessionReviewAction['kind']>([
  'dispatch_lane',
  'unblock_dependency',
  'queue_worker',
  'agent_steer',
  'owner_clarification',
  'flag_process_failure',
  'no_action',
])

export interface ValidatedSessionReview {
  readonly result: SessionReviewSemanticResult
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly missingObligations: readonly SessionReviewObligation[]
  readonly findings: readonly SessionReviewFinding[]
  readonly actions: readonly SessionReviewAction[]
  readonly bottlenecks: readonly SessionReviewBottleneck[]
}

export type SessionReviewValidation =
  | { readonly ok: true; readonly value: ValidatedSessionReview }
  | { readonly ok: false; readonly reason: string }

function parseSemanticValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '')
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return undefined
  }
}

/**
 * Validate observational coverage against the frozen capture and evidence. This
 * never requires or creates an AuthorizationRecord or executionId.
 */
export function validateSessionReviewResult(
  capture: SessionReviewCapture,
  raw: unknown,
  now: number,
): SessionReviewValidation {
  const parsed = parseSemanticValue(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'semantic review output is not a JSON object' }
  }
  const record = parsed as Record<string, unknown>
  if (record.reviewId !== capture.reviewId)
    return { ok: false, reason: 'reviewId does not match the frozen capture' }
  if (record.inputDigest !== capture.inputDigest)
    return { ok: false, reason: 'inputDigest does not match the frozen capture' }
  const summary =
    typeof record.summary === 'string'
      ? sanitizeSessionReviewText(record.summary, LIMITS.summary)
      : ''
  if (summary === '') return { ok: false, reason: 'summary is required' }
  if (!Array.isArray(record.coveredSessionIds))
    return { ok: false, reason: 'coveredSessionIds must be an array' }
  const coveredSessionIds = [
    ...new Set(
      record.coveredSessionIds.filter((value): value is string => typeof value === 'string'),
    ),
  ]
  for (const id of capture.triggerSessionIds) {
    if (!coveredSessionIds.includes(id))
      return { ok: false, reason: `coverage omits trigger session ${id}` }
  }
  for (const id of capture.treeSessionIds) {
    const sessionObligations = capture.obligations.filter(
      (obligation) => obligation.sessionId === id,
    )
    const ownerRequest = capture.ownerRequests.some((request) => request.sessionId === id)
    if ((sessionObligations.length > 0 || ownerRequest) && !coveredSessionIds.includes(id)) {
      return { ok: false, reason: `coverage omits tree session ${id}` }
    }
  }
  if (!Array.isArray(record.obligations))
    return { ok: false, reason: 'obligations must be an array' }
  if (record.obligations.length > LIMITS.obligations + 50)
    return { ok: false, reason: 'obligations exceed bound' }
  const required = new Map(capture.obligations.map((obligation) => [obligation.id, obligation]))
  const seen = new Set<string>()
  const normalizedObligations: SessionReviewSemanticObligation[] = []
  const missingObligations: SessionReviewObligation[] = []
  const coveredObligations: string[] = []
  const uncoveredObligations: string[] = []
  for (const entry of record.obligations) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { ok: false, reason: 'obligation entries must be objects' }
    }
    const item = entry as Record<string, unknown>
    const id = typeof item.id === 'string' ? bounded(item.id, LIMITS.text) : ''
    if (id === '' || seen.has(id))
      return { ok: false, reason: 'obligation ids must be unique and non-empty' }
    seen.add(id)
    if (!VALID_OBLIGATION_STATUS.has(item.status as SessionReviewSemanticObligation['status'])) {
      return { ok: false, reason: `obligation ${id} has an invalid status` }
    }
    const status = item.status as SessionReviewSemanticObligation['status']
    const evidence = sanitizeList(item.evidence as readonly unknown[] | undefined, 8)
    if ((status === 'covered' || status === 'completed') && evidence.length === 0) {
      return { ok: false, reason: `obligation ${id} claims ${status} without evidence` }
    }
    const known = required.get(id)
    if (known !== undefined && (status === 'covered' || status === 'completed')) {
      // A completed captured obligation may still be checked against evidence.
    }
    const descriptionRaw =
      typeof item.description === 'string' ? item.description : (known?.description ?? '')
    const description = sanitizeSessionReviewText(descriptionRaw, LIMITS.description)
    if (status === 'missing' && description === '') {
      return { ok: false, reason: `missing obligation ${id} requires a description` }
    }
    if (status === 'unresolved' && description === '') {
      return { ok: false, reason: `unresolved obligation ${id} requires a description` }
    }
    const normalized: SessionReviewSemanticObligation = {
      id,
      status,
      ...(description === '' ? {} : { description }),
      ...(evidence.length === 0 ? {} : { evidence }),
      ...(typeof item.owner === 'string' && item.owner.trim() !== ''
        ? { owner: bounded(redactText(item.owner), LIMITS.text) }
        : known?.owner === undefined
          ? {}
          : { owner: known.owner }),
      ...(typeof item.nextAction === 'string' && item.nextAction.trim() !== ''
        ? { nextAction: sanitizeSessionReviewText(item.nextAction, LIMITS.description) }
        : known?.nextAction === undefined
          ? {}
          : { nextAction: known.nextAction }),
      ...(item.requiresOwnerDecision === true || known?.requiresOwnerDecision === true
        ? { requiresOwnerDecision: true }
        : {}),
    }
    normalizedObligations.push(normalized)
    if (status === 'covered' || status === 'completed') {
      coveredObligations.push(id)
    } else {
      uncoveredObligations.push(id)
    }
    if (status === 'missing' || status === 'unresolved') {
      missingObligations.push({
        id,
        sessionId: known?.sessionId ?? capture.rootSessionId,
        description,
        status: 'open',
        source: 'review',
        observedAt: now,
        updatedAt: now,
        ...(normalized.owner === undefined ? {} : { owner: normalized.owner }),
        ...(normalized.nextAction === undefined ? {} : { nextAction: normalized.nextAction }),
        ...(normalized.requiresOwnerDecision === true ? { requiresOwnerDecision: true } : {}),
        ...(evidence.length === 0 ? {} : { evidence }),
      })
    }
  }
  for (const obligation of capture.obligations) {
    if (!seen.has(obligation.id)) {
      return { ok: false, reason: `coverage omits captured obligation ${obligation.id}` }
    }
  }
  const bottlenecksRaw = Array.isArray(record.bottlenecks) ? record.bottlenecks : []
  if (bottlenecksRaw.length > LIMITS.bottlenecks)
    return { ok: false, reason: 'bottlenecks exceed bound' }
  const bottlenecks: SessionReviewBottleneck[] = []
  const bottleneckReferences = new Map<string, string>()
  const bottleneckByCause = new Map<string, string>()
  const seenBottleneckIds = new Set<string>()
  for (const prior of capture.bottlenecks) {
    bottleneckReferences.set(prior.id, prior.id)
    bottleneckByCause.set(prior.cause, prior.id)
  }
  for (const entry of bottlenecksRaw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const cause =
      typeof item.cause === 'string'
        ? sanitizeSessionReviewText(item.cause, LIMITS.description)
        : ''
    if (cause === '') continue
    const rawId =
      typeof item.id === 'string' && item.id.trim() !== ''
        ? bounded(item.id, LIMITS.text)
        : undefined
    if (rawId !== undefined) {
      if (seenBottleneckIds.has(rawId)) {
        return { ok: false, reason: `duplicate bottleneck id ${rawId}` }
      }
      seenBottleneckIds.add(rawId)
    }
    const subject =
      typeof item.subject === 'string' && item.subject.trim() !== ''
        ? bounded(item.subject, LIMITS.text)
        : capture.rootSessionId
    const prior =
      capture.bottlenecks.find(
        (entry) =>
          (rawId !== undefined && entry.id === rawId) ||
          (entry.cause === cause && entry.subject === subject),
      ) ?? capture.bottlenecks.find((entry) => entry.cause === cause)
    const localId =
      rawId ?? `sb:${stableHash({ root: capture.rootSessionId, cause, subject }).slice(0, 14)}`
    const id = prior?.id ?? scopedReviewId('sb', capture.reviewId, localId)
    const evidence =
      typeof item.evidence === 'string'
        ? sanitizeSessionReviewText(item.evidence, LIMITS.evidence)
        : ''
    bottlenecks.push({
      id,
      signature: stableHash({
        root: capture.rootSessionId,
        cause,
        subject,
      }).slice(0, 16),
      cause,
      description:
        typeof item.description === 'string'
          ? sanitizeSessionReviewText(item.description, LIMITS.summary)
          : cause,
      subject,
      owner:
        typeof item.owner === 'string' && item.owner.trim() !== ''
          ? bounded(redactText(item.owner), LIMITS.text)
          : capture.rootSessionId,
      firstSeenAt: prior?.firstSeenAt ?? now,
      lastSeenAt: now,
      status: 'open',
      rootSessionId: capture.rootSessionId,
      ...(item.releaseObserved === true ? { releaseObserved: true } : {}),
      ...(item.changedObserved === true ? { changedObserved: true } : {}),
      ...(evidence === '' ? {} : { evidence }),
    })
    bottleneckReferences.set(localId, id)
    bottleneckReferences.set(id, id)
    if (rawId !== undefined) bottleneckReferences.set(rawId, id)
    else bottleneckReferences.set(cause, id)
    bottleneckByCause.set(cause, id)
  }
  const resolveBottleneckReference = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value.trim() === '') return undefined
    const raw = bounded(value, LIMITS.text)
    return (
      bottleneckReferences.get(raw) ??
      bottleneckByCause.get(raw) ??
      scopedReviewId('sb', capture.reviewId, raw)
    )
  }
  const findingsRaw = Array.isArray(record.findings) ? record.findings : []
  if (findingsRaw.length > LIMITS.findings) return { ok: false, reason: 'findings exceed bound' }
  const findings: SessionReviewFinding[] = []
  const findingReferences = new Map<string, string>()
  const seenFindingIds = new Set<string>()
  for (const [index, entry] of findingsRaw.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const title =
      typeof item.title === 'string'
        ? sanitizeSessionReviewText(item.title, LIMITS.description)
        : ''
    const description =
      typeof item.description === 'string'
        ? sanitizeSessionReviewText(item.description, LIMITS.summary)
        : ''
    if (title === '' && description === '') continue
    const rawId =
      typeof item.id === 'string' && item.id.trim() !== ''
        ? bounded(item.id, LIMITS.text)
        : undefined
    if (rawId !== undefined && seenFindingIds.has(rawId)) {
      return { ok: false, reason: `duplicate finding id ${rawId}` }
    }
    const localId = rawId ?? `finding:${stableHash({ title, description, index }).slice(0, 12)}`
    if (seenFindingIds.has(localId)) {
      return { ok: false, reason: `duplicate finding id ${localId}` }
    }
    seenFindingIds.add(localId)
    const id = scopedReviewId('finding', capture.reviewId, localId)
    findingReferences.set(localId, id)
    findingReferences.set(id, id)
    if (rawId !== undefined) findingReferences.set(rawId, id)
    const evidence = sanitizeList(item.evidence as readonly unknown[] | undefined, 8)
    const obligationId =
      typeof item.obligationId === 'string' && item.obligationId.trim() !== ''
        ? bounded(item.obligationId, LIMITS.text)
        : undefined
    const bottleneckId = resolveBottleneckReference(item.bottleneckId)
    findings.push({
      id,
      severity: normalizeSeverity(item.severity),
      title: title === '' ? description.slice(0, 120) : title,
      description: description === '' ? title : description,
      evidence,
      ...(obligationId === undefined ? {} : { obligationId }),
      ...(bottleneckId === undefined ? {} : { bottleneckId }),
      ...(typeof item.owner === 'string' && item.owner.trim() !== ''
        ? { owner: bounded(redactText(item.owner), LIMITS.text) }
        : {}),
      ...(typeof item.suggestedAction === 'string' && item.suggestedAction.trim() !== ''
        ? { suggestedAction: sanitizeSessionReviewText(item.suggestedAction, LIMITS.description) }
        : {}),
    })
  }
  const actionsRaw = Array.isArray(record.actions) ? record.actions : []
  if (actionsRaw.length > LIMITS.actions) return { ok: false, reason: 'actions exceed bound' }
  const actions: SessionReviewAction[] = []
  const seenActionIds = new Set<string>()
  for (const [index, entry] of actionsRaw.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const kind = VALID_ACTION_KINDS.has(item.kind as SessionReviewAction['kind'])
      ? (item.kind as SessionReviewAction['kind'])
      : 'no_action'
    const description =
      typeof item.description === 'string'
        ? sanitizeSessionReviewText(item.description, LIMITS.description)
        : ''
    if (description === '') continue
    const rawId =
      typeof item.id === 'string' && item.id.trim() !== ''
        ? bounded(item.id, LIMITS.text)
        : undefined
    if (rawId !== undefined && seenActionIds.has(rawId)) {
      return { ok: false, reason: `duplicate action id ${rawId}` }
    }
    const localId = rawId ?? `action:${stableHash({ kind, description, index }).slice(0, 12)}`
    if (seenActionIds.has(localId)) {
      return { ok: false, reason: `duplicate action id ${localId}` }
    }
    seenActionIds.add(localId)
    const id = scopedReviewId('action', capture.reviewId, localId)
    const delivery =
      kind === 'owner_clarification'
        ? 'owner_clarification'
        : kind === 'agent_steer' || kind === 'flag_process_failure'
          ? 'agent_steer'
          : kind === 'no_action'
            ? 'no_action'
            : 'direct_mechanical'
    const obligationId =
      typeof item.obligationId === 'string' && item.obligationId.trim() !== ''
        ? bounded(item.obligationId, LIMITS.text)
        : undefined
    const bottleneckId = resolveBottleneckReference(item.bottleneckId)
    const rawFindingRef =
      typeof item.findingId === 'string' && item.findingId.trim() !== ''
        ? bounded(item.findingId, LIMITS.text)
        : undefined
    const findingId =
      rawFindingRef === undefined
        ? undefined
        : (findingReferences.get(rawFindingRef) ??
          scopedReviewId('finding', capture.reviewId, rawFindingRef))
    actions.push({
      id,
      kind,
      delivery,
      description,
      owner:
        typeof item.owner === 'string' && item.owner.trim() !== ''
          ? bounded(redactText(item.owner), LIMITS.text)
          : capture.rootSessionId,
      status: 'pending',
      createdAt: now,
      ...(obligationId === undefined ? {} : { obligationId }),
      ...(bottleneckId === undefined ? {} : { bottleneckId }),
      ...(findingId === undefined ? {} : { findingId }),
      ...(typeof item.laneId === 'string' ? { laneId: bounded(item.laneId, LIMITS.text) } : {}),
      ...(typeof item.expectedEffect === 'string' && item.expectedEffect.trim() !== ''
        ? { expectedEffect: sanitizeSessionReviewText(item.expectedEffect, LIMITS.description) }
        : {}),
      ...(typeof item.verificationCriterion === 'string' && item.verificationCriterion.trim() !== ''
        ? {
            verificationCriterion: sanitizeSessionReviewText(
              item.verificationCriterion,
              LIMITS.description,
            ),
          }
        : {}),
    })
  }
  return {
    ok: true,
    value: {
      result: {
        reviewId: capture.reviewId,
        inputDigest: capture.inputDigest,
        summary,
        coveredSessionIds,
        obligations: normalizedObligations,
        findings,
        actions,
        bottlenecks,
      },
      coveredObligations,
      uncoveredObligations,
      missingObligations,
      findings,
      actions,
      bottlenecks,
    },
  }
}

export function sessionReviewUsage(
  cause: SessionReviewRecord['cause'],
  raw: unknown,
  retries: number,
): SessionReviewUsage {
  const entry = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const inputTokens =
    typeof entry.inputTokens === 'number' &&
    Number.isFinite(entry.inputTokens) &&
    entry.inputTokens >= 0
      ? Math.floor(entry.inputTokens)
      : null
  const outputTokens =
    typeof entry.outputTokens === 'number' &&
    Number.isFinite(entry.outputTokens) &&
    entry.outputTokens >= 0
      ? Math.floor(entry.outputTokens)
      : null
  const unknown = entry.unknown === true || inputTokens === null || outputTokens === null
  const bucket = { runs: 1, inputTokens, outputTokens, unknown }
  const empty = { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false }
  return cause === 'timer'
    ? { timer: bucket, events: empty, retries }
    : { timer: empty, events: bucket, retries }
}

export function appendSessionReviewRecord(
  state: SessionReviewRegistryState,
  record: SessionReviewRecord,
): SessionReviewRegistryState {
  const history = state.history[record.rootSessionId] ?? []
  const nextHistory = [...history.filter((id) => id !== record.reviewId), record.reviewId].slice(
    -LIMITS.history,
  )
  const reviews: Record<string, SessionReviewRecord> = {
    ...state.reviews,
    [record.reviewId]: record,
  }
  for (const id of Object.keys(reviews)) {
    if (nextHistory.includes(id) || id === record.reviewId) continue
    if (reviews[id]?.rootSessionId === record.rootSessionId) delete reviews[id]
  }
  return {
    ...state,
    reviews,
    history: { ...state.history, [record.rootSessionId]: nextHistory },
  }
}

export function applyValidatedSessionReview(
  state: SessionReviewRegistryState,
  capture: SessionReviewCapture,
  value: ValidatedSessionReview,
  record: SessionReviewRecord,
  now: number,
): SessionReviewRegistryState {
  const next = appendSessionReviewRecord(state, record)
  const sessions: Record<string, SessionReviewObservedSession> = { ...next.sessions }
  for (const session of treeSessions(next, capture.rootSessionId)) {
    let obligations = session.obligations.map((obligation) => {
      const status = value.result.obligations.find((entry) => entry.id === obligation.id)?.status
      if (status === 'completed' && obligation.status !== 'completed') {
        return { ...obligation, status: 'completed' as const, completedAt: now, updatedAt: now }
      }
      return obligation
    })
    for (const missing of value.missingObligations) {
      if (missing.sessionId !== session.sessionId && missing.sessionId !== capture.rootSessionId)
        continue
      if (!obligations.some((entry) => entry.id === missing.id))
        obligations = [...obligations, { ...missing, sessionId: session.sessionId }]
    }
    if (obligations.length > LIMITS.obligations)
      obligations = obligations.slice(-LIMITS.obligations)
    const wasDue = capture.triggerSessionIds.includes(session.sessionId)
    const nextDue = {
      ...session,
      obligations,
      due: wasDue ? false : session.due,
      ...(wasDue ? {} : session.dueSince === undefined ? {} : { dueSince: session.dueSince }),
      lastReviewAt: now,
      updatedAt: now,
      nextReviewAt:
        session.status === 'active'
          ? now + Math.max(0, session.nextDueActiveMs - session.activeMs)
          : null,
    }
    if (wasDue) delete nextDue.dueSince
    sessions[session.sessionId] = nextDue
  }
  const findings: Record<string, SessionReviewFinding> = { ...next.findings }
  for (const finding of value.findings) findings[finding.id] = finding
  const actions: Record<string, SessionReviewAction> = { ...next.actions }
  for (const action of value.actions) actions[action.id] = action
  const bottlenecks: Record<string, SessionReviewBottleneck> = { ...next.bottlenecks }
  for (const bottleneck of value.bottlenecks) {
    const prior = Object.values(next.bottlenecks).find(
      (entry) => entry.signature === bottleneck.signature,
    )
    bottlenecks[bottleneck.id] = {
      ...bottleneck,
      rootSessionId: bottleneck.rootSessionId ?? capture.rootSessionId,
      ...(prior === undefined ? {} : { firstSeenAt: prior.firstSeenAt, lastSeenAt: now }),
    }
  }
  // Bound bulky dictionaries by retaining the most recently seen records.
  const bound = <T>(entries: Record<string, T>, max: number): Record<string, T> => {
    const keys = Object.keys(entries)
    if (keys.length <= max) return entries
    return Object.fromEntries(keys.slice(-max).map((key) => [key, entries[key] as T]))
  }
  return {
    ...next,
    sessions,
    findings: bound(findings, LIMITS.findings),
    actions: bound(actions, LIMITS.actions),
    bottlenecks: bound(bottlenecks, LIMITS.bottlenecks),
  }
}

export function replaceRedFlags(
  state: SessionReviewRegistryState,
  flags: readonly SessionReviewRedFlag[],
): SessionReviewRegistryState {
  const existing = state.redFlags
  const redFlags: Record<string, SessionReviewRedFlag> = {}
  const activeIds = new Set(flags.map((flag) => flag.id))
  for (const [id, prior] of Object.entries(existing)) {
    if (!activeIds.has(id) && prior.active) {
      redFlags[id] = {
        ...prior,
        active: false,
        lastSeenAt: Math.max(prior.lastSeenAt, prior.firstSeenAt),
      }
    } else if (!activeIds.has(id)) {
      redFlags[id] = prior
    }
  }
  for (const flag of flags) {
    const prior = existing[flag.id]
    redFlags[flag.id] = prior === undefined ? flag : { ...flag, firstSeenAt: prior.firstSeenAt }
  }
  const keys = Object.keys(redFlags)
  const boundedFlags =
    keys.length <= LIMITS.redFlags
      ? redFlags
      : Object.fromEntries(
          keys.slice(-LIMITS.redFlags).map((key) => [key, redFlags[key] as SessionReviewRedFlag]),
        )
  const activeFlags = Object.values(boundedFlags).filter((flag) => flag.active)
  const sessions: Record<string, SessionReviewObservedSession> = {}
  for (const [id, session] of Object.entries(state.sessions)) {
    sessions[id] = {
      ...session,
      redFlagIds: activeFlags
        .filter(
          (flag) =>
            flag.rootSessionId === session.rootSessionId &&
            (session.sessionId === session.rootSessionId || flag.sessionId === session.sessionId),
        )
        .map((flag) => flag.id)
        .slice(-LIMITS.redFlags),
    }
  }
  return { ...state, redFlags: boundedFlags, sessions }
}
