import { describe, expect, it } from 'vitest'
import {
  ASSESSMENT_INTERVAL_LIMITS,
  CONTINUOUS_EXECUTION_DEFAULTS,
  type ExecutionRegistryState,
  type ExecutionResponse,
} from '../../src/host/execution/contracts.ts'
import {
  type ChangePlanFact,
  createInMemoryExecutionService,
  type ExecutionCaller,
  type ExecutionHooks,
  type ExecutionServiceOptions,
  type OwnerEventInput,
  resolveContinuousExecutionSettings as resolveContinuousExecutionConfig,
  type ScopeResolver,
} from '../../src/host/execution/scope.ts'
import { apply, Config } from '../../src/host/index.ts'

function plan(tasks: readonly string[], paths: readonly string[]): ChangePlanFact {
  return {
    tasks: tasks.map((text, index) => ({ id: `task-${String(index + 1)}`, text })),
    paths,
  }
}

function fixture(initial: Record<string, ChangePlanFact> = {}) {
  const changes = new Map<string, ChangePlanFact>(
    Object.entries(
      initial.alpha === undefined && initial.beta === undefined && initial.gamma === undefined
        ? {
            alpha: plan(['Alpha one', 'Alpha two'], ['packages/alpha/']),
            beta: plan(['Beta one'], ['packages/beta/']),
            gamma: plan(['Gamma one'], ['packages/gamma/']),
          }
        : initial,
    ),
  )
  const resolver: ScopeResolver = {
    activeChanges: () => [...changes.keys()],
    readChange: (_workspace, change) => changes.get(change),
  }
  return { changes, resolver }
}

const OWNER: ExecutionCaller = {
  sessionId: 'session-owner',
  workspace: '/workspace',
  repositoryId: '/workspace',
}

const ENABLED = {
  enabled: true,
  maxWriteLanes: 8,
  assessmentIntervalSeconds: 900,
} as const

function ownerEvent(overrides: Partial<OwnerEventInput> = {}): OwnerEventInput {
  return {
    eventId: 'event-1',
    sourceKind: 'direct_owner_event',
    rootSessionId: 'session-owner',
    originTurn: 1,
    workspaceId: '/workspace',
    repositoryId: '/workspace',
    text: 'implement alpha, beta and gamma',
    ...overrides,
  }
}

function setup(
  overrides: Partial<ExecutionServiceOptions> = {},
  initial?: Record<string, ChangePlanFact>,
) {
  const fx = fixture(initial)
  const events: string[] = []
  let admits = 0
  let stops = 0
  let persists = 0
  const hooks: ExecutionHooks = {
    now: () => 1_000,
    persist: () => {
      persists += 1
    },
    admit: () => {
      admits += 1
      events.push('admit')
    },
    onStop: () => {
      stops += 1
      events.push('stop')
    },
  }
  const service = createInMemoryExecutionService({
    config: ENABLED,
    resolver: fx.resolver,
    hooks,
    ...overrides,
  })
  return {
    ...fx,
    service,
    events,
    counts: () => ({ admits, stops, persists }),
  }
}

describe('continuous execution configuration', () => {
  it('defaults to disabled with a 900-second interval and accepts valid values', () => {
    expect(CONTINUOUS_EXECUTION_DEFAULTS).toEqual({
      enabled: false,
      maxWriteLanes: 8,
      assessmentIntervalSeconds: 900,
    })
    expect(ASSESSMENT_INTERVAL_LIMITS).toEqual({ min: 1, max: 900 })
    expect(resolveContinuousExecutionConfig(undefined)).toEqual({
      ok: true,
      config: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    expect(
      resolveContinuousExecutionConfig({
        enabled: true,
        maxWriteLanes: 6,
        assessmentIntervalSeconds: 600,
      }),
    ).toEqual({
      ok: true,
      config: { enabled: true, maxWriteLanes: 6, assessmentIntervalSeconds: 600 },
    })
    expect(resolveContinuousExecutionConfig({ assessmentIntervalSeconds: 1 })).toEqual({
      ok: true,
      config: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 1 },
    })
    expect(resolveContinuousExecutionConfig({ assessmentIntervalSeconds: 900 })).toMatchObject({
      ok: true,
      config: { assessmentIntervalSeconds: 900 },
    })
  })

  it('rejects invalid fields with their full config names', () => {
    for (const value of [null, '600', 0, -1, 1.5, 901, Number.NaN]) {
      const resolved = resolveContinuousExecutionConfig({ assessmentIntervalSeconds: value })
      expect(resolved.ok, String(value)).toBe(false)
      if (resolved.ok) continue
      expect(resolved.issue.field).toBe('continuousExecution.assessmentIntervalSeconds')
      expect(resolved.issue.message).toContain('continuousExecution.assessmentIntervalSeconds')
      if (value !== null) expect(resolved.issue.message).toContain('1 through 900')
    }
    for (const value of ['yes', 1]) {
      const resolved = resolveContinuousExecutionConfig({ enabled: value })
      expect(resolved.ok).toBe(false)
      if (!resolved.ok) {
        expect(resolved.issue.field).toBe('continuousExecution.enabled')
        expect(resolved.issue.message).toContain('continuousExecution.enabled')
      }
    }
    for (const value of [0, -1, 1.5, '8', Number.POSITIVE_INFINITY]) {
      const resolved = resolveContinuousExecutionConfig({ maxWriteLanes: value })
      expect(resolved.ok, String(value)).toBe(false)
      if (!resolved.ok) {
        expect(resolved.issue.field).toBe('continuousExecution.maxWriteLanes')
        expect(resolved.issue.message).toContain('continuousExecution.maxWriteLanes')
      }
    }
    const unknown = resolveContinuousExecutionConfig({ nope: true })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.issue.field).toBe('continuousExecution.nope')
    const notObject = resolveContinuousExecutionConfig(null)
    expect(notObject.ok).toBe(false)
    if (!notObject.ok) expect(notObject.issue.field).toBe('continuousExecution')
  })

  it('Config and apply fail loud naming the field and materialize defaults', () => {
    expect(() =>
      Config({ continuousExecution: { assessmentIntervalSeconds: 0 } } as never),
    ).toThrow(/continuousExecution\.assessmentIntervalSeconds/u)
    expect(() =>
      Config({ continuousExecution: { assessmentIntervalSeconds: null } } as never),
    ).toThrow(/continuousExecution\.assessmentIntervalSeconds/u)
    expect(() =>
      Config({ continuousExecution: { assessmentIntervalSeconds: '600' } } as never),
    ).toThrow(/continuousExecution\.assessmentIntervalSeconds/u)
    expect(() => Config({ continuousExecution: { maxWriteLanes: 1.5 } } as never)).toThrow(
      /continuousExecution\.maxWriteLanes/u,
    )
    expect(() => Config({ continuousExecution: { enabled: 'yes' } } as never)).toThrow(
      /continuousExecution\.enabled/u,
    )
    const standard = Config['~standard'].validate({
      continuousExecution: { assessmentIntervalSeconds: 901 },
    }) as { issues?: readonly { path?: readonly string[]; message?: string }[] }
    expect(standard.issues?.[0]?.message).toContain('continuousExecution.assessmentIntervalSeconds')
    expect(standard.issues?.[0]?.path).toEqual(['continuousExecution', 'assessmentIntervalSeconds'])
    const parsed = Config({
      continuousExecution: { enabled: true, maxWriteLanes: 6, assessmentIntervalSeconds: 600 },
    }) as unknown as { continuousExecution: Record<string, unknown> }
    expect(parsed.continuousExecution).toEqual({
      enabled: true,
      maxWriteLanes: 6,
      assessmentIntervalSeconds: 600,
    })
    const defaults = Config({}) as unknown as { continuousExecution: Record<string, unknown> }
    expect(defaults.continuousExecution).toEqual({
      enabled: false,
      maxWriteLanes: 8,
      assessmentIntervalSeconds: 900,
    })
    expect(() =>
      apply({} as never, { continuousExecution: { assessmentIntervalSeconds: 1000 } } as never),
    ).toThrow(/continuousExecution\.assessmentIntervalSeconds/u)
    expect(() =>
      apply({} as never, { continuousExecution: { maxWriteLanes: 0 } } as never),
    ).toThrow(/continuousExecution\.maxWriteLanes/u)
    expect(() => apply({} as never, { continuousExecution: { enabled: 1 } } as never)).toThrow(
      /continuousExecution\.enabled/u,
    )
  })
})

