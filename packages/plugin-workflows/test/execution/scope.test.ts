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
