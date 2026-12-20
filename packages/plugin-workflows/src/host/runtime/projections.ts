import {
  type DecisionBoundaries,
  type DefinitionsState,
  type GateRequest,
  type HostProjectionDelta,
  MAX_EVENT_TEXT_LENGTH,
  type PreparedDecision,
  preparedDecisionAllows,
  type RunPhase,
  type RuntimeLease,
} from './contracts.js'

export const DEFAULT_MAX_PROJECTION_DECISIONS = 512
export const DEFAULT_MAX_POISONED_EVENTS = 1024
export const DEFAULT_MAX_PROJECTION_LEASES = 64
export const DEFAULT_MAX_PROJECTION_DEFINITIONS = 256
export const DEFAULT_MAX_PROJECTION_RUNS = 1024
export const DEFAULT_MAX_PROJECTION_REVIEWS = 1024
export const DEFAULT_MAX_PROJECTION_UNITS = 1024
export const DEFAULT_MAX_PROJECTION_EVIDENCE = 1024
export const DEFAULT_MAX_PROJECTION_DUE_ROWS = 512
export const DEFAULT_MAX_PROJECTION_TURNS = 256
const MAX_SUMMARY_LIST_ITEMS = 128
const MAX_DELTA_ITEMS = 4096
export const DEFAULT_SNAPSHOT_LIMITS: Required<ProjectionSnapshotLimits> = Object.freeze({
  decisions: 128,
  poisonedEventIds: 256,
  leases: 32,
  invalidatedScopes: 64,
  workspaces: 16,
})

export type RunSummaryStatus = RunPhase | 'blocked' | 'interrupted'
export type TurnSummaryState = 'idle' | 'active' | 'stopping' | 'stopped' | 'completed' | 'failed'

/** Compact compiled-definition summary; full compiled plans never enter the host projection. */
export interface CompiledDefinitionSummary {
  readonly id: string
  readonly revision: string
  readonly trigger?: string
  readonly triggers?: readonly string[]
  readonly name?: string
  readonly version?: number
  readonly stepIds?: readonly string[]
  readonly gate?: string
}

/** Compact run summary with active/due flags and explicit lookup dimensions. */
export interface RunSummary {
  readonly runId: string
  readonly sessionId?: string
  readonly changeId?: string
  readonly trigger: string
  readonly definitionId?: string
  readonly status: RunSummaryStatus
  readonly phase?: RunPhase
  readonly active: boolean
  readonly due: boolean
  readonly createdAt?: number
  readonly updatedAt: number
  readonly dueAt?: number
  readonly evaluatedThrough?: number
  readonly changeRevision?: string
  readonly evidenceRevision?: string
  readonly nextStep?: string
  readonly reason?: string
}

export interface ReviewSummary {
  readonly reviewId: string
  readonly runId?: string
  readonly sessionId?: string
  readonly changeId?: string
  readonly unitId?: string
  readonly definitionId?: string
  readonly verdict: string
  readonly current: boolean
  readonly updatedAt: number
  readonly digest?: string
  readonly revision?: string
  readonly findings?: number
}

export interface ReviewUnitSummary {
  readonly unitId: string
  readonly unitKey?: string
  readonly changeId?: string
  readonly definitionId?: string
  readonly label?: string
  readonly title?: string
  readonly covered?: readonly string[]
  readonly missing?: readonly string[]
  readonly due: boolean
  readonly settled: boolean
  readonly updatedAt: number
  readonly reviewId?: string
}

export interface EvidenceSummary {
  readonly evidenceId: string
  readonly runId?: string
  readonly reviewId?: string
  readonly changeId?: string
  readonly unitId?: string
  readonly kind?: string
  readonly verdict?: string
  readonly revision?: string
  readonly digest?: string
  readonly current: boolean
  readonly at: number
  readonly path?: string
}

export interface DueRowSummary {
  readonly id: string
  readonly runId?: string
  readonly sessionId?: string
  readonly changeId?: string
  readonly unitId?: string
  readonly unitKey?: string
  readonly definitionId?: string
  readonly label?: string
  readonly title?: string
  readonly command?: string
  readonly covered?: readonly string[]
  readonly dueAt?: number
}

export interface TurnSummary {
  readonly sessionId: string
  readonly turnId?: string
  readonly stepId?: string
  readonly state: TurnSummaryState
  readonly generation: number
  readonly evaluatedThrough: number
  readonly updatedAt: number
  readonly activeRunId?: string
  readonly pendingDueCount?: number
  readonly reason?: string
}

/** Bounded, indexed host read model. History itself stays off the host. */
export interface PreparedReadModel {
  readonly definitions: ReadonlyMap<string, CompiledDefinitionSummary>
  readonly definitionIdsByTrigger: ReadonlyMap<string, ReadonlySet<string>>
  readonly runs: ReadonlyMap<string, RunSummary>
  readonly runIdsBySession: ReadonlyMap<string, ReadonlySet<string>>
  readonly runIdsByChange: ReadonlyMap<string, ReadonlySet<string>>
  readonly runIdsByTrigger: ReadonlyMap<string, ReadonlySet<string>>
  readonly runIdsByStatus: ReadonlyMap<string, ReadonlySet<string>>
  readonly activeRunIds: ReadonlySet<string>
  readonly dueRunIds: ReadonlySet<string>
  readonly reviews: ReadonlyMap<string, ReviewSummary>
  readonly reviewIdsByUnit: ReadonlyMap<string, ReadonlySet<string>>
  readonly reviewIdsByChange: ReadonlyMap<string, ReadonlySet<string>>
  readonly units: ReadonlyMap<string, ReviewUnitSummary>
  readonly unitIdsByChange: ReadonlyMap<string, ReadonlySet<string>>
  readonly evidence: ReadonlyMap<string, EvidenceSummary>
  readonly evidenceIdsByUnit: ReadonlyMap<string, ReadonlySet<string>>
  readonly evidenceIdsByChange: ReadonlyMap<string, ReadonlySet<string>>
  readonly dueRows: ReadonlyMap<string, DueRowSummary>
  readonly turns: ReadonlyMap<string, TurnSummary>
}