describe('automatic owner intake and complete scope reconciliation', () => {
  it('registers the complete requested outcome from an authenticated owner message', async () => {
    const { service } = setup()
    const intake = await service.recordOwnerEvent(ownerEvent())
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(intake.authorization.sourceKind).toBe('direct_owner_event')
    expect(intake.authorization.scopeKind).toBe('changes')
    expect(intake.authorization.scopeRevision).toBe(1)
    expect(intake.authorization.outcomes.map((outcome) => outcome.id)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ])
    expect(intake.authorization.units).toEqual(['alpha', 'beta', 'gamma'])
    expect(intake.authorization.planDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(intake.authorization.outcomeDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(intake.created).toBe(true)

    const status = await service.status(OWNER, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    if (!status.ok) return
    expect(status.units).toHaveLength(3)
    expect(status.coverage).toMatchObject({
      total: 3,
      completed: 0,
      active: 0,
      planned: 3,
      remaining: 3,
    })
  })

  it('returns SCOPE_INCOMPLETE for partial A of A+B+C and retains all three', async () => {
    const { service, counts } = setup()
    const intake = await service.recordOwnerEvent(ownerEvent())
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const partial = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(partial.ok).toBe(false)
    if (partial.ok) return
    expect(partial.error.code).toBe('SCOPE_INCOMPLETE')
    expect(partial.error.executionId).toBe(intake.executionId)
    expect(partial.error.laneId).toBeNull()
    expect(partial.error.requiresOwner).toBe(false)
    expect(partial.error.details).toMatchObject({
      gaps: [
        { id: 'beta', description: 'Implement change beta' },
        { id: 'gamma', description: 'Implement change gamma' },
      ],
    })
    expect(counts().admits).toBe(0)
    const status = await service.status(OWNER, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    if (!status.ok) return
    expect(status.outcomes.map((outcome) => outcome.id)).toEqual(['alpha', 'beta', 'gamma'])
    expect(status.scopeRevision).toBe(1)
  })

  it('rejects first-call expansion of targets, paths, completion and delegation without admission', async () => {
    const { service, counts } = setup()
    const intake = await service.recordOwnerEvent(ownerEvent({ text: 'implement alpha' }))
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const addedTarget = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'implement',
    })
    expect(addedTarget.ok).toBe(false)
    if (!addedTarget.ok) {
      expect(addedTarget.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(addedTarget.error.requiresOwner).toBe(true)
      expect(addedTarget.error.details).toMatchObject({ addedTargets: ['beta'] })
    }
    const activeTarget = await service.begin(OWNER, {
      scope: { kind: 'active_changes' },
      completion: 'implement',
    })
    expect(activeTarget.ok).toBe(false)
    if (!activeTarget.ok) {
      expect(activeTarget.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(activeTarget.error.details).toMatchObject({ addedTargets: ['beta', 'gamma'] })
    }
    const raised = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'archive',
    })
    expect(raised.ok).toBe(false)
    if (!raised.ok) {
      expect(raised.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(raised.error.details).toMatchObject({ field: 'completion' })
    }
    expect(counts().admits).toBe(0)
    const status = await service.status(OWNER, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    if (!status.ok) return
    expect(status.units.map((unit) => unit.id)).toEqual(['alpha'])
    expect(status.scopeRevision).toBe(1)
  })

  it('rejects standalone path expansion and delegation relaxation', async () => {
    const paths = setup()
    const taskAuth = await paths.service.recordOwnerEvent(
      ownerEvent({
        eventId: 'task-event',
        sourceKind: 'structured_owner_action',
        text: undefined,
        scope: {
          kind: 'task',
          description: 'Add the widget',
          paths: ['packages/widget/'],
        },
        completion: 'implement',
      }),
    )
    expect(taskAuth.status).toBe('authorized')
    const expanded = await paths.service.begin(OWNER, {
      scope: {
        kind: 'task',
        description: 'Add the widget',
        paths: ['packages/widget/', 'packages/other/'],
      },
      completion: 'implement',
    })
    expect(expanded.ok).toBe(false)
    if (!expanded.ok) {
      expect(expanded.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(expanded.error.details).toMatchObject({ addedPaths: ['packages/other'] })
    }
    const narrowed = await paths.service.begin(OWNER, {
      scope: { kind: 'task', description: 'Add the widget', paths: ['packages/widget/sub/'] },
      completion: 'implement',
    })
    expect(narrowed.ok).toBe(false)
    if (!narrowed.ok) expect(narrowed.error.code).toBe('SCOPE_INCOMPLETE')
    expect(paths.counts().admits).toBe(0)

    const restricted = setup()
    const restrictedAuth = await restricted.service.recordOwnerEvent(
      ownerEvent({ text: 'implement alpha alone without subagents' }),
    )
    expect(restrictedAuth.status).toBe('authorized')
    if (restrictedAuth.status !== 'authorized') return
    expect(restrictedAuth.authorization.parallel).toBe(false)
    const relaxed = await restricted.service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
      parallel: true,
    })
    expect(relaxed.ok).toBe(false)
    if (!relaxed.ok) {
      expect(relaxed.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(relaxed.error.details).toMatchObject({ field: 'parallel' })
    }
    const kept = await restricted.service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(kept.ok).toBe(true)
    if (kept.ok) expect(kept.parallel).toBe(false)
    expect(restricted.counts().admits).toBe(1)
  })

  it('pins the active-changes inventory at authorization time', async () => {
    const { service, changes } = setup()
    const pinned = await service.recordOwnerEvent(
      ownerEvent({ text: 'implement all active changes' }),
    )
    expect(pinned.status).toBe('authorized')
    if (pinned.status !== 'authorized') return
    expect(pinned.authorization.scopeKind).toBe('active_changes')
    expect(pinned.authorization.units).toEqual(['alpha', 'beta', 'gamma'])
    changes.set('delta', plan(['Delta one'], ['packages/delta/']))
    const accepted = await service.begin(OWNER, {
      scope: { kind: 'active_changes' },
      completion: 'implement',
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(accepted.units.map((unit) => unit.id)).toEqual(['alpha', 'beta', 'gamma'])
    expect(accepted.scope).toEqual({ kind: 'active_changes' })
    const expanded = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['delta'] },
      completion: 'implement',
    })
    expect(expanded.ok).toBe(false)
    if (!expanded.ok) {
      expect(expanded.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(expanded.error.details).toMatchObject({ addedTargets: ['delta'] })
    }
    const status = await service.status(OWNER, { executionId: pinned.executionId })
    expect(status.ok).toBe(true)
    if (status.ok)
      expect(status.outcomes.map((outcome) => outcome.id)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('records an unresolved owner decision and accepts authenticated clarification', async () => {
    const { service } = setup()
    const ambiguous = await service.recordOwnerEvent(
      ownerEvent({ text: 'implement the workflow somehow' }),
    )
    expect(ambiguous.status).toBe('unresolved')
    if (ambiguous.status === 'unresolved') {
      expect(ambiguous.code).toBe('OWNER_DECISION_REQUIRED')
    }
    const before = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(before.ok).toBe(false)
    if (!before.ok) expect(before.error.code).toBe('OWNER_DECISION_REQUIRED')
    const clarified = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'clarify-1',
        sourceKind: 'authenticated_clarification',
        originTurn: 2,
        text: undefined,
        goalEpoch: 'goal-1:epoch-2',
        scope: { kind: 'task', description: 'Add the widget', paths: ['packages/widget/'] },
        completion: 'implement',
      }),
    )
    expect(clarified.status).toBe('authorized')
    if (clarified.status !== 'authorized') return
    expect(clarified.authorization.sourceKind).toBe('authenticated_clarification')
    expect(clarified.authorization.goalEpoch).toBe('goal-1:epoch-2')
    const accepted = await service.begin(OWNER, {
      scope: { kind: 'task', description: 'Add the widget', paths: ['packages/widget/'] },
      completion: 'implement',
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(accepted.outcomes).toHaveLength(1)
    expect(accepted.units[0]?.paths).toEqual(['packages/widget'])
    expect(accepted.lanes[0]?.kind).toBe('adhoc')
  })

  it('ignores non-owner provenance and exploration requests without creating executions', async () => {
    const { service, counts } = setup()
    for (const sourceKind of [
      'delegated_message',
      'settlement_notice',
      'injected_context',
      'model_output',
      'user_role',
    ] as const) {
      const ignored = await service.recordOwnerEvent(
        ownerEvent({ eventId: `event-${sourceKind}`, sourceKind }),
      )
      expect(ignored.status).toBe('ignored')
    }
    const exploration = await service.recordOwnerEvent(
      ownerEvent({ eventId: 'explore-1', text: 'Explore the codebase and propose options' }),
    )
    expect(exploration.status).toBe('ignored')
    const begin = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(begin.ok).toBe(false)
    if (!begin.ok) expect(begin.error.code).toBe('OWNER_DECISION_REQUIRED')
    expect(counts().admits).toBe(0)
  })

  it('is idempotent on replay, rejects foreign callers, and refuses stale authority or plans', async () => {
    const { service, changes, counts } = setup()
    const first = await service.recordOwnerEvent(ownerEvent({ text: 'implement alpha' }))
    expect(first.status).toBe('authorized')
    if (first.status !== 'authorized') return
    const replay = await service.recordOwnerEvent(ownerEvent({ text: 'implement alpha' }))
    expect(replay.status).toBe('authorized')
    if (replay.status === 'authorized') {
      expect(replay.created).toBe(false)
      expect(replay.executionId).toBe(first.executionId)
      expect(replay.scopeRevision).toBe(1)
    }
    const foreign: ExecutionCaller = { ...OWNER, sessionId: 'session-foreign' }
    const foreignBegin = await service.begin(foreign, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(foreignBegin.ok).toBe(false)
    if (!foreignBegin.ok) expect(foreignBegin.error.code).toBe('SCOPE_NOT_AUTHORIZED')
    const foreignStatus = await service.status(foreign, { executionId: first.executionId })
    expect(foreignStatus.ok).toBe(false)
    if (!foreignStatus.ok) {
      expect(foreignStatus.error.code).toBe('SCOPE_NOT_AUTHORIZED')
      expect(foreignStatus.error.executionId).toBeNull()
    }
    const foreignStop = await service.stop(foreign, { executionId: first.executionId })
    expect(foreignStop.ok).toBe(false)
    expect(counts().stops).toBe(0)

    const staleRevision = await service.begin(
      { ...OWNER, authorizationRevision: 0 },
      { scope: { kind: 'changes', changes: ['alpha'] }, completion: 'implement' },
    )
    expect(staleRevision.ok).toBe(false)
    if (!staleRevision.ok) expect(staleRevision.error.code).toBe('SCOPE_REVISION_STALE')

    changes.set('alpha', plan(['Alpha one', 'Alpha two', 'Alpha three'], ['packages/alpha/']))
    const stalePlan = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'implement',
    })
    expect(stalePlan.ok).toBe(false)
    if (!stalePlan.ok) expect(stalePlan.error.code).toBe('SCOPE_REVISION_STALE')
    expect(counts().admits).toBe(0)

    const revision = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'event-2',
        sourceKind: 'structured_owner_action',
        originTurn: 2,
        text: undefined,
        scope: { kind: 'changes', changes: ['alpha', 'beta'] },
        completion: 'implement',
      }),
    )
    expect(revision.status).toBe('authorized')
    if (revision.status !== 'authorized') return
    expect(revision.scopeRevision).toBe(2)
    expect(revision.executionId).toBe(first.executionId)
    const oldReplay = await service.recordOwnerEvent(ownerEvent({ text: 'implement alpha' }))
    expect(oldReplay.status).toBe('unresolved')
    if (oldReplay.status === 'unresolved') expect(oldReplay.code).toBe('SCOPE_REVISION_STALE')
  })

  it('returns a complete bounded error shape for missing executions', async () => {
    const { service } = setup()
    for (const result of [
      await service.status(OWNER, { executionId: 'exec-missing' }),
      await service.stop(OWNER, { executionId: 'exec-missing' }),
    ] as readonly ExecutionResponse<unknown>[]) {
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error).toMatchObject({
        code: 'EXECUTION_NOT_FOUND',
        executionId: null,
        laneId: null,
        retryable: false,
        requiresOwner: false,
        details: {},
      })
      expect(typeof result.error.message).toBe('string')
    }
  })
})

