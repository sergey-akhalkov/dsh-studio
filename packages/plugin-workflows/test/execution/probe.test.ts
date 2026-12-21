import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { currentSpecDigest } from '../../src/host/evidence.ts'
import {
  ASSESSMENT_INTERVAL_LIMITS,
  type AssignmentAttempt,
  type AuthorizationRecord,
  CONTINUOUS_EXECUTION_DEFAULTS,
  type ContinuationDecision,
  type ContinuationRequest,
  type ExecutionAction,
  type ExecutionHandoffRecord,
  type ExecutionHandoffReport,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionReservation,
  type ExecutionSummary,
  HOST_EXECUTION_QUALIFICATION,
  type LeadContinuationDecision,
  type LeadContinuationRequest,
  resolveContinuousExecutionConfig,
} from '../../src/host/execution/contracts.ts'
import {
  type AssignmentSubmission,
  assignmentTagFor,
  resolveGoalContinuityStartTarget,
  resolveWorkflowsStartTarget,
} from '../../src/host/execution/dispatch.ts'
import { createContinuousExecutionManager } from '../../src/host/execution/manager.ts'
import {
  type ParentObservation,
  type LeadObligation as RecoveryLeadObligation,
  type RuntimeChildObservation,
  recoverExecution,
  type WorktreeObservation,
} from '../../src/host/execution/recovery.ts'
import { executionCoordinationPaths } from '../../src/host/execution/registry.ts'
import {
  applyLeadTick,
  beginSiblingHandoff,
  type CorrectionHandoffProof,
  type ManagedReviewStartRequest,
  releaseSiblingHandoff,
  resolveHandoffReviewUnit,
  routeManagedFindings,
  submitCodeOnlyCorrection,
  type WorkerHandoffReport,
} from '../../src/host/execution/reviews.ts'
import {
  computeSchedulingCapacity,
  ExecutionScheduler,
  ManualSchedulerClock,
  type RuntimeOccupant,
  runtimeSlotsForRole,
  type SchedulerEnvironment,
} from '../../src/host/execution/scheduler.ts'
import {
  createInMemoryExecutionService,
  resolveContinuousExecutionSettings,
  type ScopeResolver,
} from '../../src/host/execution/scope.ts'
import { defaultGit } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { Config } from '../../src/host/index.ts'
import {
  laneRootStoreRoot,
  linkedWorktreeRoot,
  markLaneRootLive,
  releaseLaneRoot,
  reserveLaneRoot,
} from '../../src/host/lane-roots.ts'
import {
  checkpointLaneTag,
  planLaneTag,
  startTagsOf,
  tagNamesLane,
  workerStartTag,
} from '../../src/host/lanes.ts'
import {
  DEFAULT_REVIEW_QUEUE,
  type ReviewRecord,
  sectionReviewDigest,
  writeLocalReviewRecord,
} from '../../src/host/review.ts'
import { REVIEW_DELIVERY_PROBE } from '../../src/host/review-notice.ts'
import { classifyFailure, retryDelayMs } from '../../src/host/review-queue.ts'
import { reviewInputTree } from '../../src/host/review-snapshot.ts'
import {
  resolveTaskSection,
  sectionRecordId,
  sectionSelector,
  taskIdOf,
} from '../../src/host/tasks.ts'
import { compileAndLoadContractsIsolated } from './contracts-isolated.ts'
import {
  type ControlledActivation,
  type ControlledAgentStatus,
  type ControlledAuthorization,
  ControlledRuntime,
  type ControlledRuntimeSnapshot,
  classifyOwnerProvenance,
  collectHostRuntimeEvidence,
  createIsolatedWorkspace,
  createProbeClock,
  createProbeHarness,
  ENFORCEMENT_CHANNELS,
  ENFORCEMENT_PRIMITIVES,
  type IsolatedWorkspace,
  type OwnerProvenanceEvent,
  PROBE_LIMITS,
  type ProbeHarness,
  preWriteDecision,
  preWriteQualification,
  probeReachableWriteRoutes,
  STAGE0_EVIDENCE,
  taskReviewDefinition,
} from './fixtures.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function harness(
  options: {
    readonly changes?: readonly string[]
    readonly maxActiveSubagents?: number
    readonly leadStatus?: ControlledAgentStatus
  } = {},
): Promise<ProbeHarness> {
  const created = await createProbeHarness(options)
  cleanups.push(created.cleanup)
  return created
}

async function commitFile(
  probe: { readonly workspace: IsolatedWorkspace },
  root: string,
  path: string,
  content: string,
  message = 'work',
): Promise<string> {
  const segments = path.split('/')
  await mkdir(join(root, ...segments.slice(0, -1)), { recursive: true })
  await writeFile(join(root, ...segments), content, 'utf8')
  probe.workspace.gitIn(root, 'add', path)
  probe.workspace.gitIn(root, 'commit', '-m', message)
  return probe.workspace.gitIn(root, 'rev-parse', 'HEAD')
}

function ownerEvent(
  overrides: Partial<OwnerProvenanceEvent> & {
    readonly role: OwnerProvenanceEvent['role']
    readonly sessionId: string
  },
): OwnerProvenanceEvent {
  return { sessionOrigin: 'root', ...overrides }
}

function expectAuthorized(
  result:
    | { readonly ok: true; readonly authorization: ControlledAuthorization }
    | { readonly ok: false; readonly reason: string },
): ControlledAuthorization {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(result.reason)
  return result.authorization
}

function productionLane(
  id: string,
  executionId: string,
  worktree: string | undefined,
  overrides: Partial<ExecutionLane> = {},
): ExecutionLane {
  const mode = overrides.mode ?? 'write'
  const paths = overrides.paths ?? [`src/${id.replace(/[^a-z0-9#]/gu, '-')}/file.ts`]
  return {
    id,
    executionId,
    unitId: 'alpha',
    kind: /^[a-z][a-z0-9-]*#[0-9]+$/u.test(id) ? 'plan' : 'adhoc',
    state: 'ready',
    owner: `owner-${id}`,
    taskCoverage: [],
    paths,
    mode,
    dependencies: [],
    fingerprint: `fp-${id}`,
    ...(worktree === undefined ? {} : { worktree }),
    ...overrides,
  }
}

function buildExecutionState(options: {
  readonly workspace: IsolatedWorkspace
  readonly rootSessionId: string
  readonly lanes: readonly ExecutionLane[]
  readonly assignments?: readonly AssignmentAttempt[]
  readonly maxWriteLanes?: number
  readonly originTurn?: number
  readonly executionId?: string
  readonly authorizationId?: string
  readonly state?: ExecutionSummary['state']
  readonly stopped?: ExecutionRegistryState['stopped']
}): ExecutionRegistryState {
  const executionId = options.executionId ?? 'exec-probe'
  const authorizationId = options.authorizationId ?? `auth-${executionId}`
  const originTurn = options.originTurn ?? 1
  const maxWriteLanes = options.maxWriteLanes ?? 8
  const authorization: AuthorizationRecord = {
    authorizationId,
    sourceKind: 'direct_owner_event',
    sourceEventId: `event-${executionId}`,
    rootSessionId: options.rootSessionId,
    originTurn,
    repositoryId: options.workspace.repo,
    workspaceId: options.workspace.repo,
    scopeRevision: 1,
    scopeKind: 'changes',
    outcomeDigest: 'outcome-probe',
    outcomes: [{ id: 'outcome:alpha', description: 'Implement alpha' }],
    units: ['alpha'],
    allowedPaths: { alpha: ['src'] },
    completion: 'implement',
    parallel: true,
    generation: 1,
  }
  const summary: ExecutionSummary = {
    executionId,
    authorizationId,
    rootSessionId: options.rootSessionId,
    workspaceId: options.workspace.repo,
    repositoryId: options.workspace.repo,
    scopeRevision: 1,
    state: options.state ?? 'running',
    completion: 'implement',
    parallel: true,
    writingLimit: maxWriteLanes,
    maxWriteLanes,
    assessmentIntervalSeconds: 900,
    outcomes: authorization.outcomes,
    units: [{ id: 'alpha', change: 'alpha', tasks: ['1.1'], paths: ['src'] }],
    lanes: options.lanes,
    assessmentsDue: [],
    bottleneckIds: [],
    generation: 1,
    cancellationGeneration: 0,
  }
  return {
    version: 1,
    generation: 1,
    executions: { [executionId]: summary },
    authorizations: { [authorizationId]: authorization },
    lanes: Object.fromEntries(
      options.lanes.flatMap((lane) => [
        [`${executionId}\u0000${lane.id}`, lane] as const,
        [lane.id, lane] as const,
      ]),
    ),
    assignments: Object.fromEntries(
      (options.assignments ?? []).map((attempt) => [attempt.assignmentId, attempt]),
    ),
    triggers: {},
    assessments: {},
    bottlenecks: {},
    waits: {},
    stopped: options.stopped ?? {},
  }
}

function managerResolver(): ScopeResolver {
  return {
    activeChanges: () => ['alpha'],
    readChange: (_workspace, change) =>
      change === 'alpha'
        ? { tasks: [{ id: '1.1', text: 'Add the core module' }], paths: ['src/core.ts'] }
        : undefined,
  }
}

/* ------------------------------------------------------------------ */
/* 1.1 Isolation, provenance and pre-write enforcement                 */
/* ------------------------------------------------------------------ */