/** Delta envelope extending the original HostProjectionDelta without changing its shape. */
export interface PreparedProjectionDelta extends HostProjectionDelta {
  readonly generation?: number
  readonly evaluatedThrough?: number
  readonly definitions?: readonly CompiledDefinitionSummary[]
  readonly removedDefinitionIds?: readonly string[]
  readonly runs?: readonly RunSummary[]
  readonly removedRunIds?: readonly string[]
  readonly reviews?: readonly ReviewSummary[]
  readonly removedReviewIds?: readonly string[]
  readonly units?: readonly ReviewUnitSummary[]
  readonly removedUnitIds?: readonly string[]
  readonly evidence?: readonly EvidenceSummary[]
  readonly removedEvidenceIds?: readonly string[]
  readonly dueRows?: readonly DueRowSummary[]
  readonly removedDueRowIds?: readonly string[]
  readonly turns?: readonly TurnSummary[]
  readonly removedTurnSessions?: readonly string[]
}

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
  readonly evaluatedThrough: number
  readonly readModel: PreparedReadModel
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
  readonly maxDefinitionsPerWorkspace?: number
  readonly maxRunsPerWorkspace?: number
  readonly maxReviewsPerWorkspace?: number
  readonly maxUnitsPerWorkspace?: number
  readonly maxEvidencePerWorkspace?: number
  readonly maxDueRowsPerWorkspace?: number
  readonly maxTurnsPerWorkspace?: number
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
  private readonly maxDefinitions: number
  private readonly maxRuns: number
  private readonly maxReviews: number
  private readonly maxUnits: number
  private readonly maxEvidence: number
  private readonly maxDueRows: number
  private readonly maxTurns: number
  private readonly defaultSnapshotLimits: Required<ProjectionSnapshotLimits>

  constructor(options: ProjectionStoreOptions = {}) {
    this.maxDecisions = options.maxDecisionsPerWorkspace ?? DEFAULT_MAX_PROJECTION_DECISIONS
    this.maxPoisonedEventIds =
      options.maxPoisonedEventIdsPerWorkspace ?? DEFAULT_MAX_POISONED_EVENTS
    this.maxLeases = options.maxLeasesPerWorkspace ?? DEFAULT_MAX_PROJECTION_LEASES
    this.maxDefinitions = options.maxDefinitionsPerWorkspace ?? DEFAULT_MAX_PROJECTION_DEFINITIONS
    this.maxRuns = options.maxRunsPerWorkspace ?? DEFAULT_MAX_PROJECTION_RUNS
    this.maxReviews = options.maxReviewsPerWorkspace ?? DEFAULT_MAX_PROJECTION_REVIEWS
    this.maxUnits = options.maxUnitsPerWorkspace ?? DEFAULT_MAX_PROJECTION_UNITS
    this.maxEvidence = options.maxEvidencePerWorkspace ?? DEFAULT_MAX_PROJECTION_EVIDENCE
    this.maxDueRows = options.maxDueRowsPerWorkspace ?? DEFAULT_MAX_PROJECTION_DUE_ROWS
    this.maxTurns = options.maxTurnsPerWorkspace ?? DEFAULT_MAX_PROJECTION_TURNS
    if (!positiveInteger(this.maxDecisions)) {
      throw new RangeError('maxDecisionsPerWorkspace must be a positive integer')
    }
    if (!positiveInteger(this.maxPoisonedEventIds)) {
      throw new RangeError('maxPoisonedEventIdsPerWorkspace must be a positive integer')
    }
    if (!positiveInteger(this.maxLeases)) {
      throw new RangeError('maxLeasesPerWorkspace must be a positive integer')
    }
    for (const [name, value] of [
      ['maxDefinitionsPerWorkspace', this.maxDefinitions],
      ['maxRunsPerWorkspace', this.maxRuns],
      ['maxReviewsPerWorkspace', this.maxReviews],
      ['maxUnitsPerWorkspace', this.maxUnits],
      ['maxEvidencePerWorkspace', this.maxEvidence],
      ['maxDueRowsPerWorkspace', this.maxDueRows],
      ['maxTurnsPerWorkspace', this.maxTurns],
    ] as const) {
      if (!positiveInteger(value)) throw new RangeError(`${name} must be a positive integer`)
    }
    this.defaultSnapshotLimits = resolveSnapshotLimits(
      DEFAULT_SNAPSHOT_LIMITS,
      options.snapshotLimits,
    )
  }

  applyDelta(delta: PreparedProjectionDelta): boolean {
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

    const declaredGeneration =
      raw.generation === undefined
        ? undefined
        : nonNegativeIntegerField(raw.generation, 'delta.generation')
    const evaluatedThroughField =
      raw.evaluatedThrough === undefined
        ? undefined
        : nonNegativeIntegerField(raw.evaluatedThrough, 'delta.evaluatedThrough')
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
    const preparedDelta = hasPreparedDeltaFields(raw)
    if (existing !== undefined && !epochAdvanced) {
      if (declaredGeneration !== undefined && declaredGeneration < existing.generation) {
        return false
      }
      if (
        evaluatedThroughField !== undefined &&
        evaluatedThroughField < existing.evaluatedThrough
      ) {
        return false
      }
      if (preparedDelta && declaredGeneration === undefined) {
        if (
          definitionsRevisionField !== undefined &&
          existing.definitionsRevision !== '' &&
          definitionsRevisionField !== existing.definitionsRevision
        ) {
          return false
        }
        if (
          storeRevisionField !== undefined &&
          existing.storeRevision !== '' &&
          storeRevisionField !== existing.storeRevision
        ) {
          return false
        }
        if (
          incomingDefinitionsState !== undefined &&
          existing.definitionsRevision !== '' &&
          incomingDefinitionsState.revision !== existing.definitionsRevision
        ) {
          return false
        }
      }
    }

    const incomingDefinitions =
      raw.definitions === undefined
        ? undefined
        : cloneSummaryList(raw.definitions, 'delta.definitions', cloneDefinitionSummary)
    const removedDefinitionIds =
      raw.removedDefinitionIds === undefined
        ? undefined
        : cloneIdList(raw.removedDefinitionIds, 'delta.removedDefinitionIds')
    const incomingRuns =
      raw.runs === undefined ? undefined : cloneSummaryList(raw.runs, 'delta.runs', cloneRunSummary)
    const removedRunIds =
      raw.removedRunIds === undefined
        ? undefined
        : cloneIdList(raw.removedRunIds, 'delta.removedRunIds')
    const incomingReviews =
      raw.reviews === undefined
        ? undefined
        : cloneSummaryList(raw.reviews, 'delta.reviews', cloneReviewSummary)
    const removedReviewIds =
      raw.removedReviewIds === undefined
        ? undefined
        : cloneIdList(raw.removedReviewIds, 'delta.removedReviewIds')
    const incomingUnits =
      raw.units === undefined
        ? undefined
        : cloneSummaryList(raw.units, 'delta.units', cloneReviewUnitSummary)
    const removedUnitIds =
      raw.removedUnitIds === undefined
        ? undefined
        : cloneIdList(raw.removedUnitIds, 'delta.removedUnitIds')
    const incomingEvidence =
      raw.evidence === undefined
        ? undefined
        : cloneSummaryList(raw.evidence, 'delta.evidence', cloneEvidenceSummary)
    const removedEvidenceIds =
      raw.removedEvidenceIds === undefined
        ? undefined
        : cloneIdList(raw.removedEvidenceIds, 'delta.removedEvidenceIds')
    const incomingDueRows =
      raw.dueRows === undefined
        ? undefined
        : cloneSummaryList(raw.dueRows, 'delta.dueRows', cloneDueRowSummary)
    const removedDueRowIds =
      raw.removedDueRowIds === undefined
        ? undefined
        : cloneIdList(raw.removedDueRowIds, 'delta.removedDueRowIds')
    const incomingTurns =
      raw.turns === undefined
        ? undefined
        : cloneSummaryList(raw.turns, 'delta.turns', cloneTurnSummary)
    const removedTurnSessions =
      raw.removedTurnSessions === undefined
        ? undefined
        : cloneIdList(raw.removedTurnSessions, 'delta.removedTurnSessions')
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
    let definitionsRevision =
      definitionsRevisionField ??
      (incomingDefinitionsState !== undefined
        ? incomingDefinitionsState.revision
        : current.definitionsRevision)
    if (
      definitionsRevision === '' &&
      incomingDefinitions !== undefined &&
      incomingDefinitions.length > 0
    ) {
      definitionsRevision = incomingDefinitions[0]?.revision ?? ''
    }
    if (incomingDefinitions !== undefined && definitionsRevision !== '') {
      for (const summary of incomingDefinitions) {
        if (summary.revision !== definitionsRevision) return false
      }
    }
    const storeRevision = storeRevisionField ?? current.storeRevision
    const definitionsChanged = definitionsRevision !== current.definitionsRevision
    const storeChanged = storeRevision !== current.storeRevision
    const catalogUnavailable =
      incomingDefinitionsState !== undefined &&
      incomingDefinitionsState.state !== 'ready' &&
      incomingDefinitionsState.state !== 'empty'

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

    const needsReadModel =
      epochAdvanced ||
      definitionsChanged ||
      storeChanged ||
      catalogUnavailable ||
      incomingDefinitions !== undefined ||
      removedDefinitionIds !== undefined ||
      incomingRuns !== undefined ||
      removedRunIds !== undefined ||
      incomingReviews !== undefined ||
      removedReviewIds !== undefined ||
      incomingUnits !== undefined ||
      removedUnitIds !== undefined ||
      incomingEvidence !== undefined ||
      removedEvidenceIds !== undefined ||
      incomingDueRows !== undefined ||
      removedDueRowIds !== undefined ||
      incomingTurns !== undefined ||
      removedTurnSessions !== undefined
    let readModel = current.readModel
    if (needsReadModel) {
      const draft = createReadModelDraft(epochAdvanced ? EMPTY_READ_MODEL : current.readModel)
      if (!epochAdvanced) {
        if (definitionsChanged) clearDefinitions(draft)
        if (storeChanged) clearStoreReadModel(draft)
      }
      for (const id of removedDefinitionIds ?? []) removeDefinition(draft, id)
      for (const summary of incomingDefinitions ?? []) {
        upsertDefinition(draft, summary, this.maxDefinitions)
      }
      for (const id of removedRunIds ?? []) removeRun(draft, id)
      for (const summary of incomingRuns ?? []) upsertRun(draft, summary, this.maxRuns)
      for (const id of removedReviewIds ?? []) removeReview(draft, id)
      for (const summary of incomingReviews ?? []) upsertReview(draft, summary, this.maxReviews)
      for (const id of removedUnitIds ?? []) removeUnit(draft, id)
      for (const summary of incomingUnits ?? []) upsertUnit(draft, summary, this.maxUnits)
      for (const id of removedEvidenceIds ?? []) removeEvidence(draft, id)
      for (const summary of incomingEvidence ?? []) {
        upsertEvidence(draft, summary, this.maxEvidence)
      }
      for (const id of removedDueRowIds ?? []) draft.dueRows.delete(id)
      for (const summary of incomingDueRows ?? []) {
        upsertDueRow(draft, summary, this.maxDueRows)
      }
      for (const sessionId of removedTurnSessions ?? []) draft.turns.delete(sessionId)
      for (const summary of incomingTurns ?? []) upsertTurn(draft, summary, this.maxTurns)
      if (catalogUnavailable) clearDefinitions(draft)
      readModel = freezeReadModel(draft)
    }
    const evaluatedThrough = epochAdvanced
      ? (evaluatedThroughField ?? 0)
      : Math.max(current.evaluatedThrough, evaluatedThroughField ?? current.evaluatedThrough)

    const next: WorkspaceProjection = Object.freeze({
      workspaceId,
      runtimeEpoch,
      generation: Math.max(current.generation + 1, declaredGeneration ?? 0),
      definitionsRevision,
      storeRevision,
      definitionsState,
      decisions,
      poisonedEventIds: poisoned,
      unresolvedEventIds: poisoned,
      leases,
      invalidatedScopes,
      unresolvedOverflow,
      evaluatedThrough,
      readModel,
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
      evaluatedThrough: epochAdvanced ? 0 : current.evaluatedThrough,
      readModel: epochAdvanced ? EMPTY_READ_MODEL : current.readModel,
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
    let readModel = current.readModel
    if (nextState.state !== 'ready' && nextState.state !== 'empty') {
      decisions.clear()
      readModel = clearDefinitionsFrom(readModel)
    } else {
      if (nextState.revision !== current.definitionsRevision) {
        readModel = clearDefinitionsFrom(readModel)
      }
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
      readModel,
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

  definitionsRevision(workspaceId: string): string {
    return this.states.get(workspaceId)?.definitionsRevision ?? ''
  }

  definitionSummary(
    workspaceId: string,
    definitionId: string,
  ): CompiledDefinitionSummary | undefined {
    return this.states.get(workspaceId)?.readModel.definitions.get(definitionId)
  }

  definitionsByTrigger(workspaceId: string, trigger: string): readonly CompiledDefinitionSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.definitionIdsByTrigger.get(trigger), model.definitions)
  }

  runSummary(workspaceId: string, runId: string): RunSummary | undefined {
    return this.states.get(workspaceId)?.readModel.runs.get(runId)
  }

  runsBySession(workspaceId: string, sessionId: string): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.runIdsBySession.get(sessionId), model.runs)
  }

  runsByChange(workspaceId: string, changeId: string): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.runIdsByChange.get(changeId), model.runs)
  }

  runsByTrigger(workspaceId: string, trigger: string): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.runIdsByTrigger.get(trigger), model.runs)
  }

  runsByStatus(workspaceId: string, status: RunSummaryStatus): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.runIdsByStatus.get(status), model.runs)
  }

  activeRuns(workspaceId: string): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.activeRunIds, model.runs)
  }

  dueRuns(workspaceId: string): readonly RunSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.dueRunIds, model.runs)
  }

  dueRow(workspaceId: string, rowId: string): DueRowSummary | undefined {
    return this.states.get(workspaceId)?.readModel.dueRows.get(rowId)
  }

  dueRows(workspaceId: string): readonly DueRowSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return Object.freeze([...model.dueRows.values()])
  }

  reviewSummary(workspaceId: string, reviewId: string): ReviewSummary | undefined {
    return this.states.get(workspaceId)?.readModel.reviews.get(reviewId)
  }

  reviewForUnit(workspaceId: string, unitId: string): readonly ReviewSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.reviewIdsByUnit.get(unitId), model.reviews)
  }

  reviewsByChange(workspaceId: string, changeId: string): readonly ReviewSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.reviewIdsByChange.get(changeId), model.reviews)
  }

  reviewUnit(workspaceId: string, unitId: string): ReviewUnitSummary | undefined {
    return this.states.get(workspaceId)?.readModel.units.get(unitId)
  }

  unitsByChange(workspaceId: string, changeId: string): readonly ReviewUnitSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.unitIdsByChange.get(changeId), model.units)
  }

  evidenceSummary(workspaceId: string, evidenceId: string): EvidenceSummary | undefined {
    return this.states.get(workspaceId)?.readModel.evidence.get(evidenceId)
  }

  evidenceForUnit(workspaceId: string, unitId: string): readonly EvidenceSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.evidenceIdsByUnit.get(unitId), model.evidence)
  }

  evidenceByChange(workspaceId: string, changeId: string): readonly EvidenceSummary[] {
    const model = this.states.get(workspaceId)?.readModel
    if (model === undefined) return EMPTY_READ_LIST
    return collectSummaries(model.evidenceIdsByChange.get(changeId), model.evidence)
  }

  turnSummary(workspaceId: string, sessionId: string): TurnSummary | undefined {
    return this.states.get(workspaceId)?.readModel.turns.get(sessionId)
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
    evaluatedThrough: 0,
    readModel: EMPTY_READ_MODEL,
  })
}

