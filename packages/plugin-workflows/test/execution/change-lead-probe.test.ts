import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type AuthorizationRecord,
  authorizeChangeLeadOperation,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionSummary,
  evaluateChangeLeadCapability,
  executionIdFor,
} from '../../src/host/execution/contracts.ts'
import {
  admitChangeLeadSubordinate,
  applyDurableStop,
  resumeStoppedChangeLead,
} from '../../src/host/execution/stop.ts'
import { compileAndLoadContractsIsolated } from './contracts-isolated.ts'
import { ControlledRuntime, changeLeadAssignmentFixture, createProbeClock } from './fixtures.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-change-lead-probe-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }))
  return dir
}

function runtimeWithProvider(maxActiveSubagents?: number, maxDepth?: number): ControlledRuntime {
  const runtime = new ControlledRuntime({
    ...(maxActiveSubagents === undefined ? {} : { maxActiveSubagents }),
    ...(maxDepth === undefined ? {} : { maxDepth }),
    clock: createProbeClock(),
  })
  runtime.registerProvider({
    name: 'spawn',
    continuable: true,
    coldResume: true,
    capabilities: { depthLimit: true },
  })
  return runtime
}

function authorization(
  id: string,
  rootSessionId: string,
  units: readonly string[],
): AuthorizationRecord {
  return {
    authorizationId: id,
    sourceKind: 'direct_owner_event',
    sourceEventId: `event-${id}`,
    rootSessionId,
    originTurn: 1,
    repositoryId: 'repo-test',
    workspaceId: '/repo',
    scopeRevision: 1,
    scopeKind: 'changes',
    outcomeDigest: 'digest',
    outcomes: [],
    units: [...units],
    allowedPaths: {},
    completion: 'archive',
    parallel: true,
    generation: 1,
  }
}

function summary(
  executionId: string,
  authorizationId: string,
  state: ExecutionSummary['state'],
): ExecutionSummary {
  return {
    executionId,
    authorizationId,
    rootSessionId: 'root-session',
    workspaceId: '/repo',
    repositoryId: 'repo-test',
    scopeRevision: 1,
    state,
    completion: 'archive',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [],
    units: [{ id: 'alpha', change: 'alpha', tasks: ['1.1'], paths: ['src/alpha/**'] }],
    lanes: [],
    assessmentsDue: [],
    bottleneckIds: [],
    generation: 1,
    cancellationGeneration: 0,
  }
}