describe('1.1 stage 0 isolation, provenance and pre-write enforcement', () => {
  it('isolates the probe and records the actual host, runtime, configuration and primitives', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const previousHome = process.env.DSH_HOME
    expect(previousHome).not.toBe(workspace.home)
    process.env.DSH_HOME = workspace.home
    cleanups.push(async () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
    expect(workspace.repo.startsWith(workspace.root)).toBe(true)
    expect(workspace.home.startsWith(workspace.root)).toBe(true)
    expect(relative(workspace.root, workspace.repo).startsWith('..')).toBe(false)
    expect(workspace.git('status', '--porcelain')).toBe('')
    expect(process.env.DSH_HOME).toBe(workspace.home)
    expect(
      await readFile(join(workspace.repo, 'openspec', 'changes', 'alpha', 'tasks.md'), 'utf8'),
    ).toContain('## 1.')

    const evidence = await collectHostRuntimeEvidence()
    expect(evidence.host.recordedProbe).toEqual(REVIEW_DELIVERY_PROBE)
    expect(evidence.host.recordedProbe).toBeDefined()
    expect(evidence.host.profile).toBe(process.env.DSH_PROFILE)
    expect(evidence.host.dshHome).toBe(workspace.home)
    expect(evidence.host.launched).toBe(false)
    expect(evidence.host.launchIssue).toContain('Host')
    expect(evidence.runtime.versions['@deepseek-ai/dsh-subagent']).toMatch(/^\d+\.\d+\.\d+/u)
    expect(evidence.runtime.versions['@deepseek-ai/dsh-tools']).toMatch(/^\d+\.\d+\.\d+/u)
    expect(evidence.runtime.importable).toBe(false)
    expect(evidence.runtime.missingPackage).toBe('@deepseek-ai/dsh-attachment')
    expect(evidence.runtime.importError).toContain('@deepseek-ai/dsh-attachment')
    expect(evidence.runtime.tools.importable).toBe(true)
    expect(evidence.runtime.tools.exports).toContain('ToolsService')
    expect(evidence.runtime.tools.exports).toContain('ToolRuntime')
    expect(evidence.runtime.testkit).toBeUndefined()
    expect(evidence.configuration.defaults).toEqual({
      enabled: false,
      maxWriteLanes: 8,
      assessmentIntervalSeconds: 900,
    })
    expect(evidence.configuration.intervalLimits).toEqual({ min: 1, max: 900 })
    expect(evidence.configuration.resolvedOmitted).toEqual(CONTINUOUS_EXECUTION_DEFAULTS)
    expect(resolveContinuousExecutionConfig(undefined)).toEqual({
      ok: true,
      config: CONTINUOUS_EXECUTION_DEFAULTS,
    })
    expect(resolveContinuousExecutionConfig({ assessmentIntervalSeconds: 0 })).toMatchObject({
      ok: false,
      issue: { field: 'continuousExecution.assessmentIntervalSeconds' },
    })
    expect(resolveContinuousExecutionConfig({ assessmentIntervalSeconds: 901 })).toMatchObject({
      ok: false,
      issue: { field: 'continuousExecution.assessmentIntervalSeconds' },
    })
    expect(resolveContinuousExecutionConfig({ assessmentIntervalSeconds: 1 })).toMatchObject({
      ok: true,
      config: { assessmentIntervalSeconds: 1 },
    })
    expect(resolveContinuousExecutionSettings({ assessmentIntervalSeconds: null })).toMatchObject({
      ok: false,
      issue: { field: 'continuousExecution.assessmentIntervalSeconds' },
    })
    expect(() =>
      Config({
        continuousExecution: { enabled: true, maxWriteLanes: 6, assessmentIntervalSeconds: 42 },
      } as never),
    ).toThrow(/continuousExecution\.enabled.*qualification/u)
    expect(
      resolveContinuousExecutionConfig(
        { enabled: true, maxWriteLanes: 6, assessmentIntervalSeconds: 42 },
        { unattendedExecution: true, reasons: ['controlled qualification fixture'] },
      ),
    ).toEqual({
      ok: true,
      config: { enabled: true, maxWriteLanes: 6, assessmentIntervalSeconds: 42 },
    })
    expect(() =>
      Config({ continuousExecution: { assessmentIntervalSeconds: 901 } } as never),
    ).toThrow(/continuousExecution\.assessmentIntervalSeconds/u)
    expect(evidence.enforcement.primitives).toEqual(ENFORCEMENT_PRIMITIVES)
    expect(evidence.enforcement.primitives.join(' ')).toContain('tools/pre-execute')
    expect(evidence.enforcement.channels.map((entry) => entry.channel)).toEqual([
      'read',
      'edit',
      'write',
      'pwsh',
      'run_code',
      'subagent',
      'workflow',
      'other',
    ])
    expect(evidence.enforcement.qualification).toMatchObject({
      qualified: false,
      withheldChannels: ['pwsh', 'run_code', 'subagent', 'workflow', 'other'],
    })
    expect(evidence.qualification.unattendedExecution).toBe(false)
    expect(evidence.qualification.unattendedExecution).toBe(
      HOST_EXECUTION_QUALIFICATION.unattendedExecution,
    )
    expect(evidence.qualification.reasons.length).toBeGreaterThan(0)
    expect(evidence.qualification.reasons.join(' ')).toContain('@deepseek-ai/dsh-attachment')
    expect(evidence.qualification.reasons.join(' ')).toContain('no running DSH Host process')
    expect(STAGE0_EVIDENCE.deploymentLimits.assessmentIntervalSeconds).toEqual({
      min: 1,
      max: 900,
      default: 900,
    })
  })

  it('distinguishes direct owner, structured and clarification provenance from user-role notices and model output', () => {
    const direct = classifyOwnerProvenance(
      ownerEvent({ role: 'owner', sessionId: 'session-1', source: { kind: 'user' } }),
    )
    expect(direct).toMatchObject({ authorized: true, sourceKind: 'direct_owner_event' })

    const structured = classifyOwnerProvenance(
      ownerEvent({
        role: 'owner',
        sessionId: 'session-1',
        structuredAction: { interface: 'workflows.start', action: 'implement:alpha' },
      }),
    )
    expect(structured).toMatchObject({ authorized: true, sourceKind: 'structured_owner_action' })

    const clarification = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: { kind: 'user-question-reply', callId: 'ask-1' },
        clarification: { callId: 'ask-1', authenticated: true },
      }),
    )
    expect(clarification).toMatchObject({
      authorized: true,
      sourceKind: 'authenticated_clarification',
    })

    const settlement = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: {
          kind: 'subagent-settled',
          form: 'notice',
          senderSessionId: 'child-1',
          summary: 'Background subagent finished',
          stopReason: 'completed',
        },
      }),
    )
    expect(settlement.authorized).toBe(false)
    expect(settlement.reason).toContain('settlement notice')

    const delegated = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'child-1' },
      }),
    )
    expect(delegated.authorized).toBe(false)

    const injected = classifyOwnerProvenance(
      ownerEvent({ role: 'user', sessionId: 'session-1', source: { kind: 'injected-context' } }),
    )
    expect(injected.authorized).toBe(false)

    const coordinator = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: { kind: 'coordinator-message', senderSessionId: 'root-2' },
      }),
    )
    expect(coordinator.authorized).toBe(false)

    const modelOutput = classifyOwnerProvenance(
      ownerEvent({ role: 'assistant', sessionId: 'session-1', text: 'I will implement alpha' }),
    )
    expect(modelOutput.authorized).toBe(false)

    const plainUserRole = classifyOwnerProvenance(
      ownerEvent({ role: 'user', sessionId: 'session-1' }),
    )
    expect(plainUserRole.authorized).toBe(false)

    const nonOwner = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: { kind: 'user', principal: 'other-principal' },
      }),
    )
    expect(nonOwner.authorized).toBe(false)

    const subagentOrigin = classifyOwnerProvenance(
      ownerEvent({
        role: 'owner',
        sessionOrigin: 'subagent',
        sessionId: 'child-1',
        source: { kind: 'user' },
      }),
    )
    expect(subagentOrigin.authorized).toBe(false)

    const unauthenticatedReply = classifyOwnerProvenance(
      ownerEvent({
        role: 'user',
        sessionId: 'session-1',
        source: { kind: 'user-question-reply', callId: 'ask-1' },
        clarification: { callId: 'ask-1', authenticated: false },
      }),
    )
    expect(unauthenticatedReply.authorized).toBe(false)
  })

  it('classifies plain prompt, goal and structured provenance in the controlled intake helper', async () => {
    const probe = await harness({ changes: ['alpha', 'beta'] })
    const host = probe.host
    const goal = host.createGoal({
      id: 'goal-1',
      maxRounds: 5,
      ownerAuthorized: true,
      change: 'beta',
    })

    const plain = expectAuthorized(
      host.registerIntake(
        ownerEvent({
          role: 'owner',
          sessionId: host.lead.id,
          source: { kind: 'user' },
          text: 'Implement alpha',
        }),
        { kind: 'plain_prompt', change: 'alpha', text: 'Implement alpha' },
      ),
    )
    expect(plain).toMatchObject({
      sourceKind: 'direct_owner_event',
      intakeKind: 'plain_prompt',
      rootSessionId: host.lead.id,
      scopeKind: 'changes',
      completion: 'implement',
      units: ['alpha'],
    })
    expect(plain.outcomes).toEqual([{ id: 'outcome:alpha', description: 'Implement alpha' }])
    expect(plain.goalEpoch).toBeUndefined()

    const goalIntake = expectAuthorized(
      host.registerIntake(
        ownerEvent({
          role: 'owner',
          sessionId: host.lead.id,
          source: { kind: 'user' },
          text: 'Implement beta under the goal',
          goalId: goal.id,
        }),
        { kind: 'goal', change: 'beta', text: 'Implement beta under the goal', goal: true },
      ),
    )
    expect(goalIntake).toMatchObject({
      sourceKind: 'direct_owner_event',
      intakeKind: 'goal',
      goalEpoch: goal.epoch,
      units: ['beta'],
    })

    const structured = expectAuthorized(
      host.registerIntake(
        ownerEvent({
          role: 'owner',
          sessionId: host.lead.id,
          structuredAction: { interface: 'workflows.start', action: 'implement:alpha' },
        }),
        { kind: 'structured_change', change: 'alpha', text: 'Implement alpha' },
      ),
    )
    expect(structured.sourceKind).toBe('structured_owner_action')

    const noticeIntake = host.registerIntake(
      ownerEvent({
        role: 'user',
        sessionId: host.lead.id,
        source: {
          kind: 'subagent-settled',
          form: 'notice',
          senderSessionId: 'child-1',
          summary: 'Background subagent finished',
          stopReason: 'completed',
        },
        text: 'Background subagent finished',
      }),
      { kind: 'plain_prompt', change: 'alpha', text: 'Background subagent finished' },
    )
    expect(noticeIntake.ok).toBe(false)
    if (!noticeIntake.ok) expect(noticeIntake.reason).toContain('settlement notice')

    const modelIntake = host.registerIntake(
      ownerEvent({
        role: 'assistant',
        sessionId: host.lead.id,
        text: 'execution_begin should register alpha',
      }),
      { kind: 'plain_prompt', change: 'alpha', text: 'register alpha' },
    )
    expect(modelIntake.ok).toBe(false)
    expect(host.ownerMessages).toHaveLength(3)
  })

  it('withholds every unconfined or unsupported write route in the pure policy', () => {
    const channels = ENFORCEMENT_CHANNELS.map((entry) => entry.channel)
    for (const channel of channels) {
      const decision = preWriteDecision(channel, {
        registrationPresent: false,
        confinedChannels: [],
        removedChannels: [],
      })
      if (channel === 'read') expect(decision.decision).toBe('allowed')
      else if (channel === 'edit' || channel === 'write') expect(decision.decision).toBe('denied')
      else {
        expect(decision.decision).toBe('withheld-route')
        expect(decision.qualified).toBe(false)
      }
    }
    const unqualified = preWriteQualification({
      registrationPresent: true,
      confinedChannels: [],
      removedChannels: [],
    })
    expect(unqualified).toEqual({
      qualified: false,
      withheldChannels: ['pwsh', 'run_code', 'subagent', 'workflow', 'other'],
    })
    expect(
      preWriteDecision('pwsh', {
        registrationPresent: true,
        confinedChannels: ['pwsh'],
        removedChannels: [],
      }),
    ).toMatchObject({ decision: 'allowed', qualified: true })
  })

  it('runs real local write probes and withholds the unconfined routes before registration', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const probe = await probeReachableWriteRoutes(workspace)
    expect(probe.sentinelUnchanged).toBe(true)
    expect(probe.routes.map((route) => route.channel)).toEqual(
      ENFORCEMENT_CHANNELS.map((entry) => entry.channel),
    )
    const read = probe.routes.find((route) => route.channel === 'read')
    expect(read).toMatchObject({ decision: 'allowed', qualified: true, mutated: false })
    for (const route of probe.routes.filter((entry) => entry.channel !== 'read')) {
      expect(route.qualified).toBe(false)
      expect(route.decision).not.toBe('allowed')
      if (route.reachable && (route.channel === 'pwsh' || route.channel === 'run_code')) {
        expect(route).toMatchObject({ decision: 'unconfined', mutated: true })
      } else {
        expect(route.decision).toBe('unsupported')
      }
      expect(route.reason.length).toBeGreaterThan(0)
    }
    expect(probe.qualified).toBe(false)
    expect(await readFile(join(workspace.repo, '.dsh', 'probe-sentinel.ts'), 'utf8')).toBe(
      'original\n',
    )
    expect(workspace.git('status', '--porcelain')).toBe('')
  })

  it('records real owner intake through the production manager with a temporary DSH_HOME', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = workspace.home
    cleanups.push(async () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
    const auth = HostAuth.fromKey('a'.repeat(64))
    const resolver: ScopeResolver = {
      activeChanges: () => ['alpha'],
      readChange: (_workspace, change) =>
        change === 'alpha'
          ? { tasks: [{ id: '1.1', text: 'Add the core module' }], paths: ['src/core.ts'] }
          : undefined,
    }
    const config = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const
    const first = createContinuousExecutionManager({ config, resolver, auth: async () => auth })
    cleanups.push(async () => {
      await first.dispose()
    })
    const refused = createInMemoryExecutionService({ config, resolver })
    for (const sourceKind of [
      'user_role',
      'settlement_notice',
      'delegated_message',
      'injected_context',
      'model_output',
    ] as const) {
      const result = await refused.recordOwnerEvent({
        eventId: `event-${sourceKind}`,
        sourceKind,
        rootSessionId: 'session-lead',
        originTurn: 1,
        workspaceId: workspace.repo,
        repositoryId: workspace.repo,
        text: 'Implement alpha',
        scope: { kind: 'changes', changes: ['alpha'] },
        completion: 'implement',
        parallel: true,
      })
      expect(result.status, sourceKind).toBe('ignored')
    }
    const direct = await first.recordOwnerEvent({
      eventId: 'event-direct',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-lead',
      originTurn: 1,
      workspaceId: workspace.repo,
      repositoryId: workspace.repo,
      text: 'Implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(direct.status).toBe('authorized')
    if (direct.status !== 'authorized') throw new Error(direct.status)
    expect(direct.authorization).toMatchObject({
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-lead',
      scopeKind: 'changes',
      units: ['alpha'],
    })
    expect(direct.created).toBe(true)
    for (const sourceKind of ['structured_owner_action', 'authenticated_clarification'] as const) {
      const service = createInMemoryExecutionService({ config, resolver })
      const result = await service.recordOwnerEvent({
        eventId: `event-${sourceKind}`,
        sourceKind,
        rootSessionId: `session-${sourceKind}`,
        originTurn: 1,
        workspaceId: workspace.repo,
        repositoryId: workspace.repo,
        text: 'Implement alpha',
        scope: { kind: 'changes', changes: ['alpha'] },
        completion: 'implement',
        parallel: true,
      })
      expect(result.status, sourceKind).toBe('authorized')
      if (result.status === 'authorized') {
        expect(result.authorization.sourceKind).toBe(sourceKind)
      }
    }
    const coordination = await executionCoordinationPaths(workspace.repo)
    const stateFile = join(coordination.directory, 'workflows-state.json')
    const stored = JSON.parse(await readFile(stateFile, 'utf8')) as {
      readonly version: number
      readonly state: ExecutionRegistryState
      readonly signature?: string
    }
    expect(stored.version).toBe(1)
    expect(auth.verify('workflows/execution-state/v1', stored.state, stored.signature)).toBe(true)
    expect(Object.values(stored.state.authorizations).map((entry) => entry.sourceKind)).toEqual([
      'direct_owner_event',
    ])
    const restarted = createContinuousExecutionManager({
      config,
      resolver,
      auth: async () => auth,
    })
    cleanups.push(async () => {
      await restarted.dispose()
    })
    const status = await restarted.status(
      { sessionId: 'session-lead', workspace: workspace.repo, repositoryId: workspace.repo },
      { executionId: direct.executionId },
    )
    expect(status.ok).toBe(true)
    const writes = await probeReachableWriteRoutes(workspace)
    expect(writes.sentinelUnchanged).toBe(true)
    expect(writes.qualified).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* 1.2 Runtime lifecycle, successor admission and delivery contrast    */
/* ------------------------------------------------------------------ */

describe('1.2 sibling activation, successor admission and delivery contrast', () => {
  it('activates a verified sibling with exact cwd and correlated start, end and failure evidence', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    const sibling = await probe.workspace.addWorktree('alpha')
    const activation = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      label: 'delegation:probe',
      description: 'lane-tag: alpha#1',
      name: 'lane-alpha',
      cwd: sibling.root,
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'Do lane alpha' }],
    })
    expect(activation.childId).not.toBe('')
    expect(activation.messageId).not.toBe('')
    const child = runtime.agents.get(activation.childId)
    expect(child).toMatchObject({
      id: activation.childId,
      cwd: sibling.root,
      parentSessionId: lead.id,
      rootId: lead.id,
      depth: 1,
      name: 'lane-alpha',
      status: 'busy',
    })
    expect(runtime.starts.at(-1)).toMatchObject({
      childId: activation.childId,
      name: 'lane-alpha',
      cwd: sibling.root,
      description: 'lane-tag: alpha#1',
      delivery: 'parent',
    })
    expect(lead.catalog.map((row) => row.childId)).toContain(activation.childId)
    const starts = runtime.events.filter(
      (event) => event.type === 'subagent/start' && event.info.id === activation.childId,
    )
    expect(starts).toHaveLength(1)
    expect(starts[0]?.info).toMatchObject({
      runId: activation.runId,
      provider: 'spawn',
      parentSessionId: lead.id,
      id: activation.childId,
      local: true,
    })

    runtime.settleChild(activation.childId, { stopReason: 'completed', text: 'done alpha' })
    await expect(activation.result).resolves.toMatchObject({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'done alpha' }],
    })
    const ends = runtime.events.filter(
      (event) => event.type === 'subagent/end' && event.info.id === activation.childId,
    )
    expect(ends).toHaveLength(1)
    expect(ends[0]?.info).toMatchObject({
      runId: activation.runId,
      parentSessionId: lead.id,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'done alpha' }],
    })
    expect(runtime.occupancy(lead)).toBe(0)
    expect(lead.notices).toHaveLength(1)
    expect(lead.notices[0]?.source).toMatchObject({
      kind: 'subagent-settled',
      form: 'notice',
      senderSessionId: activation.childId,
    })

    const failing = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'lane-failure',
      cwd: sibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'fail' }],
    })
    runtime.settleChild(failing.childId, { stopReason: 'error', diagnostic: 'provider failed' })
    await expect(failing.result).resolves.toEqual({
      output: [],
      stopReason: 'error',
      diagnostic: 'provider failed',
    })
    const failureEnd = runtime.events.find(
      (event) => event.type === 'subagent/end' && event.info.id === failing.childId,
    )
    expect(failureEnd?.info).toMatchObject({
      runId: failing.runId,
      parentSessionId: lead.id,
      stopReason: 'error',
    })
  })

  it('admits successors while the lead is busy, waiting or between turns without a lead call or root wake', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    const states: ControlledAgentStatus[] = ['busy', 'waiting', 'between-turns']
    for (const [index, status] of states.entries()) {
      lead.status = status
      const turnsBefore = lead.turns.length
      const ownerMessagesBefore = probe.host.ownerMessages.length
      const activation = await runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        name: `successor-${String(index + 1)}`,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'successor work' }],
      })
      expect(runtime.isResident(activation.childId)).toBe(true)
      expect(lead.turns).toHaveLength(turnsBefore)
      expect(lead.status).toBe(status)
      expect(probe.host.ownerMessages).toHaveLength(ownerMessagesBefore)
      runtime.settleChild(activation.childId, { stopReason: 'completed', text: 'ok' })
      await activation.result
    }
  })

  it('contrasts parent and caller delivery and does not restore an offline parent', async () => {
    const probe = await harness()
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    runtime.registerProvider({ name: 'external', continuable: false, coldResume: false })
    lead.status = 'idle'

    const parentDelivery = await runtime.startActivation({
      provider: 'external',
      parent: lead,
      label: 'delegation:parent',
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'parent work' }],
    })
    expect(lead.catalog.some((row) => row.childId === parentDelivery.childId)).toBe(true)
    runtime.settleChild(parentDelivery.childId, {
      stopReason: 'completed',
      text: 'parent result',
    })
    await parentDelivery.result
    expect(lead.notices).toHaveLength(1)
    expect(lead.turns.filter((turn) => turn.kind === 'notice')).toHaveLength(1)
    expect(lead.status).toBe('busy')

    lead.status = 'idle'
    const turnsBefore = lead.turns.length
    const callerDelivery = await runtime.startActivation({
      provider: 'external',
      parent: lead,
      label: 'delegation:caller',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'caller work' }],
    })
    expect(lead.catalog.some((row) => row.childId === callerDelivery.childId)).toBe(false)
    runtime.settleChild(callerDelivery.childId, {
      stopReason: 'completed',
      text: 'caller result',
    })
    await expect(callerDelivery.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(lead.notices).toHaveLength(1)
    expect(lead.turns).toHaveLength(turnsBefore)
    expect(lead.status).toBe('idle')

    const localCaller = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'caller-local',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'local caller work' }],
    })
    expect(lead.catalog.some((row) => row.childId === localCaller.childId)).toBe(true)
    runtime.settleChild(localCaller.childId, { stopReason: 'completed' })
    await localCaller.result
    expect(lead.notices).toHaveLength(1)

    const offlineChild = await runtime.startActivation({
      provider: 'external',
      parent: lead,
      label: 'delegation:offline-parent',
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'will settle offline' }],
    })
    lead.status = 'offline'
    runtime.settleChild(offlineChild.childId, {
      stopReason: 'completed',
      text: 'not delivered',
    })
    await offlineChild.result
    expect(lead.notices).toHaveLength(1)
    await expect(
      runtime.startActivation({
        provider: 'external',
        parent: lead,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'must be refused' }],
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('contrasts drain, restart and cancellation without inventing an offline restoration', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const runtime = probe.host.runtime
    const lead = probe.host.lead

    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        signal: preAborted.signal,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'never starts' }],
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(runtime.events).toHaveLength(0)
    expect(runtime.occupancy(lead)).toBe(0)

    const cancelled = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'cancel-me',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'cancel' }],
    })
    await cancelled.dispose()
    await expect(cancelled.result).resolves.toMatchObject({ stopReason: 'aborted' })
    expect(runtime.occupancy(lead)).toBe(0)
    expect(
      runtime.events.find(
        (event) => event.type === 'subagent/end' && event.info.id === cancelled.childId,
      )?.info.stopReason,
    ).toBe('aborted')

    const active = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'active-one',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'long work' }],
    })
    await runtime.drainDescendants([lead])
    await expect(active.result).resolves.toMatchObject({ stopReason: 'aborted' })
    expect(runtime.occupancy(lead)).toBe(0)
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'after drain' }],
      }),
    ).rejects.toMatchObject({ code: 'DRAINING' })

    const snapshot: ControlledRuntimeSnapshot = runtime.restartSnapshot()
    expect(snapshot.children.map((entry) => entry.childId)).toContain(active.childId)
    const restarted = ControlledRuntime.fromSnapshot(snapshot, { clock: probe.clock })
    expect(restarted.occupancy(lead.id)).toBe(0)
    await expect(
      restarted.startActivation({
        provider: 'spawn',
        parent: lead,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'old parent is offline' }],
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    const restored = restarted.restoreRoot(lead.id, { status: 'idle' })
    expect(restored).toBeDefined()
    if (restored === undefined) throw new Error('root was not restored')
    const messageId = await restarted.sendMessage(restored, active.childId, [
      { type: 'text', text: 'resume after restart' },
    ])
    expect(messageId).not.toBe('')
    expect(restarted.occupancy(lead.id)).toBe(1)
    expect(restarted.claimMessage(active.childId)).toMatchObject({
      kind: 'cold_resume',
      messageId,
    })
    restarted.settleChild(active.childId, { stopReason: 'completed', text: 'resumed' })
    expect(restarted.occupancy(lead.id)).toBe(0)
  })

  it('drives automatic successor admission through the production scheduler while the lead is busy, waiting or between turns', async () => {
    const runtimeEvidence = await collectHostRuntimeEvidence()
    expect(runtimeEvidence.runtime.importable).toBe(false)
    expect(runtimeEvidence.runtime.missingPackage).toBe('@deepseek-ai/dsh-attachment')
    expect(STAGE0_EVIDENCE.unsupportedRoutes.join(' ')).toContain(
      'real SubagentRuntime activation, cwd and successor lifecycle remain unverified',
    )
    for (const status of ['busy', 'waiting', 'between-turns'] as const) {
      const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
      cleanups.push(workspace.cleanup)
      const runtime = new ControlledRuntime({ maxActiveSubagents: 8 })
      runtime.registerProvider({ name: 'spawn', continuable: true })
      const lead = runtime.createRoot({
        id: `session-lead-${status}`,
        cwd: workspace.repo,
        status,
      })
      const siblingOne = await workspace.addWorktree(`auto-${status}-1`)
      const siblingTwo = await workspace.addWorktree(`auto-${status}-2`)
      const executionId = `exec-${status}`
      const state = buildExecutionState({
        workspace,
        rootSessionId: lead.id,
        executionId,
        maxWriteLanes: 1,
        lanes: [
          productionLane('alpha#1', executionId, siblingOne.root),
          productionLane('alpha#2', executionId, siblingTwo.root),
        ],
      })
      const submissions: AssignmentSubmission[] = []
      const activations = new Map<string, ControlledActivation>()
      let sequence = 0
      const scheduler = new ExecutionScheduler({
        clock: new ManualSchedulerClock(1_000),
        state,
        observe: () => ({ runtime: [{ treeId: lead.id, limit: 8, occupants: [] }] }),
        submit: async (submission) => {
          submissions.push(submission)
          sequence += 1
          const activation = await runtime.startActivation({
            provider: 'spawn',
            parent: lead,
            name: `auto-${status}-${String(sequence)}`,
            cwd: submission.root,
            description: submission.tag,
            delivery: 'caller',
            prompt: [{ type: 'text', text: submission.prompt }],
          })
          activations.set(submission.attempt.assignmentId, activation)
          return {
            assignmentId: submission.attempt.assignmentId,
            kind: submission.kind,
            childId: activation.childId,
            accepted: true,
            runId: activation.runId,
            messageId: activation.messageId,
          }
        },
      })
      await scheduler.reconcile()
      expect(submissions).toHaveLength(1)
      const first = submissions[0] as AssignmentSubmission
      expect(first.root).toBe(siblingOne.root)
      const firstActivation = activations.get(first.attempt.assignmentId)
      if (firstActivation === undefined) throw new Error('first activation missing')
      expect(runtime.agents.get(firstActivation.childId)?.cwd).toBe(siblingOne.root)
      expect(runtime.starts.at(-1)).toMatchObject({
        cwd: siblingOne.root,
        description: first.tag,
      })
      expect(runtime.occupancy(lead)).toBe(1)
      await scheduler.observe([
        {
          childId: firstActivation.childId,
          runId: firstActivation.runId,
          parentSessionId: lead.id,
          cwd: siblingOne.root,
          accepted: true,
        },
      ])
      expect(scheduler.snapshot().assignments[first.attempt.assignmentId]?.attemptState).toBe(
        'confirmed',
      )
      const turnsBefore = lead.turns.length
      runtime.settleChild(firstActivation.childId, {
        stopReason: 'completed',
        text: 'first done',
      })
      await firstActivation.result
      expect(runtime.occupancy(lead)).toBe(0)
      await scheduler.observe([
        {
          childId: firstActivation.childId,
          runId: firstActivation.runId,
          parentSessionId: lead.id,
          cwd: siblingOne.root,
          exited: true,
        },
      ])
      expect(submissions).toHaveLength(2)
      const second = submissions[1] as AssignmentSubmission
      expect(second.laneId).toBe('alpha#2')
      expect(second.root).toBe(siblingTwo.root)
      const secondActivation = activations.get(second.attempt.assignmentId)
      if (secondActivation === undefined) throw new Error('second activation missing')
      expect(runtime.agents.get(secondActivation.childId)?.cwd).toBe(siblingTwo.root)
      expect(runtime.starts.at(-1)).toMatchObject({ cwd: siblingTwo.root })
      expect(runtime.starts).toHaveLength(2)
      expect(lead.turns).toHaveLength(turnsBefore)
      expect(lead.status).toBe(status)
      expect(lead.notices).toHaveLength(0)
      runtime.settleChild(secondActivation.childId, {
        stopReason: 'completed',
        text: 'second done',
      })
      await secondActivation.result
      scheduler.dispose()
    }
  })
})