const EMPTY_READ_LIST: readonly never[] = Object.freeze([])

interface MutableReadModel {
  definitions: Map<string, CompiledDefinitionSummary>
  definitionIdsByTrigger: Map<string, ReadonlySet<string>>
  runs: Map<string, RunSummary>
  runIdsBySession: Map<string, ReadonlySet<string>>
  runIdsByChange: Map<string, ReadonlySet<string>>
  runIdsByTrigger: Map<string, ReadonlySet<string>>
  runIdsByStatus: Map<string, ReadonlySet<string>>
  activeRunIds: Set<string>
  dueRunIds: Set<string>
  reviews: Map<string, ReviewSummary>
  reviewIdsByUnit: Map<string, ReadonlySet<string>>
  reviewIdsByChange: Map<string, ReadonlySet<string>>
  units: Map<string, ReviewUnitSummary>
  unitIdsByChange: Map<string, ReadonlySet<string>>
  evidence: Map<string, EvidenceSummary>
  evidenceIdsByUnit: Map<string, ReadonlySet<string>>
  evidenceIdsByChange: Map<string, ReadonlySet<string>>
  dueRows: Map<string, DueRowSummary>
  turns: Map<string, TurnSummary>
}

const EMPTY_READ_MODEL: PreparedReadModel = Object.freeze({
  definitions: new Map<string, CompiledDefinitionSummary>(),
  definitionIdsByTrigger: new Map<string, ReadonlySet<string>>(),
  runs: new Map<string, RunSummary>(),
  runIdsBySession: new Map<string, ReadonlySet<string>>(),
  runIdsByChange: new Map<string, ReadonlySet<string>>(),
  runIdsByTrigger: new Map<string, ReadonlySet<string>>(),
  runIdsByStatus: new Map<string, ReadonlySet<string>>(),
  activeRunIds: new Set<string>(),
  dueRunIds: new Set<string>(),
  reviews: new Map<string, ReviewSummary>(),
  reviewIdsByUnit: new Map<string, ReadonlySet<string>>(),
  reviewIdsByChange: new Map<string, ReadonlySet<string>>(),
  units: new Map<string, ReviewUnitSummary>(),
  unitIdsByChange: new Map<string, ReadonlySet<string>>(),
  evidence: new Map<string, EvidenceSummary>(),
  evidenceIdsByUnit: new Map<string, ReadonlySet<string>>(),
  evidenceIdsByChange: new Map<string, ReadonlySet<string>>(),
  dueRows: new Map<string, DueRowSummary>(),
  turns: new Map<string, TurnSummary>(),
})

