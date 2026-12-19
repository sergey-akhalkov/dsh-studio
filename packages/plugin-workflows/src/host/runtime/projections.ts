import {
  type DecisionBoundaries,
  type DefinitionsState,
  type GateRequest,
  type HostProjectionDelta,
  MAX_EVENT_TEXT_LENGTH,
  type PreparedDecision,
  preparedDecisionAllows,
  type RuntimeLease,
} from './contracts.js'

export const DEFAULT_MAX_PROJECTION_DECISIONS = 512
export const DEFAULT_MAX_POISONED_EVENTS = 1024
export const DEFAULT_MAX_PROJECTION_LEASES = 64
export const DEFAULT_SNAPSHOT_LIMITS: Required<ProjectionSnapshotLimits> = Object.freeze({
  decisions: 128,
  poisonedEventIds: 256,
  leases: 32,
  invalidatedScopes: 64,
  workspaces: 16,
})

export interface WorkspaceProjection {
  readonly workspaceId: string
  readonly runtimeEpoch: number
  readonly generation: number
  readonly definitionsRevision: string
  readonly storeRevision: string
  readonly definitionsState: DefinitionsState
  readonly decisions: ReadonlyMap<string, PreparedDecision>
  readonly poisonedEventIds: ReadonlySet<string>
  readonly unresolvedEventIds: ReadonlySet<string>
  readonly leases: ReadonlyMap<string, RuntimeLease>
  readonly invalidatedScopes: ReadonlySet<string>
  readonly unresolvedOverflow: boolean
}

export interface ProjectionSnapshotLimits {
  readonly decisions?: number
  readonly poisonedEventIds?: number
  readonly leases?: number
  readonly invalidatedScopes?: number
  readonly workspaces?: number
}

export interface WorkspaceProjectionSnapshot {
  readonly workspaceId: string
  readonly runtimeEpoch: number
  readonly generation: number
  readonly definitionsRevision: string
  readonly storeRevision: string
  readonly definitionsState: DefinitionsState
  readonly decisions: readonly PreparedDecision[]
  readonly poisonedEventIds: readonly string[]
  readonly unresolvedEventIds: readonly string[]
  readonly leases: readonly RuntimeLease[]
  readonly invalidatedScopes: readonly string[]
  readonly unresolvedOverflow: boolean
  readonly truncated: boolean
}

export interface ProjectionSnapshot {
  readonly workspaces: readonly WorkspaceProjectionSnapshot[]
  readonly truncated: boolean
}

export type ProjectionChangeKind =
  | 'delta'
  | 'decision'
  | 'invalidation'
  | 'definitions'
  | 'poison'
  | 'resolve-poison'

export interface ProjectionChange {
  readonly workspaceId: string
  readonly kind: ProjectionChangeKind
  readonly generation: number
  readonly state: WorkspaceProjection
}

export interface ProjectionStoreOptions {
  readonly maxDecisionsPerWorkspace?: number
  readonly maxPoisonedEventIdsPerWorkspace?: number
  readonly maxLeasesPerWorkspace?: number
  readonly snapshotLimits?: ProjectionSnapshotLimits
}

/** Projection map key: scope + operation + operation fingerprint. */
export function preparedDecisionKey(
  decision: Pick<PreparedDecision, 'scopeId' | 'operation' | 'operationFingerprint'>,
): string {
  return `${decision.scopeId}\u0000${decision.operation}\u0000${decision.operationFingerprint}`
}

/** Bounded in-memory host read model; every mutation replaces immutable state. */
export class ProjectionStore {
  private readonly states = new Map<string, WorkspaceProjection>()
  private readonly listeners = new Set<(change: ProjectionChange) => void>()
  private readonly maxDecisions: number
  private readonly maxPoisonedEventIds: number
  private readonly maxLeases: number
  private readonly defaultSnapshotLimits: Required<ProjectionSnapshotLimits>