describe('isolated Change Lead contracts and capability probe', () => {
  it('compiles and loads the shared contracts with Change Lead assignment types', async () => {
    const result = await compileAndLoadContractsIsolated()
    cleanups.push(() => result.cleanup())
    expect(result.tsconfigUnchanged).toBe(true)
    expect(result.emittedEntry).toBe(true)
    expect(result.emittedDeclarations).toBe(true)
    expect(result.loaded.resolved).toMatchObject({ ok: true })
  })

  it('probes root depth 0, Change Lead depth 1 and worker/reviewer depth 2 with limits, delivery, cancellation and fallback', async () => {
    const cwd = await tempDir()
    const runtime = runtimeWithProvider(2)
    const root = runtime.createRoot({ id: 'root-1', cwd })
    expect(root.depth).toBe(0)
    const leadActivation = await runtime.startActivation({
      provider: 'spawn',
      parent: root,
      prompt: [{ type: 'text', text: 'lead change alpha' }],
      name: 'lead-alpha',
    })
    const lead = runtime.agents.get(leadActivation.childId)
    expect(lead?.depth).toBe(1)
    if (lead === undefined) throw new Error('the Change Lead agent was not created')
    const workerActivation = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      prompt: [{ type: 'text', text: 'implement lane' }],
      name: 'worker-1',
    })
    const worker = runtime.agents.get(workerActivation.childId)
    expect(worker?.depth).toBe(2)
    expect(runtime.occupancy(root)).toBe(2)
    expect(runtime.peakOccupancyByRoot.get('root-1')).toBe(2)
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        prompt: [{ type: 'text', text: 'overflow' }],
        name: 'worker-2',
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })

    runtime.settleChild(workerActivation.childId, { stopReason: 'completed', text: 'worker done' })
    await expect(workerActivation.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(lead?.inbox.some((message) => message.text.includes('worker done'))).toBe(true)
    runtime.settleChild(leadActivation.childId, { stopReason: 'completed', text: 'lead done' })
    await expect(leadActivation.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(root.inbox.some((message) => message.text.includes('lead done'))).toBe(true)
    expect(runtime.occupancy(root)).toBe(0)

    const cancelActivation = await runtime.startActivation({
      provider: 'spawn',
      parent: root,
      prompt: [{ type: 'text', text: 'cancelled work' }],
      name: 'lead-beta',
    })
    await cancelActivation.dispose()
    await expect(cancelActivation.result).resolves.toMatchObject({ stopReason: 'aborted' })

    const managed = evaluateChangeLeadCapability({
      runtimeAvailable: true,
      maxDepth: 2,
      maxActiveSubagents: 32,
      supportsNestedDelegation: true,
      supportsCancellation: true,
      supportsSafeContinuation: true,
    })
    expect(managed).toMatchObject({ hierarchical: true, managed: true, fallback: 'managed' })

    const shallowRuntime = runtimeWithProvider(4, 1)
    const shallowRoot = shallowRuntime.createRoot({ id: 'root-shallow', cwd })
    const shallowLead = await shallowRuntime.startActivation({
      provider: 'spawn',
      parent: shallowRoot,
      prompt: [{ type: 'text', text: 'lead' }],
      name: 'lead-shallow',
    })
    const shallowLeadAgent = shallowRuntime.agents.get(shallowLead.childId)
    if (shallowLeadAgent === undefined) throw new Error('the shallow lead agent was not created')
    expect(shallowLeadAgent.depth).toBe(1)
    await expect(
      shallowRuntime.startActivation({
        provider: 'spawn',
        parent: shallowLeadAgent,
        prompt: [{ type: 'text', text: 'worker' }],
        name: 'worker-shallow',
      }),
    ).rejects.toMatchObject({ code: 'DEPTH_LIMIT_REACHED' })
    const fallback = evaluateChangeLeadCapability({
      runtimeAvailable: true,
      maxDepth: 1,
      maxActiveSubagents: 32,
      supportsNestedDelegation: true,
      supportsCancellation: true,
      supportsSafeContinuation: false,
    })
    expect(fallback).toMatchObject({ hierarchical: false, managed: false, fallback: 'manual' })
    expect(fallback.reason).toContain('nested_delegation_unsupported')
    expect(fallback.reason).toContain('safe_continuation_unsupported')
    expect(
      evaluateChangeLeadCapability({
        runtimeAvailable: true,
        maxDepth: 2,
        maxActiveSubagents: 32,
        supportsNestedDelegation: true,
        supportsCancellation: true,
        supportsSafeContinuation: false,
      }),
    ).toMatchObject({ hierarchical: true, managed: false, fallback: 'manual' })
    expect(
      evaluateChangeLeadCapability({
        runtimeAvailable: false,
        maxDepth: null,
        maxActiveSubagents: null,
      }),
    ).toMatchObject({ managed: false, fallback: 'manual' })
  })
})

