import { describe, expect, it } from 'vitest'
import type {
  AuthorizationRecord,
  CapacityWait,
  ChangeLeadAssignment,
  ExecutionLane,
  ExecutionRegistryState,
  ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import { EMPTY_EXECUTION_REGISTRY } from '../../src/host/execution/contracts.ts'
import type {
  AssignmentSubmission,
  AssignmentSubmissionAck,
} from '../../src/host/execution/dispatch.ts'
import {
  computeSchedulingCapacity,
  ExecutionScheduler,
  ManualSchedulerClock,
  releaseInactiveChangeLeads,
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
      generation: 1,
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
    if (confirmed.ok) expect(confirmed.assignment.completedOperations).toEqual([])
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
})