describe('status, stop, persistence hooks and disabled configuration', () => {
  it('keeps begin idempotent, status mutation-free, and records deadlines', async () => {
    let persists = 0
    const fx = fixture()
    const service = createInMemoryExecutionService({
      config: ENABLED,
      resolver: fx.resolver,
      hooks: {
        now: () => 1_000,
        persist: () => {
          persists += 1
        },
      },
    })
    const intake = await service.recordOwnerEvent(ownerEvent())
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const persistsAfterIntake = persists
    const before = await service.status(OWNER, { executionId: intake.executionId })
    const after = await service.status(OWNER, { executionId: intake.executionId })
    expect(before).toEqual(after)
    expect(persists).toBe(persistsAfterIntake)
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(before.state).toBe('planning')
    expect(before.assessmentsDue).toHaveLength(1)
    expect(before.assessmentsDue[0]?.kind).toBe('intake')
    expect(before.lastAssessmentAt).toBeUndefined()
    expect(before.nextAssessmentAt).toBe(1_000 + 900 * 1000)
    expect(before.capacity).toEqual({
      writingLimit: 8,
      maxWriteLanes: 8,
      activeWriters: 0,
      reservedWriters: 0,
      availableWriters: 8,
    })
    expect(before.unitCounts).toEqual({ total: 3, completed: 0, active: 0, remaining: 3 })
    expect(before.assignments).toEqual([])
    expect(before.idleReasons).toContain('no verified assignment has been admitted yet')

    let admits = 0
    const counted = createInMemoryExecutionService({
      config: ENABLED,
      resolver: fx.resolver,
      hooks: {
        now: () => 1_000,
        admit: () => {
          admits += 1
        },
      },
    })
    const first = await counted.begin(OWNER, {
      scope: { kind: 'active_changes' },
      completion: 'implement',
    })
    // No automatic intake in this service: explicit begin alone cannot authorize.
    expect(first.ok).toBe(false)
    if (!first.ok) expect(first.error.code).toBe('OWNER_DECISION_REQUIRED')
    expect(admits).toBe(0)
    await counted.recordOwnerEvent(ownerEvent())
    const accepted = await counted.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
      completion: 'implement',
    })
    const repeated = await counted.begin(OWNER, {
      scope: { kind: 'changes', changes: ['gamma', 'beta', 'alpha'] },
      completion: 'implement',
    })
    expect(accepted.ok).toBe(true)
    expect(repeated.ok).toBe(true)
    if (accepted.ok && repeated.ok) {
      expect(repeated.executionId).toBe(accepted.executionId)
      expect(repeated.scopeRevision).toBe(accepted.scopeRevision)
      expect(accepted.assessmentIntervalSeconds).toBe(900)
      expect(accepted.writingLimit).toBe(8)
    }
    expect(admits).toBe(1)

    const milestone = await service.recordMilestone(intake.executionId, 'turn_close', 2_000)
    expect(milestone.ok).toBe(true)
    if (!milestone.ok) return
    expect(milestone.assessmentsDue.map((trigger) => trigger.kind)).toEqual([
      'intake',
      'turn_close',
    ])
    expect(milestone.nextAssessmentAt).toBe(2_000 + 900 * 1000)
  })

  it('stops once, preserves worktrees and pending triggers, disarms the timer and refuses reopening', async () => {
    const fx = fixture()
    let saved: ExecutionRegistryState | undefined
    let stops = 0
    const service = createInMemoryExecutionService({
      config: ENABLED,
      resolver: fx.resolver,
      hooks: {
        now: () => 5_000,
        persist: (state) => {
          saved = state
        },
        onStop: () => {
          stops += 1
        },
      },
    })
    const intake = await service.recordOwnerEvent(ownerEvent())
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const first = await service.stop(OWNER, { executionId: intake.executionId })
    expect(first).toMatchObject({
      ok: true,
      executionId: intake.executionId,
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
      preservedWorktrees: [],
    })
    expect(stops).toBe(1)
    if (!first.ok) return
    const persistedStops = stops
    const persistedState = saved as ExecutionRegistryState | undefined
    expect(persistedState?.executions[intake.executionId]?.cancellationGeneration).toBe(1)
    const repeated = await service.stop(OWNER, { executionId: intake.executionId })
    expect(repeated).toEqual(first)
    expect(stops).toBe(persistedStops)
    const status = await service.status(OWNER, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.state).toBe('stopped')
      expect(status.nextAssessmentAt).toBeNull()
      // Stop disarms the timer and admission while preserving pending evidence.
      expect(status.assessmentsDue).toMatchObject([
        { executionId: intake.executionId, kind: 'intake' },
      ])
    }
    const reopened = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
      completion: 'implement',
    })
    expect(reopened.ok).toBe(false)
    if (!reopened.ok) expect(reopened.error.code).toBe('EXECUTION_STOPPED')
    const milestone = await service.recordMilestone(intake.executionId, 'progress_expiry', 10_000)
    expect(milestone.ok).toBe(false)
    if (!milestone.ok) expect(milestone.error.code).toBe('EXECUTION_STOPPED')

    // A restored registry preserves the worktree path on stop.
    const restoredState = persistedState as ExecutionRegistryState
    const summary = restoredState.executions[intake.executionId]
    expect(summary).toBeDefined()
    if (summary === undefined) return
    const withWorktree: ExecutionRegistryState = {
      ...restoredState,
      executions: {
        ...restoredState.executions,
        [intake.executionId]: {
          ...summary,
          lanes: summary.lanes.map((lane, index) =>
            index === 0 ? { ...lane, worktree: '/worktrees/wt-alpha' } : lane,
          ),
        },
      },
    }
    const restored = createInMemoryExecutionService({
      config: ENABLED,
      resolver: fx.resolver,
      state: withWorktree,
    })
    // The execution was stopped in the persisted state; a fresh restored copy reports it.
    const restoredStatus = await restored.status(OWNER, { executionId: intake.executionId })
    expect(restoredStatus.ok).toBe(true)
    if (restoredStatus.ok) expect(restoredStatus.state).toBe('stopped')
    const restoredStop = await restored.stop(OWNER, { executionId: intake.executionId })
    expect(restoredStop.ok).toBe(true)
    if (restoredStop.ok) expect(restoredStop.preservedWorktrees).toEqual(['/worktrees/wt-alpha'])
  })

  it('keeps retained status readable while disabled and prevents new admissions', async () => {
    const fx = fixture()
    let saved: ExecutionRegistryState | undefined
    const enabled = createInMemoryExecutionService({
      config: ENABLED,
      resolver: fx.resolver,
      hooks: {
        now: () => 1_000,
        persist: (state) => {
          saved = state
        },
      },
    })
    const intake = await enabled.recordOwnerEvent(ownerEvent())
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const disabled = createInMemoryExecutionService({
      config: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: fx.resolver,
      state: saved as ExecutionRegistryState,
    })
    const ignored = await disabled.recordOwnerEvent(ownerEvent({ eventId: 'event-new' }))
    expect(ignored).toEqual({ status: 'ignored', reason: 'continuous execution is disabled' })
    const begin = await disabled.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
      completion: 'implement',
    })
    expect(begin.ok).toBe(false)
    if (!begin.ok) {
      expect(begin.error.code).toBe('CAPABILITY_UNAVAILABLE')
      expect(begin.error.message).toContain('disabled')
    }
    const status = await disabled.status(OWNER, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.state).toBe('planning')
      expect(status.units).toHaveLength(3)
    }
    const stopped = await disabled.stop(OWNER, { executionId: intake.executionId })
    expect(stopped.ok).toBe(true)
    if (stopped.ok) expect(stopped.state).toBe('stopped')
  })

  it('redacts private source text and host material from responses and failures', async () => {
    const secret = 'SUPERSECRET-TOKEN-1234567890'
    const { service } = setup()
    const intake = await service.recordOwnerEvent(
      ownerEvent({ text: `implement alpha with credential ${secret}` }),
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const status = await service.status(OWNER, { executionId: intake.executionId })
    expect(JSON.stringify(status)).not.toContain(secret)
    const expanded = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'implement',
    })
    expect(expanded.ok).toBe(false)
    expect(JSON.stringify(expanded)).not.toContain(secret)
    expect(JSON.stringify(intake)).not.toContain(secret)
    const foreign = await service.status(
      { ...OWNER, sessionId: 'session-foreign' },
      { executionId: intake.executionId },
    )
    expect(foreign.ok).toBe(false)
    expect(JSON.stringify(foreign)).not.toContain('alpha')
    expect(JSON.stringify(foreign)).not.toContain(secret)
  })
})