/**
 * Shallow-copies the index maps; inner sets are copied on write by addIndex/removeIndex,
 * so untouched buckets are shared and a delta never copies full history.
 */
function createReadModelDraft(model: PreparedReadModel): MutableReadModel {
  return {
    definitions: new Map(model.definitions),
    definitionIdsByTrigger: new Map(model.definitionIdsByTrigger),
    runs: new Map(model.runs),
    runIdsBySession: new Map(model.runIdsBySession),
    runIdsByChange: new Map(model.runIdsByChange),
    runIdsByTrigger: new Map(model.runIdsByTrigger),
    runIdsByStatus: new Map(model.runIdsByStatus),
    activeRunIds: new Set(model.activeRunIds),
    dueRunIds: new Set(model.dueRunIds),
    reviews: new Map(model.reviews),
    reviewIdsByUnit: new Map(model.reviewIdsByUnit),
    reviewIdsByChange: new Map(model.reviewIdsByChange),
    units: new Map(model.units),
    unitIdsByChange: new Map(model.unitIdsByChange),
    evidence: new Map(model.evidence),
    evidenceIdsByUnit: new Map(model.evidenceIdsByUnit),
    evidenceIdsByChange: new Map(model.evidenceIdsByChange),
    dueRows: new Map(model.dueRows),
    turns: new Map(model.turns),
  }
}