  constructor(options: ProjectionStoreOptions = {}) {
    this.maxDecisions = options.maxDecisionsPerWorkspace ?? DEFAULT_MAX_PROJECTION_DECISIONS
    this.maxPoisonedEventIds =
      options.maxPoisonedEventIdsPerWorkspace ?? DEFAULT_MAX_POISONED_EVENTS
    this.maxLeases = options.maxLeasesPerWorkspace ?? DEFAULT_MAX_PROJECTION_LEASES
    if (!positiveInteger(this.maxDecisions)) {
      throw new RangeError('maxDecisionsPerWorkspace must be a positive integer')
    }
    if (!positiveInteger(this.maxPoisonedEventIds)) {
      throw new RangeError('maxPoisonedEventIdsPerWorkspace must be a positive integer')
    }
    if (!positiveInteger(this.maxLeases)) {
      throw new RangeError('maxLeasesPerWorkspace must be a positive integer')
    }
    this.defaultSnapshotLimits = resolveSnapshotLimits(
      DEFAULT_SNAPSHOT_LIMITS,
      options.snapshotLimits,
    )
  }

  applyDelta(delta: HostProjectionDelta): boolean {
    if (typeof delta !== 'object' || delta === null || Array.isArray(delta)) {
      throw new TypeError('projection delta must be an object')
    }
    const raw = delta as unknown as Record<string, unknown>
    const workspaceId = assertBoundedString(raw.workspaceId, 'delta.workspaceId', false)
    const runtimeEpoch = raw.runtimeEpoch
    if (!nonNegativeInteger(runtimeEpoch)) {
      throw new TypeError('delta.runtimeEpoch must be a non-negative integer')
    }
    const existing = this.states.get(workspaceId)
    if (existing !== undefined && runtimeEpoch < existing.runtimeEpoch) return false
    const epochAdvanced = existing !== undefined && runtimeEpoch > existing.runtimeEpoch
    const current = existing ?? createWorkspaceState(workspaceId, runtimeEpoch)

    const definitionsRevisionField =
      raw.definitionsRevision === undefined
        ? undefined
        : assertBoundedString(raw.definitionsRevision, 'delta.definitionsRevision', true)
    const storeRevisionField =
      raw.storeRevision === undefined
        ? undefined
        : assertBoundedString(raw.storeRevision, 'delta.storeRevision', true)
    const incomingDefinitionsState =
      raw.definitionsState === undefined ? undefined : cloneDefinitionsState(raw.definitionsState)
    const incomingDecisions =
      raw.decisions === undefined ? [] : cloneDecisionList(raw.decisions, runtimeEpoch)
    const invalidatedScopeList =
      raw.invalidatedScopes === undefined
        ? []
        : cloneBoundedStringList(raw.invalidatedScopes, 'delta.invalidatedScopes')
    const poisonedList =
      raw.poisonedEventIds === undefined
        ? []
        : cloneBoundedStringList(raw.poisonedEventIds, 'delta.poisonedEventIds')
    const resolvedList =
      raw.resolvedEventIds === undefined
        ? []
        : cloneBoundedStringList(raw.resolvedEventIds, 'delta.resolvedEventIds')
    const incomingLeases = raw.leases === undefined ? undefined : cloneLeaseList(raw.leases)

    const definitionsState = incomingDefinitionsState ?? current.definitionsState
    const definitionsRevision =
      definitionsRevisionField ??
      (incomingDefinitionsState !== undefined
        ? incomingDefinitionsState.revision
        : current.definitionsRevision)
    const storeRevision = storeRevisionField ?? current.storeRevision

    const decisions = epochAdvanced
      ? new Map<string, PreparedDecision>()
      : new Map(current.decisions)
    const leases = epochAdvanced ? new Map<string, RuntimeLease>() : new Map(current.leases)
    const invalidatedScopes = epochAdvanced ? new Set<string>() : new Set(current.invalidatedScopes)
    const poisoned = new Set(current.poisonedEventIds)
    let unresolvedOverflow = current.unresolvedOverflow

    for (const eventId of resolvedList) poisoned.delete(eventId)
    for (const eventId of poisonedList) {
      if (poisoned.has(eventId)) continue
      if (poisoned.size >= this.maxPoisonedEventIds) {
        unresolvedOverflow = true
        continue
      }
      poisoned.add(eventId)
    }

    for (const decision of incomingDecisions) {
      const key = preparedDecisionKey(decision)
      for (const [existingKey, existingDecision] of decisions) {
        if (
          existingKey !== key &&
          existingDecision.scopeId === decision.scopeId &&
          existingDecision.operation === decision.operation
        ) {
          decisions.delete(existingKey)
        }
      }
      decisions.set(key, decision)
      invalidatedScopes.delete(decision.scopeId)
    }
    trimDecisions(decisions, this.maxDecisions)

    for (const scopeId of invalidatedScopeList) {
      if (scopeId === '*') {
        decisions.clear()
        invalidatedScopes.clear()
        invalidatedScopes.add('*')
        continue
      }
      for (const [key, decision] of decisions) {
        if (decision.scopeId === scopeId) decisions.delete(key)
      }
      invalidatedScopes.add(scopeId)
    }

    if (incomingLeases !== undefined) {
      leases.clear()
      for (const lease of incomingLeases) leases.set(lease.ownerId, lease)
      trimLeases(leases, this.maxLeases)
    }

    if (definitionsState.state !== 'ready' && definitionsState.state !== 'empty') {
      decisions.clear()
    } else {
      for (const [key, decision] of decisions) {
        if (decision.boundaries.runtimeEpoch !== runtimeEpoch) {
          decisions.delete(key)
          continue
        }
        if (decision.boundaries.definitionsRevision !== definitionsRevision) {
          decisions.delete(key)
          continue
        }
        if (storeRevision !== '' && decision.boundaries.storeRevision !== storeRevision) {
          decisions.delete(key)
        }
      }
    }

    const next: WorkspaceProjection = Object.freeze({
      workspaceId,
      runtimeEpoch,
      generation: current.generation + 1,
      definitionsRevision,
      storeRevision,
      definitionsState,
      decisions,
      poisonedEventIds: poisoned,
      unresolvedEventIds: poisoned,
      leases,
      invalidatedScopes,
      unresolvedOverflow,
    })
    this.commit(next, 'delta')
    return true
  }

