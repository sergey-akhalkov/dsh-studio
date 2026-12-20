import { describe, expect, it } from 'vitest'
import type {
  DecisionBoundaries,
  GateRequest,
  PreparedDecision,
  RuntimeLease,
} from '../../src/host/runtime/contracts.ts'
import {
  type CompiledDefinitionSummary,
  type DueRowSummary,
  type EvidenceSummary,
  type ProjectionChange,
  ProjectionStore,
  type ProjectionStoreOptions,
  type ReviewSummary,
  type ReviewUnitSummary,
  type RunSummary,
  type TurnSummary,
} from '../../src/host/runtime/projections.ts'

const boundaries: DecisionBoundaries = {
  runtimeEpoch: 2,
  workspaceGeneration: 4,
  definitionsRevision: 'defs-1',
  storeRevision: 'store-1',
  changeRevision: 'change-1',
  evidenceRevision: 'evidence-1',
  ownerFrontier: 9,
  evaluatedThrough: 12,
}

function decision(overrides: Partial<PreparedDecision> = {}): PreparedDecision {
  return {
    scopeId: 'scope-1',
    operation: 'workflows-start',
    verdict: 'ALLOW',
    reason: 'ready',
    boundaries,
    operationFingerprint: 'op-1',
    expiresAt: 200,
    authorizationId: 'auth-1',
    ...overrides,
  }
}

function request(overrides: Partial<GateRequest> = {}): GateRequest {
  return {
    scopeId: 'scope-1',
    operation: 'workflows-start',
    operationFingerprint: 'op-1',
    boundaries,
    now: 100,
    ...overrides,
  }
}

function definitionSummary(
  id: string,
  overrides: Partial<CompiledDefinitionSummary> = {},
): CompiledDefinitionSummary {
  return { id, revision: 'defs-1', trigger: 'turn.stopping', ...overrides }
}

function runSummary(runId: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    runId,
    trigger: 'turn.stopping',
    status: 'running',
    active: true,
    due: false,
    updatedAt: 100,
    ...overrides,
  }
}

function reviewSummary(reviewId: string, overrides: Partial<ReviewSummary> = {}): ReviewSummary {
  return { reviewId, verdict: 'PASS', current: true, updatedAt: 100, ...overrides }
}

function unitSummary(
  unitId: string,
  overrides: Partial<ReviewUnitSummary> = {},
): ReviewUnitSummary {
  return { unitId, due: false, settled: false, updatedAt: 100, ...overrides }
}

function evidenceSummary(
  evidenceId: string,
  overrides: Partial<EvidenceSummary> = {},
): EvidenceSummary {
  return { evidenceId, current: true, at: 100, ...overrides }
}

function turnSummary(sessionId: string, overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
    sessionId,
    state: 'active',
    generation: 1,
    evaluatedThrough: 1,
    updatedAt: 100,
    ...overrides,
  }
}

function baseStore(options?: ProjectionStoreOptions): ProjectionStore {
  const store = new ProjectionStore(options)
  expect(
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: { state: 'ready', revision: 'defs-1' },
    }),
  ).toBe(true)
  return store
}