function freezeReadModel(draft: MutableReadModel): PreparedReadModel {
  return Object.freeze({ ...draft })
}

function clearDefinitions(draft: MutableReadModel): void {
  draft.definitions.clear()
  draft.definitionIdsByTrigger.clear()
}

function clearStoreReadModel(draft: MutableReadModel): void {
  draft.runs.clear()
  draft.runIdsBySession.clear()
  draft.runIdsByChange.clear()
  draft.runIdsByTrigger.clear()
  draft.runIdsByStatus.clear()
  draft.activeRunIds.clear()
  draft.dueRunIds.clear()
  draft.reviews.clear()
  draft.reviewIdsByUnit.clear()
  draft.reviewIdsByChange.clear()
  draft.units.clear()
  draft.unitIdsByChange.clear()
  draft.evidence.clear()
  draft.evidenceIdsByUnit.clear()
  draft.evidenceIdsByChange.clear()
  draft.dueRows.clear()
}

function clearDefinitionsFrom(model: PreparedReadModel): PreparedReadModel {
  const draft = createReadModelDraft(model)
  clearDefinitions(draft)
  return freezeReadModel(draft)
}

function addIndex(
  index: Map<string, ReadonlySet<string>>,
  key: string | undefined,
  id: string,
): void {
  if (key === undefined) return
  const next = new Set<string>(index.get(key) ?? [])
  next.add(id)
  index.set(key, next)
}

function removeIndex(
  index: Map<string, ReadonlySet<string>>,
  key: string | undefined,
  id: string,
): void {
  if (key === undefined) return
  const existing = index.get(key)
  if (existing === undefined || !existing.has(id)) return
  const next = new Set<string>(existing)
  next.delete(id)
  if (next.size === 0) index.delete(key)
  else index.set(key, next)
}

function collectSummaries<T>(
  ids: ReadonlySet<string> | undefined,
  entries: ReadonlyMap<string, T>,
): readonly T[] {
  if (ids === undefined || ids.size === 0) return EMPTY_READ_LIST
  const collected: T[] = []
  for (const id of ids) {
    const entry = entries.get(id)
    if (entry !== undefined) collected.push(entry)
  }
  return Object.freeze(collected)
}

function definitionTriggers(summary: CompiledDefinitionSummary): ReadonlySet<string> {
  const triggers = new Set(summary.triggers ?? [])
  if (summary.trigger !== undefined) triggers.add(summary.trigger)
  return triggers
}

function removeDefinition(draft: MutableReadModel, id: string): void {
  const existing = draft.definitions.get(id)
  if (existing === undefined) return
  for (const trigger of definitionTriggers(existing)) {
    removeIndex(draft.definitionIdsByTrigger, trigger, id)
  }
  draft.definitions.delete(id)
}

function upsertDefinition(
  draft: MutableReadModel,
  summary: CompiledDefinitionSummary,
  limit: number,
): void {
  removeDefinition(draft, summary.id)
  draft.definitions.set(summary.id, summary)
  for (const trigger of definitionTriggers(summary)) {
    addIndex(draft.definitionIdsByTrigger, trigger, summary.id)
  }
  while (draft.definitions.size > limit) {
    const first = draft.definitions.keys().next().value
    if (first === undefined) return
    removeDefinition(draft, first)
  }
}

function removeRun(draft: MutableReadModel, id: string): void {
  const existing = draft.runs.get(id)
  if (existing === undefined) return
  removeIndex(draft.runIdsBySession, existing.sessionId, id)
  removeIndex(draft.runIdsByChange, existing.changeId, id)
  removeIndex(draft.runIdsByTrigger, existing.trigger, id)
  removeIndex(draft.runIdsByStatus, existing.status, id)
  if (existing.active) draft.activeRunIds.delete(id)
  if (existing.due) draft.dueRunIds.delete(id)
  draft.runs.delete(id)
}