  publishDecision(workspaceId: string, decision: PreparedDecision): WorkspaceProjection {
    assertBoundedString(workspaceId, 'workspaceId', false)
    const cloned = cloneDecision(decision)
    const existing = this.states.get(workspaceId)
    const current = existing ?? createWorkspaceState(workspaceId, cloned.boundaries.runtimeEpoch)
    let epochAdvanced = false
    if (existing !== undefined) {
      if (cloned.boundaries.runtimeEpoch < existing.runtimeEpoch) {
        throw new RangeError('decision runtimeEpoch is stale')
      }
      epochAdvanced = cloned.boundaries.runtimeEpoch > existing.runtimeEpoch
    }
    if (!epochAdvanced) {
      if (
        current.definitionsRevision !== '' &&
        cloned.boundaries.definitionsRevision !== current.definitionsRevision
      ) {
        throw new RangeError('decision definitionsRevision is stale')
      }
      if (
        current.storeRevision !== '' &&
        cloned.boundaries.storeRevision !== current.storeRevision
      ) {
        throw new RangeError('decision storeRevision is stale')
      }
    }
    const runtimeEpoch = cloned.boundaries.runtimeEpoch
    const definitionsRevision =
      current.definitionsRevision === ''
        ? cloned.boundaries.definitionsRevision
        : current.definitionsRevision
    const storeRevision =
      current.storeRevision === '' ? cloned.boundaries.storeRevision : current.storeRevision
    const decisions = epochAdvanced
      ? new Map<string, PreparedDecision>()
      : new Map(current.decisions)
    const invalidatedScopes = epochAdvanced ? new Set<string>() : new Set(current.invalidatedScopes)
    const leases = epochAdvanced ? new Map<string, RuntimeLease>() : new Map(current.leases)
    const key = preparedDecisionKey(cloned)
    for (const [existingKey, existingDecision] of decisions) {
      if (
        existingKey !== key &&
        existingDecision.scopeId === cloned.scopeId &&
        existingDecision.operation === cloned.operation
      ) {
        decisions.delete(existingKey)
      }
    }
    decisions.set(key, cloned)
    invalidatedScopes.delete(cloned.scopeId)
    trimDecisions(decisions, this.maxDecisions)
    const next: WorkspaceProjection = Object.freeze({
      workspaceId,
      runtimeEpoch,
      generation: current.generation + 1,
      definitionsRevision,
      storeRevision,
      definitionsState: current.definitionsState,
      decisions,
      poisonedEventIds: current.poisonedEventIds,
      unresolvedEventIds: current.unresolvedEventIds,
      leases,
      invalidatedScopes,
      unresolvedOverflow: current.unresolvedOverflow,
    })
    this.commit(next, 'decision')
    return next
  }

