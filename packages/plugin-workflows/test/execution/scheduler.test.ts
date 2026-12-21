import { describe, expect, it } from 'vitest'
import type {
  AuthorizationRecord,
  CapacityWait,
  ChangeLeadAssignment,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import {
  authorizeChangeLeadOperation,
  EMPTY_EXECUTION_REGISTRY,
} from '../../src/host/execution/contracts.ts'
import type {
  AssignmentSubmission,
  AssignmentSubmissionAck,
} from '../../src/host/execution/dispatch.ts'
import {
  computeSchedulingCapacity,
  ExecutionScheduler,
  ManualSchedulerClock,
  releaseInactiveChangeLeads,
  replaceChangeLeadOwner,
  resumeChangeLeadSession,
  runtimeSlotsForRole,
  type SchedulerEnvironment,
  verifyCapacityWait,
} from '../../src/host/execution/scheduler.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

const ROOT = 'root-session'
const REPO = 'repo-capacity'

function leadFixture(index: number, writing: boolean): ChangeLeadAssignment {
  const change = `change-${String(index).padStart(2, '0')}`
  return changeLeadAssignmentFixture({
    change,
    rootSessionId: ROOT,
    rootExecutionId: 'exec-root',
    repositoryId: REPO,
    canonicalWorkspace: `/worktrees/wt-${change}`,
    branch: `change/${change}`,
    leadSessionId: `lead-${change}`,
    writing,
  })
}

function stateWithLeads(leads: readonly ChangeLeadAssignment[]): ExecutionRegistryState {
  return {
    ...EMPTY_EXECUTION_REGISTRY,
    changeLeads: Object.fromEntries(leads.map((entry) => [entry.change, entry])),
  }
}

function writeExecutionFixture(input: {
  readonly executionId: string
  readonly change: string
  readonly laneId: string
  readonly completion?: ExecutionSummary['completion']
}): {
  readonly execution: ExecutionSummary
  readonly authorization: AuthorizationRecord
  readonly lane: ExecutionLane
} {
  const executionId = input.executionId
  const unitId = `unit-${input.change}`
  const lane: ExecutionLane = {
    id: input.laneId,
    executionId,
    unitId,
    kind: 'plan',
    state: 'ready',
    owner: `worker-${input.change}`,
    taskCoverage: ['1.1'],
    paths: [`src/${input.change}/**`],
    mode: 'write',
    dependencies: [],
    fingerprint: `fp-${input.change}`,
    worktree: `/worktrees/wt-${input.change}`,
    branch: `lane/${input.change}`,
  }
  const execution: ExecutionSummary = {
    executionId,
    authorizationId: `auth-${input.change}`,
    rootSessionId: ROOT,
    workspaceId: ROOT,
    repositoryId: REPO,
    scopeRevision: 1,
    state: 'running',
    completion: input.completion ?? 'implement',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [],
    units: [
      { id: unitId, change: input.change, tasks: ['1.1'], paths: [`src/${input.change}/**`] },
    ],
    lanes: [lane],
    assessmentsDue: [],
    bottleneckIds: [],
    generation: 1,
    cancellationGeneration: 0,
  }
  const authorization: AuthorizationRecord = {
    authorizationId: execution.authorizationId,
    sourceKind: 'direct_owner_event',
    sourceEventId: `event-${input.change}`,
    rootSessionId: ROOT,
    originTurn: 1,
    repositoryId: REPO,
    workspaceId: ROOT,
    scopeRevision: 1,
    scopeKind: 'changes',
    outcomeDigest: 'digest',
    outcomes: [],
    units: [input.change],
    allowedPaths: {},
    completion: execution.completion,
    parallel: true,
    generation: 1,
  }
  return { execution, authorization, lane }
}

function stateWithExecution(
  leads: readonly ChangeLeadAssignment[],
  fixture: ReturnType<typeof writeExecutionFixture>,
): ExecutionRegistryState {
  return {
    ...stateWithLeads(leads),
    executions: { [fixture.execution.executionId]: fixture.execution },
    authorizations: { [fixture.authorization.authorizationId]: fixture.authorization },
    lanes: {
      [`${fixture.execution.executionId}\u0000${fixture.lane.id}`]: fixture.lane,
    },
  }
}

function recordingScheduler(
  state: ExecutionRegistryState,
  environment: SchedulerEnvironment,
  submitted: AssignmentSubmission[],
): ExecutionScheduler {
  return new ExecutionScheduler({
    clock: new ManualSchedulerClock(10_000),
    state,
    observe: () => environment,
    submit: (submission) => {
      submitted.push(submission)
      return {
        assignmentId: submission.attempt.assignmentId,
        kind: submission.kind,
        childId: `child-${submission.attempt.assignmentId}`,
        accepted: true,
        messageId: 'msg',
        deliveryId: 'msg',
      } satisfies AssignmentSubmissionAck
    },
  })
}

function runtimeOccupants(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    occupantId: `other-${String(index)}`,
    treeId: ROOT,
    role:
      index === 0
        ? ('review' as const)
        : index === 1
          ? ('assessment' as const)
          : ('other' as const),
    kind: 'external' as const,
    phase: 'resident' as const,
  }))
}