describe('section 2 review regressions', () => {
  function namedFixture() {
    const changes = new Map<string, ChangePlanFact>([
      ['add-alpha', plan(['Alpha one'], ['src/add-alpha/'])],
      ['add-beta', plan(['Beta one'], ['src/add-beta/'])],
      ['add-gamma', plan(['Gamma one'], ['src/add-gamma/'])],
    ])
    return {
      changes,
      resolver: {
        activeChanges: () => [...changes.keys()],
        readChange: (_workspace, change) => changes.get(change),
      } satisfies ScopeResolver,
    }
  }

  function saved(options: {
    readonly config?: typeof ENABLED
    readonly resolver: ScopeResolver
    readonly state?: ExecutionRegistryState
    readonly now?: () => number
  }) {
    let persisted: ExecutionRegistryState | undefined = options.state
    let admits = 0
    let stops = 0
    const service = createInMemoryExecutionService({
      config: options.config ?? ENABLED,
      resolver: options.resolver,
      ...(options.state === undefined ? {} : { state: options.state }),
      hooks: {
        now: options.now ?? (() => 1_000),
        persist: (state) => {
          persisted = state
        },
        admit: () => {
          admits += 1
        },
        onStop: () => {
          stops += 1
        },
      },
    })
    return {
      service,
      saved: () => persisted,
      counts: () => ({ admits, stops }),
    }
  }

  it('ignores research requests and explicit implementation prohibitions before intake', async () => {
    const fx = namedFixture()
    const { service, counts } = saved({ resolver: fx.resolver })
    for (const [index, text] of [
      'Explain how to implement add-alpha. Do not implement anything.',
      'Explain how to implement add-alpha.',
      'Do not implement add-alpha; only research the options.',
      'How should add-alpha be implemented?',
      'Could you explain how to implement add-alpha?',
      'Can you explain how to implement add-alpha?',
      'Would you describe how to implement add-alpha?',
    ].entries()) {
      const result = await service.recordOwnerEvent(
        ownerEvent({ eventId: `research-${String(index)}`, text }),
      )
      expect(result.status, text).toBe('ignored')
    }
    const ambiguous = await service.recordOwnerEvent(
      ownerEvent({ eventId: 'ambiguous-1', text: 'Implement the workflow somehow' }),
    )
    expect(ambiguous.status).toBe('unresolved')
    if (ambiguous.status === 'unresolved') expect(ambiguous.code).toBe('OWNER_DECISION_REQUIRED')
    const begin = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['add-alpha'] },
      completion: 'implement',
    })
    expect(begin.ok).toBe(false)
    expect(counts().admits).toBe(0)
  })

  it('registers a standalone task scope from an explicit owner path', async () => {
    const fx = namedFixture()
    const { service } = saved({ resolver: fx.resolver })
    const intake = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'standalone-1',
        text: 'Implement the widget in src/widget.ts',
      }),
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(intake.authorization.scopeKind).toBe('task')
    expect(intake.authorization.units).toEqual([expect.stringMatching(/^task-/u)])
    expect(Object.values(intake.authorization.allowedPaths).flat()).toEqual(['src/widget.ts'])
  })

  it('recognizes ordinary fix, add and update implementation requests automatically', async () => {
    for (const [index, text] of [
      'Fix add-alpha',
      'Add tests for add-beta',
      'Update add-gamma documentation',
    ].entries()) {
      const fx = namedFixture()
      const { service } = saved({ resolver: fx.resolver })
      const intake = await service.recordOwnerEvent(
        ownerEvent({ eventId: `ordinary-${String(index)}`, text }),
      )
      expect(intake.status, text).toBe('authorized')
      if (intake.status === 'authorized') expect(intake.authorization.units).toHaveLength(1)
    }
  })

  it('recognizes OpenSpec slash commands and maps archive requests to the archive boundary', async () => {
    for (const [index, [text, completion]] of [
      ['/openspec-apply-change add-alpha', 'implement'],
      ['/openspec-propose add-beta', 'implement'],
      ['/openspec-explore add-gamma', 'implement'],
      ['/openspec-archive-change add-alpha', 'archive'],
      ['/openspec-archive add-beta', 'archive'],
      ['Archive add-gamma', 'archive'],
    ].entries()) {
      const fx = namedFixture()
      const { service } = saved({ resolver: fx.resolver })
      const intake = await service.recordOwnerEvent(
        ownerEvent({ eventId: `command-${String(index)}`, text }),
      )
      expect(intake.status, text).toBe('authorized')
      if (intake.status !== 'authorized') continue
      expect(intake.authorization.units, text).toHaveLength(1)
      expect(intake.authorization.completion, text).toBe(completion)
    }
  })

  it('recognizes an explicit owner target without an English verb', async () => {
    const fx = namedFixture()
    const change = await saved({ resolver: fx.resolver }).service.recordOwnerEvent(
      ownerEvent({ eventId: 'localized-change', text: 'Примени изменение add-alpha' }),
    )
    expect(change.status).toBe('authorized')
    if (change.status === 'authorized') {
      expect(change.authorization.units).toEqual(['add-alpha'])
      expect(change.authorization.completion).toBe('implement')
    }
    const path = await saved({ resolver: fx.resolver }).service.recordOwnerEvent(
      ownerEvent({ eventId: 'localized-path', text: 'Поправь src/widget.ts' }),
    )
    expect(path.status).toBe('authorized')
    if (path.status === 'authorized') {
      expect(path.authorization.scopeKind).toBe('task')
      expect(Object.values(path.authorization.allowedPaths).flat()).toEqual(['src/widget.ts'])
    }
  })

  it('surfaces an OpenSpec command without a resolvable target as an owner decision', async () => {
    const fx = namedFixture()
    const unknown = await saved({ resolver: fx.resolver }).service.recordOwnerEvent(
      ownerEvent({ eventId: 'command-unknown', text: '/openspec-propose add-new-change' }),
    )
    expect(unknown.status).toBe('unresolved')
    if (unknown.status === 'unresolved') expect(unknown.code).toBe('OWNER_DECISION_REQUIRED')
    const prohibited = await saved({ resolver: fx.resolver }).service.recordOwnerEvent(
      ownerEvent({
        eventId: 'command-prohibited',
        text: 'Do not apply /openspec-apply-change add-alpha',
      }),
    )
    expect(prohibited.status).toBe('ignored')
  })

  it('retains previous obligations on a priority clarification', async () => {
    const fx = namedFixture()
    const { service } = saved({ resolver: fx.resolver })
    const first = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'priority-1',
        text: 'Implement add-alpha, add-beta and add-gamma',
      }),
    )
    expect(first.status).toBe('authorized')
    if (first.status !== 'authorized') return
    const followUp = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'priority-2',
        originTurn: 2,
        text: 'Implement add-alpha first. Keep the remaining changes in scope.',
      }),
    )
    expect(followUp.status).toBe('authorized')
    if (followUp.status !== 'authorized') return
    expect(followUp.scopeRevision).toBe(1)
    expect(followUp.authorization.units).toEqual(['add-alpha', 'add-beta', 'add-gamma'])
    const partial = await service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['add-alpha'] },
      completion: 'implement',
    })
    expect(partial.ok).toBe(false)
    if (!partial.ok) {
      expect(partial.error.code).toBe('SCOPE_INCOMPLETE')
      expect(partial.error.details).toMatchObject({
        gaps: [{ id: 'add-beta' }, { id: 'add-gamma' }],
      })
    }
    const replay = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'priority-1',
        text: 'Implement add-alpha, add-beta and add-gamma',
      }),
    )
    expect(replay.status).toBe('authorized')
    if (replay.status === 'authorized') expect(replay.authorization.units).toHaveLength(3)
  })

  it('does not expand a pinned active-change snapshot when replaying one owner event', async () => {
    const fx = namedFixture()
    fx.changes.delete('add-gamma')
    const first = saved({ resolver: fx.resolver })
    const initial = await first.service.recordOwnerEvent(
      ownerEvent({ eventId: 'active-1', text: 'Implement all active changes' }),
    )
    expect(initial.status).toBe('authorized')
    if (initial.status !== 'authorized') return
    expect(initial.authorization.units).toEqual(['add-alpha', 'add-beta'])
    fx.changes.set('add-gamma', plan(['Gamma one'], ['src/add-gamma/']))
    const restarted = saved({
      resolver: fx.resolver,
      state: first.saved() as ExecutionRegistryState,
    })
    const replay = await restarted.service.recordOwnerEvent(
      ownerEvent({ eventId: 'active-1', text: 'Implement all active changes' }),
    )
    expect(replay.status).toBe('authorized')
    if (replay.status !== 'authorized') return
    expect(replay.created).toBe(false)
    expect(replay.scopeRevision).toBe(1)
    expect(replay.authorization.units).toEqual(['add-alpha', 'add-beta'])
    const status = await restarted.service.status(OWNER, {
      executionId: initial.executionId,
    })
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.units.map((unit) => unit.id)).toEqual(['add-alpha', 'add-beta'])
      expect(status.scopeRevision).toBe(1)
    }
    const revision = await restarted.service.recordOwnerEvent(
      ownerEvent({
        eventId: 'active-2',
        originTurn: 2,
        text: 'Implement all active changes',
      }),
    )
    expect(revision.status).toBe('authorized')
    if (revision.status === 'authorized') {
      expect(revision.scopeRevision).toBe(2)
      expect(revision.authorization.units).toEqual(['add-alpha', 'add-beta', 'add-gamma'])
    }
  })

  it('persists an unresolved intake obligation until an authenticated clarification resolves it', async () => {
    const fx = namedFixture()
    const first = saved({ resolver: fx.resolver })
    const unresolved = await first.service.recordOwnerEvent(
      ownerEvent({ eventId: 'pending-1', text: 'Implement the widget' }),
    )
    expect(unresolved.status).toBe('unresolved')
    if (unresolved.status === 'unresolved') {
      expect(unresolved.code).toBe('OWNER_DECISION_REQUIRED')
    }
    const persisted = first.saved() as
      | (ExecutionRegistryState & {
          readonly pendingIntakes?: Record<string, { readonly message: string }>
        })
      | undefined
    expect(
      persisted?.pendingIntakes?.['session-owner\u0000/workspace\u0000/workspace']?.message,
    ).toContain('does not identify')
    const restarted = saved({
      resolver: fx.resolver,
      state: first.saved() as ExecutionRegistryState,
    })
    const clarified = await restarted.service.recordOwnerEvent(
      ownerEvent({
        eventId: 'clarify-1',
        sourceKind: 'authenticated_clarification',
        originTurn: 2,
        text: 'src/widget.ts',
      }),
    )
    expect(clarified.status).toBe('authorized')
    if (clarified.status !== 'authorized') return
    expect(clarified.authorization.scopeKind).toBe('task')
    expect(Object.values(clarified.authorization.allowedPaths).flat()).toEqual(['src/widget.ts'])
    const resolvedState = restarted.saved() as
      | (ExecutionRegistryState & { readonly pendingIntakes?: Record<string, unknown> })
      | undefined
    expect(resolvedState?.pendingIntakes ?? {}).toEqual({})
  })

  it('distinguishes implementation delegation from a full child ban and persists begin restrictions', async () => {
    const fx = namedFixture()
    const implementationOnly = saved({ resolver: fx.resolver })
    const alone = await implementationOnly.service.recordOwnerEvent(
      ownerEvent({ eventId: 'alone-1', text: 'Implement add-alpha alone' }),
    )
    expect(alone.status).toBe('authorized')
    if (alone.status === 'authorized') {
      expect(alone.authorization.parallel).toBe(false)
      expect((alone.authorization as { readonly childDelegation?: string }).childDelegation).toBe(
        'allowed',
      )
    }
    const fullBan = saved({ resolver: fx.resolver })
    const noChildren = await fullBan.service.recordOwnerEvent(
      ownerEvent({ eventId: 'ban-1', text: 'Implement add-alpha and add-beta. No subagents.' }),
    )
    expect(noChildren.status).toBe('authorized')
    if (noChildren.status === 'authorized') {
      expect(noChildren.authorization.parallel).toBe(false)
      expect(
        (noChildren.authorization as { readonly childDelegation?: string }).childDelegation,
      ).toBe('forbidden')
    }
    const restricted = saved({ resolver: fx.resolver })
    const initial = await restricted.service.recordOwnerEvent(
      ownerEvent({ eventId: 'begin-1', text: 'Implement add-alpha' }),
    )
    expect(initial.status).toBe('authorized')
    if (initial.status !== 'authorized') return
    const begun = await restricted.service.begin(OWNER, {
      scope: { kind: 'changes', changes: ['add-alpha'] },
      completion: 'implement',
      parallel: false,
    })
    expect(begun.ok).toBe(true)
    if (begun.ok) expect(begun.parallel).toBe(false)
    const status = await restricted.service.status(OWNER, { executionId: initial.executionId })
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.parallel).toBe(false)
    const restored = saved({
      resolver: fx.resolver,
      state: restricted.saved() as ExecutionRegistryState,
    })
    const restoredStatus = await restored.service.status(OWNER, {
      executionId: initial.executionId,
    })
    expect(restoredStatus.ok).toBe(true)
    if (restoredStatus.ok) expect(restoredStatus.parallel).toBe(false)
  })

  it('allocates unique monotonic milestone ids from persisted state and keeps attempt replay stable', async () => {
    const fx = namedFixture()
    const first = saved({ resolver: fx.resolver })
    const intake = await first.service.recordOwnerEvent(
      ownerEvent({ eventId: 'ids-1', text: 'Implement add-alpha' }),
    )
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const one = await first.service.recordMilestone(intake.executionId, 'turn_close', 2_000)
    const two = await first.service.recordMilestone(intake.executionId, 'turn_close', 3_000)
    expect(one.ok).toBe(true)
    expect(two.ok).toBe(true)
    if (!one.ok || !two.ok) return
    const firstId = one.assessmentsDue.find((trigger) => trigger.kind === 'turn_close')?.triggerId
    const secondId = two.assessmentsDue
      .filter((trigger) => trigger.kind === 'turn_close')
      .at(-1)?.triggerId
    expect(firstId).toBeDefined()
    expect(secondId).toBeDefined()
    expect(secondId).not.toBe(firstId)
    const restarted = saved({
      resolver: fx.resolver,
      state: first.saved() as ExecutionRegistryState,
    })
    const three = await restarted.service.recordMilestone(intake.executionId, 'turn_close', 4_000)
    expect(three.ok).toBe(true)
    if (!three.ok) return
    const thirdId = three.assessmentsDue
      .filter((trigger) => trigger.kind === 'turn_close')
      .at(-1)?.triggerId
    expect(thirdId).not.toBe(secondId)
    const stable = await restarted.service.recordMilestone(
      intake.executionId,
      'checkpoint',
      5_000,
      'call-7',
    )
    const stableReplay = await restarted.service.recordMilestone(
      intake.executionId,
      'checkpoint',
      6_000,
      'call-7',
    )
    expect(stable.ok).toBe(true)
    expect(stableReplay.ok).toBe(true)
    if (stable.ok && stableReplay.ok) {
      const stableIds = stable.assessmentsDue
        .filter((trigger) => trigger.kind === 'checkpoint')
        .map((trigger) => trigger.triggerId)
      const replayIds = stableReplay.assessmentsDue
        .filter((trigger) => trigger.kind === 'checkpoint')
        .map((trigger) => trigger.triggerId)
      expect(replayIds).toEqual(stableIds)
      expect(stableIds).toHaveLength(1)
    }
  })

  it('retains obligations when priority instructions forbid dropping them or a standalone task is added', async () => {
    const fx = namedFixture()
    const { service } = saved({ resolver: fx.resolver })
    const first = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'keep-1',
        text: 'Implement add-alpha, add-beta and add-gamma',
      }),
    )
    expect(first.status).toBe('authorized')
    if (first.status !== 'authorized') return
    const followUp = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'keep-2',
        originTurn: 2,
        text: 'Implement add-alpha first. Do not drop any of the remaining changes.',
      }),
    )
    expect(followUp.status).toBe('authorized')
    if (followUp.status !== 'authorized') return
    expect(followUp.scopeRevision).toBe(1)
    expect(followUp.authorization.units).toEqual(['add-alpha', 'add-beta', 'add-gamma'])
    const addedTask = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'keep-3',
        originTurn: 3,
        text: 'Also implement the widget in src/widget.ts',
      }),
    )
    expect(addedTask.status).toBe('authorized')
    if (addedTask.status !== 'authorized') return
    expect(addedTask.authorization.units).toEqual(
      expect.arrayContaining(['add-alpha', 'add-beta', 'add-gamma']),
    )
    expect(addedTask.authorization.units.some((unit) => unit.startsWith('task-'))).toBe(true)
    expect(addedTask.scopeRevision).toBe(2)
    const status = await service.status(OWNER, { executionId: first.executionId })
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.units.map((unit) => unit.id)).toEqual(
        expect.arrayContaining(['add-alpha', 'add-beta', 'add-gamma']),
      )
      expect(status.units.some((unit) => String(unit.id).startsWith('task-'))).toBe(true)
    }
  })

  it('keeps unresolved owner obligations for another goal and accepts only linked clarifications', async () => {
    const fx = namedFixture()
    const { service, saved: persistedState } = saved({ resolver: fx.resolver })
    const pending = await service.recordOwnerEvent(
      ownerEvent({ eventId: 'goal-a-1', goalEpoch: 'g1:1:abc', text: 'Implement the widget' }),
    )
    expect(pending.status).toBe('unresolved')
    const otherGoal = await service.recordOwnerEvent(
      ownerEvent({ eventId: 'goal-b-1', goalEpoch: 'g2:1:def', text: 'Implement add-beta' }),
    )
    expect(otherGoal.status).toBe('authorized')
    const state = persistedState() as
      | (ExecutionRegistryState & {
          readonly pendingIntakes?: Record<string, { readonly goalEpoch?: string }>
        })
      | undefined
    expect(
      Object.values(state?.pendingIntakes ?? {}).some((entry) => entry.goalEpoch === 'g1:1:abc'),
    ).toBe(true)
    const unlinked = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'unlinked-1',
        sourceKind: 'authenticated_clarification',
        originTurn: 2,
        goalEpoch: 'g1:1:abc',
        text: 'Do not implement add-alpha.',
      }),
    )
    expect(unlinked.status).toBe('ignored')
    const wrongGoal = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'wrong-goal-1',
        sourceKind: 'authenticated_clarification',
        originTurn: 2,
        goalEpoch: 'g2:1:def',
        text: 'src/widget.ts',
      }),
    )
    expect(wrongGoal.status).toBe('ignored')
    const linked = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'goal-a-2',
        sourceKind: 'authenticated_clarification',
        originTurn: 2,
        goalEpoch: 'g1:1:abc',
        text: 'src/widget.ts',
      }),
    )
    expect(linked.status).toBe('authorized')
    if (linked.status === 'authorized') {
      expect(Object.values(linked.authorization.allowedPaths).flat()).toContain('src/widget.ts')
    }
  })

  it('inherits delegation restrictions through clarifications unless the owner explicitly relaxes them', async () => {
    const fx = namedFixture()
    const { service } = saved({ resolver: fx.resolver })
    const restricted = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'restrict-1',
        text: 'Implement add-alpha and add-beta. No subagents.',
      }),
    )
    expect(restricted.status).toBe('authorized')
    if (restricted.status !== 'authorized') return
    expect(restricted.authorization.parallel).toBe(false)
    const prioritized = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'restrict-2',
        originTurn: 2,
        text: 'Implement add-alpha first. Keep the remaining changes in scope.',
      }),
    )
    expect(prioritized.status).toBe('authorized')
    if (prioritized.status !== 'authorized') return
    expect(prioritized.authorization.parallel).toBe(false)
    expect(
      (prioritized.authorization as { readonly childDelegation?: string }).childDelegation,
    ).toBe('forbidden')
    expect(prioritized.scopeRevision).toBe(1)
    const relaxed = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'restrict-3',
        originTurn: 3,
        text: 'Implement add-alpha first. You may now use subagents.',
      }),
    )
    expect(relaxed.status).toBe('authorized')
    if (relaxed.status === 'authorized') {
      expect(relaxed.authorization.parallel).toBe(true)
      expect((relaxed.authorization as { readonly childDelegation?: string }).childDelegation).toBe(
        'allowed',
      )
    }
  })

  it('ignores an unlinked prohibitive clarification reply and excludes read-only reference paths', async () => {
    const fx = namedFixture()
    const { service } = saved({ resolver: fx.resolver })
    const forbidden = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'reply-1',
        sourceKind: 'authenticated_clarification',
        originTurn: 1,
        text: 'Do not implement add-alpha.',
      }),
    )
    expect(forbidden.status).toBe('ignored')
    const intake = await service.recordOwnerEvent(
      ownerEvent({
        eventId: 'readonly-1',
        text: 'Implement the widget in src/widget.ts. Use src/example.ts only as a read-only reference.',
      }),
    )
    expect(intake.status).toBe('authorized')
    if (intake.status === 'authorized') {
      expect(Object.values(intake.authorization.allowedPaths).flat()).toEqual(['src/widget.ts'])
    }
  })
})