  invalidateScope(workspaceId: string, scopeId: string): number {
    assertBoundedString(workspaceId, 'workspaceId', false)
    assertBoundedString(scopeId, 'scopeId', false)
    const existing = this.states.get(workspaceId)
    const current = existing ?? createWorkspaceState(workspaceId, 0)
    const decisions = new Map(current.decisions)
    const invalidatedScopes = new Set(current.invalidatedScopes)
    let removed = 0
    if (scopeId === '*') {
      removed = decisions.size
      decisions.clear()
      invalidatedScopes.clear()
      invalidatedScopes.add('*')
    } else {
      for (const [key, decision] of decisions) {
        if (decision.scopeId === scopeId) {
          decisions.delete(key)
          removed += 1
        }
      }
      invalidatedScopes.add(scopeId)
    }
    if (removed === 0 && current.invalidatedScopes.has(scopeId)) return 0
    const next: WorkspaceProjection = Object.freeze({
      ...current,
      workspaceId,
      generation: current.generation + 1,
      decisions,
      invalidatedScopes,
    })
    this.commit(next, 'invalidation')
    return removed
  }

  setDefinitionsState(workspaceId: string, state: DefinitionsState): WorkspaceProjection {
    assertBoundedString(workspaceId, 'workspaceId', false)
    const nextState = cloneDefinitionsState(state)
    const current = this.states.get(workspaceId) ?? createWorkspaceState(workspaceId, 0)
    const decisions = new Map(current.decisions)
    if (nextState.state !== 'ready' && nextState.state !== 'empty') {
      decisions.clear()
    } else {
      for (const [key, decision] of decisions) {
        if (
          decision.boundaries.runtimeEpoch !== current.runtimeEpoch ||
          decision.boundaries.definitionsRevision !== nextState.revision ||
          (current.storeRevision !== '' &&
            decision.boundaries.storeRevision !== current.storeRevision)
        ) {
          decisions.delete(key)
        }
      }
    }
    const next: WorkspaceProjection = Object.freeze({
      ...current,
      workspaceId,
      generation: current.generation + 1,
      definitionsRevision: nextState.revision,
      definitionsState: nextState,
      decisions,
    })
    this.commit(next, 'definitions')
    return next
  }

  poisonEvent(workspaceId: string, eventId: string): boolean {
    assertBoundedString(workspaceId, 'workspaceId', false)
    assertBoundedString(eventId, 'eventId', false)
    const current = this.states.get(workspaceId) ?? createWorkspaceState(workspaceId, 0)
    if (current.poisonedEventIds.has(eventId)) return false
    const poisoned = new Set(current.poisonedEventIds)
    if (poisoned.size >= this.maxPoisonedEventIds) {
      if (current.unresolvedOverflow) return false
      const overflowed: WorkspaceProjection = Object.freeze({
        ...current,
        generation: current.generation + 1,
        unresolvedOverflow: true,
      })
      this.commit(overflowed, 'poison')
      return true
    }
    poisoned.add(eventId)
    const next: WorkspaceProjection = Object.freeze({
      ...current,
      generation: current.generation + 1,
      poisonedEventIds: poisoned,
      unresolvedEventIds: poisoned,
    })
    this.commit(next, 'poison')
    return true
  }

  resolvePoisonEvent(workspaceId: string, eventId: string): boolean {
    const current = this.states.get(workspaceId)
    if (current === undefined || !current.poisonedEventIds.has(eventId)) return false
    const poisoned = new Set(current.poisonedEventIds)
    poisoned.delete(eventId)
    const next: WorkspaceProjection = Object.freeze({
      ...current,
      generation: current.generation + 1,
      poisonedEventIds: poisoned,
      unresolvedEventIds: poisoned,
    })
    this.commit(next, 'resolve-poison')
    return true
  }