function fixtures() {
  const definitions = [
    definitionSummary('task-review', {
      triggers: ['task.review', 'turn.stopping'],
      name: 'Task review',
      version: 1,
      gate: 'review',
    }),
    definitionSummary('verify', { trigger: 'tool.result' }),
  ]
  const runs = [
    runSummary('run-1', {
      sessionId: 'session-a',
      changeId: 'change-1',
      definitionId: 'task-review',
      phase: 'running',
      createdAt: 90,
    }),
    runSummary('run-2', {
      sessionId: 'session-a',
      changeId: 'change-1',
      definitionId: 'task-review',
      status: 'completed',
      phase: 'completed',
      active: false,
      due: true,
      createdAt: 90,
      updatedAt: 110,
      dueAt: 120,
    }),
    runSummary('run-3', {
      sessionId: 'session-b',
      changeId: 'change-2',
      trigger: 'intent',
      definitionId: 'verify',
      status: 'admitted',
      phase: 'admitted',
      active: true,
      due: true,
      updatedAt: 120,
    }),
    runSummary('run-4', {
      sessionId: 'session-b',
      changeId: 'change-2',
      trigger: 'intent',
      definitionId: 'verify',
      status: 'failed',
      active: false,
      due: false,
      updatedAt: 130,
      reason: 'boom',
    }),
  ]
  const reviews = [
    reviewSummary('review-1', {
      runId: 'run-2',
      sessionId: 'session-a',
      changeId: 'change-1',
      unitId: 'unit-1',
      definitionId: 'task-review',
      verdict: 'PASS',
      current: true,
      updatedAt: 110,
      digest: 'digest-1',
      revision: 'change-1',
      findings: 0,
    }),
    reviewSummary('review-2', {
      unitId: 'unit-1',
      changeId: 'change-1',
      verdict: 'FINDINGS',
      current: false,
      updatedAt: 105,
      findings: 2,
    }),
    reviewSummary('review-3', {
      unitId: 'unit-2',
      changeId: 'change-2',
      verdict: 'ERROR',
      updatedAt: 130,
    }),
  ]
  const units = [
    unitSummary('unit-1', {
      unitKey: 'task:1',
      changeId: 'change-1',
      definitionId: 'task-review',
      label: 'Task 1',
      covered: ['1'],
      missing: [],
      settled: true,
      updatedAt: 110,
      reviewId: 'review-1',
    }),
    unitSummary('unit-2', {
      unitKey: 'section:a',
      changeId: 'change-2',
      definitionId: 'task-review',
      title: 'Section A',
      covered: [],
      missing: ['2'],
      due: true,
      updatedAt: 120,
    }),
  ]
  const evidence = [
    evidenceSummary('evidence-1', {
      runId: 'run-2',
      reviewId: 'review-1',
      changeId: 'change-1',
      unitId: 'unit-1',
      kind: 'record',
      verdict: 'PASS',
      revision: 'change-1',
      digest: 'digest-1',
      at: 110,
      path: '.dsh/workflows/records/x.json',
    }),
    evidenceSummary('evidence-2', {
      unitId: 'unit-2',
      changeId: 'change-2',
      kind: 'record',
      verdict: 'ERROR',
      current: false,
      at: 130,
    }),
  ]
  const dueRows = [
    {
      id: 'unit-2',
      sessionId: 'session-b',
      changeId: 'change-2',
      unitId: 'unit-2',
      unitKey: 'section:a',
      definitionId: 'task-review',
      label: 'Section A',
      command: 'workflows start ...',
      covered: ['2'],
      dueAt: 120,
    },
    {
      id: 'run-2:due',
      runId: 'run-2',
      sessionId: 'session-a',
      changeId: 'change-1',
      dueAt: 120,
    },
  ] satisfies readonly DueRowSummary[]
  const turns = [
    turnSummary('session-a', {
      turnId: 'turn-1',
      stepId: 'step-2',
      generation: 4,
      evaluatedThrough: 12,
      activeRunId: 'run-1',
      pendingDueCount: 1,
    }),
    turnSummary('session-b', {
      state: 'stopping',
      generation: 5,
      evaluatedThrough: 15,
      updatedAt: 120,
      pendingDueCount: 0,
      reason: 'closing',
    }),
  ]
  return { definitions, runs, reviews, units, evidence, dueRows, turns }
}

function seedStore(options?: ProjectionStoreOptions) {
  const store = baseStore(options)
  const changes: ProjectionChange[] = []
  store.subscribe((change) => changes.push(change))
  const data = fixtures()
  expect(
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      generation: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      evaluatedThrough: 12,
      ...data,
    }),
  ).toBe(true)
  return { store, changes, data }
}