/* ------------------------------------------------------------------ */
/* 1.3 Lead return, handoff loop and blocked fallbacks                 */
/* ------------------------------------------------------------------ */

describe('1.3 authorized lead return and delivery lifecycle', () => {
  it('models handoff, lead tick, named review, findings, fix, PASS and next wave in the controlled fixture', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const host = probe.host
    const sibling = await probe.workspace.addWorktree('alpha')
    expectAuthorized(
      host.registerIntake(
        ownerEvent({
          role: 'owner',
          sessionId: host.lead.id,
          source: { kind: 'user' },
          text: 'Implement alpha',
        }),
        { kind: 'plain_prompt', change: 'alpha', text: 'Implement alpha' },
      ),
    )
    const worker = await host.startManagedWorker({
      provider: 'spawn',
      name: 'lane-alpha',
      cwd: sibling.root,
      delivery: 'caller',
      description: 'lane-tag: alpha#1',
      prompt: [{ type: 'text', text: 'Implement alpha' }],
    })
    const implementationRevision = await commitFile(
      probe,
      sibling.root,
      'src/core.ts',
      'export const core = 1\n',
      'feat(alpha): implement core',
    )
    host.runtime.settleChild(worker.childId, {
      stopReason: 'completed',
      text: 'implemented and checked',
    })
    await worker.result
    const handoff = await host.handoff({
      workerId: worker.childId,
      change: 'alpha',
      worktreeRoot: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision,
      completedTasks: ['1.1 Add the core module'],
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) throw new Error(handoff.reason)

    expect(host.lead.turns).toHaveLength(0)
    const tickDelivery = host.deliverObligation({
      kind: 'tick',
      action: 'tick verified task 1.1 in the handed-off sibling',
    })
    expect(tickDelivery).toMatchObject({ delivered: true, state: 'delivered' })
    expect(host.ownerMessages).toHaveLength(1)
    const queuedReview = host.deliverObligation({
      kind: 'review',
      action: 'request named review after tick',
    })
    expect(queuedReview.state).toBe('pending')
    const tick = await host.leadTick('alpha', '1.1')
    expect(tick.ok).toBe(true)
    if (!tick.ok) throw new Error(tick.reason)
    host.endLeadTurn()
    expect(host.currentObligation?.kind).toBe('review')
    expect(host.lead.turns).toHaveLength(2)
    host.endLeadTurn()

    host.scriptReview('review:alpha:section1', [
      { verdict: 'FINDINGS', findings: [{ id: 'F1', severity: 'P1', summary: 'fix core' }] },
      { verdict: 'PASS', findings: [] },
    ])
    const findingsRun = await host.requestNamedReview({
      definitionId: 'task-review',
      unitId: 'review:alpha:section1',
      change: 'alpha',
    })
    expect(findingsRun.ok).toBe(true)
    if (!findingsRun.ok) throw new Error(findingsRun.reason)
    expect(findingsRun.run).toMatchObject({
      cwd: await realpath(sibling.root),
      provider: 'review',
      verdict: 'FINDINGS',
    })
    expect(findingsRun.run.childId).not.toBe(host.lead.id)

    const correctionDelivery = host.deliverObligation({
      kind: 'correction',
      action: 'route findings to the accountable owner',
    })
    expect(correctionDelivery).toMatchObject({ delivered: true, state: 'delivered' })
    host.recordLeadAction('route findings')
    const fix = await host.recordFix({
      change: 'alpha',
      workerId: worker.childId,
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(fix.ok).toBe(true)
    if (!fix.ok) throw new Error(fix.reason)
    expect(fix.implementationRevision).not.toBe(findingsRun.run.reviewedRevision)
    host.endLeadTurn()

    const passRun = await host.requestNamedReview({
      definitionId: 'task-review',
      unitId: 'review:alpha:section1',
      change: 'alpha',
      expectedTaskIds: findingsRun.run.checkedTaskIds,
    })
    expect(passRun.ok).toBe(true)
    if (!passRun.ok) throw new Error(passRun.reason)
    expect(passRun.run.verdict).toBe('PASS')
    expect(passRun.run.cwd).toBe(findingsRun.run.cwd)

    const nextWaveDelivery = host.deliverObligation({
      kind: 'decision',
      action: 'release next wave after PASS',
    })
    expect(nextWaveDelivery).toMatchObject({ delivered: true, state: 'delivered' })
    host.recordLeadAction('start next wave')
    const nextSibling = await probe.workspace.addWorktree('alpha-next')
    const nextWave = await host.startManagedWorker({
      provider: 'spawn',
      name: 'lane-alpha-2',
      cwd: nextSibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'next wave work' }],
    })
    expect(host.runtime.isResident(nextWave.childId)).toBe(true)
    host.endLeadTurn()

    expect(host.ownerMessages).toHaveLength(1)
    expect(host.lead.turns.filter((turn) => turn.kind === 'owner')).toHaveLength(0)
    expect(
      host.lead.turns.every((turn) => turn.kind === 'obligation' || turn.kind === 'notice'),
    ).toBe(true)
    host.runtime.settleChild(nextWave.childId, { stopReason: 'completed', text: 'next wave done' })
    await nextWave.result
  })

  it('returns to the authorized lead after close and restart for goal-less and goal requests', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const host = probe.host
    host.endLeadTurn()
    host.restartHost({ contextAvailable: true })
    expect(host.lead.id).toBe('session-lead')
    const goalLess = host.deliverObligation({
      kind: 'tick',
      action: 'goal-less handoff after restart',
    })
    expect(goalLess).toMatchObject({ delivered: true, state: 'delivered' })
    expect(host.lead.turns.at(-1)).toMatchObject({
      kind: 'obligation',
      obligationId: host.currentObligation?.id,
    })
    host.endLeadTurn()

    const goal = host.createGoal({
      id: 'goal-alpha',
      maxRounds: 5,
      ownerAuthorized: true,
      change: 'alpha',
    })
    const goalIntake = expectAuthorized(
      host.registerIntake(
        ownerEvent({
          role: 'owner',
          sessionId: host.lead.id,
          source: { kind: 'user' },
          text: 'Implement alpha under the goal',
          goalId: goal.id,
        }),
        { kind: 'goal', change: 'alpha', text: 'Implement alpha under the goal', goal: true },
      ),
    )
    expect(goalIntake.goalEpoch).toBe(goal.epoch)
    host.restartHost({ contextAvailable: true })
    const turnsBefore = host.lead.turns.length
    const goalTurn = host.deliverObligation({
      kind: 'tick',
      action: 'goal handoff after restart',
    })
    expect(goalTurn).toMatchObject({ delivered: true, state: 'delivered' })
    expect(host.lead.turns).toHaveLength(turnsBefore + 1)
    expect(host.lead.turns.at(-1)).toMatchObject({
      kind: 'obligation',
      obligationId: host.currentObligation?.id,
    })
    expect(goal.roundsUsed).toBe(1)
    host.endLeadTurn()
  })

  it('blocks lead obligations on denied continuation, exhausted budget, missing context and stop', async () => {
    const deniedProbe = await harness()
    deniedProbe.host.createGoal({ id: 'g-denied', maxRounds: 2, ownerAuthorized: true })
    deniedProbe.host.denyGoalResume = true
    const denied = deniedProbe.host.deliverObligation({ kind: 'tick', action: 'tick after denial' })
    expect(denied).toMatchObject({
      delivered: false,
      state: 'blocked',
      reason: 'GOAL_CONTINUATION_DENIED',
    })
    expect(deniedProbe.host.lead.turns).toHaveLength(0)
    expect(deniedProbe.host.obligations.at(-1)).toMatchObject({
      state: 'blocked',
      reason: 'GOAL_CONTINUATION_DENIED',
    })

    const exhaustedProbe = await harness()
    const exhaustedGoal = exhaustedProbe.host.createGoal({
      id: 'g-exhausted',
      maxRounds: 1,
      ownerAuthorized: true,
    })
    expect(
      exhaustedProbe.host.deliverObligation({ kind: 'tick', action: 'first allowed turn' }),
    ).toMatchObject({ delivered: true })
    exhaustedProbe.host.endLeadTurn()
    expect(exhaustedGoal.roundsUsed).toBe(1)
    const exhausted = exhaustedProbe.host.deliverObligation({
      kind: 'tick',
      action: 'second turn over budget',
    })
    expect(exhausted).toMatchObject({
      delivered: false,
      state: 'blocked',
      reason: 'GOAL_BUDGET_EXHAUSTED',
    })
    expect(exhaustedProbe.host.lead.turns).toHaveLength(1)

    const missingProbe = await harness()
    missingProbe.host.restartHost({ contextAvailable: false })
    const missing = missingProbe.host.deliverObligation({
      kind: 'tick',
      action: 'tick without restored context',
    })
    expect(missing).toMatchObject({ delivered: false, state: 'blocked', reason: 'MISSING_CONTEXT' })
    expect(missingProbe.host.lead.status).toBe('offline')
    expect(missingProbe.host.lead.turns).toHaveLength(0)

    const stoppedProbe = await harness()
    stoppedProbe.host.createGoal({ id: 'g-stop', maxRounds: 3, ownerAuthorized: true })
    const stopped = stoppedProbe.host.stop()
    expect(stopped).toMatchObject({
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
    })
    const afterStop = stoppedProbe.host.deliverObligation({
      kind: 'tick',
      action: 'late obligation after stop',
    })
    expect(afterStop).toMatchObject({ delivered: false, state: 'blocked', reason: 'USER_STOP' })
    expect(stoppedProbe.host.lead.turns).toHaveLength(0)
    await expect(
      stoppedProbe.host.startManagedWorker({
        provider: 'spawn',
        prompt: [{ type: 'text', text: 'late worker' }],
      }),
    ).rejects.toMatchObject({ code: 'EXECUTION_STOPPED' })
  })

  it('restores authorized goal-less and goal requests through the production manager and delivers the lead tick action', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = workspace.home
    cleanups.push(async () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
    const auth = HostAuth.fromKey('c'.repeat(64))
    const config = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const
    for (const variant of [
      { name: 'goal-less', goalEpoch: undefined },
      { name: 'goal', goalEpoch: 'goal-alpha:e1' },
    ] as const) {
      const rootSessionId = `session-${variant.name}`
      const manager = createContinuousExecutionManager({
        config,
        resolver: managerResolver(),
        auth: async () => auth,
      })
      cleanups.push(async () => {
        await manager.dispose()
      })
      const intake = await manager.recordOwnerEvent({
        eventId: `event-${variant.name}`,
        sourceKind: 'direct_owner_event',
        rootSessionId,
        originTurn: 1,
        workspaceId: workspace.repo,
        repositoryId: workspace.repo,
        text: 'Implement alpha',
        scope: { kind: 'changes', changes: ['alpha'] },
        completion: 'implement',
        parallel: true,
        ...(variant.goalEpoch === undefined ? {} : { goalEpoch: variant.goalEpoch }),
      })
      expect(intake.status, variant.name).toBe('authorized')
      if (intake.status !== 'authorized') throw new Error(intake.status)
      expect(intake.authorization.goalEpoch).toBe(variant.goalEpoch)
      const coordination = await executionCoordinationPaths(workspace.repo)
      const stored = JSON.parse(
        await readFile(join(coordination.directory, 'workflows-state.json'), 'utf8'),
      ) as { readonly state: ExecutionRegistryState; readonly signature?: string }
      expect(auth.verify('workflows/execution-state/v1', stored.state, stored.signature)).toBe(true)
      const restored = createContinuousExecutionManager({
        config,
        resolver: managerResolver(),
        auth: async () => auth,
      })
      cleanups.push(async () => {
        await restored.dispose()
      })
      const status = await restored.status(
        { sessionId: rootSessionId, workspace: workspace.repo, repositoryId: workspace.repo },
        { executionId: intake.executionId },
      )
      expect(status.ok, variant.name).toBe(true)
      const pendingObligation: RecoveryLeadObligation = {
        obligationId: `lead-tick-${variant.name}`,
        executionId: intake.executionId,
        kind: 'task_tick',
        state: 'pending',
      }
      const authorization = {
        valid: true,
        authorizationId: intake.authorization.authorizationId,
        rootSessionId,
        repositoryId: workspace.repo,
        workspaceId: workspace.repo,
        scopeRevision: intake.authorization.scopeRevision,
        generation: intake.authorization.generation,
        completion: intake.authorization.completion,
        parallel: intake.authorization.parallel,
      }
      const parent: ParentObservation = {
        rootSessionId,
        state: 'idle',
        identityVerified: true,
        continuationAllowed: true,
      }
      const recovered = recoverExecution({
        registry: stored.state,
        executionId: intake.executionId,
        now: 1_000,
        authorization,
        runtime: [],
        worktrees: {},
        parent,
        leadObligations: [pendingObligation],
      })
      const leadActions = recovered.report.actions.filter((action) => action.kind === 'lead')
      expect(leadActions).toEqual([
        {
          kind: 'lead',
          executionId: intake.executionId,
          obligationId: pendingObligation.obligationId,
          mode: 'deliver',
          rootSessionId,
          generation: intake.authorization.generation,
        },
      ])
      const action = leadActions[0]
      if (action === undefined || action.kind !== 'lead') throw new Error('lead action missing')
      const sibling = await workspace.addWorktree(`lead-return-${variant.name}`)
      const baseHead = workspace.git('rev-parse', 'HEAD')
      const implementationRevision = await commitFile(
        { workspace },
        sibling.root,
        'src/core.ts',
        'export const core = 1\n',
        `feat(alpha): implement ${variant.name}`,
      )
      const taskId = taskIdOf('Add the core module')
      const report: WorkerHandoffReport = {
        laneId: 'alpha#1',
        planKey: 'alpha#1',
        change: 'alpha',
        owner: `worker-${variant.name}`,
        worktree: sibling.root,
        branch: sibling.branch,
        baseRevision: baseHead,
        implementationRevision,
        completedTaskIds: [taskId],
        changedPaths: ['src/core.ts'],
        checks: [
          {
            command: 'targeted check',
            passed: true,
            result: 'ok',
            revision: implementationRevision,
            observedByHost: true,
          },
        ],
        relinquished: true,
      }
      const handoff = await beginSiblingHandoff({
        workspace: workspace.repo,
        report,
        leadSessionId: action.rootSessionId,
      })
      expect(handoff.ok, variant.name).toBe(true)
      if (!handoff.ok) throw new Error(handoff.reason)
      const tick = await applyLeadTick({
        workspace: workspace.repo,
        handoffId: handoff.handoff.handoffId,
        leadSessionId: action.rootSessionId,
        taskIds: [taskId],
      })
      expect(tick.ok, variant.name).toBe(true)
      if (!tick.ok) throw new Error(tick.reason)
      expect(
        await readFile(join(sibling.root, 'openspec', 'changes', 'alpha', 'tasks.md'), 'utf8'),
      ).toContain('- [x] 1.1 Add the core module')
      const released = await releaseSiblingHandoff({
        workspace: workspace.repo,
        handoffId: handoff.handoff.handoffId,
        leadSessionId: action.rootSessionId,
      })
      expect(released.ok, variant.name).toBe(true)
    }
    const workspaceState = JSON.parse(
      await readFile(
        join((await executionCoordinationPaths(workspace.repo)).directory, 'workflows-state.json'),
        'utf8',
      ),
    ) as { readonly state: ExecutionRegistryState }
    const executionId = Object.keys(workspaceState.state.executions)[0]
    if (executionId === undefined) throw new Error('missing persisted execution')
    const summary = workspaceState.state.executions[executionId] as ExecutionSummary
    const authorization = {
      valid: true,
      authorizationId: summary.authorizationId,
      rootSessionId: summary.rootSessionId,
      repositoryId: workspace.repo,
      workspaceId: workspace.repo,
      scopeRevision: summary.scopeRevision,
      generation: summary.generation,
      completion: summary.completion,
      parallel: summary.parallel,
    }
    const obligation: RecoveryLeadObligation = {
      obligationId: 'lead-blocked',
      executionId,
      kind: 'task_tick',
      state: 'pending',
    }
    const blocked = [
      {
        label: 'missing parent',
        input: {
          registry: workspaceState.state,
          executionId,
          now: 1_000,
          authorization,
          runtime: [],
          worktrees: {},
          leadObligations: [obligation],
        },
        code: 'parent_unavailable',
      },
      {
        label: 'denied continuation',
        input: {
          registry: workspaceState.state,
          executionId,
          now: 1_000,
          authorization,
          runtime: [],
          worktrees: {},
          parent: {
            rootSessionId: summary.rootSessionId,
            state: 'idle' as const,
            identityVerified: true,
            continuationAllowed: false,
            continuationReason: 'goal continuation denied',
          },
          leadObligations: [obligation],
        },
        code: 'continuation_withheld',
      },
      {
        label: 'exhausted budget',
        input: {
          registry: workspaceState.state,
          executionId,
          now: 1_000,
          authorization,
          runtime: [],
          worktrees: {},
          parent: {
            rootSessionId: summary.rootSessionId,
            state: 'idle' as const,
            identityVerified: true,
            continuationAllowed: true,
          },
          leadObligations: [{ ...obligation, attempts: 3, maxAttempts: 3 }],
        },
        code: 'lead_retry_budget_exhausted',
      },
    ]
    for (const testCase of blocked) {
      const result = recoverExecution(testCase.input)
      expect(
        result.report.actions.filter((entry) => entry.kind === 'lead'),
        testCase.label,
      ).toEqual([])
      expect(
        result.report.blockers.map((entry) => entry.code),
        testCase.label,
      ).toContain(testCase.code)
      expect(result.report.obligations[0]?.driven, testCase.label).toBe(false)
    }
    const stopped = recoverExecution({
      registry: {
        ...workspaceState.state,
        stopped: { [executionId]: { generation: 1, at: 2_000 } },
      },
      executionId,
      now: 2_000,
      authorization,
      runtime: [],
      worktrees: {},
      parent: {
        rootSessionId: summary.rootSessionId,
        state: 'idle',
        identityVerified: true,
        continuationAllowed: true,
      },
      leadObligations: [obligation],
    })
    expect(stopped.report.executionState).toBe('stopped')
    expect(stopped.report.actions.filter((entry) => entry.kind === 'lead')).toEqual([])
    expect(stopped.report.obligations[0]).toMatchObject({
      obligationId: obligation.obligationId,
      driven: false,
      reason: 'execution_stopped',
    })
  })
})