function upsertRun(draft: MutableReadModel, summary: RunSummary, limit: number): void {
  removeRun(draft, summary.runId)
  draft.runs.set(summary.runId, summary)
  addIndex(draft.runIdsBySession, summary.sessionId, summary.runId)
  addIndex(draft.runIdsByChange, summary.changeId, summary.runId)
  addIndex(draft.runIdsByTrigger, summary.trigger, summary.runId)
  addIndex(draft.runIdsByStatus, summary.status, summary.runId)
  if (summary.active) draft.activeRunIds.add(summary.runId)
  if (summary.due) draft.dueRunIds.add(summary.runId)
  while (draft.runs.size > limit) {
    const first = draft.runs.keys().next().value
    if (first === undefined) return
    removeRun(draft, first)
  }
}

function removeReview(draft: MutableReadModel, id: string): void {
  const existing = draft.reviews.get(id)
  if (existing === undefined) return
  removeIndex(draft.reviewIdsByUnit, existing.unitId, id)
  removeIndex(draft.reviewIdsByChange, existing.changeId, id)
  draft.reviews.delete(id)
}

function upsertReview(draft: MutableReadModel, summary: ReviewSummary, limit: number): void {
  removeReview(draft, summary.reviewId)
  draft.reviews.set(summary.reviewId, summary)
  addIndex(draft.reviewIdsByUnit, summary.unitId, summary.reviewId)
  addIndex(draft.reviewIdsByChange, summary.changeId, summary.reviewId)
  while (draft.reviews.size > limit) {
    const first = draft.reviews.keys().next().value
    if (first === undefined) return
    removeReview(draft, first)
  }
}

function removeUnit(draft: MutableReadModel, id: string): void {
  const existing = draft.units.get(id)
  if (existing === undefined) return
  removeIndex(draft.unitIdsByChange, existing.changeId, id)
  draft.units.delete(id)
}

function upsertUnit(draft: MutableReadModel, summary: ReviewUnitSummary, limit: number): void {
  removeUnit(draft, summary.unitId)
  draft.units.set(summary.unitId, summary)
  addIndex(draft.unitIdsByChange, summary.changeId, summary.unitId)
  while (draft.units.size > limit) {
    const first = draft.units.keys().next().value
    if (first === undefined) return
    removeUnit(draft, first)
  }
}

function removeEvidence(draft: MutableReadModel, id: string): void {
  const existing = draft.evidence.get(id)
  if (existing === undefined) return
  removeIndex(draft.evidenceIdsByUnit, existing.unitId, id)
  removeIndex(draft.evidenceIdsByChange, existing.changeId, id)
  draft.evidence.delete(id)
}

function upsertEvidence(draft: MutableReadModel, summary: EvidenceSummary, limit: number): void {
  removeEvidence(draft, summary.evidenceId)
  draft.evidence.set(summary.evidenceId, summary)
  addIndex(draft.evidenceIdsByUnit, summary.unitId, summary.evidenceId)
  addIndex(draft.evidenceIdsByChange, summary.changeId, summary.evidenceId)
  while (draft.evidence.size > limit) {
    const first = draft.evidence.keys().next().value
    if (first === undefined) return
    removeEvidence(draft, first)
  }
}

function upsertDueRow(draft: MutableReadModel, summary: DueRowSummary, limit: number): void {
  draft.dueRows.delete(summary.id)
  draft.dueRows.set(summary.id, summary)
  while (draft.dueRows.size > limit) {
    const first = draft.dueRows.keys().next().value
    if (first === undefined) return
    draft.dueRows.delete(first)
  }
}

function upsertTurn(draft: MutableReadModel, summary: TurnSummary, limit: number): void {
  draft.turns.delete(summary.sessionId)
  draft.turns.set(summary.sessionId, summary)
  while (draft.turns.size > limit) {
    const first = draft.turns.keys().next().value
    if (first === undefined) return
    draft.turns.delete(first)
  }
}

const PREPARED_DELTA_FIELDS = [
  'generation',
  'evaluatedThrough',
  'definitions',
  'removedDefinitionIds',
  'runs',
  'removedRunIds',
  'reviews',
  'removedReviewIds',
  'units',
  'removedUnitIds',
  'evidence',
  'removedEvidenceIds',
  'dueRows',
  'removedDueRowIds',
  'turns',
  'removedTurnSessions',
] as const

function hasPreparedDeltaFields(raw: Record<string, unknown>): boolean {
  return PREPARED_DELTA_FIELDS.some((field) => raw[field] !== undefined)
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`)
  }
  return value as Record<string, unknown>
}

function nonNegativeIntegerField(value: unknown, name: string): number {
  if (!nonNegativeInteger(value)) {
    throw new TypeError(`${name} must be a non-negative integer`)
  }
  return value
}

function finiteNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`)
  }
  return value
}

function optionalFiniteNumber(value: unknown, name: string): number | undefined {
  return value === undefined ? undefined : finiteNumber(value, name)
}

function optionalNonNegativeInteger(value: unknown, name: string): number | undefined {
  return value === undefined ? undefined : nonNegativeIntegerField(value, name)
}

function booleanField(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean`)
  return value
}

function optionalBoundedString(
  value: unknown,
  name: string,
  allowEmpty: boolean,
): string | undefined {
  return value === undefined ? undefined : assertBoundedString(value, name, allowEmpty)
}

function optionalBoundedStringList(value: unknown, name: string): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array`)
  if (value.length > MAX_SUMMARY_LIST_ITEMS) {
    throw new RangeError(`${name} must contain at most ${MAX_SUMMARY_LIST_ITEMS} entries`)
  }
  return Object.freeze(value.map((entry) => assertBoundedString(entry, name, false)))
}