describe('ProjectionStore prepared read model', () => {
  it('publishes compact definitions, runs, reviews, units, evidence, due rows and turns into indexes', () => {
    const { store, changes, data } = seedStore()
    const [d1, d2] = data.definitions
    const [r1, r2, r3, r4] = data.runs
    const [rev1, rev2, rev3] = data.reviews
    const [u1, u2] = data.units
    const [e1, e2] = data.evidence
    const [row1, row2] = data.dueRows
    const [t1, t2] = data.turns

    expect(store.definitionsRevision('ws')).toBe('defs-1')
    expect(store.definitionSummary('ws', 'task-review')).toEqual(d1)
    expect(store.definitionSummary('ws', 'verify')).toEqual(d2)
    expect(store.definitionSummary('ws', 'missing')).toBeUndefined()
    expect(store.definitionsByTrigger('ws', 'task.review').map((d) => d.id)).toEqual([
      'task-review',
    ])
    expect(store.definitionsByTrigger('ws', 'turn.stopping').map((d) => d.id)).toEqual([
      'task-review',
    ])
    expect(store.definitionsByTrigger('ws', 'tool.result').map((d) => d.id)).toEqual(['verify'])
    expect(store.definitionsByTrigger('ws', 'missing')).toEqual([])

    expect(store.runSummary('ws', 'run-1')).toEqual(r1)
    expect(store.runSummary('ws', 'run-2')).toEqual(r2)
    expect(store.runSummary('ws', 'run-3')).toEqual(r3)
    expect(store.runSummary('ws', 'run-4')).toEqual(r4)
    expect(store.runSummary('ws', 'missing')).toBeUndefined()
    expect(store.runsBySession('ws', 'session-a').map((r) => r.runId)).toEqual(['run-1', 'run-2'])
    expect(store.runsBySession('ws', 'session-b').map((r) => r.runId)).toEqual(['run-3', 'run-4'])
    expect(store.runsByChange('ws', 'change-1').map((r) => r.runId)).toEqual(['run-1', 'run-2'])
    expect(store.runsByChange('ws', 'change-2').map((r) => r.runId)).toEqual(['run-3', 'run-4'])
    expect(store.runsByTrigger('ws', 'turn.stopping').map((r) => r.runId)).toEqual([
      'run-1',
      'run-2',
    ])
    expect(store.runsByTrigger('ws', 'intent').map((r) => r.runId)).toEqual(['run-3', 'run-4'])
    expect(store.runsByStatus('ws', 'running').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsByStatus('ws', 'completed').map((r) => r.runId)).toEqual(['run-2'])
    expect(store.runsByStatus('ws', 'admitted').map((r) => r.runId)).toEqual(['run-3'])
    expect(store.runsByStatus('ws', 'failed').map((r) => r.runId)).toEqual(['run-4'])
    expect(store.activeRuns('ws').map((r) => r.runId)).toEqual(['run-1', 'run-3'])
    expect(store.dueRuns('ws').map((r) => r.runId)).toEqual(['run-2', 'run-3'])

    expect(store.reviewSummary('ws', 'review-1')).toEqual(rev1)
    expect(store.reviewSummary('ws', 'review-2')).toEqual(rev2)
    expect(store.reviewSummary('ws', 'review-3')).toEqual(rev3)
    expect(store.reviewForUnit('ws', 'unit-1').map((r) => r.reviewId)).toEqual([
      'review-1',
      'review-2',
    ])
    expect(store.reviewForUnit('ws', 'unit-2').map((r) => r.reviewId)).toEqual(['review-3'])
    expect(store.reviewForUnit('ws', 'missing')).toEqual([])
    expect(store.reviewsByChange('ws', 'change-1').map((r) => r.reviewId)).toEqual([
      'review-1',
      'review-2',
    ])
    expect(store.reviewUnit('ws', 'unit-1')).toEqual(u1)
    expect(store.reviewUnit('ws', 'unit-2')).toEqual(u2)
    expect(store.unitsByChange('ws', 'change-2').map((u) => u.unitId)).toEqual(['unit-2'])

    expect(store.evidenceSummary('ws', 'evidence-1')).toEqual(e1)
    expect(store.evidenceSummary('ws', 'evidence-2')).toEqual(e2)
    expect(store.evidenceForUnit('ws', 'unit-1').map((e) => e.evidenceId)).toEqual(['evidence-1'])
    expect(store.evidenceByChange('ws', 'change-2').map((e) => e.evidenceId)).toEqual([
      'evidence-2',
    ])
    expect(store.dueRow('ws', 'unit-2')).toEqual(row1)
    expect(store.dueRow('ws', 'run-2:due')).toEqual(row2)
    expect(store.dueRows('ws').map((row) => row.id)).toEqual(['unit-2', 'run-2:due'])
    expect(store.dueRow('ws', 'missing')).toBeUndefined()

    expect(store.turnSummary('ws', 'session-a')).toEqual(t1)
    expect(store.turnSummary('ws', 'session-b')).toEqual(t2)
    expect(store.turnSummary('ws', 'missing')).toBeUndefined()
    expect(store.runSummary('missing-workspace', 'run-1')).toBeUndefined()
    expect(store.runsBySession('missing-workspace', 'session-a')).toEqual([])
    expect(store.definitionsRevision('missing-workspace')).toBe('')

    const model = changes.at(-1)?.state.readModel
    expect([...(model?.runIdsBySession.get('session-a') ?? [])]).toEqual(['run-1', 'run-2'])
    expect([...(model?.runIdsByChange.get('change-1') ?? [])]).toEqual(['run-1', 'run-2'])
    expect([...(model?.runIdsByTrigger.get('turn.stopping') ?? [])]).toEqual(['run-1', 'run-2'])
    expect([...(model?.runIdsByStatus.get('completed') ?? [])]).toEqual(['run-2'])
    expect([...(model?.reviewIdsByUnit.get('unit-1') ?? [])]).toEqual(['review-1', 'review-2'])
    expect([...(model?.definitionIdsByTrigger.get('tool.result') ?? [])]).toEqual(['verify'])
    expect(Object.isFrozen(store.runsBySession('ws', 'session-a'))).toBe(true)

    const previousSessionA = store.runsBySession('ws', 'session-a')
    const updatedRun2 = runSummary('run-2', {
      sessionId: 'session-c',
      changeId: 'change-3',
      trigger: 'intent',
      definitionId: 'task-review',
      status: 'running',
      phase: 'running',
      active: true,
      due: false,
      updatedAt: 140,
    })
    const updatedDefinition = definitionSummary('verify', { trigger: 'turn.stopping' })
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 3,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        evaluatedThrough: 13,
        runs: [updatedRun2],
        definitions: [updatedDefinition],
      }),
    ).toBe(true)
    expect(changes.at(-1)?.state.generation).toBe(3)
    expect(changes.at(-1)?.state.evaluatedThrough).toBe(13)
    expect(previousSessionA.map((r) => r.runId)).toEqual(['run-1', 'run-2'])
    expect(previousSessionA[1]?.status).toBe('completed')
    expect(store.runsBySession('ws', 'session-a').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsBySession('ws', 'session-c').map((r) => r.runId)).toEqual(['run-2'])
    expect(store.runsByChange('ws', 'change-1').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsByChange('ws', 'change-3').map((r) => r.runId)).toEqual(['run-2'])
    expect(store.runsByTrigger('ws', 'turn.stopping').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsByTrigger('ws', 'intent').map((r) => r.runId)).toEqual([
      'run-3',
      'run-4',
      'run-2',
    ])
    expect(store.runsByStatus('ws', 'completed')).toEqual([])
    expect(store.runsByStatus('ws', 'running').map((r) => r.runId)).toEqual(['run-1', 'run-2'])
    expect(store.activeRuns('ws').map((r) => r.runId)).toEqual(['run-1', 'run-3', 'run-2'])
    expect(store.dueRuns('ws').map((r) => r.runId)).toEqual(['run-3'])
    expect(store.definitionsByTrigger('ws', 'tool.result')).toEqual([])
    expect(store.definitionsByTrigger('ws', 'turn.stopping').map((d) => d.id)).toEqual([
      'task-review',
      'verify',
    ])
  })

  it('removes entries from every index and keeps scope invalidation semantics', () => {
    const { store } = seedStore()
    store.publishDecision('ws', decision())
    expect(store.lookupDecision('ws', request())).toEqual(decision())

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 3,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        removedDefinitionIds: ['verify'],
        removedRunIds: ['run-2', 'run-4'],
        removedReviewIds: ['review-2'],
        removedUnitIds: ['unit-2'],
        removedEvidenceIds: ['evidence-2'],
        removedDueRowIds: ['run-2:due'],
        removedTurnSessions: ['session-b'],
        invalidatedScopes: ['scope-1'],
      }),
    ).toBe(true)

    expect(store.snapshot('ws').invalidatedScopes).toEqual(['scope-1'])
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(store.definitionSummary('ws', 'task-review')?.id).toBe('task-review')
    expect(store.definitionSummary('ws', 'verify')).toBeUndefined()
    expect(store.definitionsByTrigger('ws', 'tool.result')).toEqual([])
    expect(store.runSummary('ws', 'run-2')).toBeUndefined()
    expect(store.runSummary('ws', 'run-4')).toBeUndefined()
    expect(store.runsBySession('ws', 'session-a').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsBySession('ws', 'session-b').map((r) => r.runId)).toEqual(['run-3'])
    expect(store.runsByChange('ws', 'change-1').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsByChange('ws', 'change-2').map((r) => r.runId)).toEqual(['run-3'])
    expect(store.runsByTrigger('ws', 'turn.stopping').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.runsByStatus('ws', 'completed')).toEqual([])
    expect(store.runsByStatus('ws', 'failed')).toEqual([])
    expect(store.runsByStatus('ws', 'running').map((r) => r.runId)).toEqual(['run-1'])
    expect(store.activeRuns('ws').map((r) => r.runId)).toEqual(['run-1', 'run-3'])
    expect(store.dueRuns('ws').map((r) => r.runId)).toEqual(['run-3'])
    expect(store.reviewSummary('ws', 'review-2')).toBeUndefined()
    expect(store.reviewForUnit('ws', 'unit-1').map((r) => r.reviewId)).toEqual(['review-1'])
    expect(store.reviewsByChange('ws', 'change-1').map((r) => r.reviewId)).toEqual(['review-1'])
    expect(store.reviewUnit('ws', 'unit-2')).toBeUndefined()
    expect(store.unitsByChange('ws', 'change-2')).toEqual([])
    expect(store.evidenceSummary('ws', 'evidence-2')).toBeUndefined()
    expect(store.evidenceForUnit('ws', 'unit-1').map((e) => e.evidenceId)).toEqual(['evidence-1'])
    expect(store.evidenceByChange('ws', 'change-2')).toEqual([])
    expect(store.dueRow('ws', 'run-2:due')).toBeUndefined()
    expect(store.dueRows('ws').map((r) => r.id)).toEqual(['unit-2'])
    expect(store.turnSummary('ws', 'session-b')).toBeUndefined()
    expect(store.turnSummary('ws', 'session-a')?.sessionId).toBe('session-a')

    store.publishDecision('ws', decision())
    expect(store.snapshot('ws').invalidatedScopes).toEqual([])
    expect(store.lookupDecision('ws', request())).toEqual(decision())
    expect(store.invalidateScope('ws', '*')).toBe(1)
    expect(store.snapshot('ws').invalidatedScopes).toEqual(['*'])
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(store.runSummary('ws', 'run-1')?.runId).toBe('run-1')
  })

  it('rejects stale epoch, generation, revision, frontier and per-entry definition deltas atomically', () => {
    const store = baseStore()
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 5,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        evaluatedThrough: 12,
        definitions: [definitionSummary('task-review')],
        runs: [runSummary('run-1', { sessionId: 'session-a', changeId: 'change-1' })],
      }),
    ).toBe(true)
    expect(store.snapshot('ws').generation).toBe(5)

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 1,
        runs: [runSummary('run-stale')],
      }),
    ).toBe(false)
    expect(store.snapshot('ws').generation).toBe(5)
    expect(store.runSummary('ws', 'run-stale')).toBeUndefined()

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 4,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        runs: [runSummary('run-1', { status: 'failed' })],
      }),
    ).toBe(false)
    expect(store.snapshot('ws').generation).toBe(5)
    expect(store.runSummary('ws', 'run-1')?.status).toBe('running')

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 5,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        evaluatedThrough: 11,
        runs: [runSummary('run-1', { status: 'failed' })],
      }),
    ).toBe(false)
    expect(store.snapshot('ws').generation).toBe(5)
    expect(store.runSummary('ws', 'run-1')?.status).toBe('running')

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-0',
        storeRevision: 'store-1',
        runs: [runSummary('run-1', { status: 'failed' })],
      }),
    ).toBe(false)
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-0',
        runs: [runSummary('run-1', { status: 'failed' })],
      }),
    ).toBe(false)
    expect(store.runSummary('ws', 'run-1')?.status).toBe('running')

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 6,
        definitionsRevision: 'defs-2',
        storeRevision: 'store-2',
        evaluatedThrough: 13,
        definitions: [definitionSummary('verify', { revision: 'defs-2', trigger: 'tool.result' })],
        runs: [runSummary('run-9', { trigger: 'tool.result', changeId: 'change-9' })],
      }),
    ).toBe(true)
    expect(store.snapshot('ws').generation).toBe(6)
    expect(store.definitionsRevision('ws')).toBe('defs-2')
    expect(store.snapshot('ws').storeRevision).toBe('store-2')
    expect(store.definitionSummary('ws', 'task-review')).toBeUndefined()
    expect(store.definitionSummary('ws', 'verify')?.revision).toBe('defs-2')
    expect(store.runSummary('ws', 'run-1')).toBeUndefined()
    expect(store.runSummary('ws', 'run-9')?.runId).toBe('run-9')

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 5,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        runs: [runSummary('run-10')],
      }),
    ).toBe(false)
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-2',
        runs: [runSummary('run-10')],
      }),
    ).toBe(false)
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-2',
        storeRevision: 'store-1',
        runs: [runSummary('run-10')],
      }),
    ).toBe(false)
    expect(store.runSummary('ws', 'run-10')).toBeUndefined()

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 7,
        definitionsRevision: 'defs-2',
        storeRevision: 'store-2',
        definitions: [definitionSummary('stale-definition', { revision: 'defs-1' })],
      }),
    ).toBe(false)
    expect(store.definitionSummary('ws', 'stale-definition')).toBeUndefined()
    expect(store.snapshot('ws').generation).toBe(6)

    const before = store.snapshot('ws')
    expect(() =>
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 7,
        definitionsRevision: 'defs-2',
        storeRevision: 'store-2',
        runs: [runSummary('run-x')],
        reviews: [{ reviewId: 'broken' } as unknown as ReviewSummary],
      }),
    ).toThrow(TypeError)
    expect(store.snapshot('ws')).toEqual(before)
    expect(store.runSummary('ws', 'run-x')).toBeUndefined()

    expect(() =>
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 7,
        definitionsRevision: 'defs-2',
        storeRevision: 'store-2',
        runs: [runSummary('run-y')],
        decisions: [decision({ boundaries: { ...boundaries, runtimeEpoch: 1 } })],
      }),
    ).toThrow(RangeError)
    expect(store.snapshot('ws')).toEqual(before)
    expect(store.runSummary('ws', 'run-y')).toBeUndefined()
    expect(store.definitionsRevision('ws')).toBe('defs-2')
  })

  it('bounds every prepared projection and evicts oldest entries from indexes', () => {
    const store = baseStore({
      maxDefinitionsPerWorkspace: 2,
      maxRunsPerWorkspace: 2,
      maxReviewsPerWorkspace: 2,
      maxUnitsPerWorkspace: 2,
      maxEvidencePerWorkspace: 2,
      maxDueRowsPerWorkspace: 2,
      maxTurnsPerWorkspace: 2,
    })
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        definitions: [
          definitionSummary('d1', { trigger: 't1' }),
          definitionSummary('d2', { trigger: 't2' }),
          definitionSummary('d3', { trigger: 't3' }),
        ],
        runs: [
          runSummary('run-1', { sessionId: 's1', changeId: 'c1', trigger: 't1', due: true }),
          runSummary('run-2', { sessionId: 's2', changeId: 'c2', trigger: 't2', due: true }),
          runSummary('run-3', { sessionId: 's3', changeId: 'c3', trigger: 't3', due: true }),
        ],
        reviews: [
          reviewSummary('rev-1', { unitId: 'u1', changeId: 'c1' }),
          reviewSummary('rev-2', { unitId: 'u2', changeId: 'c2' }),
          reviewSummary('rev-3', { unitId: 'u3', changeId: 'c3' }),
        ],
        units: [
          unitSummary('u1', { changeId: 'c1' }),
          unitSummary('u2', { changeId: 'c2' }),
          unitSummary('u3', { changeId: 'c3' }),
        ],
        evidence: [
          evidenceSummary('e1', { unitId: 'u1', changeId: 'c1' }),
          evidenceSummary('e2', { unitId: 'u2', changeId: 'c2' }),
          evidenceSummary('e3', { unitId: 'u3', changeId: 'c3' }),
        ],
        dueRows: [{ id: 'row-1' }, { id: 'row-2' }, { id: 'row-3' }],
        turns: [turnSummary('s1'), turnSummary('s2'), turnSummary('s3')],
      }),
    ).toBe(true)

    expect(store.definitionSummary('ws', 'd1')).toBeUndefined()
    expect(store.definitionsByTrigger('ws', 't1')).toEqual([])
    expect(store.definitionsByTrigger('ws', 't2').map((d) => d.id)).toEqual(['d2'])
    expect(store.definitionsByTrigger('ws', 't3').map((d) => d.id)).toEqual(['d3'])
    expect(store.runSummary('ws', 'run-1')).toBeUndefined()
    expect(store.activeRuns('ws').map((r) => r.runId)).toEqual(['run-2', 'run-3'])
    expect(store.dueRuns('ws').map((r) => r.runId)).toEqual(['run-2', 'run-3'])
    expect(store.runsBySession('ws', 's1')).toEqual([])
    expect(store.runsByChange('ws', 'c1')).toEqual([])
    expect(store.runsByTrigger('ws', 't1')).toEqual([])
    expect(store.runsByStatus('ws', 'running').map((r) => r.runId)).toEqual(['run-2', 'run-3'])
    expect(store.reviewSummary('ws', 'rev-1')).toBeUndefined()
    expect(store.reviewForUnit('ws', 'u1')).toEqual([])
    expect(store.reviewsByChange('ws', 'c1')).toEqual([])
    expect(store.reviewUnit('ws', 'u1')).toBeUndefined()
    expect(store.unitsByChange('ws', 'c1')).toEqual([])
    expect(store.evidenceSummary('ws', 'e1')).toBeUndefined()
    expect(store.evidenceForUnit('ws', 'u1')).toEqual([])
    expect(store.evidenceByChange('ws', 'c1')).toEqual([])
    expect(store.dueRow('ws', 'row-1')).toBeUndefined()
    expect(store.dueRows('ws').map((r) => r.id)).toEqual(['row-2', 'row-3'])
    expect(store.turnSummary('ws', 's1')).toBeUndefined()
    expect(store.turnSummary('ws', 's2')?.sessionId).toBe('s2')
    expect(store.turnSummary('ws', 's3')?.sessionId).toBe('s3')

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 3,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        runs: [
          runSummary('run-2', {
            sessionId: 's2',
            changeId: 'c2',
            trigger: 't2',
            status: 'completed',
            active: false,
            due: false,
          }),
          runSummary('run-4', {
            sessionId: 's4',
            changeId: 'c4',
            trigger: 't4',
            active: true,
            due: true,
          }),
        ],
      }),
    ).toBe(true)
    expect(store.runSummary('ws', 'run-3')).toBeUndefined()
    expect(store.runSummary('ws', 'run-2')?.status).toBe('completed')
    expect(store.runSummary('ws', 'run-4')?.runId).toBe('run-4')
    expect(store.runsBySession('ws', 's3')).toEqual([])
    expect(store.runsByChange('ws', 'c3')).toEqual([])
    expect(store.runsBySession('ws', 's2').map((r) => r.runId)).toEqual(['run-2'])
    expect(store.runsBySession('ws', 's4').map((r) => r.runId)).toEqual(['run-4'])
    expect(store.activeRuns('ws').map((r) => r.runId)).toEqual(['run-4'])
    expect(store.dueRuns('ws').map((r) => r.runId)).toEqual(['run-4'])
    expect(store.runsByStatus('ws', 'running').map((r) => r.runId)).toEqual(['run-4'])
    expect(() => new ProjectionStore({ maxRunsPerWorkspace: 0 })).toThrow(RangeError)
  })

  it('keeps gate decision, owner poison/unresolved and lease semantics alongside prepared state', () => {
    const store = baseStore()
    const lease: RuntimeLease = {
      ownerId: 'owner-1',
      epoch: 3,
      expiresAt: 5000,
      storeRevision: 'store-1',
    }
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        evaluatedThrough: 12,
        definitions: [definitionSummary('task-review')],
        runs: [
          runSummary('run-1', {
            sessionId: 'session-a',
            changeId: 'change-1',
            definitionId: 'task-review',
          }),
        ],
        decisions: [decision()],
        leases: [lease],
        poisonedEventIds: ['evt-1'],
      }),
    ).toBe(true)
    expect(store.lookupDecision('ws', request())).toEqual(decision())
    expect(store.isPoisoned('ws', 'evt-1')).toBe(true)
    expect(store.poisonCount('ws')).toBe(1)
    expect(store.snapshot('ws').unresolvedEventIds).toEqual(['evt-1'])
    expect(store.snapshot('ws').leases).toEqual([lease])

    expect(store.poisonEvent('ws', 'evt-2')).toBe(true)
    expect(store.resolvePoisonEvent('ws', 'evt-1')).toBe(true)
    expect(store.isPoisoned('ws', 'evt-1')).toBe(false)
    expect(store.isPoisoned('ws', 'evt-2')).toBe(true)
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        generation: 5,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        evaluatedThrough: 13,
        runs: [runSummary('run-1', { status: 'completed', active: false })],
        resolvedEventIds: ['evt-2'],
        poisonedEventIds: ['evt-3'],
      }),
    ).toBe(true)
    expect(store.isPoisoned('ws', 'evt-2')).toBe(false)
    expect(store.isPoisoned('ws', 'evt-3')).toBe(true)
    expect(store.runSummary('ws', 'run-1')?.status).toBe('completed')
    expect(store.lookupDecision('ws', request())).toEqual(decision())

    expect(store.lookupDecision('ws', request({ now: 200 }))).toBeUndefined()
    expect(
      store.lookupDecision('ws', request({ boundaries: { ...boundaries, evaluatedThrough: 13 } })),
    ).toBeUndefined()
    expect(
      store.lookupDecision('ws', request({ boundaries: { ...boundaries, ownerFrontier: 10 } })),
    ).toBeUndefined()
    expect(
      store.lookupDecision(
        'ws',
        request({ boundaries: { ...boundaries, workspaceGeneration: 5 } }),
      ),
    ).toBeUndefined()
    expect(() =>
      store.publishDecision('ws', decision({ boundaries: { ...boundaries, runtimeEpoch: 1 } })),
    ).toThrow(RangeError)
    expect(() =>
      store.publishDecision(
        'ws',
        decision({ boundaries: { ...boundaries, definitionsRevision: 'defs-old' } }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      store.publishDecision(
        'ws',
        decision({ boundaries: { ...boundaries, storeRevision: 'store-old' } }),
      ),
    ).toThrow(RangeError)

    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-2',
      }),
    ).toBe(true)
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(store.runSummary('ws', 'run-1')).toBeUndefined()
    expect(store.definitionSummary('ws', 'task-review')?.id).toBe('task-review')

    expect(store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 3 })).toBe(true)
    expect(store.snapshot('ws').leases).toEqual([])
    expect(store.definitionSummary('ws', 'task-review')).toBeUndefined()
    expect(store.isPoisoned('ws', 'evt-3')).toBe(true)

    const bounded = new ProjectionStore({ maxPoisonedEventIdsPerWorkspace: 2 })
    expect(
      bounded.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        definitionsState: { state: 'ready', revision: 'defs-1' },
        definitions: [definitionSummary('task-review')],
        runs: [runSummary('run-1')],
        decisions: [decision()],
        poisonedEventIds: ['a', 'b'],
      }),
    ).toBe(true)
    expect(bounded.lookupDecision('ws', request())).toEqual(decision())
    expect(bounded.poisonEvent('ws', 'c')).toBe(true)
    expect(bounded.poisonCount('ws')).toBe(2)
    expect(bounded.isPoisoned('ws', 'c')).toBe(false)
    expect(bounded.snapshot('ws').unresolvedOverflow).toBe(true)
    expect(bounded.lookupDecision('ws', request())).toBeUndefined()
    expect(bounded.runSummary('ws', 'run-1')?.runId).toBe('run-1')
  })
})