/* ------------------------------------------------------------------ */
/* 1.4 Capacity, reuse, replacement, names, tags and lost delivery     */
/* ------------------------------------------------------------------ */

describe('1.4 capacity, reuse, replacement, names, tags and lost delivery', () => {
  it('saturates the default eight-child tree with writers, assessment and review across separate trees', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    runtime.registerProvider({ name: 'external-review', continuable: false, coldResume: false })
    expect(runtime.maxActiveSubagents).toBe(PROBE_LIMITS.defaultMaxActiveSubagents)

    const writers = []
    for (let index = 1; index <= 6; index += 1) {
      writers.push(
        await runtime.startActivation({
          provider: 'spawn',
          parent: lead,
          name: `writer-${String(index)}`,
          delivery: 'caller',
          prompt: [{ type: 'text', text: `write ${String(index)}` }],
        }),
      )
    }
    const assessment = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'assessment',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'assess the remainder' }],
    })
    const reviewer = await runtime.startActivation({
      provider: 'external-review',
      parent: lead,
      label: 'delegation:review',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'review the unit' }],
    })
    expect(runtime.occupancy(lead)).toBe(8)
    expect(runtime.peakOccupancyByRoot.get(lead.id)).toBe(8)
    expect(runtime.starts).toHaveLength(8)
    expect({
      runtime: runtime.maxActiveSubagents,
      repository: PROBE_LIMITS.repositoryWriteLanes,
    }).toEqual({
      runtime: 8,
      repository: 8,
    })

    let overflow: unknown
    try {
      await runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        name: 'writer-7',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'overflow writer' }],
      })
    } catch (error) {
      overflow = error
    }
    expect(overflow).toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    expect(String((overflow as Error).message)).toContain('active child limit: 8')
    expect(classifyFailure(overflow, 'start')).toMatchObject({
      failureClass: 'child-limit',
      transient: true,
    })
    expect(runtime.occupancy(lead)).toBe(8)
    expect(runtime.isResident('writer-7')).toBe(false)

    await writers[0]?.dispose()
    expect(runtime.occupancy(lead)).toBe(7)
    const refill = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'writer-7',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'refill released slot' }],
    })
    expect(runtime.occupancy(lead)).toBe(8)
    expect(runtime.peakOccupancyByRoot.get(lead.id)).toBe(8)
    expect(refill.childId).not.toBe(writers[0]?.childId)

    const secondTree = runtime.createRoot({ id: 'session-second', cwd: probe.workspace.repo })
    const secondChildren = []
    for (let index = 1; index <= 8; index += 1) {
      secondChildren.push(
        await runtime.startActivation({
          provider: 'spawn',
          parent: secondTree,
          name: `other-${String(index)}`,
          delivery: 'caller',
          prompt: [{ type: 'text', text: `second tree ${String(index)}` }],
        }),
      )
    }
    expect(runtime.occupancy(secondTree)).toBe(8)
    expect(runtime.occupancy(lead)).toBe(8)
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: secondTree,
        name: 'other-9',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'overflow second tree' }],
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    await writers[1]?.dispose()
    expect(runtime.occupancy(lead)).toBe(7)
    expect(runtime.occupancy(secondTree)).toBe(8)

    for (const activation of [...writers.slice(2), assessment, reviewer, refill]) {
      await activation.dispose()
    }
    for (const activation of secondChildren) await activation.dispose()
    expect(runtime.occupancy(lead)).toBe(0)
    expect(runtime.occupancy(secondTree)).toBe(0)

    const wideRuntime = new ControlledRuntime({
      maxActiveSubagents: PROBE_LIMITS.isolatedCapacityProbe,
      clock: probe.clock,
    })
    wideRuntime.registerProvider({ name: 'spawn', continuable: true })
    wideRuntime.registerProvider({ name: 'external-review', continuable: false, coldResume: false })
    const wideRoot = wideRuntime.createRoot({ id: 'wide-root', cwd: probe.workspace.repo })
    const wideWriters = []
    for (let index = 1; index <= 8; index += 1) {
      wideWriters.push(
        await wideRuntime.startActivation({
          provider: 'spawn',
          parent: wideRoot,
          name: `wide-${String(index)}`,
          delivery: 'caller',
          prompt: [{ type: 'text', text: `wide writer ${String(index)}` }],
        }),
      )
    }
    const wideAssessment = await wideRuntime.startActivation({
      provider: 'spawn',
      parent: wideRoot,
      name: 'wide-assessment',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'wide assessment' }],
    })
    const wideReview = await wideRuntime.startActivation({
      provider: 'external-review',
      parent: wideRoot,
      label: 'delegation:wide-review',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'wide review' }],
    })
    expect(wideRuntime.occupancy(wideRoot)).toBe(10)
    const wideSpareA = await wideRuntime.startActivation({
      provider: 'spawn',
      parent: wideRoot,
      name: 'wide-spare-a',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'spare a' }],
    })
    const wideSpareB = await wideRuntime.startActivation({
      provider: 'spawn',
      parent: wideRoot,
      name: 'wide-spare-b',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'spare b' }],
    })
    expect(wideRuntime.occupancy(wideRoot)).toBe(12)
    expect(wideRuntime.peakOccupancyByRoot.get(wideRoot.id)).toBe(12)
    await expect(
      wideRuntime.startActivation({
        provider: 'spawn',
        parent: wideRoot,
        name: 'wide-13',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'thirteenth' }],
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    for (const activation of [...wideWriters, wideAssessment, wideReview, wideSpareA, wideSpareB]) {
      await activation.dispose()
    }
    expect(wideRuntime.occupancy(wideRoot)).toBe(0)
  })

  it('accounts transient retry, resident reuse, cold resume, incompatible replacement and lost delivery', async () => {
    const probe = await harness()
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    runtime.registerProvider({ name: 'flaky', continuable: true, transientStartFailures: 1 })
    await expect(
      runtime.startActivation({
        provider: 'flaky',
        parent: lead,
        name: 'flaky-1',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'transient failure' }],
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    expect(runtime.occupancy(lead)).toBe(0)
    expect(runtime.events.filter((event) => event.type === 'subagent/start')).toHaveLength(0)
    const retried = await runtime.startActivation({
      provider: 'flaky',
      parent: lead,
      name: 'flaky-1',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'retry succeeds' }],
    })
    expect(runtime.occupancy(lead)).toBe(1)
    runtime.settleChild(retried.childId, { stopReason: 'completed', text: 'retried' })
    await retried.result
    expect(runtime.occupancy(lead)).toBe(0)
    expect(
      retryDelayMs(
        1,
        {
          baseDelayMs: DEFAULT_REVIEW_QUEUE.baseDelayMs,
          maxDelayMs: DEFAULT_REVIEW_QUEUE.maxDelayMs,
        },
        undefined,
        () => 1,
      ),
    ).toBe(5_000)
    expect(DEFAULT_REVIEW_QUEUE.baseDelayMs).toBe(5_000)

    const sibling = await probe.workspace.addWorktree('reuse')
    const first = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'reusable',
      cwd: sibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'first assignment' }],
    })
    runtime.settleChild(first.childId, {
      stopReason: 'completed',
      text: 'first done',
      keepResident: true,
    })
    expect(runtime.isResident(first.childId)).toBe(true)
    expect(runtime.occupancy(lead)).toBe(1)
    const startsBefore = runtime.events.filter((event) => event.type === 'subagent/start').length
    const messageId = await runtime.sendMessage(lead, first.childId, [
      { type: 'text', text: 'second assignment' },
    ])
    expect(messageId).not.toBe('')
    expect(runtime.claimedMessageIds).not.toContain(messageId)
    expect(runtime.isResident(first.childId)).toBe(true)
    expect(runtime.occupancy(lead)).toBe(1)
    expect(runtime.events.filter((event) => event.type === 'subagent/start')).toHaveLength(
      startsBefore,
    )
    expect(runtime.claimMessage(first.childId)).toMatchObject({
      kind: 'continuation',
      messageId,
    })
    expect(runtime.claimedMessageIds).toContain(messageId)
    runtime.settleChild(first.childId, { stopReason: 'completed', text: 'second done' })
    await expect(first.result).resolves.toMatchObject({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'second done' }],
    })
    expect(runtime.occupancy(lead)).toBe(0)

    const coldMessageId = await runtime.sendMessage(lead, first.childId, [
      { type: 'text', text: 'cold assignment' },
    ])
    expect(runtime.isResident(first.childId)).toBe(true)
    expect(runtime.occupancy(lead)).toBe(1)
    expect(
      runtime.events.filter(
        (event) => event.type === 'subagent/start' && event.info.id === first.childId,
      ),
    ).toHaveLength(2)
    expect(runtime.claimMessage(first.childId)).toMatchObject({
      kind: 'cold_resume',
      messageId: coldMessageId,
    })
    runtime.settleChild(first.childId, { stopReason: 'completed', text: 'cold done' })
    expect(runtime.occupancy(lead)).toBe(0)

    const full = []
    for (let index = 1; index <= 8; index += 1) {
      full.push(
        await runtime.startActivation({
          provider: 'spawn',
          parent: lead,
          name: `full-${String(index)}`,
          delivery: 'caller',
          prompt: [{ type: 'text', text: `fill ${String(index)}` }],
        }),
      )
    }
    expect(runtime.occupancy(lead)).toBe(8)
    await expect(
      runtime.sendMessage(lead, first.childId, [{ type: 'text', text: 'cold at capacity' }]),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    await full[0]?.dispose()
    const coldAgain = await runtime.sendMessage(lead, first.childId, [
      { type: 'text', text: 'cold after release' },
    ])
    expect(coldAgain).not.toBe('')
    expect(runtime.claimMessage(first.childId)).toMatchObject({ kind: 'cold_resume' })
    runtime.settleChild(first.childId, { stopReason: 'completed' })
    for (const activation of full.slice(1)) await activation.dispose()
    expect(runtime.occupancy(lead)).toBe(0)

    runtime.registerProvider({ name: 'single', continuable: true, coldResume: false })
    const incompatible = await runtime.startActivation({
      provider: 'single',
      parent: lead,
      name: 'incompatible',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'old assignment' }],
    })
    const replacementFill = []
    for (let index = 1; index <= 7; index += 1) {
      replacementFill.push(
        await runtime.startActivation({
          provider: 'spawn',
          parent: lead,
          name: `replace-fill-${String(index)}`,
          delivery: 'caller',
          prompt: [{ type: 'text', text: `fill ${String(index)}` }],
        }),
      )
    }
    expect(runtime.occupancy(lead)).toBe(8)
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        name: 'replacement',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'replacement before release' }],
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    await incompatible.dispose()
    expect(runtime.occupancy(lead)).toBe(7)
    const replacement = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'replacement',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'replacement after release' }],
    })
    expect(replacement.childId).not.toBe(incompatible.childId)
    await expect(
      runtime.sendMessage(lead, incompatible.childId, [{ type: 'text', text: 'not resumable' }]),
    ).rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
    const abortedSend = new AbortController()
    abortedSend.abort()
    await expect(
      runtime.sendMessage(lead, first.childId, [{ type: 'text', text: 'aborted' }], {
        signal: abortedSend.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await replacement.dispose()
    for (const activation of replacementFill) await activation.dispose()
    expect(runtime.occupancy(lead)).toBe(0)
  })

  it('validates legal names, exact tags and treats lost delivery as unconfirmed', async () => {
    const probe = await harness()
    const runtime = probe.host.runtime
    const lead = probe.host.lead
    for (const name of ['a', 'a'.repeat(32), 'lane-alpha-1']) {
      const activation = await runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        name,
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'named child' }],
      })
      expect(runtime.agents.get(activation.childId)?.name).toBe(name)
      await activation.dispose()
    }
    for (const invalid of ['lead', 'Upper', '1abc', 'a_b', 'a'.repeat(33)]) {
      await expect(
        runtime.startActivation({
          provider: 'spawn',
          parent: lead,
          name: invalid,
          delivery: 'caller',
          prompt: [{ type: 'text', text: 'invalid name' }],
        }),
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_NAME' })
    }
    const duplicate = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'duplicate-name',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'first duplicate owner' }],
    })
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: lead,
        name: 'duplicate-name',
        delivery: 'caller',
        prompt: [{ type: 'text', text: 'second duplicate owner' }],
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_AGENT_NAME' })
    await duplicate.dispose()

    const planTag = planLaneTag('alpha', { n: 1 })
    expect(planTag).toBe('lane-tag: alpha#1')
    expect(workerStartTag('subagent', true, { description: planTag })).toMatchObject({
      kind: 'plan',
      change: 'alpha',
      n: 1,
    })
    const adHocTag = checkpointLaneTag('checkpoint-9-deadbeef', { id: 'docs' })
    expect(adHocTag).toBe('checkpoint-lane: checkpoint-9-deadbeef/docs')
    const adHoc = workerStartTag('subagent', true, { description: adHocTag })
    expect(adHoc).toBeDefined()
    if (adHoc !== undefined) {
      expect(tagNamesLane(adHoc, 'checkpoint-9-deadbeef', { id: 'docs' })).toBe(true)
    }
    expect(startTagsOf({ description: `${planTag} ${planTag}` })).toHaveLength(2)
    expect(
      workerStartTag('subagent', true, { description: `${planTag} ${planTag}` }),
    ).toBeUndefined()
    expect(
      workerStartTag('subagent', true, {
        description: `${planTag} ${adHocTag}`,
      }),
    ).toBeUndefined()
    expect(workerStartTag('subagent', true, { prompt: planTag })).toBeUndefined()
    expect(workerStartTag('edit', true, { description: planTag })).toBeUndefined()
    expect(assignmentTagFor({ laneId: 'alpha#1', checkpointId: 'checkpoint-9-deadbeef' }).tag).toBe(
      'lane-tag: alpha#1',
    )
    expect(assignmentTagFor({ laneId: 'docs', checkpointId: 'checkpoint-9-deadbeef' }).tag).toBe(
      adHocTag,
    )

    const tagged = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'tagged-worker',
      delivery: 'caller',
      description: `${planTag} take lane one`,
      prompt: [{ type: 'text', text: 'work' }],
    })
    expect(startTagsOf({ description: runtime.starts.at(-1)?.description ?? '' })).toHaveLength(1)
    expect(runtime.starts.at(-1)?.description).toContain(planTag)
    const lostMessage = await runtime.sendMessage(lead, tagged.childId, [
      { type: 'text', text: 'never claimed' },
    ])
    expect(runtime.claimedMessageIds).not.toContain(lostMessage)
    expect(
      runtime.agents.get(tagged.childId)?.turns.filter((turn) => turn.kind === 'continuation'),
    ).toHaveLength(0)
    expect(runtime.isResident(tagged.childId)).toBe(true)
    await tagged.dispose()
  })

  it('measures production capacity limits and refills through the scheduler with actual controlled-provider starts', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const runtime = new ControlledRuntime({ maxActiveSubagents: 8 })
    runtime.registerProvider({ name: 'spawn', continuable: true })
    const lead = runtime.createRoot({
      id: 'session-capacity',
      cwd: workspace.repo,
      status: 'busy',
    })
    const occupant = (
      occupantId: string,
      role: 'writing' | 'assessment' | 'review',
    ): RuntimeOccupant => ({
      occupantId,
      treeId: lead.id,
      role,
      kind: 'local',
      phase: 'resident',
    })
    const writers = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'].map((id) => occupant(id, 'writing'))
    const stateForCapacity = buildExecutionState({
      workspace,
      rootSessionId: lead.id,
      executionId: 'exec-capacity',
      lanes: [],
      maxWriteLanes: 8,
    })
    const sixWriters = computeSchedulingCapacity(stateForCapacity, {
      runtime: [{ treeId: lead.id, limit: 8, occupants: writers }],
    })
    expect(sixWriters.trees[lead.id]).toMatchObject({
      limit: 8,
      occupied: 6,
      assessmentReserved: 1,
      reviewReserved: 1,
      newSlots: 0,
    })
    expect(runtimeSlotsForRole(sixWriters.trees[lead.id] as never, 'writing')).toBe(0)
    expect(runtimeSlotsForRole(sixWriters.trees[lead.id] as never, 'assessment')).toBe(1)
    const fullTree = computeSchedulingCapacity(stateForCapacity, {
      runtime: [
        {
          treeId: lead.id,
          limit: 8,
          occupants: [
            ...writers,
            occupant('assessment', 'assessment'),
            occupant('review', 'review'),
          ],
        },
      ],
    })
    expect(fullTree.trees[lead.id]).toMatchObject({ limit: 8, occupied: 8, newSlots: 0 })
    expect(runtimeSlotsForRole(fullTree.trees[lead.id] as never, 'review')).toBe(0)
    const wideTree = computeSchedulingCapacity(stateForCapacity, {
      runtime: [{ treeId: lead.id, limit: 12, occupants: writers }],
    })
    expect(wideTree.trees[lead.id]).toMatchObject({ limit: 12, occupied: 6, newSlots: 4 })
    expect(runtimeSlotsForRole(wideTree.trees[lead.id] as never, 'writing')).toBe(4)

    const siblings: Array<{
      readonly root: string
      readonly branch: string
      readonly base: string
    }> = []
    for (const suffix of ['1', '2', '3']) {
      siblings.push(await workspace.addWorktree(`capacity-${suffix}`))
    }
    const executionId = 'exec-capacity-run'
    const lanes = siblings.map((sibling, index) =>
      productionLane(`alpha#${String(index + 1)}`, executionId, sibling.root),
    )
    const state = buildExecutionState({
      workspace,
      rootSessionId: lead.id,
      executionId,
      lanes,
      maxWriteLanes: 2,
    })
    const submissions: AssignmentSubmission[] = []
    const activations = new Map<string, ControlledActivation>()
    const scheduler = new ExecutionScheduler({
      clock: new ManualSchedulerClock(1_000),
      state,
      observe: () => ({
        runtime: [{ treeId: lead.id, limit: 8, occupants: [] }],
        repositoryWritingLimit: 2,
      }),
      submit: async (submission) => {
        submissions.push(submission)
        const activation = await runtime.startActivation({
          provider: 'spawn',
          parent: lead,
          name: `capacity-${String(submissions.length)}`,
          cwd: submission.root,
          description: submission.tag,
          delivery: 'caller',
          prompt: [{ type: 'text', text: submission.prompt }],
        })
        activations.set(submission.attempt.assignmentId, activation)
        return {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId: activation.childId,
          accepted: true,
          runId: activation.runId,
          messageId: activation.messageId,
        }
      },
    })
    await scheduler.reconcile()
    expect(submissions).toHaveLength(2)
    expect(runtime.occupancy(lead)).toBe(2)
    expect(runtime.starts).toHaveLength(2)
    const wait = Object.values(scheduler.snapshot().waits)[0]
    expect(wait).toMatchObject({
      laneId: 'alpha#3',
      requiredResource: 'writing',
      effectiveLimit: 2,
    })
    expect(
      Object.values(scheduler.snapshot().assignments).every(
        (attempt) => attempt.attemptState === 'submitted' || attempt.attemptState === 'accepted',
      ),
    ).toBe(true)
    for (const submission of submissions) {
      const activation = activations.get(submission.attempt.assignmentId)
      if (activation === undefined) throw new Error('activation missing')
      await scheduler.observe([
        {
          childId: activation.childId,
          runId: activation.runId,
          parentSessionId: lead.id,
          cwd: submission.root,
          accepted: true,
        },
      ])
    }
    expect(
      Object.values(scheduler.snapshot().assignments).filter(
        (attempt) => attempt.attemptState === 'confirmed',
      ),
    ).toHaveLength(2)
    const first = submissions[0] as AssignmentSubmission
    const firstActivation = activations.get(first.attempt.assignmentId)
    if (firstActivation === undefined) throw new Error('first activation missing')
    runtime.settleChild(firstActivation.childId, {
      stopReason: 'completed',
      text: 'release slot',
    })
    await firstActivation.result
    await scheduler.observe([
      {
        childId: firstActivation.childId,
        runId: firstActivation.runId,
        parentSessionId: lead.id,
        cwd: first.root,
        exited: true,
      },
    ])
    expect(submissions).toHaveLength(3)
    expect(submissions[2]?.laneId).toBe('alpha#3')
    expect(runtime.occupancy(lead)).toBe(2)
    expect(runtime.starts).toHaveLength(3)
    expect(runtime.peakOccupancyByRoot.get(lead.id)).toBe(2)
    for (const activation of activations.values()) await activation.dispose()
    expect(runtime.occupancy(lead)).toBe(0)
    scheduler.dispose()

    const transients = new ControlledRuntime({ maxActiveSubagents: 8 })
    transients.registerProvider({ name: 'spawn', continuable: true, transientStartFailures: 1 })
    const transientLead = transients.createRoot({
      id: 'session-transient',
      cwd: workspace.repo,
      status: 'between-turns',
    })
    const transientClock = new ManualSchedulerClock(1_000)
    const transientSibling = await workspace.addWorktree('transient-capacity')
    const transientSubmissions: AssignmentSubmission[] = []
    const transientScheduler = new ExecutionScheduler({
      clock: transientClock,
      state: buildExecutionState({
        workspace,
        rootSessionId: transientLead.id,
        executionId: 'exec-transient',
        lanes: [productionLane('alpha#1', 'exec-transient', transientSibling.root)],
      }),
      observe: () => ({ runtime: [{ treeId: transientLead.id, limit: 8, occupants: [] }] }),
      submit: async (submission) => {
        transientSubmissions.push(submission)
        const activation = await transients.startActivation({
          provider: 'spawn',
          parent: transientLead,
          name: `transient-${String(transientSubmissions.length)}`,
          cwd: submission.root,
          description: submission.tag,
          delivery: 'caller',
          prompt: [{ type: 'text', text: submission.prompt }],
        })
        return {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId: activation.childId,
          accepted: true,
          runId: activation.runId,
          messageId: activation.messageId,
        }
      },
    })
    await transientScheduler.reconcile()
    for (let index = 0; index < 10; index += 1) await Promise.resolve()
    await transientScheduler.flush()
    expect(transientSubmissions).toHaveLength(1)
    expect(transients.occupancy(transientLead)).toBe(0)
    expect(transients.starts).toHaveLength(0)
    expect(Object.values(transientScheduler.snapshot().assignments)[0]?.attemptState).toBe('failed')
    transientClock.advance(5_000)
    await transientScheduler.reconcile()
    expect(transientSubmissions).toHaveLength(2)
    expect(transients.occupancy(transientLead)).toBe(1)
    expect(transients.starts).toHaveLength(1)
    transientScheduler.dispose()
    await transients.drainDescendants([transientLead])

    const residentRuntime = new ControlledRuntime({ maxActiveSubagents: 8 })
    residentRuntime.registerProvider({ name: 'spawn', continuable: true })
    const residentLead = residentRuntime.createRoot({
      id: 'session-resident',
      cwd: workspace.repo,
      status: 'idle',
    })
    const residentSibling = await workspace.addWorktree('resident-capacity')
    const residentActivation = await residentRuntime.startActivation({
      provider: 'spawn',
      parent: residentLead,
      name: 'reusable-worker',
      cwd: residentSibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'first resident assignment' }],
    })
    residentRuntime.settleChild(residentActivation.childId, {
      stopReason: 'completed',
      text: 'kept',
      keepResident: true,
    })
    expect(residentRuntime.isResident(residentActivation.childId)).toBe(true)
    expect(residentRuntime.occupancy(residentLead)).toBe(1)
    const startsBeforeReuse = residentRuntime.starts.length
    const residentSubmissions: AssignmentSubmission[] = []
    const residentScheduler = new ExecutionScheduler({
      clock: new ManualSchedulerClock(1_000),
      state: buildExecutionState({
        workspace,
        rootSessionId: residentLead.id,
        executionId: 'exec-resident',
        lanes: [productionLane('alpha#1', 'exec-resident', residentSibling.root)],
      }),
      observe: () => ({
        runtime: [{ treeId: residentLead.id, limit: 8, occupants: [] }],
        workers: [
          {
            childId: residentActivation.childId,
            runId: residentActivation.runId,
            treeId: residentLead.id,
            parentSessionId: residentLead.id,
            cwd: residentSibling.root,
            continuable: true,
            resident: true,
            available: true,
            provider: 'spawn',
            executionId: 'exec-resident',
          },
        ],
      }),
      submit: async (submission) => {
        residentSubmissions.push(submission)
        const childId = submission.childId ?? ''
        const messageId = await residentRuntime.sendMessage(residentLead, childId, [
          { type: 'text', text: submission.prompt },
        ])
        return {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId,
          accepted: true,
          runId: residentActivation.runId,
          messageId,
          deliveryId: messageId,
        }
      },
    })
    await residentScheduler.reconcile()
    expect(residentSubmissions).toHaveLength(1)
    expect(residentSubmissions[0]).toMatchObject({
      kind: 'continuation',
      childId: residentActivation.childId,
    })
    expect(residentRuntime.starts).toHaveLength(startsBeforeReuse)
    expect(residentRuntime.occupancy(residentLead)).toBe(1)
    expect(residentRuntime.isResident(residentActivation.childId)).toBe(true)
    residentScheduler.dispose()
    await residentRuntime.drainDescendants([residentLead])
    expect(residentRuntime.occupancy(residentLead)).toBe(0)
  })
})