describe('scoped Change Lead authority and owner stop', () => {
  it('binds lead operations to the assigned change, workspace and current generation', () => {
    const assignment = changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: '/worktrees/wt-alpha',
      leadSessionId: 'lead-alpha',
      generation: 2,
    })
    expect(
      authorizeChangeLeadOperation(assignment, {
        change: 'alpha',
        workspace: '/worktrees/wt-alpha',
        generation: 2,
        operation: 'task_tick',
      }),
    ).toMatchObject({ allowed: true })
    for (const request of [
      {
        change: 'alpha',
        workspace: '/worktrees/wt-alpha',
        generation: 1,
        operation: 'task_tick' as const,
      },
      {
        change: 'beta',
        workspace: '/worktrees/wt-alpha',
        generation: 2,
        operation: 'task_tick' as const,
      },
      {
        change: 'alpha',
        workspace: '/worktrees/wt-beta',
        generation: 2,
        operation: 'task_tick' as const,
      },
      {
        change: 'alpha',
        workspace: '/worktrees/wt-alpha',
        generation: 2,
        operation: 'integration_merge' as const,
      },
      {
        change: 'alpha',
        workspace: '/worktrees/wt-alpha',
        generation: 2,
        operation: 'owner_approval' as const,
      },
      {
        change: 'alpha',
        workspace: '/worktrees/wt-alpha',
        generation: 2,
        operation: 'task_tick' as const,
        claimedRole: 'worker' as const,
      },
    ]) {
      expect(authorizeChangeLeadOperation(assignment, request).allowed).toBe(false)
    }
    expect(
      authorizeChangeLeadOperation(undefined, {
        change: 'alpha',
        generation: 2,
        operation: 'task_tick',
        claimedRole: 'change_lead',
      }),
    ).toMatchObject({ allowed: false, code: 'SELF_GRANTED_AUTHORITY' })
    expect(
      authorizeChangeLeadOperation(
        changeLeadAssignmentFixture({
          change: 'alpha',
          canonicalWorkspace: '/worktrees/wt-alpha',
          state: 'suspended',
        }),
        { change: 'alpha', generation: 1, operation: 'review_request' },
      ),
    ).toMatchObject({ allowed: false, code: 'INACTIVE_ASSIGNMENT' })
  })

  it('blocks subordinate admissions after owner stop and resumes only under renewed authorization without repeating completed work', () => {
    const oldAuthorization = authorization('auth-old', 'root-session', ['alpha'])
    const oldExecutionId = executionIdFor(oldAuthorization)
    const assignment = changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: '/worktrees/wt-alpha',
      rootExecutionId: oldExecutionId,
      rootSessionId: 'root-session',
      leadSessionId: 'lead-alpha',
      completedOperations: ['handoff-lane-1', 'review-lane-1'],
      obligations: ['tick:alpha#2', 'review:spec'],
      delivery: { milestone: 'implementing', outstanding: ['tick:alpha#2'] },
    })
    const baseState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { [oldExecutionId]: summary(oldExecutionId, 'auth-old', 'running') },
      authorizations: { 'auth-old': oldAuthorization },
      changeLeads: { alpha: assignment },
    }
    const stopped = applyDurableStop(baseState, oldExecutionId, 5_000, 'owner stop')
    expect(stopped.ok).toBe(true)
    if (!stopped.ok) return
    expect(stopped.state.changeLeads?.alpha?.state).toBe('suspended')
    expect(stopped.state.changeLeads?.alpha?.obligations).toEqual(['tick:alpha#2', 'review:spec'])
    expect(stopped.state.changeLeads?.alpha?.completedOperations).toEqual([
      'handoff-lane-1',
      'review-lane-1',
    ])
    expect(stopped.preservedWorktrees).toContain('/worktrees/wt-alpha')
    expect(stopped.preservedEvidence).toContain('change-lead:change-lead:alpha:suspended')
    expect(
      admitChangeLeadSubordinate(stopped.state, { change: 'alpha', generation: 1 }),
    ).toMatchObject({ allowed: false, code: 'ASSIGNMENT_INACTIVE' })

    const resumedWithoutAuth = resumeStoppedChangeLead(stopped.state, {
      change: 'alpha',
      authorizationId: 'auth-old',
      now: 6_000,
    })
    expect(resumedWithoutAuth).toMatchObject({ ok: false, code: 'AUTHORIZATION_STALE' })

    const newAuthorization = authorization('auth-new', 'root-session', ['alpha'])
    const newExecutionId = executionIdFor(newAuthorization)
    const withNewAuthorization = {
      ...stopped.state,
      executions: {
        ...stopped.state.executions,
        [newExecutionId]: summary(newExecutionId, 'auth-new', 'planning'),
      },
      authorizations: { ...stopped.state.authorizations, 'auth-new': newAuthorization },
    }
    const resumed = resumeStoppedChangeLead(withNewAuthorization, {
      change: 'alpha',
      authorizationId: 'auth-new',
      now: 7_000,
    })
    expect(resumed.ok).toBe(true)
    if (!resumed.ok) return
    expect(resumed.assignment).toMatchObject({
      state: 'active',
      rootExecutionId: newExecutionId,
      completedOperations: ['handoff-lane-1', 'review-lane-1'],
      obligations: ['tick:alpha#2', 'review:spec'],
    })
    expect(
      admitChangeLeadSubordinate(resumed.state, { change: 'alpha', generation: 1 }),
    ).toMatchObject({
      allowed: true,
    })
    expect(
      admitChangeLeadSubordinate(resumed.state, { change: 'alpha', generation: 0 }),
    ).toMatchObject({ allowed: false, code: 'STALE_GENERATION' })
  })
})