  isPoisoned(workspaceId: string, eventId: string): boolean {
    return this.states.get(workspaceId)?.poisonedEventIds.has(eventId) ?? false
  }

  poisonCount(workspaceId: string): number {
    return this.states.get(workspaceId)?.poisonedEventIds.size ?? 0
  }

  lookupDecision(workspaceId: string, request: GateRequest): PreparedDecision | undefined {
    const state = this.states.get(workspaceId)
    if (state === undefined) return undefined
    if (state.definitionsState.state !== 'ready' && state.definitionsState.state !== 'empty') {
      return undefined
    }
    if (state.unresolvedOverflow) return undefined
    const decision = state.decisions.get(preparedDecisionKey(request))
    if (decision === undefined) return undefined
    if (!preparedDecisionAllows(decision, request)) return undefined
    if (decision.boundaries.runtimeEpoch !== state.runtimeEpoch) return undefined
    if (
      state.definitionsRevision !== '' &&
      decision.boundaries.definitionsRevision !== state.definitionsRevision
    ) {
      return undefined
    }
    if (
      state.definitionsState.revision !== '' &&
      decision.boundaries.definitionsRevision !== state.definitionsState.revision
    ) {
      return undefined
    }
    if (state.storeRevision !== '' && decision.boundaries.storeRevision !== state.storeRevision) {
      return undefined
    }
    return decision
  }

  snapshot(workspaceId: string, limits?: ProjectionSnapshotLimits): WorkspaceProjectionSnapshot
  snapshot(limits?: ProjectionSnapshotLimits): ProjectionSnapshot
  snapshot(
    workspaceIdOrLimits?: string | ProjectionSnapshotLimits,
    maybeLimits?: ProjectionSnapshotLimits,
  ): WorkspaceProjectionSnapshot | ProjectionSnapshot {
    if (typeof workspaceIdOrLimits === 'string') {
      const state =
        this.states.get(workspaceIdOrLimits) ?? createWorkspaceState(workspaceIdOrLimits, 0)
      return workspaceSnapshot(
        state,
        resolveSnapshotLimits(this.defaultSnapshotLimits, maybeLimits),
      )
    }
    const limits = resolveSnapshotLimits(this.defaultSnapshotLimits, workspaceIdOrLimits)
    const states = [...this.states.values()].sort((a, b) =>
      a.workspaceId.localeCompare(b.workspaceId),
    )
    const truncated = states.length > limits.workspaces
    const workspaces = Object.freeze(
      states.slice(0, limits.workspaces).map((state) => workspaceSnapshot(state, limits)),
    )
    return Object.freeze({ workspaces, truncated })
  }