/* ------------------------------------------------------------------ */
/* 1.5 Reservations, crash/stop races, handoff and assignment evidence */
/* ------------------------------------------------------------------ */

describe('1.5 reservations, races, handoff and assignment resolvers', () => {
  it('serializes exclusive linked-worktree reservations and preserves pending ownership through crashes', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const sibling = await workspace.addWorktree('alpha')
    const other = await workspace.addWorktree('other')
    const [first, second] = await Promise.all([
      reserveLaneRoot(workspace.repo, {
        root: sibling.root,
        callId: 'call-a',
        laneKey: 'alpha#1',
        session: 'session-a',
      }),
      reserveLaneRoot(sibling.root, {
        root: sibling.root,
        callId: 'call-b',
        laneKey: 'alpha#2',
        session: 'session-b',
      }),
    ])
    const results = [first, second]
    const winners = results.filter((result) => result.ok)
    const losers = results.filter((result) => !result.ok)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    const loser = losers[0]
    if (loser !== undefined && !loser.ok) expect(loser.reason).toContain('already reserved')
    const winnerIsFirst = first.ok
    const winnerCallId = winnerIsFirst ? 'call-a' : 'call-b'
    const winnerSession = winnerIsFirst ? 'session-a' : 'session-b'
    const storeRoot = await laneRootStoreRoot(workspace.repo)
    expect(await laneRootStoreRoot(sibling.root)).toBe(storeRoot)
    const stored = JSON.parse(
      await readFile(join(storeRoot, '.dsh', 'lane-roots.json'), 'utf8'),
    ) as { reservations: Array<{ root: string; callId: string; session: string; status: string }> }
    expect(stored.reservations).toHaveLength(1)
    expect(stored.reservations[0]).toMatchObject({ callId: winnerCallId, status: 'pending' })
    await markLaneRootLive(workspace.repo, winnerCallId, 'child-winner', winnerSession)
    const live = JSON.parse(await readFile(join(storeRoot, '.dsh', 'lane-roots.json'), 'utf8')) as {
      reservations: Array<{ status: string; child?: string }>
    }
    expect(live.reservations[0]).toMatchObject({ status: 'live', child: 'child-winner' })
    await releaseLaneRoot(workspace.repo, winnerCallId, winnerSession)
    const reacquired = await reserveLaneRoot(sibling.root, {
      root: sibling.root,
      callId: 'call-c',
      laneKey: 'alpha#3',
      session: 'session-c',
    })
    expect(reacquired.ok).toBe(true)

    const crashRoot = other.root
    expect(
      (
        await reserveLaneRoot(workspace.repo, {
          root: crashRoot,
          callId: 'call-crash',
          laneKey: 'alpha#4',
          session: 'session-crash',
        })
      ).ok,
    ).toBe(true)
    const competitor = await reserveLaneRoot(workspace.repo, {
      root: crashRoot,
      callId: 'call-competitor',
      laneKey: 'alpha#4',
      session: 'session-other',
    })
    expect(competitor.ok).toBe(false)
    if (!competitor.ok) expect(competitor.reason).toContain('pending')
    await releaseLaneRoot(workspace.repo, 'call-crash', 'session-crash')
    expect(
      (
        await reserveLaneRoot(workspace.repo, {
          root: crashRoot,
          callId: 'call-competitor',
          laneKey: 'alpha#4',
          session: 'session-other',
        })
      ).ok,
    ).toBe(true)
  })

  it('stops during preparation and aborts a crash-pending submission without admitting a writer', async () => {
    const stopProbe = await harness({ changes: ['alpha'] })
    const stopHost = stopProbe.host
    const stopSibling = await stopProbe.workspace.addWorktree('slow')
    let releaseStopGate: () => void = () => undefined
    const stopGate = new Promise<void>((resolve) => {
      releaseStopGate = resolve
    })
    stopHost.runtime.registerProvider({
      name: 'slow',
      continuable: true,
      startGate: () => stopGate,
    })
    expect(
      (
        await reserveLaneRoot(stopProbe.workspace.repo, {
          root: stopSibling.root,
          callId: 'call-slow',
          laneKey: 'alpha#1',
          session: stopHost.lead.id,
        })
      ).ok,
    ).toBe(true)
    const pending = stopHost.startManagedWorker({
      provider: 'slow',
      name: 'slow-worker',
      cwd: stopSibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'prepare' }],
    })
    const pendingOutcome = pending.then(
      () => undefined,
      (error: unknown) => error,
    )
    const stopped = stopHost.stop()
    expect(stopped.admissionEnabled).toBe(false)
    expect(stopped.cancellationRequested).toBe(true)
    expect(await pendingOutcome).toMatchObject({ name: 'AbortError' })
    expect(stopHost.runtime.events.filter((event) => event.type === 'subagent/start')).toHaveLength(
      0,
    )
    expect(stopHost.runtime.occupancy(stopHost.lead)).toBe(0)
    await expect(
      stopHost.startManagedWorker({
        provider: 'spawn',
        prompt: [{ type: 'text', text: 'after stop' }],
      }),
    ).rejects.toMatchObject({ code: 'EXECUTION_STOPPED' })
    await releaseLaneRoot(stopProbe.workspace.repo, 'call-slow', stopHost.lead.id)
    expect(
      (
        await reserveLaneRoot(stopProbe.workspace.repo, {
          root: stopSibling.root,
          callId: 'call-new',
          laneKey: 'alpha#1',
          session: 'session-new',
        })
      ).ok,
    ).toBe(true)
    releaseStopGate()

    const crashProbe = await harness({ changes: ['alpha'] })
    const crashHost = crashProbe.host
    const crashSibling = await crashProbe.workspace.addWorktree('crash')
    const crashGate = new Promise<void>(() => undefined)
    crashHost.runtime.registerProvider({
      name: 'crash-slow',
      continuable: true,
      startGate: () => crashGate,
    })
    expect(
      (
        await reserveLaneRoot(crashProbe.workspace.repo, {
          root: crashSibling.root,
          callId: 'call-crash-start',
          laneKey: 'alpha#1',
          session: crashHost.lead.id,
        })
      ).ok,
    ).toBe(true)
    const crashPending = crashHost.startManagedWorker({
      provider: 'crash-slow',
      name: 'crash-worker',
      cwd: crashSibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'prepare before crash' }],
    })
    const crashOutcome = crashPending.then(
      () => undefined,
      (error: unknown) => error,
    )
    crashHost.restartHost({ contextAvailable: true })
    expect(await crashOutcome).toMatchObject({ name: 'AbortError' })
    expect(
      crashHost.runtime.events.filter((event) => event.type === 'subagent/start'),
    ).toHaveLength(0)
    expect(crashHost.runtime.occupancy(crashHost.lead)).toBe(0)
    const blocked = await reserveLaneRoot(crashProbe.workspace.repo, {
      root: crashSibling.root,
      callId: 'call-competitor-crash',
      laneKey: 'alpha#1',
      session: 'session-other',
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.reason).toContain('pending')
    await releaseLaneRoot(crashProbe.workspace.repo, 'call-crash-start', crashHost.lead.id)
  })

  it('enforces exclusive handoff and verifies the actual handoff checkout as review context', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const host = probe.host
    const sibling = await probe.workspace.addWorktree('alpha')
    const other = await probe.workspace.addWorktree('other')
    const implementationRevision = await commitFile(
      probe,
      sibling.root,
      'src/core.ts',
      'export const core = 1\n',
      'feat(alpha): implement core',
    )
    expect(await linkedWorktreeRoot(probe.workspace.repo, probe.workspace.repo)).toMatchObject({
      reason: expect.stringContaining('lead root'),
    })
    expect(await linkedWorktreeRoot(probe.workspace.repo, join(sibling.root, 'src'))).toMatchObject(
      { reason: expect.stringContaining('subdirectory') },
    )

    const worker = await host.startManagedWorker({
      provider: 'spawn',
      name: 'lane-alpha',
      cwd: sibling.root,
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'Implement alpha' }],
    })
    const liveHandoff = await host.handoff({
      workerId: worker.childId,
      change: 'alpha',
      worktreeRoot: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision,
      completedTasks: ['1.1 Add the core module'],
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(liveHandoff).toMatchObject({ ok: false, reason: 'WORKER_STILL_LIVE' })
    host.runtime.settleChild(worker.childId, { stopReason: 'completed', text: 'done' })
    await worker.result
    const wrongCheckout = await host.handoff({
      workerId: worker.childId,
      change: 'alpha',
      worktreeRoot: probe.workspace.repo,
      branch: 'main',
      baseRevision: sibling.base,
      implementationRevision,
      completedTasks: ['1.1 Add the core module'],
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(wrongCheckout.ok).toBe(false)
    const handoff = await host.handoff({
      workerId: worker.childId,
      change: 'alpha',
      worktreeRoot: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision,
      completedTasks: ['1.1 Add the core module'],
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) throw new Error(handoff.reason)
    const conflicting = await host.handoff({
      workerId: 'other-worker',
      change: 'alpha',
      worktreeRoot: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision,
      completedTasks: [],
      changedPaths: [],
      checks: [],
    })
    expect(conflicting).toMatchObject({ ok: false, reason: 'ROOT_LEASED' })

    const tickDelivery = host.deliverObligation({ kind: 'tick', action: 'tick task 1.1' })
    expect(tickDelivery.delivered).toBe(true)
    const tick = await host.leadTick('alpha', '1.1')
    expect(tick.ok).toBe(true)
    host.endLeadTurn()
    const startsBefore = host.runtime.starts.length
    const wrongReview = await host.requestNamedReview({
      definitionId: 'task-review',
      unitId: 'review:alpha',
      change: 'alpha',
      claimedCwd: other.root,
    })
    expect(wrongReview).toEqual({ ok: false, reason: 'REVIEW_CONTEXT_MISMATCH' })
    expect(host.runtime.starts).toHaveLength(startsBefore)
    const review = await host.requestNamedReview({
      definitionId: 'task-review',
      unitId: 'review:alpha',
      change: 'alpha',
    })
    expect(review.ok).toBe(true)
    if (!review.ok) throw new Error(review.reason)
    expect(review.run.cwd).toBe(await realpath(sibling.root))
    expect(review.run.childId).not.toBe(host.lead.id)
    expect(host.runtime.starts.at(-1)?.cwd).toBe(review.run.cwd)
    expect(review.run.checkedTaskIds.length).toBeGreaterThan(0)
    expect(review.run.reviewedRevision).toBe(tick.ok ? tick.tick.revision : '')

    expect(await host.leadTick('alpha', '2.1')).toMatchObject({
      ok: false,
      reason: 'NOT_AUTHORIZED_LEAD_TURN',
    })
    expect(host.releaseLease(handoff.lease.id)).toBe(true)
    expect(host.activeLease('alpha')).toBeUndefined()
    const reacquired = await host.handoff({
      workerId: worker.childId,
      change: 'alpha',
      worktreeRoot: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision: probe.workspace.gitIn(sibling.root, 'rev-parse', 'HEAD'),
      completedTasks: ['1.1 Add the core module'],
      changedPaths: ['src/core.ts'],
      checks: ['targeted check passed'],
    })
    expect(reacquired.ok).toBe(true)
  })

  it('keeps exclusive ownership when the provider accepted a worker before the Host persisted confirmation', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const sibling = await workspace.addWorktree('accepted-crash')
    const rootSessionId = 'session-lead'
    const runtime = new ControlledRuntime({ maxActiveSubagents: 8 })
    runtime.registerProvider({ name: 'spawn', continuable: true })
    const lead = runtime.createRoot({ id: rootSessionId, cwd: workspace.repo, status: 'busy' })
    const reservation = await reserveLaneRoot(workspace.repo, {
      root: sibling.root,
      callId: 'call-accepted',
      laneKey: 'alpha#1',
      session: rootSessionId,
    })
    expect(reservation.ok).toBe(true)
    const activation = await runtime.startActivation({
      provider: 'spawn',
      parent: lead,
      name: 'accepted-worker',
      cwd: sibling.root,
      description: 'lane-tag: alpha#1',
      delivery: 'caller',
      prompt: [{ type: 'text', text: 'work accepted before crash' }],
    })
    expect(runtime.isResident(activation.childId)).toBe(true)
    expect(runtime.occupancy(lead)).toBe(1)
    const restarted = ControlledRuntime.fromSnapshot(runtime.restartSnapshot())
    expect(restarted.occupancy(rootSessionId)).toBe(0)
    const lane = productionLane('alpha#1', 'exec-crash', sibling.root, {
      state: 'starting',
      taskCoverage: ['1.1'],
    })
    const attempt: AssignmentAttempt = {
      assignmentId: 'assignment-crash',
      executionId: 'exec-crash',
      laneId: 'alpha#1',
      kind: 'activation',
      attemptState: 'submitted',
      parentSessionId: rootSessionId,
      fingerprint: lane.fingerprint,
      tag: 'lane-tag: alpha#1',
      generation: 1,
      startedAt: 100,
    }
    const state = buildExecutionState({
      workspace,
      rootSessionId,
      executionId: 'exec-crash',
      lanes: [lane],
      assignments: [attempt],
    })
    const head = await commitFile(
      { workspace },
      sibling.root,
      'src/core.ts',
      'export const core = 1\n',
      'feat(alpha): accepted work',
    )
    const worktree: WorktreeObservation = {
      root: sibling.root,
      status: 'verified',
      branch: sibling.branch,
      head,
      baseRevision: sibling.base,
      dirtyPaths: [],
    }
    const authorization = {
      valid: true,
      authorizationId: 'auth-exec-crash',
      rootSessionId,
      repositoryId: workspace.repo,
      workspaceId: workspace.repo,
      scopeRevision: 1,
      generation: 1,
      completion: 'implement' as const,
      parallel: true,
    }
    const observation: RuntimeChildObservation = {
      childId: activation.childId,
      parentSessionId: rootSessionId,
      runId: activation.runId,
      status: 'running',
      root: sibling.root,
      assignmentId: attempt.assignmentId,
      tag: attempt.tag,
      fingerprint: lane.fingerprint,
      accepted: true,
      acceptedAt: 120,
      startedAt: 110,
    }
    const parent: ParentObservation = {
      rootSessionId,
      state: 'idle',
      identityVerified: true,
      continuationAllowed: true,
    }
    const uncertain = recoverExecution({
      registry: state,
      executionId: 'exec-crash',
      now: 1_000,
      authorization,
      runtime: [],
      worktrees: { [sibling.root]: worktree },
      parent,
    })
    expect(uncertain.report.assignments[0]).toMatchObject({
      status: 'uncertain',
      released: false,
    })
    expect(
      uncertain.report.actions.filter(
        (action) =>
          action.kind === 'replace_worker' ||
          action.kind === 'resume_worker' ||
          action.kind === 'lead',
      ),
    ).toEqual([])
    expect(uncertain.registry.assignments[attempt.assignmentId]?.attemptState).toBe('submitted')
    const blocked = await reserveLaneRoot(workspace.repo, {
      root: sibling.root,
      callId: 'call-competitor',
      laneKey: 'alpha#1',
      session: 'session-other',
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.reason).toContain('pending')
    const confirmed = recoverExecution({
      registry: state,
      executionId: 'exec-crash',
      now: 1_000,
      authorization,
      runtime: [observation],
      worktrees: { [sibling.root]: worktree },
      parent,
    })
    expect(confirmed.registry.assignments[attempt.assignmentId]).toMatchObject({
      attemptState: 'confirmed',
      childId: activation.childId,
      runId: activation.runId,
    })
    expect(confirmed.report.assignments[0]).toMatchObject({
      status: 'live',
      released: false,
    })
    expect(
      confirmed.report.actions.filter(
        (action) => action.kind === 'replace_worker' || action.kind === 'resume_worker',
      ),
    ).toEqual([])
    expect(confirmed.report.lanes[0]?.state).toBe('running')
    const stillBlocked = await reserveLaneRoot(workspace.repo, {
      root: sibling.root,
      callId: 'call-competitor-2',
      laneKey: 'alpha#1',
      session: 'session-other',
    })
    expect(stillBlocked.ok).toBe(false)
    await markLaneRootLive(workspace.repo, 'call-accepted', activation.childId, rootSessionId)
    await releaseLaneRoot(workspace.repo, 'call-accepted', rootSessionId)
    const reacquired = await reserveLaneRoot(workspace.repo, {
      root: sibling.root,
      callId: 'call-after-release',
      laneKey: 'alpha#1',
      session: 'session-other',
    })
    expect(reacquired.ok).toBe(true)
    await activation.dispose()
  })

  it('derives the reviewer checkout through production handoff and tick modules and routes findings through a verified correction round', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const leadSessionId = 'session-lead'
    const sibling = await workspace.addWorktree('alpha-review')
    const baseHead = workspace.git('rev-parse', 'HEAD')
    const implementationRevision = await commitFile(
      { workspace },
      sibling.root,
      'src/core.ts',
      'export const core = 1\n',
      'feat(alpha): implement core',
    )
    const taskId = taskIdOf('Add the core module')
    const definition = taskReviewDefinition()
    const report: WorkerHandoffReport = {
      laneId: 'alpha#1',
      planKey: 'alpha#1',
      change: 'alpha',
      owner: 'worker-review',
      worktree: sibling.root,
      branch: sibling.branch,
      baseRevision: baseHead,
      implementationRevision,
      completedTaskIds: [taskId],
      changedPaths: ['src/core.ts'],
      checks: [
        {
          command: 'targeted check',
          passed: true,
          result: 'ok',
          revision: implementationRevision,
          observedByHost: true,
        },
      ],
      relinquished: true,
    }
    const liveDenied = await beginSiblingHandoff({
      workspace: workspace.repo,
      report,
      leadSessionId,
      liveOwners: [{ root: sibling.root, owner: report.owner }],
    })
    expect(liveDenied).toMatchObject({ ok: false, code: 'live_owner' })
    const handoff = await beginSiblingHandoff({
      workspace: workspace.repo,
      report,
      leadSessionId,
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) throw new Error(handoff.reason)
    const unticked = await resolveHandoffReviewUnit({
      workspace: workspace.repo,
      handoffIds: [handoff.handoff.handoffId],
      leadSessionId,
      definition,
      change: 'alpha',
    })
    expect(unticked).toMatchObject({ ok: false, code: 'missing_local_tick' })
    const tick = await applyLeadTick({
      workspace: workspace.repo,
      handoffId: handoff.handoff.handoffId,
      leadSessionId,
      taskIds: [taskId],
    })
    expect(tick.ok).toBe(true)
    if (!tick.ok) throw new Error(tick.reason)
    const unit = await resolveHandoffReviewUnit({
      workspace: workspace.repo,
      handoffIds: [handoff.handoff.handoffId],
      leadSessionId,
      definition,
      change: 'alpha',
    })
    expect(unit.ok).toBe(true)
    if (!unit.ok) throw new Error(unit.reason)
    const reviewWorkspace = unit.unit.reviewWorkspace
    expect(reviewWorkspace).toBe(await realpath(sibling.root))
    expect(workspace.gitIn(reviewWorkspace, 'rev-parse', 'HEAD')).toBe(tick.revision)
    expect(unit.unit.covered).toEqual([taskId])
    expect(unit.unit.unitKey).toBe(`section:${sectionRecordId('1')}`)
    expect(unit.unit.selector).toBe(sectionSelector('1'))
    expect(unit.unit.tickRevisions).toEqual([tick.revision])
    expect(unit.unit.command).toContain('definitionId: "task-review", change: "alpha"')
    const markdown = await readFile(
      join(reviewWorkspace, 'openspec', 'changes', 'alpha', 'tasks.md'),
      'utf8',
    )
    const section = resolveTaskSection(markdown, '1', 'alpha')
    const reviewSection = {
      key: section.key,
      title: section.title,
      headingOrdinal: section.headingOrdinal,
      recordId: sectionRecordId(section.key),
      covered: section.covered.map((entry) => ({
        id: entry.id,
        number: entry.number,
        text: entry.text,
      })),
      unchecked: section.unchecked.map((entry) => ({
        id: entry.id,
        number: entry.number,
        text: entry.text,
      })),
    }
    const specDigest = (await currentSpecDigest(reviewWorkspace, 'alpha')) as string
    const changeDir = {
      dir: join(reviewWorkspace, 'openspec', 'changes', 'alpha'),
    }
    const reviewedTree = await reviewInputTree(
      reviewWorkspace,
      changeDir,
      defaultGit,
      AbortSignal.timeout(60_000),
    )
    const record: ReviewRecord = {
      definition: 'task-review',
      rule: 'task-review',
      change: 'alpha',
      phase: 'task',
      scope: 'task',
      taskId: reviewSection.recordId,
      section: section.key,
      sectionTitle: section.title,
      taskIds: section.covered.map((entry) => entry.id),
      reviewedTasks: section.covered.map((entry) => ({
        id: entry.id,
        number: entry.number,
        text: entry.text,
      })),
      uncheckedTaskIds: section.unchecked.map((entry) => entry.id),
      headingOrdinal: section.headingOrdinal,
      workspace: workspace.repo,
      reviewedWorktree: reviewWorkspace,
      reviewedTree,
      reviewedRevision: tick.revision,
      digest: sectionReviewDigest(reviewSection, specDigest, reviewedTree),
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'other',
          title: 'Fix core',
          evidence: 'src/core.ts line 1',
          fix: 'change the returned value',
        },
      ],
      target: { provider: 'spawn' },
      reviewer: 'codex',
      session: leadSessionId,
      runId: 'run-review-findings',
      time: '2026-01-01T00:00:00.000Z',
    }
    const written = await writeLocalReviewRecord(reviewWorkspace, record)
    expect(written.ok).toBe(true)
    const routed = await routeManagedFindings({
      workspace: reviewWorkspace,
      change: 'alpha',
      definition,
      record,
      accountableOwner: leadSessionId,
    })
    expect(routed.ok).toBe(true)
    if (!routed.ok) throw new Error(routed.reason)
    await writeFile(join(reviewWorkspace, 'src', 'core.ts'), 'export const core = 2\n', 'utf8')
    workspace.gitIn(reviewWorkspace, 'add', 'src/core.ts')
    workspace.gitIn(reviewWorkspace, 'commit', '-m', 'fix(alpha): address findings')
    const fixHead = workspace.gitIn(reviewWorkspace, 'rev-parse', 'HEAD')
    expect(fixHead).not.toBe(tick.revision)
    const proof: CorrectionHandoffProof = {
      change: 'alpha',
      unitKey: routed.route.unitKey,
      settledRunId: record.runId as string,
      findingsDigest: routed.route.findingsDigest,
      worktree: reviewWorkspace,
      branch: sibling.branch,
      baseRevision: baseHead,
      correctedRevision: fixHead,
      changedPaths: ['src/core.ts'],
      checks: [{ command: 'targeted check', passed: true, result: 'ok' }],
      leadSessionId,
      verifiedByLead: true,
      workerExited: true,
      writingOwnershipResolved: true,
    }
    const starts: ManagedReviewStartRequest[] = []
    const started = await submitCodeOnlyCorrection({
      workspace: reviewWorkspace,
      change: 'alpha',
      definition,
      record,
      handoff: proof,
      leadSessionId,
      start: async (request) => {
        starts.push(request)
        return { kind: 'started', runId: 'run-review-pass' }
      },
    })
    expect(started.status).toBe('started')
    if (started.status !== 'started') throw new Error(started.status)
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({
      explicit: true,
      definitionId: 'task-review',
      change: 'alpha',
      section: sectionSelector('1'),
      unitKey: unit.unit.unitKey,
      reviewWorkspace,
    })
    expect(starts[0]?.command).toContain('definitionId: "task-review", change: "alpha"')
    expect(starts[0]?.digest).toMatch(/^[a-f0-9]{64}$/u)
    const correctedTree = await reviewInputTree(
      reviewWorkspace,
      changeDir,
      defaultGit,
      AbortSignal.timeout(60_000),
    )
    const passRecord: ReviewRecord = {
      ...record,
      reviewedTree: correctedTree,
      reviewedRevision: fixHead,
      digest: started.correctedDigest,
      verdict: 'PASS',
      findings: [],
      runId: 'run-review-pass',
      time: '2026-01-01T00:01:00.000Z',
    }
    expect((await writeLocalReviewRecord(reviewWorkspace, passRecord)).ok).toBe(true)
    const afterPassStarts: ManagedReviewStartRequest[] = []
    const afterPass = await submitCodeOnlyCorrection({
      workspace: reviewWorkspace,
      change: 'alpha',
      definition,
      record,
      handoff: proof,
      leadSessionId,
      start: async (request) => {
        afterPassStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(afterPass).toMatchObject({ status: 'published', verdict: 'PASS' })
    expect(afterPassStarts).toHaveLength(0)

    const nextSibling = await workspace.addWorktree('alpha-next-wave')
    const nextRuntime = new ControlledRuntime({ maxActiveSubagents: 8 })
    nextRuntime.registerProvider({ name: 'spawn', continuable: true })
    const nextLead = nextRuntime.createRoot({
      id: 'session-next-wave',
      cwd: workspace.repo,
      status: 'busy',
    })
    const nextSubmissions: AssignmentSubmission[] = []
    const nextScheduler = new ExecutionScheduler({
      clock: new ManualSchedulerClock(1_000),
      state: buildExecutionState({
        workspace,
        rootSessionId: nextLead.id,
        executionId: 'exec-next-wave',
        lanes: [productionLane('alpha#2', 'exec-next-wave', nextSibling.root)],
      }),
      observe: () => ({ runtime: [{ treeId: nextLead.id, limit: 8, occupants: [] }] }),
      submit: async (submission) => {
        nextSubmissions.push(submission)
        const activation = await nextRuntime.startActivation({
          provider: 'spawn',
          parent: nextLead,
          name: 'next-wave-worker',
          cwd: submission.root,
          description: submission.tag,
          delivery: 'caller',
          prompt: [{ type: 'text', text: submission.prompt }],
        })
        return {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId: activation.childId,
          accepted: true,
          runId: activation.runId,
          messageId: activation.messageId,
        }
      },
    })
    await nextScheduler.reconcile()
    expect(nextSubmissions).toHaveLength(1)
    expect(nextSubmissions[0]).toMatchObject({
      laneId: 'alpha#2',
      root: nextSibling.root,
      tag: 'lane-tag: alpha#2',
    })
    nextScheduler.dispose()
    await nextRuntime.drainDescendants([nextLead])
  })

  it('resolves production scheduler bindings through the independent Workflows and goal-continuity handlers', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const rootSessionId = 'session-lead'
    const siblingOne = await workspace.addWorktree('alpha-resolve-1')
    const siblingTwo = await workspace.addWorktree('alpha-resolve-2')
    const submitted: AssignmentSubmission[] = []
    const acks = new Map<string, { readonly childId: string; readonly runId: string }>()
    const makeScheduler = (state: ExecutionRegistryState, environment: SchedulerEnvironment) => {
      const scheduler = new ExecutionScheduler({
        clock: new ManualSchedulerClock(10_000),
        state,
        observe: () => environment,
        submit: (submission) => {
          submitted.push(submission)
          const suffix = `${submission.laneId.replace(/[^a-z0-9-]/gu, '-')}-${String(submitted.length)}`
          const ack = {
            assignmentId: submission.attempt.assignmentId,
            kind: submission.kind,
            childId: `child-${suffix}`,
            accepted: true,
            runId: `run-${suffix}`,
            messageId: `msg-${suffix}`,
          }
          acks.set(submission.attempt.assignmentId, ack)
          return ack
        },
      })
      return scheduler
    }
    const confirm = async (
      scheduler: ExecutionScheduler,
      submission: AssignmentSubmission,
    ): Promise<void> => {
      const ack = acks.get(submission.attempt.assignmentId)
      if (ack === undefined) throw new Error('missing ack')
      await scheduler.observe([
        {
          childId: ack.childId,
          runId: ack.runId,
          parentSessionId: rootSessionId,
          cwd: submission.root,
          accepted: true,
        },
      ])
    }
    const lanes = [
      productionLane('alpha#1', 'exec-resolve', siblingOne.root),
      productionLane('alpha#2', 'exec-resolve', siblingTwo.root),
    ]
    const state = buildExecutionState({
      workspace,
      rootSessionId,
      lanes,
      executionId: 'exec-resolve',
      maxWriteLanes: 12,
    })
    const scheduler = makeScheduler(state, {
      runtime: [{ treeId: rootSessionId, limit: 12, occupants: [] }],
      repositoryWritingLimit: 12,
    })
    await scheduler.reconcile()
    expect(submitted).toHaveLength(2)
    for (const submission of submitted) await confirm(scheduler, submission)
    const current = scheduler.snapshot()
    const bindings = scheduler.bindingsSnapshot()
    const first = submitted.find((entry) => entry.laneId === 'alpha#1')
    const second = submitted.find((entry) => entry.laneId === 'alpha#2')
    if (first === undefined || second === undefined) throw new Error('missing submissions')
    const firstBinding = bindings.find((entry) => entry.assignmentId === first.attempt.assignmentId)
    if (firstBinding === undefined) throw new Error('missing binding')
    const args = { description: `${first.tag}. Take the verified lane.` }
    const matching = {
      owner: first.binding.owner,
      fingerprint: first.binding.fingerprint,
      mode: first.binding.mode,
      scope: first.binding.scope,
      root: first.binding.root,
    }
    const preWorkflows = resolveWorkflowsStartTarget({
      args,
      rootSessionId,
      turn: 1,
      state: current,
      bindings,
    })
    const preGoal = resolveGoalContinuityStartTarget({
      args,
      rootSessionId,
      turn: 1,
      state: current,
      bindings,
    })
    expect(preWorkflows?.managed.assignmentId).toBe(first.attempt.assignmentId)
    expect(preWorkflows?.laneKey).toBe('alpha#1')
    expect(preWorkflows?.planTag).toBe('alpha#1')
    expect(preGoal?.managed.assignmentId).toBe(first.attempt.assignmentId)
    expect(preGoal?.tag).toMatchObject({ kind: 'plan', change: 'alpha', n: 1 })
    const afterWorkflows = resolveWorkflowsStartTarget({
      args,
      rootSessionId,
      turn: 1,
      state: current,
      bindings,
      checkpointId: firstBinding.checkpointId,
      ordinaryLane: matching,
    })
    const afterGoal = resolveGoalContinuityStartTarget({
      args,
      rootSessionId,
      turn: 1,
      state: current,
      bindings,
      checkpointId: firstBinding.checkpointId,
      ordinaryLane: matching,
    })
    expect(afterWorkflows?.managed.assignmentId).toBe(first.attempt.assignmentId)
    expect(afterGoal?.managed.assignmentId).toBe(first.attempt.assignmentId)
    for (const contradiction of [
      { owner: 'other-owner' },
      { fingerprint: 'other-fp' },
      { mode: 'read' as const },
      { scope: ['src/other.ts'] },
      { root: '/work/wt-other' },
    ]) {
      expect(
        resolveWorkflowsStartTarget({
          args,
          rootSessionId,
          turn: 1,
          state: current,
          bindings,
          checkpointId: firstBinding.checkpointId,
          ordinaryLane: { ...matching, ...contradiction },
        }),
      ).toBeUndefined()
      expect(
        resolveGoalContinuityStartTarget({
          args,
          rootSessionId,
          turn: 1,
          state: current,
          bindings,
          checkpointId: firstBinding.checkpointId,
          ordinaryLane: { ...matching, ...contradiction },
        }),
      ).toBeUndefined()
    }
    for (const query of [
      { args, rootSessionId: 'other-root', turn: 1, state: current, bindings },
      { args, rootSessionId, turn: 2, state: current, bindings },
      {
        args: { description: 'lane-tag: alpha#99. Forged lane claim.' },
        rootSessionId,
        turn: 1,
        state: current,
        bindings,
      },
      {
        args: { description: `${first.tag} ${second.tag}. Duplicate tags.` },
        rootSessionId,
        turn: 1,
        state: current,
        bindings,
      },
    ]) {
      expect(resolveWorkflowsStartTarget(query)).toBeUndefined()
      expect(resolveGoalContinuityStartTarget(query)).toBeUndefined()
    }
    const staleSummary = current.executions['exec-resolve'] as ExecutionSummary
    const staleState: ExecutionRegistryState = {
      ...current,
      executions: {
        ...current.executions,
        'exec-resolve': { ...staleSummary, generation: staleSummary.generation + 1 },
      },
    }
    expect(
      resolveWorkflowsStartTarget({
        args,
        rootSessionId,
        turn: 1,
        state: staleState,
        bindings,
      }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args,
        rootSessionId,
        turn: 1,
        state: staleState,
        bindings,
      }),
    ).toBeUndefined()

    // Overflow: the ninth lane is submitted after one verified exit and resolves
    // from its own binding without an inline checkpoint record.
    const overflowSubmitted: AssignmentSubmission[] = []
    const overflowAcks = new Map<string, { readonly childId: string; readonly runId: string }>()
    const overflowState = buildExecutionState({
      workspace,
      rootSessionId,
      lanes: Array.from({ length: 9 }, (_, index) =>
        productionLane(
          `overflow-${String(index + 1)}`,
          'exec-overflow',
          `/work/wt-o${String(index + 1)}`,
        ),
      ),
      executionId: 'exec-overflow',
      maxWriteLanes: 8,
    })
    const overflowScheduler = new ExecutionScheduler({
      clock: new ManualSchedulerClock(10_000),
      state: overflowState,
      observe: () => ({ runtime: [{ treeId: rootSessionId, limit: 12, occupants: [] }] }),
      submit: (submission) => {
        overflowSubmitted.push(submission)
        const suffix = `${submission.laneId}-${String(overflowSubmitted.length)}`
        const ack = {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId: `overflow-child-${suffix}`,
          accepted: true,
          runId: `overflow-run-${suffix}`,
          messageId: `overflow-msg-${suffix}`,
        }
        overflowAcks.set(submission.attempt.assignmentId, ack)
        return ack
      },
    })
    await overflowScheduler.reconcile()
    expect(overflowSubmitted).toHaveLength(8)
    for (const submission of overflowSubmitted) {
      const ack = overflowAcks.get(submission.attempt.assignmentId)
      if (ack === undefined) throw new Error('missing overflow ack')
      await overflowScheduler.observe([
        {
          childId: ack.childId,
          runId: ack.runId,
          parentSessionId: rootSessionId,
          cwd: submission.root,
          accepted: true,
        },
      ])
    }
    const firstOverflow = overflowSubmitted[0] as AssignmentSubmission
    const firstOverflowAck = overflowAcks.get(firstOverflow.attempt.assignmentId)
    if (firstOverflowAck === undefined) throw new Error('missing first overflow ack')
    await overflowScheduler.observe([
      {
        childId: firstOverflowAck.childId,
        runId: firstOverflowAck.runId,
        parentSessionId: rootSessionId,
        cwd: firstOverflow.root,
        exited: true,
      },
    ])
    expect(overflowSubmitted).toHaveLength(9)
    const overflowSubmission = overflowSubmitted[8] as AssignmentSubmission
    const overflowNow = overflowScheduler.snapshot()
    const overflowBindings = overflowScheduler.bindingsSnapshot()
    const overflowArgs = { description: `${overflowSubmission.tag}. Overflow lane.` }
    expect(
      resolveWorkflowsStartTarget({
        args: overflowArgs,
        rootSessionId,
        turn: 1,
        state: overflowNow,
        bindings: overflowBindings,
      })?.managed.assignmentId,
    ).toBe(overflowSubmission.attempt.assignmentId)
    expect(
      resolveGoalContinuityStartTarget({
        args: overflowArgs,
        rootSessionId,
        turn: 1,
        state: overflowNow,
        bindings: overflowBindings,
      })?.managed.assignmentId,
    ).toBe(overflowSubmission.attempt.assignmentId)

    // Execution children share their parent plan tag and resolve only by their
    // captured assignment identity; a mismatch cannot borrow the sibling identity.
    const child = (suffix: string) => ({
      childId: `alpha-2-${suffix}`,
      parentPlanKey: 'alpha#2',
      parentHeadingFingerprint: 'heading-2',
      partitionRevision: 1,
      taskIds: ['1.1'],
      deliverableSubsets: [suffix],
      paths: [`src/${suffix}/file.ts`],
      mode: 'write' as const,
      fingerprint: `child-fp-${suffix}`,
    })
    const childA = productionLane('alpha-2-a', 'exec-child', '/work/wt-child-a', {
      kind: 'child',
      child: child('a'),
      paths: ['src/a/file.ts'],
    })
    const childB = productionLane('alpha-2-b', 'exec-child', '/work/wt-child-b', {
      kind: 'child',
      child: child('b'),
      paths: ['src/b/file.ts'],
    })
    const childState = buildExecutionState({
      workspace,
      rootSessionId,
      lanes: [childA, childB],
      executionId: 'exec-child',
      maxWriteLanes: 12,
    })
    const childSubmitted: AssignmentSubmission[] = []
    const childAcks = new Map<string, { readonly childId: string; readonly runId: string }>()
    const childScheduler = new ExecutionScheduler({
      clock: new ManualSchedulerClock(10_000),
      state: childState,
      observe: () => ({ runtime: [{ treeId: rootSessionId, limit: 12, occupants: [] }] }),
      submit: (submission) => {
        childSubmitted.push(submission)
        const suffix = `${submission.laneId}-${String(childSubmitted.length)}`
        const ack = {
          assignmentId: submission.attempt.assignmentId,
          kind: submission.kind,
          childId: `child-run-${suffix}`,
          accepted: true,
          runId: `child-run-id-${suffix}`,
          messageId: `child-msg-${suffix}`,
        }
        childAcks.set(submission.attempt.assignmentId, ack)
        return ack
      },
    })
    await childScheduler.reconcile()
    expect(childSubmitted).toHaveLength(2)
    for (const submission of childSubmitted) {
      const ack = childAcks.get(submission.attempt.assignmentId)
      if (ack === undefined) throw new Error('missing child ack')
      await childScheduler.observe([
        {
          childId: ack.childId,
          runId: ack.runId,
          parentSessionId: rootSessionId,
          cwd: submission.root,
          accepted: true,
        },
      ])
    }
    const childNow = childScheduler.snapshot()
    const childBindings = childScheduler.bindingsSnapshot()
    const childArgs = { description: 'lane-tag: alpha#2. Take one child partition.' }
    expect(
      resolveWorkflowsStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
      }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
      }),
    ).toBeUndefined()
    const submittedA = childSubmitted.find((entry) => entry.laneId === 'alpha-2-a')
    const submittedB = childSubmitted.find((entry) => entry.laneId === 'alpha-2-b')
    if (submittedA === undefined || submittedB === undefined) throw new Error('missing children')
    expect(
      resolveWorkflowsStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
        assignmentId: submittedA.attempt.assignmentId,
      })?.managed,
    ).toMatchObject({
      assignmentId: submittedA.attempt.assignmentId,
      child: { childId: 'alpha-2-a' },
      tag: 'lane-tag: alpha#2',
    })
    expect(
      resolveGoalContinuityStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
        assignmentId: submittedB.attempt.assignmentId,
      })?.laneKey,
    ).toBe('alpha-2-b')
    expect(
      resolveWorkflowsStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
        assignmentId: submittedA.attempt.assignmentId,
        ordinaryLane: {
          owner: submittedA.binding.owner,
          fingerprint: 'contradicting-fp',
          mode: 'write',
          scope: submittedA.binding.scope,
          root: submittedA.binding.root,
        },
      }),
    ).toBeUndefined()
    expect(
      resolveGoalContinuityStartTarget({
        args: childArgs,
        rootSessionId,
        turn: 1,
        state: childNow,
        bindings: childBindings,
        assignmentId: 'missing-assignment',
      }),
    ).toBeUndefined()
  })

  it('compiles and loads the Host import of ./execution/contracts.js in an isolated sibling fixture using the package tsconfig', async () => {
    const isolated = await compileAndLoadContractsIsolated()
    cleanups.push(isolated.cleanup)
    expect(isolated.tsconfigUnchanged).toBe(true)
    expect(isolated.emittedEntry).toBe(true)
    expect(isolated.emittedDeclarations).toBe(true)
    expect(isolated.loaded.defaults).toEqual(CONTINUOUS_EXECUTION_DEFAULTS)
    expect(isolated.loaded.resolved).toEqual({
      ok: true,
      config: CONTINUOUS_EXECUTION_DEFAULTS,
    })
    expect(isolated.loaded.executionId).toBe('exec-auth-probe')
  })

  it('freezes reservation, continuation, handoff and action contracts with clock, Git, provider and hidden-opportunity fixtures', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    const clock = createProbeClock(5_000)
    const sibling = await workspace.addWorktree('contracts')
    const revision = await commitFile(
      { workspace },
      sibling.root,
      'src/core.ts',
      'export const core = 1\n',
      'feat(alpha): contract fixture',
    )
    const auth = HostAuth.fromKey('d'.repeat(64))
    const reservation: ExecutionReservation = {
      id: 'reservation-1',
      executionId: 'exec-auth-probe',
      laneId: 'alpha#1',
      ownerSessionId: 'session-lead',
      workspaceId: workspace.repo,
      fingerprint: 'fp-alpha#1',
      mode: 'write',
      paths: ['src/core.ts'],
      worktree: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      scopeRevision: 1,
      generation: 1,
      writingLimit: 8,
      state: 'reserved',
      createdAt: clock.now(),
      updatedAt: clock.now(),
    }
    const registryCompatible: import('../../src/host/execution/registry.ts').ExecutionReservation =
      reservation
    const reservationSignature = auth.sign('execution/reservation/v1', reservation)
    expect(auth.verify('execution/reservation/v1', registryCompatible, reservationSignature)).toBe(
      true,
    )
    const continuation: ContinuationRequest = {
      continuationId: 'continuation-1',
      executionId: reservation.executionId,
      laneId: reservation.laneId,
      kind: 'cold_resume',
      parentSessionId: 'session-lead',
      rootSessionId: 'session-lead',
      childId: 'child-1',
      runId: 'run-1',
      worktree: sibling.root,
      provider: 'spawn',
      fingerprint: reservation.fingerprint,
      generation: 1,
      scopeRevision: 1,
      requestedAt: clock.now(),
      releaseCondition: 'verified worker release',
    }
    const continuationDecision: ContinuationDecision = {
      continuationId: continuation.continuationId,
      status: 'eligible',
      kind: 'cold_resume',
      releaseRequired: true,
    }
    const leadRequest: LeadContinuationRequest = {
      obligationId: 'lead-tick-1',
      executionId: reservation.executionId,
      rootSessionId: 'session-lead',
      kind: 'task_tick',
      laneId: reservation.laneId,
      inputDigest: 'digest-1',
      attempts: 0,
      maxAttempts: 3,
      generation: 1,
      requestedAt: clock.now(),
    }
    const leadDecision: LeadContinuationDecision = {
      obligationId: leadRequest.obligationId,
      status: 'deliver',
      rootSessionId: leadRequest.rootSessionId,
      executionId: leadRequest.executionId,
    }
    const handoffReport: ExecutionHandoffReport = {
      laneId: reservation.laneId,
      planKey: 'alpha#1',
      change: 'alpha',
      owner: 'worker-1',
      worktree: sibling.root,
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision: revision,
      completedTaskIds: ['1.1'],
      changedPaths: ['src/core.ts'],
      checks: [{ command: 'targeted check', passed: true, result: 'ok' }],
      relinquished: true,
    }
    const workerCompatible: WorkerHandoffReport = handoffReport
    const handoffRecord: ExecutionHandoffRecord = {
      handoffId: 'handoff-1',
      change: 'alpha',
      planKey: 'alpha#1',
      laneId: reservation.laneId,
      laneKey: 'alpha#1',
      sectionKey: '1',
      owner: 'worker-1',
      leadSessionId: 'session-lead',
      worktree: sibling.root,
      canonicalRoot: await realpath(sibling.root),
      branch: sibling.branch,
      baseRevision: sibling.base,
      implementationRevision: revision,
      completedTaskIds: ['1.1'],
      planShapeDigest: 'plan-shape',
      tickDigest: 'tick-digest',
      changedPaths: ['src/core.ts'],
      checks: handoffReport.checks,
      status: 'active',
      createdAt: clock.now(),
      updatedAt: clock.now(),
    }
    const recordCompatible: import('../../src/host/execution/reviews.ts').SiblingHandoffRecord =
      handoffRecord
    const action: ExecutionAction = {
      actionId: 'action-next',
      executionId: reservation.executionId,
      kind: 'request_assessment',
      reason: 'hidden opportunity: new independent split found',
      laneId: reservation.laneId,
      generation: 1,
      scopeRevision: 1,
      createdAt: clock.advance(1_000),
      releaseCondition: 'bounded assessment result',
    }
    const frozen = JSON.parse(
      JSON.stringify({
        reservation,
        continuation,
        continuationDecision,
        leadRequest,
        leadDecision,
        handoffReport,
        handoffRecord,
        action,
      }),
    ) as {
      readonly reservation: ExecutionReservation
      readonly continuation: ContinuationRequest
      readonly continuationDecision: ContinuationDecision
      readonly leadRequest: LeadContinuationRequest
      readonly leadDecision: LeadContinuationDecision
      readonly handoffReport: ExecutionHandoffReport
      readonly handoffRecord: ExecutionHandoffRecord
      readonly action: ExecutionAction
    }
    expect(frozen).toEqual({
      reservation,
      continuation,
      continuationDecision,
      leadRequest,
      leadDecision,
      handoffReport,
      handoffRecord,
      action,
    })
    expect(workerCompatible.relinquished).toBe(true)
    expect(recordCompatible.handoffId).toBe('handoff-1')
    expect(clock.now()).toBe(6_000)
    expect(continuation.kind).toBe('cold_resume')
    expect(continuationDecision.releaseRequired).toBe(true)
    expect(leadDecision.status).toBe('deliver')
    expect(action.kind).toBe('request_assessment')
    expect(action.reason).toContain('hidden opportunity')
  })

  it('records Stage 0 positive and negative evidence, unsupported routes, limits, recovery and rollback', async () => {
    const evidence = await collectHostRuntimeEvidence()
    expect(STAGE0_EVIDENCE.positiveControls.length).toBeGreaterThan(3)
    expect(STAGE0_EVIDENCE.negativeControls.join(' ')).toContain('settlement notices')
    expect(STAGE0_EVIDENCE.unsupportedRoutes.join(' ')).toContain(
      'unattended execution is not qualified',
    )
    expect(STAGE0_EVIDENCE.unsupportedRoutes.join(' ')).toContain('drainSafe: false')
    expect(STAGE0_EVIDENCE.deploymentLimits).toMatchObject({
      runtimeChildLimitDefault: 8,
      isolatedRuntimeProbeLimit: 12,
      repositoryWritingLimit: 8,
      reservedAssessmentAndReview: 2,
      continuousExecutionDefault: { enabled: false, maxWriteLanes: 8 },
    })
    expect(STAGE0_EVIDENCE.recovery.join(' ')).toContain(
      'pending lane-root reservations survive submission crashes',
    )
    expect(STAGE0_EVIDENCE.recovery.join(' ')).toContain('cold continuation')
    expect(STAGE0_EVIDENCE.rollback.action).toContain('disable continuousExecution.enabled')
    expect(STAGE0_EVIDENCE.rollback.prohibited).toContain('clearing Harness homes')
    expect(evidence.qualification.unattendedExecution).toBe(false)
    expect(evidence.configuration.defaults).toEqual(CONTINUOUS_EXECUTION_DEFAULTS)
    expect(evidence.configuration.intervalLimits).toEqual(ASSESSMENT_INTERVAL_LIMITS)
    expect(evidence.enforcement.qualification.withheldChannels).toEqual([
      'pwsh',
      'run_code',
      'subagent',
      'workflow',
      'other',
    ])
  })
})