describe('shared Change Lead capacity accounting', () => {
  it('accounts fifteen active changes against shared runtime limits, eight writing lanes and review/assessment headroom', () => {
    const leads = Array.from({ length: 15 }, (_, index) => leadFixture(index, index < 8))
    const state = stateWithLeads(leads)
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const capacity = computeSchedulingCapacity(state, environment)
    const repository = capacity.repositories[REPO]
    expect(repository).toMatchObject({ limit: 8, occupied: 8, available: 0 })
    expect(repository?.occupyingIds).toHaveLength(8)
    const tree = capacity.trees[ROOT]
    if (tree === undefined) throw new Error('the shared tree capacity is missing')
    expect(tree).toMatchObject({
      limit: 32,
      occupied: 15,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 15,
    })
    expect(tree?.occupyingIds.filter((id) => id.startsWith('change-lead:'))).toHaveLength(15)
    expect(runtimeSlotsForRole(tree, 'writing')).toBe(15)
    expect(runtimeSlotsForRole(tree, 'assessment')).toBe(16)
    expect(runtimeSlotsForRole(tree, 'review')).toBe(17)

    // Lower effective runtime limit still preserves both headroom slots.
    const lower = computeSchedulingCapacity(stateWithLeads(leads.slice(0, 8)), {
      runtime: [{ treeId: ROOT, limit: 12, occupants: [] }],
      repositoryWritingLimit: 8,
    })
    expect(lower.trees[ROOT]).toMatchObject({
      limit: 12,
      occupied: 8,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 2,
    })

    // Existing runtime occupants for a lead session are not double-counted.
    const withObservedLead = computeSchedulingCapacity(state, {
      runtime: [
        {
          treeId: ROOT,
          limit: 32,
          occupants: [
            {
              occupantId: 'child-lead-00',
              treeId: ROOT,
              role: 'other',
              kind: 'local',
              phase: 'resident',
              childId: 'lead-change-00',
            },
          ],
        },
      ],
      repositoryWritingLimit: 8,
    })
    expect(withObservedLead.trees[ROOT]?.occupied).toBe(15)
  })

  it('does not count logical assignments without physical lead sessions as resident runtime sessions', () => {
    const leads = Array.from({ length: 15 }, (_, index) => {
      const { leadSessionId: _omitted, ...rest } = leadFixture(index, false)
      return rest as ChangeLeadAssignment
    })
    const state = stateWithLeads(leads)
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 12, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const capacity = computeSchedulingCapacity(state, environment)
    expect(capacity.trees[ROOT]).toMatchObject({
      limit: 12,
      occupied: 0,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 10,
    })
    const activated = replaceChangeLeadOwner({
      state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-activated',
      confirmedInactiveAssignmentIds: [leads[0]?.assignmentId ?? ''],
      environment,
      now: 30_000,
    })
    expect(activated).toMatchObject({ ok: true })
    if (!activated.ok) return
    expect(computeSchedulingCapacity(activated.state, environment).trees[ROOT]).toMatchObject({
      occupied: 1,
      newSlots: 9,
    })
    const activatedLeads = Array.from({ length: 15 }, (_, index) => leadFixture(index, false))
    expect(
      computeSchedulingCapacity(stateWithLeads(activatedLeads), environment).trees[ROOT],
    ).toMatchObject({ occupied: 15, newSlots: 0 })
  })

  it('releases confirmed inactive lead sessions while keeping obligations recoverable and prevents overlapping resumed sessions', () => {
    const alpha = leadFixture(0, true)
    const beta = leadFixture(1, false)
    const state = stateWithLeads([alpha, beta])
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const before = computeSchedulingCapacity(state, environment)
    expect(before.trees[ROOT]?.occupied).toBe(2)
    expect(before.repositories[REPO]?.occupied).toBe(1)

    const refused = releaseInactiveChangeLeads({
      state,
      confirmedInactiveSessions: [],
      preservedObligations: { [alpha.assignmentId]: ['review:alpha'] },
      now: 2_000,
    })
    expect(refused.released).toEqual([])
    expect(refused.refused.map((entry) => entry.assignmentId)).toContain(alpha.assignmentId)
    expect(refused.state).toBe(state)

    const released = releaseInactiveChangeLeads({
      state,
      confirmedInactiveSessions: ['lead-change-00'],
      preservedObligations: { [alpha.assignmentId]: ['review:alpha'] },
      now: 3_000,
    })
    expect(released.released).toHaveLength(1)
    const parked = released.state.changeLeads?.['change-00']
    expect(parked).toMatchObject({
      state: 'parked',
      obligations: ['review:alpha'],
      generation: 1,
      canonicalWorkspace: alpha.canonicalWorkspace,
    })
    expect(parked?.leadSessionId).toBeUndefined()
    const afterRelease = computeSchedulingCapacity(released.state, environment)
    expect(afterRelease.trees[ROOT]?.occupied).toBe(1)
    expect(afterRelease.repositories[REPO]?.occupied).toBe(0)

    const resumed = resumeChangeLeadSession({
      state: released.state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-resumed',
      now: 4_000,
    })
    expect(resumed.ok).toBe(true)
    if (!resumed.ok) return
    expect(resumed.assignment).toMatchObject({
      state: 'active',
      generation: 2,
      leadSessionId: 'lead-change-00-resumed',
      obligations: ['review:alpha'],
    })
    const overlap = resumeChangeLeadSession({
      state: resumed.state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-next',
      confirmedInactiveSessions: [],
      now: 5_000,
    })
    expect(overlap).toMatchObject({ ok: false, code: 'SESSION_STILL_ACTIVE' })
    const confirmed = resumeChangeLeadSession({
      state: resumed.state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-next',
      confirmedInactiveSessions: ['lead-change-00-resumed'],
      now: 6_000,
    })
    expect(confirmed.ok).toBe(true)
    if (confirmed.ok) {
      expect(confirmed.assignment.completedOperations).toEqual([])
      expect(confirmed.assignment.generation).toBe(3)
    }
  })

  it('admits waiting eligible work into a slot released by an inactive lead session', async () => {
    const leads = Array.from({ length: 8 }, (_, index) => leadFixture(index, true))
    const lane: ExecutionLane = {
      id: 'gamma#1',
      executionId: 'exec-gamma',
      unitId: 'unit-gamma',
      kind: 'plan',
      state: 'ready',
      owner: 'worker-gamma',
      taskCoverage: ['1.1'],
      paths: ['src/gamma/**'],
      mode: 'write',
      dependencies: [],
      fingerprint: 'fp-gamma',
      worktree: '/worktrees/wt-gamma',
      branch: 'lane/gamma',
    }
    const execution: ExecutionSummary = {
      executionId: 'exec-gamma',
      authorizationId: 'auth-gamma',
      rootSessionId: ROOT,
      workspaceId: ROOT,
      repositoryId: REPO,
      scopeRevision: 1,
      state: 'running',
      completion: 'implement',
      parallel: true,
      writingLimit: 8,
      maxWriteLanes: 8,
      assessmentIntervalSeconds: 900,
      outcomes: [],
      units: [{ id: 'unit-gamma', change: 'gamma', tasks: ['1.1'], paths: ['src/gamma/**'] }],
      lanes: [lane],
      assessmentsDue: [],
      bottleneckIds: [],
      generation: 1,
      cancellationGeneration: 0,
    }
    const authorization: AuthorizationRecord = {
      authorizationId: 'auth-gamma',
      sourceKind: 'direct_owner_event',
      sourceEventId: 'event-gamma',
      rootSessionId: ROOT,
      originTurn: 1,
      repositoryId: REPO,
      workspaceId: ROOT,
      scopeRevision: 1,
      scopeKind: 'changes',
      outcomeDigest: 'digest',
      outcomes: [],
      units: ['gamma'],
      allowedPaths: {},
      completion: 'implement',
      parallel: true,
      generation: 1,
    }
    const saturated: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { [execution.executionId]: execution },
      authorizations: { [authorization.authorizationId]: authorization },
      lanes: { [`${execution.executionId}\u0000${lane.id}`]: lane },
      changeLeads: Object.fromEntries(leads.map((entry) => [entry.change, entry])),
    }
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const submitted: AssignmentSubmission[] = []
    const makeScheduler = (state: ExecutionRegistryState) =>
      new ExecutionScheduler({
        clock: new ManualSchedulerClock(10_000),
        state,
        observe: () => environment,
        submit: (submission) => {
          submitted.push(submission)
          return {
            assignmentId: submission.attempt.assignmentId,
            kind: submission.kind,
            childId: `child-${submission.attempt.assignmentId}`,
            accepted: true,
            messageId: 'msg',
            deliveryId: 'msg',
          } satisfies AssignmentSubmissionAck
        },
      })
    const blockedScheduler = makeScheduler(saturated)
    const blocked = await blockedScheduler.reconcile()
    expect(blocked?.admissions).toEqual([])
    const blockedState = blockedScheduler.snapshot()
    const wait = Object.values(blockedState.waits)[0] as CapacityWait
    expect(wait).toMatchObject({ requiredResource: 'writing', effectiveLimit: 8 })
    expect(verifyCapacityWait(wait, blockedState, environment)).toEqual({ ok: true })
    blockedScheduler.dispose()

    const released = releaseInactiveChangeLeads({
      state: blockedState,
      confirmedInactiveSessions: ['lead-change-00'],
      preservedObligations: {
        [leads[0]?.assignmentId ?? 'change-lead:change-00']: ['review:change-00'],
      },
      now: 11_000,
    })
    expect(verifyCapacityWait(wait, released.state, environment)).toMatchObject({
      ok: false,
      reason: 'capacity_available',
    })
    const refillScheduler = makeScheduler(released.state)
    const refilled = await refillScheduler.reconcile()
    expect(refilled?.admissions).toHaveLength(1)
    expect(submitted).toHaveLength(1)
    expect(submitted[0]?.attempt.laneId).toBe('gamma#1')
    refillScheduler.dispose()
  })

  it('releases the physical write permit on park and refuses resume when shared runtime or repository capacity is saturated', async () => {
    const leads = Array.from({ length: 15 }, (_, index) => leadFixture(index, index < 8))
    const fixture = writeExecutionFixture({
      executionId: 'exec-gamma',
      change: 'gamma',
      laneId: 'gamma#1',
    })
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: runtimeOccupants(17) }],
      repositoryWritingLimit: 8,
    }
    const released = releaseInactiveChangeLeads({
      state: stateWithExecution(leads, fixture),
      confirmedInactiveSessions: ['lead-change-00'],
      preservedObligations: { 'change-lead:change-00': ['review:change-00'] },
      now: 11_000,
    })
    expect(released.released).toHaveLength(1)
    expect(released.released[0]).toMatchObject({ writing: false })
    expect(released.released[0]?.writingCallId).toBeUndefined()
    expect(released.state.changeLeads?.['change-00']?.writing).toBe(false)

    const submitted: AssignmentSubmission[] = []
    const scheduler = recordingScheduler(released.state, environment, submitted)
    const admitted = await scheduler.reconcile()
    expect(admitted?.admissions.map((entry) => entry.laneId)).toEqual(['gamma#1'])
    const saturated = scheduler.snapshot()
    const capacity = computeSchedulingCapacity(saturated, environment)
    expect(capacity.trees[ROOT]).toMatchObject({ limit: 32, occupied: 32 })
    expect(capacity.repositories[REPO]).toMatchObject({ limit: 8, occupied: 8, available: 0 })
    scheduler.dispose()

    const refused = resumeChangeLeadSession({
      state: saturated,
      change: 'change-00',
      leadSessionId: 'lead-change-00-resumed',
      environment,
      now: 12_000,
    })
    expect(refused).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
    expect(computeSchedulingCapacity(saturated, environment).trees[ROOT]?.occupied).toBe(32)

    const reservedLeads = Array.from({ length: 8 }, (_, index) => leadFixture(index, false))
    const reservedEnvironment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 10, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const reservedReleased = releaseInactiveChangeLeads({
      state: stateWithExecution(reservedLeads, fixture),
      confirmedInactiveSessions: ['lead-change-00'],
      preservedObligations: { 'change-lead:change-00': ['review:change-00'] },
      now: 13_000,
    })
    const reservedSubmitted: AssignmentSubmission[] = []
    const reservedScheduler = recordingScheduler(
      reservedReleased.state,
      reservedEnvironment,
      reservedSubmitted,
    )
    await reservedScheduler.reconcile()
    const reservedState = reservedScheduler.snapshot()
    reservedScheduler.dispose()
    const reservedCapacity = computeSchedulingCapacity(reservedState, reservedEnvironment)
    expect(reservedCapacity.trees[ROOT]).toMatchObject({
      occupied: 8,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 0,
    })
    const reserveRefused = resumeChangeLeadSession({
      state: reservedState,
      change: 'change-00',
      leadSessionId: 'lead-change-00-reserved',
      environment: reservedEnvironment,
      now: 14_000,
    })
    expect(reserveRefused).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
  })

  it('never releases an unconfirmed active assignment without a lead session identifier', async () => {
    const observed = leadFixture(7, true)
    const { leadSessionId: _omitted, ...withoutSession } = observed
    const leads = [
      ...Array.from({ length: 7 }, (_, index) => leadFixture(index, true)),
      { ...withoutSession, leadSessionId: undefined } as ChangeLeadAssignment,
    ]
    const fixture = writeExecutionFixture({
      executionId: 'exec-gamma',
      change: 'gamma',
      laneId: 'gamma#1',
    })
    const state = stateWithExecution(leads, fixture)
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
    }
    const refused = releaseInactiveChangeLeads({
      state,
      confirmedInactiveSessions: ['secret'],
      preservedObligations: { [observed.assignmentId]: ['review:gamma'] },
      now: 15_000,
    })
    expect(refused.released).toEqual([])
    expect(refused.refused.map((entry) => entry.assignmentId)).toContain(observed.assignmentId)
    expect(refused.state).toBe(state)

    const submitted: AssignmentSubmission[] = []
    const scheduler = recordingScheduler(refused.state, environment, submitted)
    const blocked = await scheduler.reconcile()
    expect(blocked?.admissions).toEqual([])
    scheduler.dispose()

    const confirmed = releaseInactiveChangeLeads({
      state,
      confirmedInactiveSessions: [],
      confirmedInactiveAssignmentIds: [observed.assignmentId],
      preservedObligations: { [observed.assignmentId]: ['review:gamma'] },
      now: 16_000,
    })
    expect(confirmed.released).toHaveLength(1)
    expect(confirmed.released[0]).toMatchObject({
      assignmentId: observed.assignmentId,
      state: 'parked',
      writing: false,
    })
  })

  it('uses one replacement mechanism with generation increments, unique sessions and same-session continuation', () => {
    const alpha = leadFixture(0, true)
    const beta = leadFixture(1, false)
    const state = stateWithLeads([alpha, beta])
    const same = resumeChangeLeadSession({
      state,
      change: 'change-00',
      leadSessionId: 'lead-change-00',
      now: 20_000,
    })
    expect(same).toMatchObject({ ok: true, repeated: true })
    if (!same.ok) return
    expect(same.assignment.generation).toBe(1)
    expect(same.assignment.writing).toBe(true)
    expect(same.state).toBe(state)

    const replaced = resumeChangeLeadSession({
      state,
      change: 'change-00',
      leadSessionId: 'replacement-id',
      confirmedInactiveSessions: ['lead-change-00'],
      now: 21_000,
    })
    expect(replaced.ok).toBe(true)
    if (!replaced.ok) return
    expect(replaced.assignment).toMatchObject({
      generation: 2,
      leadSessionId: 'replacement-id',
      writing: false,
    })
    expect(
      authorizeChangeLeadOperation(replaced.assignment, {
        change: 'change-00',
        generation: 1,
        operation: 'task_tick',
      }),
    ).toMatchObject({ allowed: false, code: 'STALE_GENERATION' })
    expect(
      authorizeChangeLeadOperation(replaced.assignment, {
        change: 'change-00',
        generation: 2,
        operation: 'task_tick',
      }),
    ).toMatchObject({ allowed: true })

    const occupied = resumeChangeLeadSession({
      state: replaced.state,
      change: 'change-00',
      leadSessionId: 'lead-change-01',
      confirmedInactiveSessions: ['replacement-id'],
      now: 22_000,
    })
    expect(occupied).toMatchObject({ ok: false, code: 'ASSIGNMENT_CONFLICT' })
  })

  it('evaluates change dependencies before admitting lanes while leaving independent work runnable', async () => {
    const parent = leadFixture(0, false)
    const gamma = writeExecutionFixture({
      executionId: 'exec-gamma',
      change: 'gamma',
      laneId: 'gamma#1',
    })
    const delta = writeExecutionFixture({
      executionId: 'exec-delta',
      change: 'delta',
      laneId: 'delta#1',
    })
    const depends = {
      id: 'gamma->change-00:implementation',
      change: 'gamma',
      predecessor: 'change-00',
      kind: 'implementation' as const,
      prerequisite: 'implementation input',
      requiredRevision: 'impl-v1',
    }
    const base: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: {
        [gamma.execution.executionId]: gamma.execution,
        [delta.execution.executionId]: delta.execution,
      },
      authorizations: {
        [gamma.authorization.authorizationId]: gamma.authorization,
        [delta.authorization.authorizationId]: delta.authorization,
      },
      lanes: {
        [`${gamma.execution.executionId}\u0000${gamma.lane.id}`]: gamma.lane,
        [`${delta.execution.executionId}\u0000${delta.lane.id}`]: delta.lane,
      },
      changeLeads: { 'change-00': parent },
      changeDependencies: { [depends.id]: depends },
    }
    const environment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
      dependencyWorld: {
        facts: [],
        commitParents: { 'child-base': ['impl-v1'] },
        checkouts: { gamma: 'child-base' },
      },
    }
    const blockedSubmitted: AssignmentSubmission[] = []
    const blockedScheduler = recordingScheduler(base, environment, blockedSubmitted)
    const blockedPass = await blockedScheduler.reconcile()
    expect(blockedPass?.admissions.map((entry) => entry.laneId)).toEqual(['delta#1'])
    blockedScheduler.dispose()

    const confirmedParent: ChangeLeadAssignment = {
      ...parent,
      delivery: { ...parent.delivery, implementationRevision: 'impl-v1' },
    }
    const confirmedState: ExecutionRegistryState = {
      ...base,
      changeLeads: { 'change-00': confirmedParent },
    }
    const submitted: AssignmentSubmission[] = []
    const admittedScheduler = recordingScheduler(confirmedState, environment, submitted)
    const admittedPass = await admittedScheduler.reconcile()
    expect(admittedPass?.admissions.map((entry) => entry.laneId).sort()).toEqual([
      'delta#1',
      'gamma#1',
    ])
    admittedScheduler.dispose()

    const completionDepends = {
      id: 'omega->change-00:completion',
      change: 'omega',
      predecessor: 'change-00',
      kind: 'completion' as const,
      prerequisite: 'archive and accepted main spec',
      requiredRevision: 'archive-v1',
    }
    const omegaArchive = writeExecutionFixture({
      executionId: 'exec-omega',
      change: 'omega',
      laneId: 'omega#1',
      completion: 'archive',
    })
    const omegaImplement = writeExecutionFixture({
      executionId: 'exec-omega-implement',
      change: 'omega',
      laneId: 'omega#1',
      completion: 'implement',
    })
    const omegaBase = (
      fixture: ReturnType<typeof writeExecutionFixture>,
    ): ExecutionRegistryState => ({
      ...EMPTY_EXECUTION_REGISTRY,
      executions: {
        [fixture.execution.executionId]: fixture.execution,
      },
      authorizations: {
        [fixture.authorization.authorizationId]: fixture.authorization,
      },
      lanes: {
        [`${fixture.execution.executionId}\u0000${fixture.lane.id}`]: fixture.lane,
      },
      changeLeads: { 'change-00': confirmedParent },
      changeDependencies: { [completionDepends.id]: completionDepends },
    })
    const omegaEnvironment: SchedulerEnvironment = {
      runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
      repositoryWritingLimit: 8,
      dependencyWorld: {
        facts: [],
        commitParents: {},
        checkouts: { omega: 'archive-v1' },
      },
    }
    const completionSubmitted: AssignmentSubmission[] = []
    const completionScheduler = recordingScheduler(
      omegaBase(omegaArchive),
      omegaEnvironment,
      completionSubmitted,
    )
    const completionBlocked = await completionScheduler.reconcile()
    // Completion prerequisites gate the final operation only; independent
    // implementation is still admitted for archive and integrate targets.
    expect(completionBlocked?.admissions.map((entry) => entry.executionId)).toEqual(['exec-omega'])
    completionScheduler.dispose()
    const implementSubmitted: AssignmentSubmission[] = []
    const implementScheduler = recordingScheduler(
      omegaBase(omegaImplement),
      omegaEnvironment,
      implementSubmitted,
    )
    const implementPass = await implementScheduler.reconcile()
    expect(implementPass?.admissions.map((entry) => entry.executionId)).toEqual([
      'exec-omega-implement',
    ])
    implementScheduler.dispose()

    const archivedParent: ChangeLeadAssignment = {
      ...confirmedParent,
      delivery: {
        ...confirmedParent.delivery,
        archivedRevision: 'archive-v1',
        milestone: 'ready_for_merge',
      },
    }
    const completionState = (): ExecutionRegistryState => ({
      ...omegaBase(omegaArchive),
      changeLeads: { 'change-00': archivedParent },
    })
    const readySubmitted: AssignmentSubmission[] = []
    const readyScheduler = recordingScheduler(completionState(), omegaEnvironment, readySubmitted)
    const ready = await readyScheduler.reconcile()
    expect(ready?.admissions.map((entry) => entry.executionId)).toEqual(['exec-omega'])
    readyScheduler.dispose()
  })

  it('refuses managed resumption when runtime capacity observation is unavailable', () => {
    const state = stateWithLeads([leadFixture(0, false)])
    const blocked = resumeChangeLeadSession({
      state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-replacement',
      confirmedInactiveSessions: ['lead-change-00'],
      environment: { repositoryWritingLimit: 8 },
      requireRuntimeObservation: true,
      now: 30_000,
    })
    expect(blocked).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
    expect(blocked.ok ? undefined : blocked.existingAssignment).toMatchObject({
      leadSessionId: 'lead-change-00',
      writing: false,
    })
    const manual = resumeChangeLeadSession({
      state,
      change: 'change-00',
      leadSessionId: 'lead-change-00-replacement',
      confirmedInactiveSessions: ['lead-change-00'],
      now: 31_000,
    })
    expect(manual.ok).toBe(true)
    const writing = {
      ...state,
      changeLeads: { 'change-00': { ...leadFixture(0, false), writing: false } },
    }
    const lowered = replaceChangeLeadOwner({
      state: writing,
      change: 'change-00',
      leadSessionId: 'lead-change-00-replacement',
      confirmedInactiveSessions: ['lead-change-00'],
      writing: true,
      environment: {
        runtime: [{ treeId: ROOT, limit: 1, occupants: [] }],
        repositoryWritingLimit: 8,
      },
      requireRuntimeObservation: true,
      now: 31_500,
    })
    expect(lowered).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
    expect(lowered.ok ? undefined : lowered.existingAssignment).toMatchObject({
      leadSessionId: 'lead-change-00',
      writing: false,
    })
    const noWritePermit = replaceChangeLeadOwner({
      state: writing,
      change: 'change-00',
      leadSessionId: 'lead-change-00-replacement',
      confirmedInactiveSessions: ['lead-change-00'],
      writing: true,
      environment: {
        runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
        repositoryWritingLimit: 0,
      },
      requireRuntimeObservation: true,
      now: 31_600,
    })
    expect(noWritePermit).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
    expect(noWritePermit.ok ? undefined : noWritePermit.existingAssignment).toMatchObject({
      writing: false,
    })
  })

  it('evaluates each candidate checkout independently of order without substituting the pinned revision', async () => {
    const parent: ChangeLeadAssignment = {
      ...leadFixture(0, false),
      delivery: { ...leadFixture(0, false).delivery, implementationRevision: 'impl-v1' },
    }
    const entry = (executionId: string, laneId: string, baseRevision?: string) => {
      const fixture = writeExecutionFixture({ executionId, change: 'gamma', laneId })
      const authorization = {
        ...fixture.authorization,
        authorizationId: `auth-${executionId}`,
      }
      const lane: ExecutionLane = {
        ...fixture.lane,
        ...(baseRevision === undefined ? {} : { baseRevision }),
      }
      const execution = {
        ...fixture.execution,
        authorizationId: authorization.authorizationId,
        lanes: [lane],
      }
      return { execution, authorization, lane }
    }
    const run = async (options: {
      readonly bases?: readonly [string | undefined, string | undefined]
      readonly checkouts?: Readonly<Record<string, string>>
      readonly reverse?: boolean
    }): Promise<string[]> => {
      const oldEntry = entry('exec-gamma-old', 'gamma#1', options.bases?.[0])
      const implEntry = entry('exec-gamma-impl', 'gamma#2', options.bases?.[1])
      const entries = options.reverse ? [implEntry, oldEntry] : [oldEntry, implEntry]
      const state: ExecutionRegistryState = {
        ...EMPTY_EXECUTION_REGISTRY,
        executions: Object.fromEntries(
          entries.map((item) => [item.execution.executionId, item.execution]),
        ),
        authorizations: Object.fromEntries(
          entries.map((item) => [item.authorization.authorizationId, item.authorization]),
        ),
        lanes: Object.fromEntries(
          entries.map((item) => [`${item.execution.executionId}\u0000${item.lane.id}`, item.lane]),
        ),
        changeLeads: { 'change-00': parent },
        changeDependencies: {
          'gamma->change-00': {
            id: 'gamma->change-00',
            change: 'gamma',
            predecessor: 'change-00',
            kind: 'implementation',
            prerequisite: 'implementation input',
            requiredRevision: 'impl-v1',
          },
        },
      }
      const submitted: AssignmentSubmission[] = []
      const scheduler = recordingScheduler(
        state,
        {
          runtime: [{ treeId: ROOT, limit: 32, occupants: [] }],
          repositoryWritingLimit: 8,
          dependencyWorld: {
            facts: [],
            commitParents: { 'impl-v1': ['old-base'], 'old-base': [] },
            ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }),
          },
        },
        submitted,
      )
      const pass = await scheduler.reconcile()
      scheduler.dispose()
      return (pass?.admissions.map((item) => item.executionId) ?? []).sort()
    }
    for (const reverse of [false, true]) {
      expect(await run({ bases: ['old-base', 'impl-v1'], reverse })).toEqual(['exec-gamma-impl'])
      expect(
        await run({
          bases: ['old-base', 'impl-v1'],
          checkouts: { gamma: 'impl-v1' },
          reverse,
        }),
      ).toEqual(['exec-gamma-impl'])
      expect(
        await run({
          checkouts: { 'gamma#1': 'old-base', 'gamma#2': 'impl-v1' },
          reverse,
        }),
      ).toEqual(['exec-gamma-impl'])
      expect(await run({ reverse })).toEqual([])
    }
  })
})