  subscribe(listener: (change: ProjectionChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private commit(state: WorkspaceProjection, kind: ProjectionChangeKind): void {
    this.states.set(state.workspaceId, state)
    const change: ProjectionChange = Object.freeze({
      workspaceId: state.workspaceId,
      kind,
      generation: state.generation,
      state,
    })
    for (const listener of [...this.listeners]) {
      try {
        listener(change)
      } catch {
        // Projection subscribers never break a host mutation.
      }
    }
  }
}

function createWorkspaceState(workspaceId: string, runtimeEpoch: number): WorkspaceProjection {
  const poisoned = new Set<string>()
  return Object.freeze({
    workspaceId,
    runtimeEpoch,
    generation: 0,
    definitionsRevision: '',
    storeRevision: '',
    definitionsState: Object.freeze({ state: 'idle', revision: '' }),
    decisions: new Map<string, PreparedDecision>(),
    poisonedEventIds: poisoned,
    unresolvedEventIds: poisoned,
    leases: new Map<string, RuntimeLease>(),
    invalidatedScopes: new Set<string>(),
    unresolvedOverflow: false,
  })
}

function workspaceSnapshot(
  state: WorkspaceProjection,
  limits: Required<ProjectionSnapshotLimits>,
): WorkspaceProjectionSnapshot {
  const decisions = [...state.decisions.values()]
  const poisoned = [...state.poisonedEventIds]
  const leases = [...state.leases.values()].sort((a, b) => a.ownerId.localeCompare(b.ownerId))
  const invalidated = [...state.invalidatedScopes]
  const truncated =
    decisions.length > limits.decisions ||
    poisoned.length > limits.poisonedEventIds ||
    leases.length > limits.leases ||
    invalidated.length > limits.invalidatedScopes
  const decisionSlice = Object.freeze(decisions.slice(0, limits.decisions))
  const poisonedSlice = Object.freeze(poisoned.slice(0, limits.poisonedEventIds))
  const leaseSlice = Object.freeze(leases.slice(0, limits.leases))
  const invalidatedSlice = Object.freeze(invalidated.slice(0, limits.invalidatedScopes))
  return Object.freeze({
    workspaceId: state.workspaceId,
    runtimeEpoch: state.runtimeEpoch,
    generation: state.generation,
    definitionsRevision: state.definitionsRevision,
    storeRevision: state.storeRevision,
    definitionsState: state.definitionsState,
    decisions: decisionSlice,
    poisonedEventIds: poisonedSlice,
    unresolvedEventIds: poisonedSlice,
    leases: leaseSlice,
    invalidatedScopes: invalidatedSlice,
    unresolvedOverflow: state.unresolvedOverflow,
    truncated,
  })
}

function cloneDecisionList(value: unknown, runtimeEpoch: number): PreparedDecision[] {
  if (!Array.isArray(value)) throw new TypeError('delta.decisions must be an array')
  return value.map((entry) => {
    const decision = cloneDecision(entry)
    if (decision.boundaries.runtimeEpoch !== runtimeEpoch) {
      throw new RangeError('decision runtimeEpoch does not match delta.runtimeEpoch')
    }
    return decision
  })
}

function cloneDecision(value: unknown): PreparedDecision {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('prepared decision must be an object')
  }
  const raw = value as Record<string, unknown>
  const scopeId = assertBoundedString(raw.scopeId, 'decision.scopeId', false)
  const operation = assertBoundedString(raw.operation, 'decision.operation', false)
  const operationFingerprint = assertBoundedString(
    raw.operationFingerprint,
    'decision.operationFingerprint',
    false,
  )
  if (raw.verdict !== 'ALLOW' && raw.verdict !== 'DENY' && raw.verdict !== 'PENDING') {
    throw new TypeError('decision.verdict must be ALLOW, DENY or PENDING')
  }
  if (typeof raw.reason !== 'string') throw new TypeError('decision.reason must be a string')
  if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) {
    throw new TypeError('decision.expiresAt must be a finite number')
  }
  if (
    raw.authorizationId !== undefined &&
    (typeof raw.authorizationId !== 'string' || raw.authorizationId.length > MAX_EVENT_TEXT_LENGTH)
  ) {
    throw new TypeError('decision.authorizationId must be a bounded string')
  }
  const boundaries = cloneBoundaries(raw.boundaries)
  return Object.freeze({
    scopeId,
    operation: operation as PreparedDecision['operation'],
    verdict: raw.verdict,
    reason: raw.reason,
    boundaries,
    operationFingerprint,
    expiresAt: raw.expiresAt,
    ...(raw.authorizationId === undefined ? {} : { authorizationId: raw.authorizationId }),
  })
}

function cloneBoundaries(value: unknown): DecisionBoundaries {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('decision.boundaries must be an object')
  }
  const raw = value as Record<string, unknown>
  const runtimeEpoch = raw.runtimeEpoch
  const workspaceGeneration = raw.workspaceGeneration
  const ownerFrontier = raw.ownerFrontier
  const evaluatedThrough = raw.evaluatedThrough
  if (
    !nonNegativeInteger(runtimeEpoch) ||
    !nonNegativeInteger(workspaceGeneration) ||
    !nonNegativeInteger(ownerFrontier) ||
    !nonNegativeInteger(evaluatedThrough)
  ) {
    throw new TypeError('decision boundary counters must be non-negative integers')
  }
  const definitionsRevision = assertBoundedString(
    raw.definitionsRevision,
    'decision.boundaries.definitionsRevision',
    true,
  )
  const storeRevision = assertBoundedString(
    raw.storeRevision,
    'decision.boundaries.storeRevision',
    true,
  )
  const changeRevision = assertBoundedString(
    raw.changeRevision,
    'decision.boundaries.changeRevision',
    true,
  )
  const evidenceRevision = assertBoundedString(
    raw.evidenceRevision,
    'decision.boundaries.evidenceRevision',
    true,
  )
  return Object.freeze({
    runtimeEpoch,
    workspaceGeneration,
    definitionsRevision,
    storeRevision,
    changeRevision,
    evidenceRevision,
    ownerFrontier,
    evaluatedThrough,
  })
}

