import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ASSESSMENT_INTERVAL_LIMITS,
  CONTINUOUS_EXECUTION_DEFAULTS,
  resolveContinuousExecutionConfig,
} from '../../src/host/execution/contracts.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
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
import { DEFAULT_REVIEW_QUEUE } from '../../src/host/review.ts'
import { REVIEW_DELIVERY_PROBE } from '../../src/host/review-notice.ts'
import { classifyFailure, retryDelayMs } from '../../src/host/review-queue.ts'
import {
  type AssignmentExpectedAuthority,
  type AssignmentResolverContext,
  type ControlledAgentStatus,
  type ControlledAuthorization,
  ControlledRuntime,
  type ControlledRuntimeSnapshot,
  classifyOwnerProvenance,
  collectHostRuntimeEvidence,
  createIsolatedWorkspace,
  createProbeHarness,
  ENFORCEMENT_CHANNELS,
  ENFORCEMENT_PRIMITIVES,
  type OwnerProvenanceEvent,
  PROBE_LIMITS,
  type ProbeHarness,
  preWriteDecision,
  preWriteQualification,
  probeCheckpointIdFor,
  resolveAssignmentBinding,
  resolvedBindingTag,
  STAGE0_EVIDENCE,
  type StandaloneAssignmentBinding,
  signStandaloneBinding,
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
  probe: ProbeHarness,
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

/* ------------------------------------------------------------------ */
/* 1.1 Isolation, provenance and pre-write enforcement                 */
/* ------------------------------------------------------------------ */

describe('1.1 stage 0 isolation, provenance and pre-write enforcement', () => {
  it('isolates the probe and records the actual host, runtime, configuration and primitives', async () => {
    const workspace = await createIsolatedWorkspace({ changes: ['alpha'] })
    cleanups.push(workspace.cleanup)
    expect(workspace.repo.startsWith(workspace.root)).toBe(true)
    expect(workspace.home.startsWith(workspace.root)).toBe(true)
    expect(relative(workspace.root, workspace.repo).startsWith('..')).toBe(false)
    expect(workspace.git('status', '--porcelain')).toBe('')
    expect(process.env.DSH_HOME).not.toBe(workspace.home)
    expect(
      await readFile(join(workspace.repo, 'openspec', 'changes', 'alpha', 'tasks.md'), 'utf8'),
    ).toContain('## 1.')

    const evidence = await collectHostRuntimeEvidence()
    expect(evidence.host.recordedProbe).toEqual(REVIEW_DELIVERY_PROBE)
    expect(evidence.host.recordedProbe).toBeDefined()
    expect(evidence.host.profile).toBe(process.env.DSH_PROFILE)
    expect(evidence.runtime.versions['@deepseek-ai/dsh-subagent']).toMatch(/^\d+\.\d+\.\d+/u)
    expect(evidence.runtime.versions['@deepseek-ai/dsh-tools']).toMatch(/^\d+\.\d+\.\d+/u)
    if (!evidence.runtime.importable) {
      expect(evidence.runtime.missingPackage).toBeTruthy()
    }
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
    expect(evidence.qualification.reasons.length).toBeGreaterThan(0)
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

  it('registers plain prompt and goal provenance before managed writes with missed model registration', async () => {
    const probe = await harness({ changes: ['alpha', 'beta'] })
    const host = probe.host
    const goal = host.createGoal({
      id: 'goal-1',
      maxRounds: 5,
      ownerAuthorized: true,
      change: 'beta',
    })
    expect(host.toolAttempts).toHaveLength(0)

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
      modelRegistrationCalls: 0,
      recordedBeforeManagedWrite: true,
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
      modelRegistrationCalls: 0,
      recordedBeforeManagedWrite: true,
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
    expect(structured.modelRegistrationCalls).toBe(0)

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

  it('verifies zero pre-registration mutation on every channel or withholds the unconfined route', async () => {
    const probe = await harness({ changes: ['alpha'] })
    const host = probe.host
    const sentinel = join(probe.workspace.repo, 'src', 'sentinel.ts')
    await mkdir(join(probe.workspace.repo, 'src'), { recursive: true })
    await writeFile(sentinel, 'original\n', 'utf8')
    const channels = ENFORCEMENT_CHANNELS.map((entry) => entry.channel)
    const writable = channels.filter((channel) => channel !== 'read')

    host.confinedChannels = writable
    for (const channel of channels) {
      const decision = host.attemptTool(channel, {
        registrationPresent: false,
        confinedChannels: writable,
        removedChannels: [],
      })
      if (channel === 'read') {
        expect(decision.decision).toBe('allowed')
      } else {
        expect(decision.decision).toBe('denied')
        expect(decision.qualified).toBe(true)
      }
    }
    expect(
      host.toolAttempts.filter((entry) => entry.decision === 'allowed' && entry.channel !== 'read'),
    ).toHaveLength(0)
    expect(await readFile(sentinel, 'utf8')).toBe('original\n')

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
    const removed = preWriteQualification({
      registrationPresent: true,
      confinedChannels: [],
      removedChannels: ['pwsh', 'run_code', 'subagent', 'workflow', 'other'],
    })
    expect(removed).toEqual({ qualified: true, withheldChannels: [] })

    host.confinedChannels = []
    host.removedChannels = ['pwsh', 'run_code', 'subagent', 'workflow', 'other']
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
    expect(host.attemptTool('edit').decision).toBe('allowed')
    expect(host.attemptTool('pwsh').decision).toBe('removed')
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
})

/* ------------------------------------------------------------------ */
/* 1.3 Lead return, handoff loop and blocked fallbacks                 */
/* ------------------------------------------------------------------ */

describe('1.3 authorized lead return and delivery lifecycle', () => {
  it('drives handoff, lead tick, named review, findings, fix, PASS and next wave without reminders', async () => {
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
    expect(resolvedBindingTag('checkpoint-9-deadbeef', { id: 'alpha#1' })).toBe('lane-tag: alpha#1')
    expect(resolvedBindingTag('checkpoint-9-deadbeef', { id: 'docs' })).toBe(adHocTag)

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

  it('resolves authenticated standalone assignments before and after checkpoints in both resolvers', () => {
    const auth = HostAuth.fromKey('a'.repeat(64))
    const forgedAuth = HostAuth.fromKey('b'.repeat(64))
    const originTurn = 7
    const rootSessionId = 'session-lead'
    const checkpointId = probeCheckpointIdFor(rootSessionId, originTurn)
    const binding: StandaloneAssignmentBinding = {
      executionId: 'exec-1',
      scopeRevision: 1,
      rootSessionId,
      originTurn,
      checkpointId,
      laneId: 'docs',
      owner: 'worker-1',
      scope: ['docs/'],
      mode: 'write',
      fingerprint: 'fp-docs',
      assignmentId: 'assign-docs',
      root: '../wt-docs',
      generation: 1,
      childId: 'child-docs',
      runId: 'run-docs',
      tag: `checkpoint-lane: ${checkpointId}/docs`,
    }
    const expectedFor = (value: StandaloneAssignmentBinding): AssignmentExpectedAuthority => ({
      rootSessionId: value.rootSessionId,
      generation: value.generation,
      scopeRevision: value.scopeRevision,
      owner: value.owner,
      scope: value.scope,
      mode: value.mode,
      root: value.root,
      fingerprint: value.fingerprint,
      laneId: value.laneId,
      childId: value.childId,
    })
    const signed = signStandaloneBinding(binding, auth)
    const live = {
      'assign-docs': { childId: binding.childId, runId: binding.runId, root: binding.root },
    }
    const context = (
      overrides: Partial<AssignmentResolverContext> = {},
    ): AssignmentResolverContext => ({
      auth,
      expected: expectedFor(binding),
      confirmedLive: live,
      ...overrides,
    })
    const pre = resolveAssignmentBinding(signed, context())
    expect(pre.workflows).toEqual({ accepted: true })
    expect(pre.goalContinuity).toEqual({ accepted: true })

    const afterOverflow = resolveAssignmentBinding(
      signed,
      context({ checkpoint: { checkpointId, lanes: [] } }),
    )
    expect(afterOverflow.workflows.accepted).toBe(true)
    expect(afterOverflow.goalContinuity.accepted).toBe(true)
    const matchingCheckpoint = resolveAssignmentBinding(
      signed,
      context({
        checkpoint: {
          checkpointId,
          lanes: [
            {
              id: 'docs',
              owner: 'worker-1',
              scope: ['docs/'],
              mode: 'write',
              root: '../wt-docs',
              fingerprint: 'fp-docs',
            },
          ],
        },
      }),
    )
    expect(matchingCheckpoint.workflows.accepted).toBe(true)
    expect(matchingCheckpoint.goalContinuity.accepted).toBe(true)
    const contradicting = resolveAssignmentBinding(
      signed,
      context({
        checkpoint: {
          checkpointId,
          lanes: [{ id: 'docs', owner: 'another-owner', scope: ['docs/'], mode: 'write' }],
        },
      }),
    )
    expect(contradicting.workflows).toEqual({ accepted: false, reason: 'CHECKPOINT_CONTRADICTION' })
    expect(contradicting.goalContinuity).toEqual({
      accepted: false,
      reason: 'CHECKPOINT_CONTRADICTION',
    })

    const forged = signStandaloneBinding(binding, forgedAuth)
    expect(resolveAssignmentBinding(forged, context()).workflows).toEqual({
      accepted: false,
      reason: 'FORGED_ASSIGNMENT_BINDING',
    })
    expect(resolveAssignmentBinding(forged, context()).goalContinuity).toEqual({
      accepted: false,
      reason: 'FORGED_ASSIGNMENT_BINDING',
    })
    expect(resolveAssignmentBinding(undefined, context()).workflows).toEqual({
      accepted: false,
      reason: 'NO_ASSIGNMENT_BINDING',
    })

    const staleBinding: StandaloneAssignmentBinding = { ...binding, owner: 'worker-2' }
    expect(
      resolveAssignmentBinding(signStandaloneBinding(staleBinding, auth), context()).workflows,
    ).toEqual({ accepted: false, reason: 'ASSIGNMENT_STALE' })
    for (const change of [
      { scope: ['src/'] },
      { mode: 'read' as const },
      { root: '../wt-other' },
      { fingerprint: 'fp-changed' },
      { laneId: 'other' },
      { childId: 'child-other' },
      { generation: 2 },
      { scopeRevision: 2 },
    ]) {
      const changed: StandaloneAssignmentBinding = { ...binding, ...change }
      expect(
        resolveAssignmentBinding(signStandaloneBinding(changed, auth), context()).workflows,
      ).toEqual({ accepted: false, reason: 'ASSIGNMENT_STALE' })
    }
    expect(resolveAssignmentBinding(signed, context({ confirmedLive: {} })).workflows).toEqual({
      accepted: false,
      reason: 'UNCONFIRMED_OR_EXITED_CHILD',
    })
    expect(
      resolveAssignmentBinding(
        signed,
        context({
          confirmedLive: {
            'assign-docs': { childId: 'child-docs', runId: 'run-other', root: '../wt-docs' },
          },
        }),
      ).workflows,
    ).toEqual({ accepted: false, reason: 'UNCONFIRMED_OR_EXITED_CHILD' })
    expect(
      resolveAssignmentBinding(signed, context({ consumedAssignments: new Set(['assign-docs']) }))
        .workflows,
    ).toEqual({ accepted: false, reason: 'REPLAYED_ASSIGNMENT' })
    const badTag: StandaloneAssignmentBinding = {
      ...binding,
      tag: `checkpoint-lane: ${checkpointId}/docs checkpoint-lane: ${checkpointId}/docs`,
    }
    expect(
      resolveAssignmentBinding(signStandaloneBinding(badTag, auth), context()).workflows,
    ).toEqual({ accepted: false, reason: 'TAG_MISMATCH' })
    const wrongTag: StandaloneAssignmentBinding = {
      ...binding,
      tag: `checkpoint-lane: ${checkpointId}/other`,
    }
    expect(
      resolveAssignmentBinding(signStandaloneBinding(wrongTag, auth), context()).goalContinuity,
    ).toEqual({ accepted: false, reason: 'TAG_MISMATCH' })
    const wrongCheckpoint: StandaloneAssignmentBinding = {
      ...binding,
      checkpointId: 'checkpoint-7-00000000',
    }
    expect(
      resolveAssignmentBinding(signStandaloneBinding(wrongCheckpoint, auth), context()).workflows,
    ).toEqual({ accepted: false, reason: 'CHECKPOINT_ID_MISMATCH' })

    const childA: StandaloneAssignmentBinding = {
      ...binding,
      laneId: 'alpha#1-c1',
      parentPlanKey: 'alpha#1',
      partitionRevision: 1,
      tag: 'lane-tag: alpha#1',
      childId: 'child-a',
      runId: 'run-a',
      assignmentId: 'assign-a',
      fingerprint: 'fp-a',
    }
    const childB: StandaloneAssignmentBinding = {
      ...childA,
      laneId: 'alpha#1-c2',
      childId: 'child-b',
      runId: 'run-b',
      assignmentId: 'assign-b',
      fingerprint: 'fp-b',
    }
    const bothLive = {
      'assign-a': { childId: 'child-a', runId: 'run-a', root: childA.root },
      'assign-b': { childId: 'child-b', runId: 'run-b', root: childB.root },
    }
    const contextA = context({
      expected: expectedFor(childA),
      confirmedLive: bothLive,
      checkpoint: { checkpointId, lanes: [] },
    })
    expect(resolveAssignmentBinding(signStandaloneBinding(childA, auth), contextA)).toMatchObject({
      workflows: { accepted: true },
      goalContinuity: { accepted: true },
    })
    expect(
      resolveAssignmentBinding(signStandaloneBinding(childB, auth), contextA).workflows,
    ).toEqual({ accepted: false, reason: 'ASSIGNMENT_STALE' })
    const contextB = context({
      expected: expectedFor(childB),
      confirmedLive: bothLive,
      checkpoint: { checkpointId, lanes: [] },
    })
    expect(
      resolveAssignmentBinding(signStandaloneBinding(childB, auth), contextB).goalContinuity,
    ).toEqual({ accepted: true })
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
    expect(STAGE0_EVIDENCE.recovery.join(' ')).toContain(
      'cold resume requires persisted continuable state',
    )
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