function assertDeltaList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array`)
  if (value.length > MAX_DELTA_ITEMS) {
    throw new RangeError(`${name} must contain at most ${MAX_DELTA_ITEMS} entries`)
  }
  return value
}

function cloneSummaryList<T>(
  value: unknown,
  name: string,
  clone: (entry: unknown) => T,
): readonly T[] {
  return Object.freeze(assertDeltaList(value, name).map(clone))
}

function cloneIdList(value: unknown, name: string): readonly string[] {
  return Object.freeze(
    assertDeltaList(value, name).map((entry) => assertBoundedString(entry, name, false)),
  )
}

function cloneDefinitionSummary(value: unknown): CompiledDefinitionSummary {
  const raw = requireRecord(value, 'definition summary')
  const id = assertBoundedString(raw.id, 'definition.id', false)
  const revision = assertBoundedString(raw.revision, 'definition.revision', false)
  const trigger = optionalBoundedString(raw.trigger, 'definition.trigger', false)
  const triggers = optionalBoundedStringList(raw.triggers, 'definition.triggers')
  const name = optionalBoundedString(raw.name, 'definition.name', true)
  const version = optionalFiniteNumber(raw.version, 'definition.version')
  const stepIds = optionalBoundedStringList(raw.stepIds, 'definition.stepIds')
  const gate = optionalBoundedString(raw.gate, 'definition.gate', false)
  return Object.freeze({
    id,
    revision,
    ...(trigger === undefined ? {} : { trigger }),
    ...(triggers === undefined ? {} : { triggers }),
    ...(name === undefined ? {} : { name }),
    ...(version === undefined ? {} : { version }),
    ...(stepIds === undefined ? {} : { stepIds }),
    ...(gate === undefined ? {} : { gate }),
  })
}

const RUN_SUMMARY_STATUSES = new Set<string>([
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
  'blocked',
  'interrupted',
])

const RUN_PHASES = new Set<string>([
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
])

function cloneRunSummary(value: unknown): RunSummary {
  const raw = requireRecord(value, 'run summary')
  const runId = assertBoundedString(raw.runId, 'run.runId', false)
  const sessionId = optionalBoundedString(raw.sessionId, 'run.sessionId', false)
  const changeId = optionalBoundedString(raw.changeId, 'run.changeId', false)
  const trigger = assertBoundedString(raw.trigger, 'run.trigger', false)
  const definitionId = optionalBoundedString(raw.definitionId, 'run.definitionId', false)
  if (typeof raw.status !== 'string' || !RUN_SUMMARY_STATUSES.has(raw.status)) {
    throw new TypeError('run.status is not supported')
  }
  const status = raw.status as RunSummaryStatus
  if (raw.phase !== undefined && (typeof raw.phase !== 'string' || !RUN_PHASES.has(raw.phase))) {
    throw new TypeError('run.phase is not supported')
  }
  const phase = raw.phase as RunPhase | undefined
  const active = booleanField(raw.active, 'run.active')
  const due = booleanField(raw.due, 'run.due')
  const createdAt = optionalFiniteNumber(raw.createdAt, 'run.createdAt')
  const updatedAt = finiteNumber(raw.updatedAt, 'run.updatedAt')
  const dueAt = optionalFiniteNumber(raw.dueAt, 'run.dueAt')
  const evaluatedThrough = optionalNonNegativeInteger(raw.evaluatedThrough, 'run.evaluatedThrough')
  const changeRevision = optionalBoundedString(raw.changeRevision, 'run.changeRevision', true)
  const evidenceRevision = optionalBoundedString(raw.evidenceRevision, 'run.evidenceRevision', true)
  const nextStep = optionalBoundedString(raw.nextStep, 'run.nextStep', false)
  const reason = optionalBoundedString(raw.reason, 'run.reason', true)
  return Object.freeze({
    runId,
    trigger,
    status,
    active,
    due,
    updatedAt,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(definitionId === undefined ? {} : { definitionId }),
    ...(phase === undefined ? {} : { phase }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
    ...(evaluatedThrough === undefined ? {} : { evaluatedThrough }),
    ...(changeRevision === undefined ? {} : { changeRevision }),
    ...(evidenceRevision === undefined ? {} : { evidenceRevision }),
    ...(nextStep === undefined ? {} : { nextStep }),
    ...(reason === undefined ? {} : { reason }),
  })
}

function cloneReviewSummary(value: unknown): ReviewSummary {
  const raw = requireRecord(value, 'review summary')
  const reviewId = assertBoundedString(raw.reviewId, 'review.reviewId', false)
  const runId = optionalBoundedString(raw.runId, 'review.runId', false)
  const sessionId = optionalBoundedString(raw.sessionId, 'review.sessionId', false)
  const changeId = optionalBoundedString(raw.changeId, 'review.changeId', false)
  const unitId = optionalBoundedString(raw.unitId, 'review.unitId', false)
  const definitionId = optionalBoundedString(raw.definitionId, 'review.definitionId', false)
  const verdict = assertBoundedString(raw.verdict, 'review.verdict', false)
  const current = booleanField(raw.current, 'review.current')
  const updatedAt = finiteNumber(raw.updatedAt, 'review.updatedAt')
  const digest = optionalBoundedString(raw.digest, 'review.digest', true)
  const revision = optionalBoundedString(raw.revision, 'review.revision', true)
  const findings = optionalNonNegativeInteger(raw.findings, 'review.findings')
  return Object.freeze({
    reviewId,
    verdict,
    current,
    updatedAt,
    ...(runId === undefined ? {} : { runId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(unitId === undefined ? {} : { unitId }),
    ...(definitionId === undefined ? {} : { definitionId }),
    ...(digest === undefined ? {} : { digest }),
    ...(revision === undefined ? {} : { revision }),
    ...(findings === undefined ? {} : { findings }),
  })
}

function cloneReviewUnitSummary(value: unknown): ReviewUnitSummary {
  const raw = requireRecord(value, 'review unit summary')
  const unitId = assertBoundedString(raw.unitId, 'unit.unitId', false)
  const unitKey = optionalBoundedString(raw.unitKey, 'unit.unitKey', false)
  const changeId = optionalBoundedString(raw.changeId, 'unit.changeId', false)
  const definitionId = optionalBoundedString(raw.definitionId, 'unit.definitionId', false)
  const label = optionalBoundedString(raw.label, 'unit.label', true)
  const title = optionalBoundedString(raw.title, 'unit.title', true)
  const covered = optionalBoundedStringList(raw.covered, 'unit.covered')
  const missing = optionalBoundedStringList(raw.missing, 'unit.missing')
  const due = booleanField(raw.due, 'unit.due')
  const settled = booleanField(raw.settled, 'unit.settled')
  const updatedAt = finiteNumber(raw.updatedAt, 'unit.updatedAt')
  const reviewId = optionalBoundedString(raw.reviewId, 'unit.reviewId', false)
  return Object.freeze({
    unitId,
    due,
    settled,
    updatedAt,
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(definitionId === undefined ? {} : { definitionId }),
    ...(label === undefined ? {} : { label }),
    ...(title === undefined ? {} : { title }),
    ...(covered === undefined ? {} : { covered }),
    ...(missing === undefined ? {} : { missing }),
    ...(reviewId === undefined ? {} : { reviewId }),
  })
}

function cloneEvidenceSummary(value: unknown): EvidenceSummary {
  const raw = requireRecord(value, 'evidence summary')
  const evidenceId = assertBoundedString(raw.evidenceId, 'evidence.evidenceId', false)
  const runId = optionalBoundedString(raw.runId, 'evidence.runId', false)
  const reviewId = optionalBoundedString(raw.reviewId, 'evidence.reviewId', false)
  const changeId = optionalBoundedString(raw.changeId, 'evidence.changeId', false)
  const unitId = optionalBoundedString(raw.unitId, 'evidence.unitId', false)
  const kind = optionalBoundedString(raw.kind, 'evidence.kind', false)
  const verdict = optionalBoundedString(raw.verdict, 'evidence.verdict', true)
  const revision = optionalBoundedString(raw.revision, 'evidence.revision', true)
  const digest = optionalBoundedString(raw.digest, 'evidence.digest', true)
  const current = booleanField(raw.current, 'evidence.current')
  const at = finiteNumber(raw.at, 'evidence.at')
  const path = optionalBoundedString(raw.path, 'evidence.path', false)
  return Object.freeze({
    evidenceId,
    current,
    at,
    ...(runId === undefined ? {} : { runId }),
    ...(reviewId === undefined ? {} : { reviewId }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(unitId === undefined ? {} : { unitId }),
    ...(kind === undefined ? {} : { kind }),
    ...(verdict === undefined ? {} : { verdict }),
    ...(revision === undefined ? {} : { revision }),
    ...(digest === undefined ? {} : { digest }),
    ...(path === undefined ? {} : { path }),
  })
}

function cloneDueRowSummary(value: unknown): DueRowSummary {
  const raw = requireRecord(value, 'due row summary')
  const id = assertBoundedString(raw.id, 'dueRow.id', false)
  const runId = optionalBoundedString(raw.runId, 'dueRow.runId', false)
  const sessionId = optionalBoundedString(raw.sessionId, 'dueRow.sessionId', false)
  const changeId = optionalBoundedString(raw.changeId, 'dueRow.changeId', false)
  const unitId = optionalBoundedString(raw.unitId, 'dueRow.unitId', false)
  const unitKey = optionalBoundedString(raw.unitKey, 'dueRow.unitKey', false)
  const definitionId = optionalBoundedString(raw.definitionId, 'dueRow.definitionId', false)
  const label = optionalBoundedString(raw.label, 'dueRow.label', true)
  const title = optionalBoundedString(raw.title, 'dueRow.title', true)
  const command = optionalBoundedString(raw.command, 'dueRow.command', true)
  const covered = optionalBoundedStringList(raw.covered, 'dueRow.covered')
  const dueAt = optionalFiniteNumber(raw.dueAt, 'dueRow.dueAt')
  return Object.freeze({
    id,
    ...(runId === undefined ? {} : { runId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(unitId === undefined ? {} : { unitId }),
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(definitionId === undefined ? {} : { definitionId }),
    ...(label === undefined ? {} : { label }),
    ...(title === undefined ? {} : { title }),
    ...(command === undefined ? {} : { command }),
    ...(covered === undefined ? {} : { covered }),
    ...(dueAt === undefined ? {} : { dueAt }),
  })
}

const TURN_SUMMARY_STATES = new Set<string>([
  'idle',
  'active',
  'stopping',
  'stopped',
  'completed',
  'failed',
])

function cloneTurnSummary(value: unknown): TurnSummary {
  const raw = requireRecord(value, 'turn summary')
  const sessionId = assertBoundedString(raw.sessionId, 'turn.sessionId', false)
  const turnId = optionalBoundedString(raw.turnId, 'turn.turnId', false)
  const stepId = optionalBoundedString(raw.stepId, 'turn.stepId', false)
  if (typeof raw.state !== 'string' || !TURN_SUMMARY_STATES.has(raw.state)) {
    throw new TypeError('turn.state is not supported')
  }
  const state = raw.state as TurnSummaryState
  const generation = nonNegativeIntegerField(raw.generation, 'turn.generation')
  const evaluatedThrough = nonNegativeIntegerField(raw.evaluatedThrough, 'turn.evaluatedThrough')
  const updatedAt = finiteNumber(raw.updatedAt, 'turn.updatedAt')
  const activeRunId = optionalBoundedString(raw.activeRunId, 'turn.activeRunId', false)
  const pendingDueCount = optionalNonNegativeInteger(raw.pendingDueCount, 'turn.pendingDueCount')
  const reason = optionalBoundedString(raw.reason, 'turn.reason', true)
  return Object.freeze({
    sessionId,
    state,
    generation,
    evaluatedThrough,
    updatedAt,
    ...(turnId === undefined ? {} : { turnId }),
    ...(stepId === undefined ? {} : { stepId }),
    ...(activeRunId === undefined ? {} : { activeRunId }),
    ...(pendingDueCount === undefined ? {} : { pendingDueCount }),
    ...(reason === undefined ? {} : { reason }),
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