function cloneDefinitionsState(value: unknown): DefinitionsState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('definitionsState must be an object')
  }
  const raw = value as Record<string, unknown>
  if (
    raw.state !== 'idle' &&
    raw.state !== 'loading' &&
    raw.state !== 'ready' &&
    raw.state !== 'empty' &&
    raw.state !== 'failed'
  ) {
    throw new TypeError('definitionsState.state is not a supported load state')
  }
  const revision = assertBoundedString(raw.revision, 'definitionsState.revision', true)
  if (
    raw.error !== undefined &&
    (typeof raw.error !== 'string' || raw.error.length > MAX_EVENT_TEXT_LENGTH)
  ) {
    throw new TypeError('definitionsState.error must be a bounded string')
  }
  return Object.freeze({
    state: raw.state,
    revision,
    ...(raw.error === undefined ? {} : { error: raw.error }),
  })
}

function cloneLeaseList(value: unknown): RuntimeLease[] {
  if (!Array.isArray(value)) throw new TypeError('delta.leases must be an array')
  return value.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new TypeError('lease must be an object')
    }
    const raw = entry as Record<string, unknown>
    const ownerId = assertBoundedString(raw.ownerId, 'lease.ownerId', false)
    if (!nonNegativeInteger(raw.epoch))
      throw new TypeError('lease.epoch must be a non-negative integer')
    if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) {
      throw new TypeError('lease.expiresAt must be a finite number')
    }
    const storeRevision = assertBoundedString(raw.storeRevision, 'lease.storeRevision', true)
    return Object.freeze({
      ownerId,
      epoch: raw.epoch,
      expiresAt: raw.expiresAt,
      storeRevision,
    })
  })
}

function cloneBoundedStringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array`)
  return value.map((entry) => assertBoundedString(entry, name, false))
}

function assertBoundedString(value: unknown, name: string, allowEmpty: boolean): string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_EVENT_TEXT_LENGTH ||
    (!allowEmpty && value.length === 0)
  ) {
    throw new TypeError(`${name} must be a bounded${allowEmpty ? '' : ' non-empty'} string`)
  }
  return value
}

function trimDecisions(decisions: Map<string, PreparedDecision>, limit: number): void {
  while (decisions.size > limit) {
    const first = decisions.keys().next().value
    if (first === undefined) return
    decisions.delete(first)
  }
}

function trimLeases(leases: Map<string, RuntimeLease>, limit: number): void {
  while (leases.size > limit) {
    let oldestKey: string | undefined
    let oldestExpiry = Number.POSITIVE_INFINITY
    for (const [key, lease] of leases) {
      if (lease.expiresAt < oldestExpiry) {
        oldestExpiry = lease.expiresAt
        oldestKey = key
      }
    }
    if (oldestKey === undefined) return
    leases.delete(oldestKey)
  }
}

function resolveSnapshotLimits(
  defaults: Required<ProjectionSnapshotLimits>,
  limits?: ProjectionSnapshotLimits,
): Required<ProjectionSnapshotLimits> {
  const pick = (value: number | undefined, fallback: number, name: string): number => {
    if (value === undefined) return fallback
    if (!nonNegativeInteger(value)) {
      throw new RangeError(`snapshot limit ${name} must be a non-negative integer`)
    }
    return value
  }
  return {
    decisions: pick(limits?.decisions, defaults.decisions, 'decisions'),
    poisonedEventIds: pick(limits?.poisonedEventIds, defaults.poisonedEventIds, 'poisonedEventIds'),
    leases: pick(limits?.leases, defaults.leases, 'leases'),
    invalidatedScopes: pick(
      limits?.invalidatedScopes,
      defaults.invalidatedScopes,
      'invalidatedScopes',
    ),
    workspaces: pick(limits?.workspaces, defaults.workspaces, 'workspaces'),
  }
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}
