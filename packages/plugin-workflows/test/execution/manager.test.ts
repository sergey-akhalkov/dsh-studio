import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { goalCompletionRefusal } from '../../src/host/engine-gates.ts'
import {
  authorizeChangeLeadOperation,
  type CapacityWait,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import {
  acceptedMainSpecRevision,
  changeDependencyBlockers,
} from '../../src/host/execution/dependencies.ts'
import { computeIntegrationBatchDigest } from '../../src/host/execution/integration.ts'
import {
  createContinuousExecutionManager,
  type SessionReviewModelRequest,
} from '../../src/host/execution/manager.ts'
import { ExecutionMetrics } from '../../src/host/execution/metrics.ts'
import { executionCoordinationPaths } from '../../src/host/execution/registry.ts'
import type { ScopeResolver } from '../../src/host/execution/scope.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { verifyCapacityWait } from '../../src/host/parity.ts'
import { capturedAssignmentIdForChild } from '../../src/host/subagent-adapter.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function resolver(): ScopeResolver {
  return {
    activeChanges: () => ['alpha'],
    readChange: () => ({
      tasks: [
        { id: 'task-1', text: 'Alpha one' },
        { id: 'task-2', text: 'Alpha two' },
      ],
      paths: ['packages/alpha/'],
    }),
  }
}

const CONFIG = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const
const AUTH = HostAuth.fromKey('a'.repeat(64))
const STATE_DOMAIN = 'workflows/execution-state/v1'

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-execution-manager-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  return dir
}

const runGit = promisify(execFile)

async function gitWorkspace(): Promise<string> {
  const dir = await workspace()
  await runGit('git', ['init'], { cwd: dir })
  await runGit('git', ['config', 'user.email', 'test@example.test'], { cwd: dir })
  await runGit('git', ['config', 'user.name', 'Test'], { cwd: dir })
  await writeFile(join(dir, 'README.md'), 'execution fixture\n', 'utf8')
  await runGit('git', ['add', 'README.md'], { cwd: dir })
  await runGit('git', ['commit', '-m', 'fixture'], { cwd: dir })
  return dir
}

function fakeRuntime() {
  let sequence = 0
  const starts: Array<{ childId: string; runId: string; prompt: string }> = []
  const resident = new Map<string, Record<string, unknown>>()
  const runtime = {
    manager: { resident, materializations: new Set<unknown>() },
    config: { maxActiveSubagents: { get: () => 8 } },
    getProvider: () => ({ name: 'spawn' }),
    async startActivation(spec: { parent: { id: string }; prompt: Array<{ text?: string }> }) {
      sequence += 1
      const childId = `child-${String(sequence)}`
      const runId = `run-${String(sequence)}`
      const prompt = spec.prompt.map((block) => block.text ?? '').join('\n')
      starts.push({ childId, runId, prompt })
      resident.set(childId, {
        childId,
        runId,
        provider: 'spawn',
        root: { id: spec.parent.id },
        accepted: true,
        kind: 'local',
      })
      return {
        childId,
        messageId: `message-${String(sequence)}`,
        result: Promise.resolve({ stopReason: 'completed' }),
        dispose: async () => {
          resident.delete(childId)
        },
      }
    },
  }
  return { runtime, starts, resident }
}

describe('continuous execution manager adapter', () => {
  it('persists authenticated intake and restores it for another manager instance', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => first.dispose())
    const intake = await first.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const caller = { sessionId: 'session-owner', workspace: dir, repositoryId: dir }
    const status = await first.status(caller, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    const projection = await first.projection(dir)
    expect(
      projection.executions.items.some((item) => item.executionId === intake.executionId),
    ).toBe(true)
    const refusal = await first.completionRefusal({
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-1',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    })
    expect(refusal).toContain('managed completion refused')
    await first.dispose()

    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => second.dispose())
    const restored = await second.status(caller, { executionId: intake.executionId })
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.state).toBe('planning')
    expect(restored.outcomes.map((outcome) => outcome.id)).toEqual(['alpha'])
  })

  it('refuses to restore a tampered persisted state', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => first.dispose())
    const intake = await first.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    await first.dispose()
    const { readFile, writeFile } = await import('node:fs/promises')
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as { state: { generation: number } }
    stored.state.generation += 1
    await writeFile(file, JSON.stringify(stored), 'utf8')

    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => second.dispose())
    const restored = await second.status(
      { sessionId: 'session-owner', workspace: dir, repositoryId: dir },
      { executionId: intake.executionId },
    )
    expect(restored.ok).toBe(false)
    if (!restored.ok) expect(restored.error.code).toBe('CAPABILITY_UNAVAILABLE')
  })

  it('keeps a signed stop when another instance reads and registers work', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      now: () => 1_000,
    })
    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      now: () => 2_000,
    })
    cleanups.push(
      () => first.dispose(),
      () => second.dispose(),
    )
    const caller = { sessionId: 'session-alpha', workspace: dir, repositoryId: dir }
    const alpha = await first.recordOwnerEvent({
      eventId: 'event-alpha',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-alpha',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(alpha.status).toBe('authorized')
    if (alpha.status !== 'authorized') return
    const beforeRead = await readFile(
      join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json'),
      'utf8',
    )
    const readProjection = await second.projection(dir, 1_500)
    expect(readProjection.availability).toBe('available')
    expect(
      await readFile(join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json'), 'utf8'),
    ).toBe(beforeRead)
    const stopped = await first.stop(caller, { executionId: alpha.executionId })
    expect(stopped.ok).toBe(true)
    const beta = await second.recordOwnerEvent({
      eventId: 'event-beta',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-beta',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['beta'] },
    })
    expect(beta.status).toBe('authorized')
    await first.dispose()
    await second.dispose()

    const third = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => third.dispose())
    const restoredAlpha = await third.status(caller, { executionId: alpha.executionId })
    expect(restoredAlpha.ok).toBe(true)
    if (!restoredAlpha.ok) return
    expect(restoredAlpha.state).toBe('stopped')
    expect(restoredAlpha.cancellationGeneration).toBe(1)
    if (beta.status === 'authorized') {
      const restoredBeta = await third.status(
        { sessionId: 'session-beta', workspace: dir, repositoryId: dir },
        { executionId: beta.executionId },
      )
      expect(restoredBeta.ok).toBe(true)
    }
    const stored = JSON.parse(beforeRead) as { state: { stopped: Record<string, unknown> } }
    expect(Object.keys(stored.state.stopped)).toEqual([])
    const after = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json'), 'utf8'),
    ) as { state: { stopped: Record<string, unknown>; executions: Record<string, unknown> } }
    expect(Object.keys(after.state.stopped)).toEqual([alpha.executionId])
    expect(Object.keys(after.state.executions).length).toBe(2)
  })

  it('refuses an unsafe stop when HostAuth is unavailable and preserves signed state', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => first.dispose())
    const caller = { sessionId: 'session-owner', workspace: dir, repositoryId: dir }
    const alpha = await first.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(alpha.status).toBe('authorized')
    if (alpha.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const before = await readFile(file, 'utf8')
    const unavailable = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => undefined,
    })
    cleanups.push(() => unavailable.dispose())
    const refused = await unavailable.stop(caller, { executionId: alpha.executionId })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(await readFile(file, 'utf8')).toBe(before)
    const projection = await unavailable.projection(dir)
    expect(projection.availability).toBe('unavailable')
    await unavailable.dispose()
    const restored = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => restored.dispose())
    expect((await restored.stop(caller, { executionId: alpha.executionId })).ok).toBe(true)
    await restored.dispose()
    const disabled = createContinuousExecutionManager({
      config: { ...CONFIG, enabled: false },
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => disabled.dispose())
    const persisted = await disabled.status(caller, { executionId: alpha.executionId })
    expect(persisted.ok).toBe(true)
    if (persisted.ok) expect(persisted.state).toBe('stopped')
  })

  it('reads an absent registry without creating workspace state', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const projection = await manager.projection(dir, 123)
    expect(projection.availability).toBe('available')
    expect(projection.generatedAt).toBe(123)
    expect(projection.executions.total).toBe(0)
    await expect(
      readFile(join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('maps completion obligations per unit, task, assessment and boundary', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'integrate',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const request = {
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-1',
      outcome: 'done' as const,
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    }
    expect(await manager.completionRefusal(request)).toContain('managed completion refused')
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      version: 1
      state: {
        executions: Record<
          string,
          {
            state: string
            assessmentsDue: unknown[]
            lanes: Array<{ id: string; state: string }>
          }
        >
      }
      signature: string
    }
    const execution = envelope.state.executions[intake.executionId]
    expect(execution).toBeDefined()
    if (execution === undefined) return
    execution.state = 'running'
    execution.lanes = execution.lanes.map((lane) => ({
      ...lane,
      state: lane.id.startsWith('alpha') ? 'completed' : 'planned',
    }))
    const writeEnvelope = async (): Promise<void> => {
      envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
      await writeFile(file, JSON.stringify(envelope), 'utf8')
    }
    await writeEnvelope()
    const pendingAssessment = await manager.completionRefusal(request)
    expect(pendingAssessment).toContain('assessment')
    execution.assessmentsDue = []
    await writeEnvelope()
    const incompleteBeta = await manager.completionRefusal(request)
    expect(incompleteBeta).toContain('managed completion refused')
    expect(incompleteBeta).toContain('beta')
    const context = await manager.checkpointContext(dir, 'session-owner', 5_000)
    expect(context?.snapshot?.executionId).toBe(intake.executionId)
    expect(context?.currentFingerprints).toBeDefined()
    const prepared = await manager.prepareCheckpoint({
      ...request,
      outcome: 'continue',
      now: 5_000,
    })
    expect(prepared?.coverage).toBeDefined()
    expect(prepared?.pending?.queuedLaneIds).toEqual([])
    delete envelope.state.executions[intake.executionId]
    await writeEnvelope()
    const authorizationOnly = await manager.completionRefusal(request)
    expect(authorizationOnly).toContain('managed completion refused')
  })

  it('records bottleneck assessment and measurement on mandatory milestones', async () => {
    const dir = await workspace()
    const metrics = new ExecutionMetrics()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      metrics,
      assessmentRoute: { provider: 'spawn', model: 'deepseek-flash', available: true },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    await manager.recordSessionMilestone(dir, 'session-owner', 'turn_close', 5_000)
    const snapshot = metrics.snapshot()
    expect(snapshot.assessments.attempts).toBeGreaterThan(0)
    expect(snapshot.assessments.unknownUsageAssessments).toBeGreaterThan(0)
    const stored = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json'), 'utf8'),
    ) as {
      state: {
        bottlenecks: Record<string, Array<{ cause: string }>>
        executions: Record<string, { bottleneckIds: string[] }>
      }
    }
    const bottlenecks = stored.state.bottlenecks[intake.executionId] ?? []
    expect(bottlenecks.some((entry) => entry.cause.includes('alpha'))).toBe(true)
    expect(stored.state.executions[intake.executionId]?.bottleneckIds.length).toBeGreaterThan(0)
  })

  it('emits remedy lineage only from mapped Host observation sequences', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      version: 1
      state: {
        executions: Record<
          string,
          { state: string; lanes: Array<{ id: string; fingerprint: string; state: string }> }
        >
        assignments: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    const execution = envelope.state.executions[intake.executionId]
    const lane = execution?.lanes.find((entry) => entry.id.startsWith('alpha'))
    expect(execution).toBeDefined()
    expect(lane).toBeDefined()
    if (execution === undefined || lane === undefined) return
    execution.state = 'running'
    lane.state = 'running'
    envelope.state.assignments['assignment-1'] = {
      assignmentId: 'assignment-1',
      executionId: intake.executionId,
      laneId: lane.id,
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'session-owner',
      root: dir,
      fingerprint: lane.fingerprint,
      tag: `lane-tag: ${lane.id}`,
      generation: 1,
      startedAt: 1_000,
      confirmedAt: Date.now() + 5_000,
      metadata: { checkpointId: 'checkpoint-1-abcdefgh', originTurn: 1 },
    }
    const writeEnvelope = async (): Promise<void> => {
      envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
      await writeFile(file, JSON.stringify(envelope), 'utf8')
    }
    await writeEnvelope()
    await manager.recordHostObservation(dir, 'session-owner', 'call-10', 10, {
      kind: 'checkpoint',
    })
    await manager.recordHostObservation(dir, 'session-owner', 'call-11', 11, {
      kind: 'worker_start',
      arguments: { description: `lane-tag: ${lane.id}` },
    })
    await manager.recordHostObservation(dir, 'session-owner', 'call-12', 12, {
      kind: 'checkpoint',
    })
    const prepared = await manager.prepareCheckpoint({
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-12',
      outcome: 'continue',
      arguments: {
        bottleneck: {
          id: 'bottleneck-1',
          action: 'worker_start',
          blockingLanes: [lane.id],
        },
      },
      previousRecord: {
        callId: 'call-10',
        managedDigest: 'a'.repeat(64),
        managedDeferral: {
          version: 1,
          checkpointId: 'checkpoint-1-abcdefgh',
          callId: 'call-10',
          bottleneckId: 'bottleneck-1',
          action: 'worker_start',
          laneId: lane.id,
          targetFingerprint: lane.fingerprint,
        },
      },
      legacyAutomation: false,
      now: 5_000,
    })
    expect(prepared?.remedyLineage).toMatchObject({
      originalCallId: 'call-10',
      originalSequence: 10,
      originalDigest: 'a'.repeat(64),
      confirmedAttemptId: 'assignment-1',
      confirmedStartSequence: 11,
      laneId: lane.id,
    })
  })

  it('starts real scheduler assignments for registered work and records capacity waits', async () => {
    const dir = await gitWorkspace()
    const changes = Array.from({ length: 8 }, (_, index) => `change-${String(index + 1)}`)
    const fake = fakeRuntime()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: {
        activeChanges: () => changes,
        readChange: (_workspace, change) => ({
          tasks: [{ id: `${change}-task`, text: `Task ${change}` }],
          paths: [`packages/${change}/`],
        }),
      },
      auth: async () => AUTH,
      runtime: {
        runtime: () => fake.runtime as never,
        agent: () =>
          ({
            id: 'session-owner',
            session: { id: 'session-owner', header: { origin: 'root', cwd: dir } },
          }) as never,
      },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const stored = JSON.parse(
      await readFile(join(dir, '.git', 'dsh-studio', 'execution', 'workflows-state.json'), 'utf8'),
    ) as {
      state: {
        assignments: Record<string, { laneId: string; attemptState: string }>
        waits: Record<string, unknown>
      }
    }
    const assignments = Object.values(stored.state.assignments)
    expect(assignments.length).toBe(6)
    expect(Object.keys(stored.state.waits).length).toBe(2)
    expect(fake.starts.length).toBe(6)
    expect(assignments.every((attempt) => attempt.attemptState === 'accepted')).toBe(true)
  }, 60_000)

  it('confirms a managed worker before its start receipt settles and lets it use its assigned worktree', async () => {
    const dir = await gitWorkspace()
    let manager: ReturnType<typeof createContinuousExecutionManager>
    const starts: Array<{ childId: string; runId: string; root: string }> = []
    const resident = new Map<string, Record<string, unknown>>()
    const runtime = {
      manager: { resident, materializations: new Set<unknown>() },
      config: { maxActiveSubagents: { get: () => 8 } },
      getProvider: () => ({ name: 'spawn', continuable: true }),
      async startActivation(spec: {
        parent: { id: string }
        prompt: Array<{ text?: string }>
        cwd?: string
        childId?: string
      }) {
        const childId = spec.childId ?? 'child-unreserved'
        const runId = 'run-worker-1'
        const root = spec.cwd ?? dir
        starts.push({ childId, runId, root })
        resident.set(childId, {
          childId,
          runId,
          provider: 'spawn',
          root: { id: spec.parent.id },
          accepted: true,
          kind: 'local',
        })
        const assignmentId = capturedAssignmentIdForChild(runtime as never, childId)
        const observation = {
          ...(assignmentId === undefined ? {} : { assignmentId }),
          childId,
          runId,
          parentSessionId: spec.parent.id,
          cwd: root,
          accepted: true,
          active: true,
        }
        // DSH publishes subagent/start synchronously inside startActivation,
        // before the assignment acknowledgment is returned to the scheduler.
        await Promise.all([
          manager.observeRuntime(dir, observation),
          manager.observeRuntime(dir, observation),
        ])
        return {
          childId,
          messageId: 'message-worker-1',
          result: Promise.resolve({ stopReason: 'completed', output: [] }),
          dispose: async () => {
            resident.delete(childId)
          },
        }
      },
    }
    const rootAgent = {
      id: 'session-owner',
      session: { id: 'session-owner', header: { origin: 'root', cwd: dir } },
      ctx: { on: () => () => {} },
    }
    const workerAgent = {
      id: 'worker-child',
      session: {
        id: 'worker-child',
        header: {
          origin: 'subagent',
          get cwd() {
            return starts[0]?.root ?? dir
          },
        },
      },
      ctx: { on: () => () => {} },
    }
    manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: {
        runtime: () => runtime as never,
        agent: (sessionId) => (sessionId === starts[0]?.childId ? workerAgent : rootAgent) as never,
      },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-worker',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(starts).toHaveLength(1)
    const childId = starts[0]?.childId ?? ''
    const stateFile = join(dir, '.git', 'dsh-studio', 'execution', 'workflows-state.json')
    let attempt: Record<string, unknown> | undefined
    for (let index = 0; index < 100; index += 1) {
      try {
        const stored = JSON.parse(await readFile(stateFile, 'utf8')) as {
          state: { assignments: Record<string, Record<string, unknown>> }
        }
        attempt = Object.values(stored.state.assignments)[0]
        if (attempt?.attemptState === 'confirmed' && typeof attempt.root === 'string') break
      } catch {
        // The state write may still be settling.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
    expect(attempt).toMatchObject({
      attemptState: 'confirmed',
      childId,
      runId: 'run-worker-1',
    })
    const worktree = String(attempt?.root)
    expect(worktree).not.toBe(dir)
    expect(
      existsSync(join(worktree, '.dsh', 'workflows', 'execution', 'workflows-state.json')),
    ).toBe(false)
    expect(existsSync(stateFile)).toBe(true)

    // Repeated observations neither revert the confirmed identity nor move it.
    await Promise.all([
      manager.observeRuntime(dir, {
        assignmentId: String(attempt?.assignmentId),
        childId,
        runId: 'run-worker-1',
        parentSessionId: 'session-owner',
        cwd: worktree,
        accepted: true,
        active: true,
      }),
      manager.observeRuntime(dir, {
        assignmentId: String(attempt?.assignmentId),
        childId,
        runId: 'run-worker-1',
        parentSessionId: 'session-owner',
        cwd: worktree,
        accepted: true,
        active: true,
      }),
    ])
    const after = JSON.parse(await readFile(stateFile, 'utf8')) as {
      state: { assignments: Record<string, { attemptState: string; childId?: string }> }
    }
    expect(Object.values(after.state.assignments)[0]).toMatchObject({
      attemptState: 'confirmed',
      childId,
    })

    await mkdir(join(worktree, 'packages', 'alpha'), { recursive: true })
    await writeFile(join(worktree, 'packages', 'alpha', 'a.ts'), 'export const a = 1\n', 'utf8')
    await writeFile(join(worktree, 'packages', 'alpha', 'a.ts'), 'export const a = 2\n', 'utf8')
    await runGit('node', ['-e', "process.stdout.write('ok')"], { cwd: worktree })
    await runGit('git', ['add', 'packages/alpha/a.ts'], { cwd: worktree })
    await runGit(
      'git',
      [
        '-c',
        'user.name=Execution Fixture',
        '-c',
        'user.email=execution-fixture@example.test',
        'commit',
        '-m',
        'feat(alpha): worker edit',
      ],
      { cwd: worktree },
    )
    expect(
      (await runGit('git', ['log', '-1', '--pretty=%s'], { cwd: worktree })).stdout.trim(),
    ).toBe('feat(alpha): worker edit')
  }, 60_000)

  it('invalidates a writing wait once a live lane becomes read-only', async () => {
    const dir = await gitWorkspace()
    const changes = Array.from({ length: 7 }, (_, index) => `change-${String(index + 1)}`)
    const fake = fakeRuntime()
    fake.runtime.config.maxActiveSubagents = { get: () => 12 }
    const manager = createContinuousExecutionManager({
      config: { ...CONFIG, maxWriteLanes: 6 },
      resolver: {
        activeChanges: () => changes,
        readChange: (_workspace, change) => ({
          tasks: [{ id: `${change}-task`, text: `Task ${change}` }],
          paths: [`packages/${change}/`],
        }),
      },
      auth: async () => AUTH,
      runtime: {
        runtime: () => fake.runtime as never,
        agent: () =>
          ({
            id: 'session-owner',
            session: { id: 'session-owner', header: { origin: 'root', cwd: dir } },
          }) as never,
      },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-read-mode',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(fake.starts).toHaveLength(6)
    const file = join(dir, '.git', 'dsh-studio', 'execution', 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      state: {
        executions: Record<
          string,
          {
            lanes: Array<{ id: string; mode: string; state: string }>
          }
        >
        assignments: Record<
          string,
          {
            attemptState: string
            laneId: string
            metadata?: { mode?: string }
          }
        >
        waits: Record<string, { laneId: string; requiredResource: string }>
      }
      signature: string
    }
    const execution = envelope.state.executions[intake.executionId]
    expect(execution).toBeDefined()
    if (execution === undefined) return
    const waits = Object.values(envelope.state.waits)
    expect(waits).toHaveLength(1)
    const waitingLaneId = waits[0]?.laneId
    expect(waitingLaneId).toBeDefined()
    const liveAttempt = Object.values(envelope.state.assignments).find(
      (attempt) =>
        (attempt.attemptState === 'accepted' || attempt.attemptState === 'confirmed') &&
        attempt.laneId !== waitingLaneId,
    )
    expect(liveAttempt).toBeDefined()
    if (liveAttempt === undefined) return
    const liveLane = execution.lanes.find((lane) => lane.id === liveAttempt.laneId)
    expect(liveLane).toBeDefined()
    if (liveLane === undefined) return
    liveLane.mode = 'read'
    if (liveAttempt.metadata !== undefined) liveAttempt.metadata.mode = 'read'
    envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
    await writeFile(file, JSON.stringify(envelope), 'utf8')
    const context = await manager.checkpointContext(dir, 'session-owner', 10_000)
    expect(context?.snapshot).toBeDefined()
    if (context?.snapshot === undefined) return
    expect(context.snapshot.queued.some((entry) => entry.laneId === waitingLaneId)).toBe(false)
    expect(verifyCapacityWait(waits[0] as never, context.snapshot)).toMatchObject({
      ok: false,
      released: true,
    })
  }, 60_000)

  it('serializes runtime confirmations, keeps stopped executions unconfirmed, and scopes usage per execution', async () => {
    const dir = await workspace()
    const metrics = new ExecutionMetrics()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      metrics,
      runtime: { runtime: () => fake.runtime as never, agent: () => undefined },
    })
    cleanups.push(() => manager.dispose())
    const sessions = ['session-1', 'session-2', 'session-3']
    const ids: string[] = []
    for (const [index, sessionId] of sessions.entries()) {
      const intake = await manager.recordOwnerEvent({
        eventId: `event-${String(index)}`,
        sourceKind: 'direct_owner_event',
        rootSessionId: sessionId,
        originTurn: 1,
        workspaceId: dir,
        repositoryId: dir,
        scope: { kind: 'changes', changes: ['alpha'] },
      })
      expect(intake.status).toBe('authorized')
      if (intake.status === 'authorized') ids.push(intake.executionId)
    }
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      state: {
        executions: Record<
          string,
          { state: string; lanes: Array<{ id: string; state: string; fingerprint: string }> }
        >
        assignments: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    for (const [index, executionId] of ids.entries()) {
      const execution = envelope.state.executions[executionId]
      expect(execution).toBeDefined()
      if (execution === undefined) return
      execution.state = 'running'
      const lane = execution.lanes[0]
      if (lane === undefined) return
      lane.state = 'running'
      envelope.state.assignments[`assignment-${String(index + 1)}`] = {
        assignmentId: `assignment-${String(index + 1)}`,
        executionId,
        laneId: lane.id,
        kind: 'activation',
        attemptState: 'accepted',
        parentSessionId: sessions[index],
        childId: `child-${String(index + 1)}`,
        runId: `run-${String(index + 1)}`,
        root: dir,
        fingerprint: lane.fingerprint,
        tag: `lane-tag: ${lane.id}`,
        generation: 1,
        startedAt: 1_000,
      }
    }
    envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
    await writeFile(file, JSON.stringify(envelope), 'utf8')

    const fake = fakeRuntime()
    const live = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      metrics,
      runtime: { runtime: () => fake.runtime as never, agent: () => undefined },
    })
    cleanups.push(() => live.dispose())
    await Promise.all([
      live.observeRuntime(dir, {
        childId: 'child-1',
        runId: 'run-1',
        parentSessionId: 'session-1',
        cwd: dir,
        accepted: true,
      }),
      live.observeRuntime(dir, {
        childId: 'child-2',
        runId: 'run-2',
        parentSessionId: 'session-2',
        cwd: dir,
        accepted: true,
      }),
    ])
    const confirmedState = JSON.parse(await readFile(file, 'utf8')) as typeof envelope
    expect(confirmedState.state.assignments['assignment-1']?.attemptState).toBe('confirmed')
    expect(confirmedState.state.assignments['assignment-2']?.attemptState).toBe('confirmed')

    const stopped = await live.stop(
      { sessionId: 'session-3', workspace: dir, repositoryId: dir },
      { executionId: ids[2] as string },
    )
    expect(stopped.ok).toBe(true)
    await live.observeRuntime(dir, {
      childId: 'child-3',
      runId: 'run-3',
      parentSessionId: 'session-3',
      cwd: dir,
      accepted: true,
    })
    const lateState = JSON.parse(await readFile(file, 'utf8')) as typeof envelope
    expect(lateState.state.assignments['assignment-3']?.attemptState).not.toBe('confirmed')
    expect(
      await live.resolveLaneStart({
        workspace: dir,
        sessionId: 'session-3',
        turn: 1,
        checkpointId: 'checkpoint-1-abcdefgh',
        laneId: 'alpha#1',
        kind: 'checkpoint',
        arguments: {},
      }),
    ).toBeUndefined()

    for (const index of [0, 1]) {
      expect(
        metrics.recordAssessment({
          assessmentId: `assessment-${String(index)}`,
          executionId: ids[index] as string,
          workspace: dir,
          triggers: [
            { triggerId: `trigger-${String(index)}`, kind: 'turn_close', observedAt: 1_000 },
          ],
          validatedAt: 2_000,
          route: 'flash',
          usage: [{ inputTokens: 10 + index, outputTokens: 5 + index }],
          examined: 1,
          outstanding: 0,
        }),
      ).toBe(true)
    }
    const projection = (await live.projection(dir)) as unknown as {
      executions: {
        items: Array<{
          executionId: string
          assessments: { usage: { events: { runs: number; inputTokens: number } } }
        }>
      }
    }
    const first = projection.executions.items.find((item) => item.executionId === ids[0])
    const second = projection.executions.items.find((item) => item.executionId === ids[1])
    expect(first?.assessments.usage.events.inputTokens).toBe(10)
    expect(second?.assessments.usage.events.inputTokens).toBe(11)
  }, 60_000)

  it('rejects stale assignment evidence and records a cwd-less subagent exit', async () => {
    const dir = await workspace()
    const writer = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => writer.dispose())
    const intake = await writer.recordOwnerEvent({
      eventId: 'event-stale-exit',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    interface Envelope {
      version: 1
      state: {
        executions: Record<
          string,
          { state: string; generation: number; lanes: Array<Record<string, unknown>> }
        >
        assignments: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    const read = async (): Promise<Envelope> => JSON.parse(await readFile(file, 'utf8')) as Envelope
    const write = async (envelope: Envelope): Promise<void> => {
      envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
      await writeFile(file, JSON.stringify(envelope), 'utf8')
    }
    const envelope = await read()
    const execution = envelope.state.executions[intake.executionId]
    const lane = execution?.lanes[0]
    expect(execution).toBeDefined()
    expect(lane).toBeDefined()
    if (execution === undefined || lane === undefined) return
    execution.state = 'running'
    lane.state = 'running'
    lane.worktree = dir
    const fingerprint = String(lane.fingerprint)
    const assignmentId = 'assignment-exit'
    envelope.state.assignments[assignmentId] = {
      assignmentId,
      executionId: intake.executionId,
      laneId: lane.id,
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'session-owner',
      childId: 'child-exit',
      runId: 'run-exit',
      root: dir,
      fingerprint,
      tag: `lane-tag: ${String(lane.id)}`,
      generation: execution.generation,
      startedAt: 100,
      confirmedAt: 120,
      owner: 'session-owner',
      scope: lane.paths,
      metadata: {
        mode: 'write',
        owner: 'session-owner',
        scope: lane.paths,
        checkpointId: 'checkpoint-1-abcdefgh',
        originTurn: 1,
      },
    }
    await write(envelope)
    const fake = fakeRuntime()
    const live = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: { runtime: () => fake.runtime as never, agent: () => undefined },
    })
    cleanups.push(() => live.dispose())
    const resolution = {
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      laneId: String(lane.id),
      kind: 'plan' as const,
      change: 'alpha',
      n: 1,
      arguments: {},
    }
    lane.fingerprint = 'fingerprint-changed'
    await write(envelope)
    const staleContext = await live.checkpointContext(dir, 'session-owner', 5_000)
    expect(staleContext?.snapshot?.live).toEqual([])
    expect(await live.resolveLaneStart(resolution)).toBeUndefined()

    lane.fingerprint = fingerprint
    await write(envelope)
    await live.observeRuntime(dir, {
      childId: 'child-exit',
      runId: 'run-exit',
      parentSessionId: 'session-owner',
      exited: true,
      stopReason: 'completed',
    })
    const after = await read()
    expect(after.state.assignments[assignmentId]?.attemptState).toBe('exited')
    const exitedContext = await live.checkpointContext(dir, 'session-owner', 5_000)
    expect(exitedContext?.snapshot?.live).toEqual([])
    expect(await live.resolveLaneStart(resolution)).toBeUndefined()
  })

  it('persists the assignment intent before activation and does not duplicate a restored snapshot', async () => {
    const dir = await gitWorkspace()
    let activated: Record<string, unknown> | undefined
    let starts = 0
    const resident = new Map<string, Record<string, unknown>>()
    const runtime = {
      manager: { resident, materializations: new Set<unknown>() },
      config: { maxActiveSubagents: { get: () => 8 } },
      getProvider: () => ({ name: 'spawn' }),
      async startActivation(spec: { parent: { id: string } }) {
        starts += 1
        const childId = 'child-durable'
        const runId = 'run-durable'
        const raw = JSON.parse(
          await readFile(
            join(dir, '.git', 'dsh-studio', 'execution', 'workflows-state.json'),
            'utf8',
          ),
        ) as { state: Record<string, unknown> }
        activated = structuredClone(raw.state)
        resident.set(childId, {
          childId,
          runId,
          provider: 'spawn',
          root: { id: spec.parent.id },
          accepted: true,
          kind: 'local',
        })
        return {
          childId,
          messageId: 'message-durable',
          result: Promise.resolve({ stopReason: 'completed' }),
          dispose: async () => {
            resident.delete(childId)
          },
        }
      },
    }
    const rootAgent = {
      id: 'session-owner',
      session: { id: 'session-owner', header: { origin: 'root', cwd: dir } },
      ctx: { on: () => () => {} },
    }
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: { runtime: () => runtime as never, agent: () => rootAgent as never },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-durable-intent',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(starts).toBe(1)
    const snapshot = activated as
      | {
          assignments?: Record<string, { laneId: string; attemptState: string }>
        }
      | undefined
    const recorded = Object.values(snapshot?.assignments ?? {}).find(
      (attempt) => attempt.laneId === 'alpha#1',
    )
    expect(recorded).toBeDefined()
    expect(['intent', 'submitted']).toContain(recorded?.attemptState)
    const file = join(dir, '.git', 'dsh-studio', 'execution', 'workflows-state.json')
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        state: snapshot,
        signature: AUTH.sign(STATE_DOMAIN, snapshot),
      }),
      'utf8',
    )
    const restarted = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: { runtime: () => runtime as never, agent: () => rootAgent as never },
    })
    cleanups.push(() => restarted.dispose())
    await restarted.recordRecovery(dir, 'session-owner')
    await restarted.reconcileNow(dir)
    expect(starts).toBe(1)
  }, 60_000)

  it('refuses managed completion for pending handoffs and missing authorized outcomes', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-completion',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
      completion: 'implement',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    interface Envelope {
      version: 1
      state: {
        executions: Record<
          string,
          {
            state: string
            generation: number
            assessmentsDue: unknown[]
            lanes: Array<{ id: string; state: string; fingerprint: string }>
            units: Array<{ id: string }>
          }
        >
        assignments: Record<string, Record<string, unknown>>
        leadObligations?: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    const envelope = JSON.parse(await readFile(file, 'utf8')) as Envelope
    const execution = envelope.state.executions[intake.executionId]
    expect(execution).toBeDefined()
    if (execution === undefined) return
    const write = async (): Promise<void> => {
      envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
      await writeFile(file, JSON.stringify(envelope), 'utf8')
    }
    execution.state = 'running'
    execution.assessmentsDue = []
    for (const lane of execution.lanes) {
      lane.state = 'completed'
      envelope.state.assignments[`done-${lane.id}`] = {
        assignmentId: `done-${lane.id}`,
        executionId: intake.executionId,
        laneId: lane.id,
        kind: 'activation',
        attemptState: 'exited',
        parentSessionId: 'session-owner',
        childId: `child-${lane.id}`,
        runId: `run-${lane.id}`,
        root: dir,
        fingerprint: lane.fingerprint,
        tag: `lane-tag: ${lane.id}`,
        generation: execution.generation,
        startedAt: 100,
        confirmedAt: 120,
        endedAt: 200,
      }
    }
    const obligationId = `${intake.executionId}:worker_end:done-alpha#1`
    envelope.state.leadObligations = {
      [obligationId]: {
        obligationId,
        executionId: intake.executionId,
        rootSessionId: 'session-owner',
        workspace: dir,
        laneId: 'alpha#1',
        kind: 'worker_completion',
        state: 'pending',
        attempts: 0,
        maxAttempts: 3,
        generation: execution.generation,
        createdAt: 1,
        updatedAt: 1,
      },
    }
    await write()
    const request = {
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-done',
      outcome: 'done' as const,
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    }
    const pendingHandoff = await manager.completionRefusal(request)
    expect(pendingHandoff).toContain('managed completion refused')
    expect(pendingHandoff).toContain('handoff')
    const goalRefusal = await goalCompletionRefusal({
      workspace: dir,
      definitions: [],
      exec: { name: 'update_goal', arguments: { action: 'complete' } },
      involved: async () => new Set(),
      managedCompletion: async () => manager.completionRefusal(request),
    })
    expect(goalRefusal).toContain('managed completion refused')

    for (const [id, obligation] of Object.entries(envelope.state.leadObligations)) {
      if (id === obligationId)
        envelope.state.leadObligations[id] = { ...obligation, state: 'delivered' }
    }
    execution.units = execution.units.filter((unit) => unit.id !== 'beta')
    execution.lanes = execution.lanes.filter((lane) => !lane.id.startsWith('beta'))
    await write()
    const missingOutcome = await manager.completionRefusal(request)
    expect(missingOutcome).toContain('managed completion refused')
    expect(missingOutcome).toContain('beta')
  })

  it('authorizes the same plan for a different goal as a separate linked execution', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const first = await manager.recordOwnerEvent({
      eventId: 'event-goal-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      goalEpoch: 'goal-1:epoch-1',
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    const second = await manager.recordOwnerEvent({
      eventId: 'event-goal-2',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 2,
      goalEpoch: 'goal-2:epoch-1',
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(first.status).toBe('authorized')
    expect(second.status).toBe('authorized')
    if (first.status !== 'authorized' || second.status !== 'authorized') return
    expect(second.executionId).not.toBe(first.executionId)
    expect(first.authorization.goalEpoch).toBe('goal-1:epoch-1')
    expect(second.authorization.goalEpoch).toBe('goal-2:epoch-1')
    const refusal = await manager.completionRefusal({
      workspace: dir,
      sessionId: 'session-owner',
      turn: 2,
      checkpointId: 'checkpoint-2-abcdefgh',
      callId: 'call-goal-2',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
      goalEpoch: 'goal-2:epoch-1',
    })
    expect(refusal).toContain('managed completion refused')
  })

  it('exposes execution children and verified dependencies in checkpointContext', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-children',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    interface Envelope {
      version: 1
      state: {
        executions: Record<
          string,
          {
            state: string
            generation: number
            lanes: Array<Record<string, unknown>>
          }
        >
        assignments: Record<string, Record<string, unknown>>
        lanes: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    const envelope = JSON.parse(await readFile(file, 'utf8')) as Envelope
    const execution = envelope.state.executions[intake.executionId]
    const parent = execution?.lanes[0]
    expect(execution).toBeDefined()
    expect(parent).toBeDefined()
    if (execution === undefined || parent === undefined) return
    const child = (childId: string, state: string) => ({
      id: childId,
      executionId: intake.executionId,
      unitId: parent.unitId,
      kind: 'child',
      state,
      owner: 'session-owner',
      taskCoverage: ['task-1'],
      paths: ['packages/alpha/'],
      mode: 'write',
      dependencies: [],
      fingerprint: `fp-${childId}`,
      worktree: dir,
      child: {
        childId,
        parentPlanKey: parent.id,
        parentHeadingFingerprint: 'heading-fp',
        partitionRevision: 1,
        taskIds: ['task-1'],
        deliverableSubsets: [childId],
        paths: ['packages/alpha/'],
        mode: 'write',
        fingerprint: `fp-${childId}`,
      },
    })
    const childA = child('alpha-child-a', 'running')
    const childB = child('alpha-child-b', 'planned')
    execution.state = 'running'
    parent.state = 'running'
    execution.lanes = [parent, childA, childB]
    envelope.state.lanes[`${intake.executionId}\u0000alpha-child-a`] = childA
    envelope.state.lanes[`${intake.executionId}\u0000alpha-child-b`] = childB
    envelope.state.assignments['child-assignment'] = {
      assignmentId: 'child-assignment',
      executionId: intake.executionId,
      laneId: 'alpha-child-a',
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'session-owner',
      childId: 'child-a',
      runId: 'run-a',
      root: dir,
      fingerprint: 'fp-alpha-child-a',
      tag: `lane-tag: ${String(parent.id)}`,
      generation: execution.generation,
      startedAt: 100,
      confirmedAt: 120,
      metadata: {
        mode: 'write',
        owner: 'session-owner',
        scope: ['packages/alpha/'],
        checkpointId: 'checkpoint-1-abcdefgh',
        originTurn: 1,
        childId: 'alpha-child-a',
      },
    }
    envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
    await writeFile(file, JSON.stringify(envelope), 'utf8')
    const context = await manager.checkpointContext(dir, 'session-owner', 5_000)
    expect(context?.lanes?.map((lane) => lane.id)).toEqual([
      String(parent.id),
      'alpha-child-a',
      'alpha-child-b',
    ])
    expect(context?.children?.map((entry) => entry.childId)).toEqual([
      'alpha-child-a',
      'alpha-child-b',
    ])
    expect(context?.snapshot?.live).toContainEqual(
      expect.objectContaining({ laneId: 'alpha-child-a', childId: 'alpha-child-a' }),
    )
  })

  it('refuses remedy lineage when the started lane fingerprint differs from the original declaration', async () => {
    const dir = await workspace()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-remedy',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    interface Envelope {
      version: 1
      state: {
        executions: Record<
          string,
          {
            state: string
            generation: number
            scopeRevision: number
            maxWriteLanes: number
            writingLimit: number
            lanes: Array<Record<string, unknown>>
          }
        >
        assignments: Record<string, Record<string, unknown>>
        waits: Record<string, Record<string, unknown>>
        lanes: Record<string, Record<string, unknown>>
      }
      signature: string
    }
    const read = async (): Promise<Envelope> => JSON.parse(await readFile(file, 'utf8')) as Envelope
    const write = async (envelope: Envelope): Promise<void> => {
      envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
      await writeFile(file, JSON.stringify(envelope), 'utf8')
    }
    const envelope = await read()
    const execution = envelope.state.executions[intake.executionId]
    const alphaLane = execution?.lanes.find((lane) => lane.id === 'alpha#1')
    const betaLane = execution?.lanes.find((lane) => lane.id === 'beta#1')
    expect(execution).toBeDefined()
    expect(alphaLane).toBeDefined()
    expect(betaLane).toBeDefined()
    if (execution === undefined || alphaLane === undefined || betaLane === undefined) return
    execution.state = 'running'
    execution.maxWriteLanes = 1
    execution.writingLimit = 1
    const alphaFingerprint = String(alphaLane.fingerprint)
    const betaFingerprint = String(betaLane.fingerprint)
    alphaLane.state = 'running'
    alphaLane.paths = ['packages/alpha/']
    alphaLane.worktree = dir
    betaLane.state = 'capacity_wait'
    betaLane.paths = ['packages/beta/']
    betaLane.worktree = `${dir}-wt-beta`
    betaLane.fingerprint = betaFingerprint
    envelope.state.assignments['assignment-1'] = {
      assignmentId: 'assignment-1',
      executionId: intake.executionId,
      laneId: 'alpha#1',
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'session-owner',
      childId: 'child-a',
      runId: 'run-a',
      root: dir,
      fingerprint: alphaFingerprint,
      tag: 'lane-tag: alpha#1',
      generation: execution.generation,
      startedAt: 100,
      confirmedAt: 120,
      owner: 'session-owner',
      scope: ['packages/alpha/'],
      metadata: {
        mode: 'write',
        owner: 'session-owner',
        scope: ['packages/alpha/'],
        checkpointId: 'checkpoint-1-abcdefgh',
        originTurn: 1,
      },
    }
    envelope.state.waits[`${intake.executionId}\u0000beta#1`] = {
      laneId: 'beta#1',
      executionId: intake.executionId,
      scopeRevision: execution.scopeRevision,
      ownerSessionId: 'session-owner',
      workspaceId: dir,
      fingerprint: betaFingerprint,
      mode: 'write',
      requiredResource: 'writing',
      effectiveLimit: 1,
      occupyingReservationIds: ['assignment-1'],
      firstWaitingAt: 1_000,
      releaseCondition: 'a writing reservation is released below the repository limit 1',
    }
    await write(envelope)
    await manager.recordHostObservation(dir, 'session-owner', 'call-10', 10, {
      kind: 'checkpoint',
    })
    await manager.recordHostObservation(dir, 'session-owner', 'call-11', 11, {
      kind: 'worker_start',
      arguments: { description: 'lane-tag: beta#1' },
    })
    await manager.recordHostObservation(dir, 'session-owner', 'call-12', 12, {
      kind: 'checkpoint',
    })
    const request = {
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-10',
      outcome: 'continue' as const,
      arguments: {
        outcome: 'continue',
        bottleneck: {
          id: 'bottleneck-1',
          action: 'worker_start',
          blockingLanes: ['beta#1'],
        },
      },
      legacyAutomation: false,
      now: 5_000,
    }
    await manager.prepareCheckpoint(request)
    const second = await read()
    const secondExecution = second.state.executions[intake.executionId]
    const secondAlpha = secondExecution?.lanes.find((lane) => lane.id === 'alpha#1')
    const secondBeta = secondExecution?.lanes.find((lane) => lane.id === 'beta#1')
    expect(secondExecution).toBeDefined()
    if (secondExecution === undefined || secondAlpha === undefined || secondBeta === undefined) {
      return
    }
    secondAlpha.state = 'completed'
    second.state.assignments['assignment-1'] = {
      ...(second.state.assignments['assignment-1'] ?? {}),
      attemptState: 'exited',
      endedAt: 6_000,
    }
    delete second.state.waits[`${intake.executionId}\u0000beta#1`]
    secondBeta.state = 'running'
    secondBeta.fingerprint = 'fp-beta-changed'
    second.state.assignments['assignment-2'] = {
      assignmentId: 'assignment-2',
      executionId: intake.executionId,
      laneId: 'beta#1',
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'session-owner',
      childId: 'child-b',
      runId: 'run-b',
      root: `${dir}-wt-beta`,
      fingerprint: 'fp-beta-changed',
      tag: 'lane-tag: beta#1',
      generation: secondExecution.generation,
      startedAt: 9_000,
      confirmedAt: 9_100,
      hostStartSequence: 11,
      owner: 'session-owner',
      scope: ['packages/beta/'],
      metadata: {
        mode: 'write',
        owner: 'session-owner',
        scope: ['packages/beta/'],
        checkpointId: 'checkpoint-1-abcdefgh',
        originTurn: 1,
      },
    }
    await write(second)
    const changed = await manager.prepareCheckpoint({
      ...request,
      callId: 'call-12',
      previousRecord: { callId: 'call-10', managedDigest: 'a'.repeat(64) },
      now: 12_000,
    })
    expect(changed?.remedyLineage).toBeUndefined()

    secondBeta.fingerprint = 'fp-beta-changed'
    const matchedAttempt = second.state.assignments['assignment-2'] as Record<string, unknown>
    matchedAttempt.fingerprint = 'fp-beta-changed'
    await write(second)
    const changedAgain = await manager.prepareCheckpoint({
      ...request,
      callId: 'call-12',
      previousRecord: { callId: 'call-10', managedDigest: 'a'.repeat(64) },
      now: 12_000,
    })
    expect(changedAgain?.remedyLineage).toBeUndefined()
    // A start whose own fingerprint matches the original declaration still earns lineage.
    const matched = await read()
    const matchedExecution = matched.state.executions[intake.executionId]
    const matchedBeta = matchedExecution?.lanes.find((lane) => lane.id === 'beta#1')
    if (matchedExecution === undefined || matchedBeta === undefined) return
    matchedBeta.fingerprint = betaFingerprint
    const matchedAssignment = matched.state.assignments['assignment-2'] as Record<string, unknown>
    matchedAssignment.fingerprint = betaFingerprint
    await write(matched)
    const lineage = await manager.prepareCheckpoint({
      ...request,
      callId: 'call-12',
      previousRecord: { callId: 'call-10', managedDigest: 'a'.repeat(64) },
      now: 12_000,
    })
    expect(lineage?.remedyLineage).toMatchObject({
      originalCallId: 'call-10',
      confirmedAttemptId: 'assignment-2',
      targetFingerprint: betaFingerprint,
    })
  })

  it('keeps assessment usage isolated between workspaces sharing one metrics instance', async () => {
    const alphaDir = await workspace()
    const betaDir = await workspace()
    const metrics = new ExecutionMetrics()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      metrics,
    })
    cleanups.push(() => manager.dispose())
    const alpha = await manager.recordOwnerEvent({
      eventId: 'event-alpha-metrics',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-alpha',
      originTurn: 1,
      workspaceId: alphaDir,
      repositoryId: alphaDir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    const beta = await manager.recordOwnerEvent({
      eventId: 'event-beta-metrics',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-beta',
      originTurn: 1,
      workspaceId: betaDir,
      repositoryId: betaDir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(alpha.status).toBe('authorized')
    expect(beta.status).toBe('authorized')
    if (alpha.status !== 'authorized' || beta.status !== 'authorized') return
    const record = (
      workspace: string,
      executionId: string,
      assessmentId: string,
      inputTokens: number,
    ): boolean =>
      metrics.recordAssessment({
        assessmentId,
        executionId,
        workspace,
        triggers: [
          { triggerId: `trigger-${assessmentId}`, kind: 'goal_change', observedAt: 1_000 },
        ],
        validatedAt: 2_000,
        route: 'spawn:deepseek-flash',
        usage: [{ inputTokens, outputTokens: 1 }],
        examined: 1,
        outstanding: 0,
      })
    expect(record(alphaDir, alpha.executionId, 'alpha-1', 10)).toBe(true)
    expect(record(betaDir, beta.executionId, 'beta-1', 99)).toBe(true)
    const viewUsage = async (
      workspace: string,
      executionId: string,
    ): Promise<number | undefined> => {
      const projection = (await manager.projection(workspace)) as unknown as {
        executions: {
          items: Array<{
            executionId: string
            assessments: { usage: { events: { inputTokens: number | null } } }
          }>
        }
      }
      return (
        projection.executions.items.find((item) => item.executionId === executionId)?.assessments
          .usage.events.inputTokens ?? undefined
      )
    }
    expect(await viewUsage(alphaDir, alpha.executionId)).toBe(10)
    expect(await viewUsage(betaDir, beta.executionId)).toBe(99)
    expect(record(betaDir, beta.executionId, 'beta-2', 50)).toBe(true)
    expect(await viewUsage(alphaDir, alpha.executionId)).toBe(10)
    expect(await viewUsage(betaDir, beta.executionId)).toBe(149)
  })

  it('serializes lead delivery with an accepted stop and revokes a delivered message', async () => {
    const dir = await workspace()
    const writer = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => writer.dispose())
    const intake = await writer.recordOwnerEvent({
      eventId: 'event-lead-race',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    interface Envelope {
      version: 1
      state: {
        executions: Record<
          string,
          { state: string; generation: number; lanes: Array<Record<string, unknown>> }
        >
        assignments: Record<string, Record<string, unknown>>
        stopped?: Record<string, unknown>
      }
      signature: string
    }
    const envelope = JSON.parse(await readFile(file, 'utf8')) as Envelope
    const execution = envelope.state.executions[intake.executionId]
    const lane = execution?.lanes[0]
    expect(execution).toBeDefined()
    expect(lane).toBeDefined()
    if (execution === undefined || lane === undefined) return
    execution.state = 'running'
    lane.state = 'running'
    lane.worktree = dir
    envelope.state.assignments['assignment-a'] = {
      assignmentId: 'assignment-a',
      executionId: intake.executionId,
      laneId: lane.id,
      kind: 'activation',
      attemptState: 'exited',
      parentSessionId: 'session-owner',
      childId: 'child-a',
      runId: 'run-a',
      root: dir,
      fingerprint: lane.fingerprint,
      tag: `lane-tag: ${String(lane.id)}`,
      generation: execution.generation,
      startedAt: 1,
      confirmedAt: 2,
      endedAt: 3,
    }
    envelope.signature = AUTH.sign(STATE_DOMAIN, envelope.state)
    await writeFile(file, JSON.stringify(envelope), 'utf8')
    const steered: Array<{ id: string }> = []
    const removed: string[] = []
    const agent = {
      id: 'session-owner',
      status: 'idle',
      steer: (message: { id: string }) => {
        steered.push(message)
      },
      inbox: {
        remove: (id: string) => {
          removed.push(id)
          return true
        },
      },
    }
    let releaseGate: () => void = () => {}
    const gate = new Promise<void>((resolveWait) => {
      releaseGate = resolveWait
    })
    let gateReached: () => void = () => {}
    const reached = new Promise<void>((resolveWait) => {
      gateReached = resolveWait
    })
    let checks = 0
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: {
        runtime: () => undefined,
        agent: (id) => (id === 'session-owner' ? (agent as never) : undefined),
      },
      continuationAllowed: async () => {
        checks += 1
        if (checks === 2) {
          gateReached()
          await gate
        }
        return true
      },
    })
    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      runtime: {
        runtime: () => undefined,
        agent: (id) => (id === 'session-owner' ? (agent as never) : undefined),
      },
    })
    cleanups.push(
      () => first.dispose(),
      () => second.dispose(),
    )
    const delivery = first.deliverLeadReturns(dir)
    await reached
    const stopPromise = second.stop(
      { sessionId: 'session-owner', workspace: dir, repositoryId: dir },
      { executionId: intake.executionId },
    )
    releaseGate()
    await delivery
    const stopped = await stopPromise
    expect(stopped.ok).toBe(true)
    expect(steered).toHaveLength(1)
    expect(removed).toContain(steered[0]?.id)
    const after = JSON.parse(await readFile(file, 'utf8')) as Envelope
    expect(after.state.stopped?.[intake.executionId]).toBeDefined()
    const status = await second.status(
      { sessionId: 'session-owner', workspace: dir, repositoryId: dir },
      { executionId: intake.executionId },
    )
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.state).toBe('stopped')
  })
})

describe('Change Lead ownership lifecycle', () => {
  async function leadRepository(): Promise<{
    readonly container: string
    readonly repo: string
    readonly base: string
  }> {
    const container = await workspace()
    const repo = join(container, 'repo')
    await mkdir(repo, { recursive: true })
    await runGit('git', ['init', '-b', 'main'], { cwd: repo })
    await runGit('git', ['config', 'user.email', 'test@example.test'], { cwd: repo })
    await runGit('git', ['config', 'user.name', 'Test'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), 'change lead fixture\n', 'utf8')
    await runGit('git', ['add', 'README.md'], { cwd: repo })
    await runGit('git', ['commit', '-m', 'fixture'], { cwd: repo })
    const base = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    return { container, repo, base }
  }

  async function leadWorkspace(
    manager: ReturnType<typeof createContinuousExecutionManager>,
    repo: string,
    change: string,
  ): Promise<string> {
    return (await manager.getChangeLead(repo, change))?.canonicalWorkspace ?? repo
  }
  const leadResolver: ScopeResolver = {
    activeChanges: () => ['alpha', 'beta', 'gamma'],
    readChange: (_workspace, change) => ({
      tasks: [{ id: `${change}-1`, text: `${change} task` }],
      paths: [`src/${change}/**`],
    }),
  }

  it('establishes concurrent assignments, reuses canonical workspaces and refuses conflicts and stale generations', async () => {
    const { container, repo, base } = await leadRepository()
    const clock = 10_000
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => clock,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'lead-event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return

    const [alpha, beta] = await Promise.all([
      manager.assignChangeLead(repo, {
        rootSessionId: 'session-owner',
        rootExecutionId: intake.executionId,
        change: 'alpha',
        baseRevision: base,
        leadSessionId: 'lead-alpha',
        writing: true,
      }),
      manager.assignChangeLead(repo, {
        rootSessionId: 'session-owner',
        rootExecutionId: intake.executionId,
        change: 'beta',
        baseRevision: base,
        leadSessionId: 'lead-beta',
        writing: false,
      }),
    ])
    expect(alpha.ok).toBe(true)
    expect(beta.ok).toBe(true)
    if (!alpha.ok || !beta.ok) return
    expect(alpha.assignment.branch).toBe('change/alpha')
    expect(beta.assignment.branch).toBe('change/beta')
    expect(alpha.assignment.canonicalWorkspace).not.toBe(beta.assignment.canonicalWorkspace)
    expect(alpha.created).toBe(true)
    expect(beta.created).toBe(true)
    expect(alpha.assignment.generation).toBe(1)
    expect(existsSync(alpha.assignment.canonicalWorkspace)).toBe(true)
    expect(existsSync(beta.assignment.canonicalWorkspace)).toBe(true)
    const branches = (
      await runGit('git', ['branch', '--list', 'change/alpha', 'change/beta'], { cwd: repo })
    ).stdout
    expect(branches).toContain('change/alpha')
    expect(branches).toContain('change/beta')

    const reused = await manager.assignChangeLead(repo, {
      rootSessionId: 'session-owner',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      baseRevision: base,
      leadSessionId: 'lead-alpha',
    })
    expect(reused).toMatchObject({
      ok: true,
      reused: true,
      created: false,
      assignment: { assignmentId: alpha.assignment.assignmentId, generation: 1 },
    })

    const conflicting = await manager.assignChangeLead(repo, {
      rootSessionId: 'session-owner',
      rootExecutionId: intake.executionId,
      change: 'gamma',
      baseRevision: base,
      worktree: alpha.assignment.canonicalWorkspace,
      leadSessionId: 'lead-gamma',
    })
    expect(conflicting).toMatchObject({
      ok: false,
      code: 'ASSIGNMENT_CONFLICT',
      existingAssignment: { change: 'alpha' },
    })

    const secondRoot = await manager.recordOwnerEvent({
      eventId: 'lead-event-2',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-other',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(secondRoot.status).toBe('authorized')
    if (secondRoot.status !== 'authorized') return
    const duplicate = await manager.assignChangeLead(repo, {
      rootSessionId: 'session-other',
      rootExecutionId: secondRoot.executionId,
      change: 'alpha',
      baseRevision: base,
      leadSessionId: 'lead-alpha-other',
    })
    expect(duplicate).toMatchObject({ ok: false, code: 'ASSIGNMENT_CONFLICT' })

    const tooEarly = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-2',
      confirmedInactiveSessions: [],
      now: 11_000,
    })
    expect(tooEarly).toMatchObject({ ok: false, code: 'SESSION_STILL_ACTIVE' })
    const stale = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 0,
      leadSessionId: 'lead-alpha-2',
      confirmedInactiveSessions: ['lead-alpha'],
    })
    expect(stale).toMatchObject({ ok: false, code: 'STALE_GENERATION' })
    const replaced = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-2',
      confirmedInactiveSessions: ['lead-alpha'],
      now: 12_000,
    })
    expect(replaced).toMatchObject({
      ok: true,
      previousGeneration: 1,
      assignment: {
        assignmentId: alpha.assignment.assignmentId,
        generation: 2,
        leadSessionId: 'lead-alpha-2',
        canonicalWorkspace: alpha.assignment.canonicalWorkspace,
      },
    })
    if (!replaced.ok) return
    expect(
      authorizeChangeLeadOperation(replaced.assignment, {
        change: 'alpha',
        workspace: alpha.assignment.canonicalWorkspace,
        generation: 1,
        operation: 'task_tick',
      }),
    ).toMatchObject({ allowed: false, code: 'STALE_GENERATION' })

    const stillActive = await manager.releaseChangeLead(repo, {
      change: 'alpha',
      generation: 2,
      confirmedInactiveSessions: [],
      preservedObligations: ['review:spec'],
    })
    expect(stillActive).toMatchObject({ ok: false, code: 'SESSION_STILL_ACTIVE' })
    const released = await manager.releaseChangeLead(repo, {
      change: 'alpha',
      generation: 2,
      confirmedInactiveSessions: ['lead-alpha-2'],
      preservedObligations: ['review:spec'],
      now: 13_000,
    })
    expect(released).toMatchObject({
      ok: true,
      assignment: {
        state: 'parked',
        obligations: ['review:spec'],
        canonicalWorkspace: alpha.assignment.canonicalWorkspace,
      },
    })
    if (!released.ok) return
    expect(released.assignment.leadSessionId).toBeUndefined()
    expect(released.assignment.generation).toBe(2)

    const resumed = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 2,
      leadSessionId: 'lead-alpha-3',
      confirmedInactiveSessions: [],
      now: 14_000,
    })
    expect(resumed).toMatchObject({
      ok: true,
      previousGeneration: 2,
      assignment: { generation: 3, state: 'active', leadSessionId: 'lead-alpha-3' },
    })

    const restored = await manager.getChangeLead(repo, 'alpha')
    expect(restored?.generation).toBe(3)
    expect((await manager.listChangeLeads(repo)).map((entry) => entry.change)).toEqual([
      'alpha',
      'beta',
    ])

    const refusal = await manager.completionRefusal({
      workspace: repo,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-1',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    })
    expect(refusal).toContain('managed completion refused')
    expect(refusal).toContain('alpha')
    expect(refusal).toContain('beta')
    // Empty registries remain valid and do not acquire Change Lead fields.
    expect(EMPTY_EXECUTION_REGISTRY.changeLeads).toBeUndefined()
    expect(container).toContain('dsh-execution-manager-')
  })

  it('persists reconciliation and fresh verification obligations when a parent revision moves while preserving independent evidence', async () => {
    const { repo, base } = await leadRepository()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 20_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'reconcile-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const change of ['alpha', 'beta', 'gamma']) {
      const assigned = await manager.assignChangeLead(repo, {
        rootSessionId: 'session-owner',
        rootExecutionId: intake.executionId,
        change,
        baseRevision: base,
        leadSessionId: `lead-${change}`,
      })
      expect(assigned.ok).toBe(true)
    }
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v1',
        now: 21_000,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        baseRevision: base,
        implementationRevision: 'impl-consumer',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-1',
        verificationRevision: 'impl-v1',
        verificationInputDigest: 'digest-1',
        now: 22_000,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        baseRevision: base,
        implementationRevision: 'impl-gamma',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-2',
        verificationRevision: 'impl-gamma',
        verificationInputDigest: 'digest-2',
        now: 22_100,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'ready_for_merge',
        now: 70_250,
      }),
    ).toMatchObject({ ok: false, code: 'READY_FOR_MERGE_UNVERIFIED' })

    const file = join((await executionCoordinationPaths(repo)).directory, 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      readonly version: 1
      readonly state: ExecutionRegistryState
      readonly signature: string
    }
    const persist = async (state: ExecutionRegistryState): Promise<void> => {
      await writeFile(
        file,
        `${JSON.stringify({ version: 1, state, signature: AUTH.sign(STATE_DOMAIN, state) })}\n`,
        'utf8',
      )
    }
    const betaLead = await manager.getChangeLead(repo, 'beta')
    const gammaLead = await manager.getChangeLead(repo, 'gamma')
    expect(betaLead).toBeDefined()
    expect(gammaLead).toBeDefined()
    if (betaLead === undefined || gammaLead === undefined) return
    const passedBatch = (
      batchId: string,
      change: string,
      lead: NonNullable<typeof betaLead>,
      obligations: readonly string[],
      verificationInputs: Readonly<Record<string, string>>,
    ) => {
      const candidate = {
        change,
        workspace: lead.canonicalWorkspace,
        branch: lead.branch,
        head: lead.delivery.implementationRevision ?? 'impl-gamma',
        obligations,
        verificationInputs,
      }
      const targetBaseHead = base
      const frozenRevision = `frozen-${batchId}`
      return {
        batchId,
        targetBaseRef: 'main',
        targetBaseHead,
        candidates: [candidate],
        frozenRevision,
        status: 'passed' as const,
        gateRequests: 1,
        createdAt: 1,
        updatedAt: 1,
        verification: {
          exitCode: 0,
          verifiedRevision: frozenRevision,
          verifiedBaseHead: targetBaseHead,
          verifiedHeads: { [change]: candidate.head },
          coveredInputDigest: computeIntegrationBatchDigest({
            baseHead: targetBaseHead,
            candidates: [candidate],
          }),
          checkedAt: 1,
        },
      }
    }
    const batch3 = passedBatch(
      'batch-3',
      'beta',
      betaLead,
      ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
      { 'alpha:implementation': 'impl-v2' },
    )
    const batch4 = passedBatch(
      'batch-4',
      'beta',
      betaLead,
      ['reconcile:alpha@impl-v3', 'reverify:alpha@impl-v3'],
      { 'alpha:implementation': 'impl-v3' },
    )
    const withDependency: ExecutionRegistryState = {
      ...envelope.state,
      integrationBatches: { 'batch-3': batch3, 'batch-4': batch4 },
      changeDependencies: {
        'beta->alpha': {
          id: 'beta->alpha',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v1',
        },
      },
    }
    await writeFile(
      file,
      `${JSON.stringify({
        version: 1,
        state: withDependency,
        signature: AUTH.sign(STATE_DOMAIN, withDependency),
      })}\n`,
      'utf8',
    )

    const moved = await manager.updateChangeLeadDelivery(
      await leadWorkspace(manager, repo, 'alpha'),
      {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v2',
        now: 23_000,
      },
    )
    expect(moved).toMatchObject({ ok: true })
    const beta = await manager.getChangeLead(repo, 'beta')
    const gamma = await manager.getChangeLead(repo, 'gamma')
    expect(beta?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    )
    expect(beta?.delivery.outstanding).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    )
    expect(beta?.delivery).toMatchObject({ milestone: 'implementing' })
    expect(beta?.delivery.verificationBatchId).toBeUndefined()
    expect(beta?.delivery.verificationRevision).toBeUndefined()
    expect(beta?.delivery.verificationInputDigest).toBeUndefined()
    expect(gamma).toMatchObject({
      obligations: [],
      delivery: {
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-2',
        verificationRevision: 'impl-gamma',
        verificationInputDigest: 'digest-2',
      },
    })

    const stale = await manager.updateChangeLeadDelivery(
      await leadWorkspace(manager, repo, 'beta'),
      {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-3',
        verificationRevision: 'impl-v2',
        verificationInputDigest: 'digest-3',
        now: 23_500,
      },
    )
    expect(stale).toMatchObject({ ok: false, code: 'RECONCILIATION_REQUIRED' })
    expect(
      (await manager.getChangeLead(repo, 'beta'))?.delivery.verificationBatchId,
    ).toBeUndefined()

    const refreshed = await manager.updateChangeLeadDelivery(
      await leadWorkspace(manager, repo, 'beta'),
      {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-3',
        verificationRevision: 'impl-v2',
        verificationInputDigest: 'digest-3',
        obligations: [],
        outstanding: [],
        completedOperations: ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
        now: 24_000,
      },
    )
    expect(refreshed).toMatchObject({ ok: true })
    const confirmed = await manager.getChangeLead(repo, 'beta')
    expect(confirmed).toMatchObject({
      obligations: [],
      delivery: {
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-3',
        verificationRevision: batch3.verification.verifiedRevision,
        verificationInputDigest: batch3.verification.coveredInputDigest,
        outstanding: [],
      },
    })
    expect((await manager.snapshotState(repo)).changeDependencies?.['beta->alpha']).toMatchObject({
      requiredRevision: 'impl-v2',
      appliedRevision: 'impl-v2',
    })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v3',
        now: 24_500,
      }),
    ).toMatchObject({ ok: true })
    const revived = await manager.updateChangeLeadDelivery(
      await leadWorkspace(manager, repo, 'beta'),
      {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-3',
        verificationRevision: 'impl-v2',
        verificationInputDigest: 'digest-3',
        obligations: [],
        outstanding: [],
        completedOperations: ['reconcile:alpha@impl-v3', 'reverify:alpha@impl-v3'],
        now: 25_000,
      },
    )
    expect(revived).toMatchObject({ ok: false, code: 'RECONCILIATION_REQUIRED' })
    const staleAfterRevival = await manager.getChangeLead(repo, 'beta')
    expect(staleAfterRevival?.delivery.verificationBatchId).toBeUndefined()
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-4',
        verificationRevision: 'impl-v3',
        verificationInputDigest: 'digest-4',
        obligations: [],
        outstanding: [],
        completedOperations: ['reconcile:alpha@impl-v3', 'reverify:alpha@impl-v3'],
        now: 26_000,
      }),
    ).toMatchObject({ ok: true })
    expect((await manager.snapshotState(repo)).changeDependencies?.['beta->alpha']).toMatchObject({
      requiredRevision: 'impl-v3',
      appliedRevision: 'impl-v3',
    })

    // Two changed parents are covered by one verified batch with per-input
    // obligations and updated atomically together.
    const withGammaDependencies: ExecutionRegistryState = {
      ...(await manager.snapshotState(repo)),
      changeDependencies: {
        ...((await manager.snapshotState(repo)).changeDependencies ?? {}),
        'gamma->alpha': {
          id: 'gamma->alpha',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v2',
        },
        'gamma->beta': {
          id: 'gamma->beta',
          change: 'gamma',
          predecessor: 'beta',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-consumer',
        },
      },
    }
    await persist(withGammaDependencies)
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v4',
        now: 27_000,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        implementationRevision: 'impl-beta-v2',
        obligations: [],
        outstanding: [],
        now: 27_100,
      }),
    ).toMatchObject({ ok: true })
    const gammaPending = await manager.getChangeLead(repo, 'gamma')
    expect(gammaPending?.obligations).toEqual(
      expect.arrayContaining([
        'reconcile:alpha@impl-v4',
        'reverify:alpha@impl-v4',
        'reconcile:beta@impl-beta-v2',
        'reverify:beta@impl-beta-v2',
      ]),
    )
    const multiBatch = passedBatch(
      'batch-multi',
      'gamma',
      gammaLead,
      [
        'reconcile:alpha@impl-v4',
        'reverify:alpha@impl-v4',
        'reconcile:beta@impl-beta-v2',
        'reverify:beta@impl-beta-v2',
      ],
      { 'alpha:implementation': 'impl-v4', 'beta:implementation': 'impl-beta-v2' },
    )
    const withMulti: ExecutionRegistryState = {
      ...(await manager.snapshotState(repo)),
      integrationBatches: {
        ...((await manager.snapshotState(repo)).integrationBatches ?? {}),
        'batch-multi': multiBatch,
      },
    }
    await persist(withMulti)
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-multi',
        verificationRevision: 'impl-gamma',
        verificationInputDigest: 'digest-multi',
        obligations: [],
        outstanding: [],
        completedOperations: [
          'reconcile:alpha@impl-v4',
          'reverify:alpha@impl-v4',
          'reconcile:beta@impl-beta-v2',
          'reverify:beta@impl-beta-v2',
        ],
        now: 28_000,
      }),
    ).toMatchObject({ ok: true })
    const finalState = await manager.snapshotState(repo)
    expect(finalState.changeDependencies?.['gamma->alpha']?.requiredRevision).toBe('impl-v4')
    expect(finalState.changeDependencies?.['gamma->alpha']?.appliedRevision).toBe('impl-v4')
    expect(finalState.changeDependencies?.['gamma->beta']?.requiredRevision).toBe('impl-beta-v2')
    expect(finalState.changeDependencies?.['gamma->beta']?.appliedRevision).toBe('impl-beta-v2')

    // A passed batch for an earlier completion input cannot be revived after
    // the parent archive revision moves, even with completed operation ids.
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        archivedRevision: 'archive-v1',
        now: 28_500,
      }),
    ).toMatchObject({ ok: true })
    await persist({
      ...(await manager.snapshotState(repo)),
      changeDependencies: {
        ...((await manager.snapshotState(repo)).changeDependencies ?? {}),
        'gamma->alpha-archive': {
          id: 'gamma->alpha-archive',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'completion',
          prerequisite: 'archive and accepted main spec',
          requiredRevision: 'archive-v1',
        },
      },
    })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        archivedRevision: 'archive-v2',
        now: 28_700,
      }),
    ).toMatchObject({ ok: true })
    const oldCompletionBatch = passedBatch(
      'batch-old-archive',
      'gamma',
      gammaLead,
      ['reconcile:alpha@archive-v1', 'reverify:alpha@archive-v1'],
      { 'alpha:completion': 'archive-v1' },
    )
    await persist({
      ...(await manager.snapshotState(repo)),
      integrationBatches: {
        ...((await manager.snapshotState(repo)).integrationBatches ?? {}),
        'batch-old-archive': oldCompletionBatch,
      },
    })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'batch-old-archive',
        verificationRevision: 'archive-v2',
        verificationInputDigest: 'digest-old',
        obligations: [],
        outstanding: [],
        completedOperations: ['reconcile:alpha@archive-v2', 'reverify:alpha@archive-v2'],
        now: 29_000,
      }),
    ).toMatchObject({ ok: false, code: 'RECONCILIATION_REQUIRED' })
  })

  it('refuses managed replacement when the effective runtime limit is unreadable', async () => {
    const { repo, base } = await leadRepository()
    const fake = fakeRuntime()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 50_000,
      runtime: { runtime: () => fake.runtime as never, agent: () => undefined },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'limit-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-limit',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'session-limit',
        rootExecutionId: intake.executionId,
        change: 'alpha',
        baseRevision: base,
        leadSessionId: 'lead-alpha',
      }),
    ).toMatchObject({ ok: true })
    fake.runtime.config.maxActiveSubagents = {
      get: () => {
        throw new Error('limit is unreadable')
      },
    }
    const refused = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-replacement',
      confirmedInactiveSessions: ['lead-alpha'],
      writing: true,
      now: 50_100,
    })
    expect(refused).toMatchObject({ ok: false, code: 'CAPABILITY_UNAVAILABLE' })
    expect(await manager.getChangeLead(repo, 'alpha')).toMatchObject({
      generation: 1,
      leadSessionId: 'lead-alpha',
      writing: false,
    })
    fake.runtime.config.maxActiveSubagents = { get: () => 8 }
    expect(
      await manager.replaceChangeLead(repo, {
        change: 'alpha',
        expectedGeneration: 1,
        leadSessionId: 'lead-alpha-replacement',
        confirmedInactiveSessions: ['lead-alpha'],
        writing: true,
        now: 50_200,
      }),
    ).toMatchObject({ ok: true, previousGeneration: 1 })
  })

  it('refuses managed replacement without mutating the assignment when runtime occupancy tables are unavailable', async () => {
    const { repo, base } = await leadRepository()
    const fake = fakeRuntime()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 55_000,
      runtime: { runtime: () => fake.runtime as never, agent: () => undefined },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'lost-observability-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-observability',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'session-observability',
        rootExecutionId: intake.executionId,
        change: 'alpha',
        baseRevision: base,
        leadSessionId: 'lead-alpha',
      }),
    ).toMatchObject({ ok: true })
    ;(fake.runtime as unknown as { manager?: unknown }).manager = {}
    const refused = await manager.replaceChangeLead(repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-replacement',
      confirmedInactiveSessions: ['lead-alpha'],
      writing: true,
      now: 55_100,
    })
    expect(refused).toMatchObject({ ok: false, code: 'CAPABILITY_UNAVAILABLE' })
    expect(await manager.getChangeLead(repo, 'alpha')).toMatchObject({
      generation: 1,
      leadSessionId: 'lead-alpha',
      writing: false,
    })
  })

  it('delivers combined verification failures to the responsible Change Lead session', async () => {
    const { repo, base } = await leadRepository()
    const fake = fakeRuntime()
    const steered: string[] = []
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 60_000,
      runtime: {
        runtime: () => fake.runtime as never,
        agent: (sessionId) =>
          sessionId === 'lead-alpha'
            ? ({
                status: 'idle',
                steer: (message: { readonly content?: Array<{ readonly text?: string }> }) => {
                  steered.push(message.content?.[0]?.text ?? '')
                },
              } as never)
            : undefined,
      },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'verify-fail-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-verify-fail',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const assigned = await manager.assignChangeLead(repo, {
      rootSessionId: 'session-verify-fail',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      baseRevision: base,
      leadSessionId: 'lead-alpha',
    })
    expect(assigned.ok).toBe(true)
    if (!assigned.ok) return
    await mkdir(join(assigned.assignment.canonicalWorkspace, 'src'), { recursive: true })
    await writeFile(
      join(assigned.assignment.canonicalWorkspace, 'src', 'alpha.ts'),
      'export const alpha = 1\n',
      'utf8',
    )
    await runGit('git', ['add', '-A'], { cwd: assigned.assignment.canonicalWorkspace })
    await runGit('git', ['commit', '-m', 'alpha implementation'], {
      cwd: assigned.assignment.canonicalWorkspace,
    })
    const head = (
      await runGit('git', ['rev-parse', 'HEAD'], {
        cwd: assigned.assignment.canonicalWorkspace,
      })
    ).stdout.trim()
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        milestone: 'prepared_for_verification',
        baseRevision: base,
        implementationRevision: head,
      }),
    ).toMatchObject({ ok: true })
    const queued = await manager.enqueueIntegrationBatches(repo, {
      targetBaseRef: 'main',
      changes: ['alpha'],
      ownerSessionId: 'session-verify-fail',
    })
    expect(queued.ok).toBe(true)
    if (!queued.ok) return
    const batch = queued.batches[0]
    expect(batch).toBeDefined()
    if (batch === undefined) return
    expect(
      await manager.verifyQueuedIntegrationBatch(repo, {
        batchId: batch.batchId,
        ownerSessionId: 'session-verify-fail',
        runGate: async () => ({
          exitCode: 1,
          reason: 'gate failed',
          failedChanges: ['alpha'],
        }),
      }),
    ).toMatchObject({ ok: false, code: 'VERIFICATION_FAILED' })
    const failedLead = await manager.getChangeLead(repo, 'alpha')
    expect(failedLead?.obligations).toEqual(
      expect.arrayContaining([
        `verify-failed:${batch.batchId}:alpha:${batch.frozenRevision}:${batch.targetBaseHead}`,
      ]),
    )
    await manager.deliverLeadReturns(repo)
    const failureMessage = steered.find((message) =>
      message.includes('combined verification failed'),
    )
    expect(failureMessage).toBeDefined()
    expect(failureMessage).toContain('alpha')
    const state = (await manager.snapshotState(repo)) as ExecutionRegistryState & {
      readonly leadObligations?: Readonly<Record<string, { readonly state: string }>>
    }
    expect(
      Object.values(state.leadObligations ?? {}).some(
        (obligation) => obligation.state === 'delivered',
      ),
    ).toBe(true)
  })

  it('re-verifies a reconciled consumer through the normal queue and records the verified result', async () => {
    const { repo, base } = await leadRepository()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 70_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'reverify-cycle',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-reverify',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'gamma'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const change of ['alpha', 'gamma']) {
      expect(
        await manager.assignChangeLead(repo, {
          rootSessionId: 'session-reverify',
          rootExecutionId: intake.executionId,
          change,
          baseRevision: base,
          leadSessionId: `lead-${change}`,
        }),
      ).toMatchObject({ ok: true })
    }
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v1',
        now: 70_100,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        baseRevision: base,
        implementationRevision: base,
        now: 70_200,
      }),
    ).toMatchObject({ ok: true })
    const file = join((await executionCoordinationPaths(repo)).directory, 'workflows-state.json')
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      readonly state: ExecutionRegistryState
    }
    const withDependency: ExecutionRegistryState = {
      ...envelope.state,
      changeDependencies: {
        'gamma->alpha': {
          id: 'gamma->alpha',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v1',
        },
      },
    }
    await writeFile(
      file,
      `${JSON.stringify({
        version: 1,
        state: withDependency,
        signature: AUTH.sign(STATE_DOMAIN, withDependency),
      })}\n`,
      'utf8',
    )
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v2',
        now: 70_300,
      }),
    ).toMatchObject({ ok: true })
    const afterMove = await manager.getChangeLead(repo, 'gamma')
    expect(afterMove?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    )
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'prepared_for_verification',
        now: 70_400,
      }),
    ).toMatchObject({ ok: true })
    const preparing = await manager.getChangeLead(repo, 'gamma')
    expect(preparing).toMatchObject({
      delivery: { milestone: 'prepared_for_verification' },
      obligations: expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    })
    expect(preparing?.delivery.verificationBatchId).toBeUndefined()
    const queued = await manager.enqueueIntegrationBatches(repo, {
      targetBaseRef: 'main',
      changes: ['gamma'],
      ownerSessionId: 'session-reverify',
    })
    expect(queued.ok, JSON.stringify(queued)).toBe(true)
    if (!queued.ok) return
    const batch = queued.batches[0]
    expect(batch).toBeDefined()
    if (batch === undefined) return
    expect(batch.candidates[0]).toMatchObject({
      verificationInputs: { 'alpha:implementation': 'impl-v2' },
      obligations: expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    })
    const verified = await manager.verifyQueuedIntegrationBatch(repo, {
      batchId: batch.batchId,
      ownerSessionId: 'session-reverify',
      runGate: async () => ({ exitCode: 0, output: 'verified' }),
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok || verified.batch.verification === undefined) return
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'prepared_for_verification',
        verificationBatchId: batch.batchId,
        obligations: [],
        outstanding: [],
        completedOperations: ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
        now: 70_500,
      }),
    ).toMatchObject({ ok: true })
    const confirmed = await manager.getChangeLead(repo, 'gamma')
    expect(confirmed).toMatchObject({
      obligations: [],
      delivery: {
        milestone: 'prepared_for_verification',
        verificationBatchId: batch.batchId,
        verificationRevision: verified.batch.verification.verifiedRevision,
        verificationInputDigest: verified.batch.verification.coveredInputDigest,
        outstanding: [],
      },
    })
    expect(
      (await manager.snapshotState(repo)).changeDependencies?.['gamma->alpha']?.requiredRevision,
    ).toBe('impl-v2')
    expect(
      (await manager.snapshotState(repo)).changeDependencies?.['gamma->alpha']?.appliedRevision,
    ).toBe('impl-v2')
  })

  it('keeps contract and implementation reconciliation separate and reconciles inputs before stored evidence', async () => {
    const { repo, base } = await leadRepository()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: leadResolver,
      auth: async () => AUTH,
      now: () => 80_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'contract-impl-isolation',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-isolation',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const change of ['alpha', 'beta', 'gamma']) {
      expect(
        await manager.assignChangeLead(repo, {
          rootSessionId: 'session-isolation',
          rootExecutionId: intake.executionId,
          change,
          baseRevision: base,
          leadSessionId: `lead-${change}`,
        }),
      ).toMatchObject({ ok: true })
    }
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        contractRevision: 'contract-v1',
        implementationRevision: 'impl-v1',
        now: 80_100,
      }),
    ).toMatchObject({ ok: true })
    const file = join((await executionCoordinationPaths(repo)).directory, 'workflows-state.json')
    const persist = async (state: ExecutionRegistryState): Promise<void> => {
      await writeFile(
        file,
        `${JSON.stringify({ version: 1, state, signature: AUTH.sign(STATE_DOMAIN, state) })}\n`,
        'utf8',
      )
    }
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      readonly state: ExecutionRegistryState
    }
    await persist({
      ...envelope.state,
      changeDependencies: {
        'beta->alpha-contract': {
          id: 'beta->alpha-contract',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'contract',
          prerequisite: 'contract input',
          requiredRevision: 'contract-v1',
        },
        'gamma->alpha-implementation': {
          id: 'gamma->alpha-implementation',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'impl-v1',
        },
      },
    })

    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v2',
        now: 80_200,
      }),
    ).toMatchObject({ ok: true })
    const betaAfterImplementation = await manager.getChangeLead(repo, 'beta')
    const gammaAfterImplementation = await manager.getChangeLead(repo, 'gamma')
    expect(betaAfterImplementation?.obligations).toEqual([])
    expect(gammaAfterImplementation?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2']),
    )
    expect(gammaAfterImplementation?.obligations).not.toContain('reconcile:alpha@contract-v2')

    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        contractRevision: 'contract-v2',
        now: 80_300,
      }),
    ).toMatchObject({ ok: true })
    const betaAfterContract = await manager.getChangeLead(repo, 'beta')
    const gammaAfterContract = await manager.getChangeLead(repo, 'gamma')
    expect(betaAfterContract?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@contract-v2', 'reverify:alpha@contract-v2']),
    )
    expect(betaAfterContract?.obligations).not.toContain('reconcile:alpha@impl-v2')
    expect(gammaAfterContract?.obligations).not.toContain('reconcile:alpha@contract-v2')

    // Simulate a parent revision committed outside the delivery helper: the
    // event path must reconcile the consumer before stored evidence is read.
    const moved = (await manager.snapshotState(repo)) as ExecutionRegistryState
    const movedAlpha = moved.changeLeads?.alpha
    const movedGamma = moved.changeLeads?.gamma
    if (movedAlpha === undefined || movedGamma === undefined) return
    await persist({
      ...moved,
      changeLeads: {
        ...(moved.changeLeads ?? {}),
        alpha: {
          ...movedAlpha,
          delivery: {
            ...movedAlpha.delivery,
            implementationRevision: 'impl-v3',
          },
        },
        gamma: {
          ...movedGamma,
          obligations: [],
          delivery: {
            ...movedGamma.delivery,
            outstanding: [],
          },
        },
      },
    })
    await manager.recordWorkspaceMilestone(repo, 'dependency_change')
    const gammaEvent = await manager.getChangeLead(repo, 'gamma')
    expect(gammaEvent?.obligations).toEqual(
      expect.arrayContaining(['reconcile:alpha@impl-v3', 'reverify:alpha@impl-v3']),
    )

    const stale = (await manager.snapshotState(repo)) as ExecutionRegistryState
    const staleAlpha = stale.changeLeads?.alpha
    const staleGamma = stale.changeLeads?.gamma
    if (staleAlpha === undefined || staleGamma === undefined) return
    await persist({
      ...stale,
      changeLeads: {
        ...(stale.changeLeads ?? {}),
        alpha: {
          ...staleAlpha,
          delivery: {
            ...staleAlpha.delivery,
            implementationRevision: 'impl-v4',
          },
        },
        gamma: {
          ...staleGamma,
          obligations: [],
          delivery: { ...staleGamma.delivery, outstanding: [] },
        },
      },
    })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'gamma'), {
        change: 'gamma',
        generation: 1,
        leadSessionId: 'lead-gamma',
        milestone: 'prepared_for_verification',
        verificationBatchId: 'stale-batch',
        verificationRevision: 'impl-v4',
        verificationInputDigest: 'stale-digest',
        completedOperations: [],
        now: 80_400,
      }),
    ).toMatchObject({ ok: false, code: 'RECONCILIATION_REQUIRED' })
  })

  it('refuses an initial writing grant once the shared repository writing limit is occupied', async () => {
    const { repo, base } = await leadRepository()
    const changes = Array.from({ length: 9 }, (_, index) => `change-${String(index + 1)}`)
    const capacityResolver: ScopeResolver = {
      activeChanges: () => changes,
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
      }),
    }
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: capacityResolver,
      auth: async () => AUTH,
      now: () => 85_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'write-capacity-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-write-capacity',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const change of changes.slice(0, 8)) {
      expect(
        await manager.assignChangeLead(repo, {
          rootSessionId: 'session-write-capacity',
          rootExecutionId: intake.executionId,
          change,
          baseRevision: base,
          leadSessionId: `lead-${change}`,
          writing: true,
        }),
      ).toMatchObject({ ok: true })
    }
    const ninth = changes[8] ?? ''
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'session-write-capacity',
        rootExecutionId: intake.executionId,
        change: ninth,
        baseRevision: base,
        leadSessionId: `lead-${ninth}`,
        writing: true,
      }),
    ).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
    expect(await manager.getChangeLead(repo, ninth)).toBeUndefined()
    const ninthAssigned = await manager.assignChangeLead(repo, {
      rootSessionId: 'session-write-capacity',
      rootExecutionId: intake.executionId,
      change: ninth,
      baseRevision: base,
      leadSessionId: `lead-${ninth}`,
      writing: false,
    })
    expect(ninthAssigned).toMatchObject({ ok: true })
    if (!ninthAssigned.ok) return
    expect(
      await manager.admitChangeLeadWrite(ninthAssigned.assignment.canonicalWorkspace, {
        change: ninth,
        leadSessionId: `lead-${ninth}`,
        callId: 'call-ninth',
        paths: ['src'],
      }),
    ).toMatchObject({ ok: false, code: 'CAPACITY_WAIT' })
  })

  it('registers authoritative resolver dependencies and gates only dependent lanes through the normal start path', async () => {
    const { repo, base } = await leadRepository()
    const dependencyResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta', 'independent'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(change === 'beta'
          ? {
              dependencies: [
                {
                  id: 'beta->alpha:contract',
                  change: 'beta',
                  predecessor: 'alpha',
                  kind: 'contract' as const,
                  prerequisite: 'contract input',
                  requiredRevision: base,
                },
              ],
            }
          : {}),
      }),
    }
    const fake = fakeRuntime()
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: dependencyResolver,
      auth: async () => AUTH,
      now: () => 86_000,
      runtime: {
        runtime: () => fake.runtime as never,
        agent: () =>
          ({
            id: 'session-dependency',
            session: { id: 'session-dependency', header: { origin: 'root', cwd: repo } },
          }) as never,
      },
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'resolver-dependencies-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-dependency',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'independent'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const initial = await manager.snapshotState(repo)
    expect(initial.changeDependencies?.['beta->alpha:contract']).toMatchObject({
      change: 'beta',
      predecessor: 'alpha',
      kind: 'contract',
      requiredRevision: base,
    })
    expect(
      Object.values(initial.assignments)
        .map((attempt) => attempt.laneId)
        .sort(),
    ).toEqual(['alpha#1', 'independent#1'])
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'session-dependency',
        rootExecutionId: intake.executionId,
        change: 'alpha',
        baseRevision: base,
        leadSessionId: 'lead-alpha',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        contractRevision: base,
      }),
    ).toMatchObject({ ok: true })
    await manager.recordWorkspaceMilestone(repo, 'dependency_change')
    await manager.reconcileNow(repo)
    const admitted = await manager.snapshotState(repo)
    expect(
      Object.values(admitted.assignments)
        .map((attempt) => attempt.laneId)
        .sort(),
    ).toEqual(['alpha#1', 'beta#1', 'independent#1'])
  })

  it('blocks dependent completion on unmet or inexact parent archive and accepts the verified sync transition', async () => {
    const { repo, base } = await leadRepository()
    const writeRepoFile = async (relative: string, content: string): Promise<void> => {
      const path = join(repo, relative)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
    }
    const move = 'm' + 'v'
    const deltaSpec =
      '# alpha\n\n## ADDED Requirements\n\n### Requirement: alpha behavior\nalpha behavior.\n'
    await writeRepoFile('openspec/changes/alpha/tasks.md', '# Tasks\n')
    await writeRepoFile('openspec/changes/alpha/specs/alpha/spec.md', deltaSpec)
    await runGit('git', ['add', '-A'], { cwd: repo })
    await runGit('git', ['commit', '-m', 'alpha active'], { cwd: repo })
    const activeHead = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    await mkdir(join(repo, 'openspec', 'changes', 'archive'), { recursive: true })
    await runGit(
      'git',
      [move, 'openspec/changes/alpha', 'openspec/changes/archive/2026-12-17-alpha'],
      { cwd: repo },
    )
    await writeRepoFile('openspec/specs/alpha/spec.md', deltaSpec)
    await writeRepoFile('openspec/specs/unrelated/spec.md', '# unrelated\n')
    await runGit('git', ['add', '-A'], { cwd: repo })
    await runGit('git', ['commit', '-m', 'inexact archive'], { cwd: repo })
    const badHead = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    await runGit('git', ['reset', '--hard', activeHead], { cwd: repo })
    await mkdir(join(repo, 'openspec', 'changes', 'archive'), { recursive: true })
    await runGit(
      'git',
      [move, 'openspec/changes/alpha', 'openspec/changes/archive/2026-12-17-alpha'],
      { cwd: repo },
    )
    await writeRepoFile('openspec/specs/alpha/spec.md', deltaSpec)
    await runGit('git', ['add', '-A'], { cwd: repo })
    await runGit('git', ['commit', '-m', 'exact archive'], { cwd: repo })
    const goodHead = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    expect(goodHead).not.toBe(badHead)
    const archiveResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(change === 'beta'
          ? {
              dependencies: [
                {
                  id: 'beta->alpha:completion',
                  change: 'beta',
                  predecessor: 'alpha',
                  kind: 'completion' as const,
                  prerequisite: 'archive and accepted main spec',
                  requiredRevision: goodHead,
                },
              ],
            }
          : {}),
      }),
    }
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: archiveResolver,
      auth: async () => AUTH,
      now: () => 87_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'archive-dependency-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-archive-dependency',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(
      (await manager.snapshotState(repo)).changeDependencies?.['beta->alpha:completion'],
    ).toMatchObject({ predecessor: 'alpha', kind: 'completion', requiredRevision: goodHead })
    for (const change of ['alpha', 'beta']) {
      expect(
        await manager.assignChangeLead(repo, {
          rootSessionId: 'session-archive-dependency',
          rootExecutionId: intake.executionId,
          change,
          baseRevision: base,
          leadSessionId: `lead-${change}`,
        }),
      ).toMatchObject({ ok: true })
    }
    expect(await manager.changeCompletionRefusal(repo, 'beta')).toContain(
      'unmet completion dependency',
    )
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        implementationRevision: base,
        milestone: 'prepared_for_verification',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        archivedRevision: 'beta-archive-v1',
      }),
    ).toMatchObject({ ok: false, code: 'DEPENDENCY_UNSATISFIED' })
    expect((await manager.getChangeLead(repo, 'beta'))?.delivery.archivedRevision).toBeUndefined()
    const alphaLead = await manager.getChangeLead(repo, 'alpha')
    expect(alphaLead).toBeDefined()
    if (alphaLead === undefined) return
    const persisted = await manager.snapshotState(repo)
    expect(
      acceptedMainSpecRevision(persisted, {
        ...alphaLead,
        delivery: { ...alphaLead.delivery, archivedRevision: badHead },
      }),
    ).toBeUndefined()
    expect(
      acceptedMainSpecRevision(persisted, {
        ...alphaLead,
        delivery: { ...alphaLead.delivery, archivedRevision: goodHead },
      }),
    ).toBe(goodHead)
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        archivedRevision: goodHead,
      }),
    ).toMatchObject({ ok: true })
    expect(await manager.changeCompletionRefusal(repo, 'beta')).toBeUndefined()
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        archivedRevision: 'beta-archive-v1',
      }),
    ).toMatchObject({ ok: true })
  })

  it('checks completion readiness against the canonical candidate revision in either lane order', async () => {
    const container = await workspace()
    const canonical = join(container, 'canonical')
    const other = join(container, 'other')
    for (const [directory, name] of [
      [canonical, 'canonical'],
      [other, 'other'],
    ] as const) {
      await mkdir(directory, { recursive: true })
      await runGit('git', ['init', '-b', 'main'], { cwd: directory })
      await runGit('git', ['config', 'user.email', 'test@example.test'], { cwd: directory })
      await runGit('git', ['config', 'user.name', 'Test'], { cwd: directory })
      await writeFile(join(directory, 'file.txt'), `${name}\n`, 'utf8')
      await runGit('git', ['add', 'file.txt'], { cwd: directory })
      await runGit('git', ['commit', '-m', name], { cwd: directory })
    }
    const canonicalHead = (
      await runGit('git', ['rev-parse', 'HEAD'], { cwd: canonical })
    ).stdout.trim()
    const otherHead = (await runGit('git', ['rev-parse', 'HEAD'], { cwd: other })).stdout.trim()
    const stateFor = (
      workspacePath: string,
      worktrees: readonly string[],
    ): ExecutionRegistryState => {
      const alpha = changeLeadAssignmentFixture({
        change: 'alpha',
        canonicalWorkspace: canonical,
        repositoryId: canonical,
        leadSessionId: 'lead-alpha',
        delivery: {
          milestone: 'implementing',
          implementationRevision: canonicalHead,
          outstanding: [],
        },
      })
      const beta = changeLeadAssignmentFixture({
        change: 'beta',
        canonicalWorkspace: workspacePath,
        repositoryId: canonical,
        leadSessionId: 'lead-beta',
      })
      const lanes: ExecutionLane[] = worktrees.map((worktree, index) => ({
        id: `beta#${String(index + 1)}`,
        executionId: 'exec-beta',
        unitId: 'unit-beta',
        kind: 'plan',
        state: 'ready',
        owner: 'worker-beta',
        taskCoverage: [],
        paths: ['src/beta/**'],
        mode: 'write',
        dependencies: [],
        fingerprint: 'fp-beta',
        worktree,
        branch: 'lane/beta',
      }))
      const execution: ExecutionSummary = {
        executionId: 'exec-beta',
        authorizationId: 'auth-beta',
        rootSessionId: 'root-session',
        workspaceId: canonical,
        repositoryId: canonical,
        scopeRevision: 1,
        state: 'running',
        completion: 'implement',
        parallel: true,
        writingLimit: 8,
        maxWriteLanes: 8,
        assessmentIntervalSeconds: 900,
        outcomes: [],
        units: [{ id: 'unit-beta', change: 'beta', tasks: [], paths: ['src/beta/**'] }],
        lanes,
        assessmentsDue: [],
        bottleneckIds: [],
        generation: 1,
        cancellationGeneration: 0,
      }
      return {
        ...EMPTY_EXECUTION_REGISTRY,
        executions: { 'exec-beta': execution },
        changeLeads: { alpha, beta },
        changeDependencies: {
          'beta->alpha:implementation': {
            id: 'beta->alpha:implementation',
            change: 'beta',
            predecessor: 'alpha',
            kind: 'implementation',
            prerequisite: 'implementation input',
            requiredRevision: canonicalHead,
          },
        },
      }
    }
    expect(changeDependencyBlockers(stateFor(canonical, [other, canonical]))).toEqual({})
    expect(changeDependencyBlockers(stateFor(canonical, [canonical, other]))).toEqual({})
    expect(Object.keys(changeDependencyBlockers(stateFor(other, [canonical, other])))).toContain(
      'beta',
    )
    expect(Object.keys(changeDependencyBlockers(stateFor(other, [other, canonical])))).toContain(
      'beta',
    )
    expect(otherHead).not.toBe(canonicalHead)
  })

  it('keys verification inputs by dependency kind, refreshes batch identity, and rejects stale replacement confirmations', async () => {
    const { repo, base } = await leadRepository()
    const dependencyResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(change === 'beta'
          ? {
              dependencies: [
                {
                  id: 'beta->alpha-contract',
                  change: 'beta',
                  predecessor: 'alpha',
                  kind: 'contract' as const,
                  prerequisite: 'contract input',
                  requiredRevision: 'contract-v1',
                },
                {
                  id: 'beta->alpha-implementation',
                  change: 'beta',
                  predecessor: 'alpha',
                  kind: 'implementation' as const,
                  prerequisite: 'implementation input',
                  requiredRevision: 'impl-v1',
                },
              ],
            }
          : {}),
      }),
    }
    const manager = createContinuousExecutionManager({
      config: CONFIG,
      resolver: dependencyResolver,
      auth: async () => AUTH,
      now: () => 90_000,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'mixed-input-event',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-mixed-input',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    for (const change of ['alpha', 'beta']) {
      expect(
        await manager.assignChangeLead(repo, {
          rootSessionId: 'session-mixed-input',
          rootExecutionId: intake.executionId,
          change,
          baseRevision: base,
          leadSessionId: `lead-${change}`,
        }),
      ).toMatchObject({ ok: true })
    }
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        contractRevision: 'contract-v1',
        implementationRevision: 'impl-v1',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        baseRevision: base,
        implementationRevision: base,
        milestone: 'prepared_for_verification',
      }),
    ).toMatchObject({ ok: true })
    const oldQueued = await manager.enqueueIntegrationBatches(repo, {
      targetBaseRef: 'main',
      changes: ['beta'],
      ownerSessionId: 'session-mixed-input',
    })
    expect(oldQueued.ok).toBe(true)
    if (!oldQueued.ok) return
    const oldBatch = oldQueued.batches[0]
    expect(oldBatch).toBeDefined()
    if (oldBatch === undefined) return
    expect(oldBatch.candidates[0]).toMatchObject({
      verificationInputs: {
        'alpha:contract': 'contract-v1',
        'alpha:implementation': 'impl-v1',
      },
    })
    expect(
      await manager.verifyQueuedIntegrationBatch(repo, {
        batchId: oldBatch.batchId,
        ownerSessionId: 'session-mixed-input',
        runGate: async () => ({ exitCode: 0 }),
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'alpha'), {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'impl-v2',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
      }),
    ).toMatchObject({ ok: true })
    const newQueued = await manager.enqueueIntegrationBatches(repo, {
      targetBaseRef: 'main',
      changes: ['beta'],
      ownerSessionId: 'session-mixed-input',
    })
    expect(newQueued.ok).toBe(true)
    if (!newQueued.ok) return
    const newBatch = newQueued.batches[0]
    expect(newBatch).toBeDefined()
    if (newBatch === undefined) return
    expect(newBatch.batchId).not.toBe(oldBatch.batchId)
    expect(newBatch.status).toBe('frozen')
    expect(newBatch.candidates[0]).toMatchObject({
      verificationInputs: {
        'alpha:contract': 'contract-v1',
        'alpha:implementation': 'impl-v2',
      },
    })
    expect(
      await manager.verifyQueuedIntegrationBatch(repo, {
        batchId: newBatch.batchId,
        ownerSessionId: 'session-mixed-input',
        runGate: async () => ({ exitCode: 0 }),
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(await leadWorkspace(manager, repo, 'beta'), {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: newBatch.batchId,
        completedOperations: ['reconcile:alpha@impl-v2', 'reverify:alpha@impl-v2'],
      }),
    ).toMatchObject({ ok: true })
    const confirmed = await manager.getChangeLead(repo, 'beta')
    expect(confirmed?.obligations).toEqual([])
    expect(confirmed?.delivery.outstanding).toEqual([])
    expect(confirmed?.delivery.verificationBatchId).toBe(newBatch.batchId)
    const afterConfirmation = await manager.snapshotState(repo)
    expect(afterConfirmation.changeDependencies?.['beta->alpha-implementation']).toMatchObject({
      requiredRevision: 'impl-v2',
      appliedRevision: 'impl-v2',
    })
    expect(afterConfirmation.changeDependencies?.['beta->alpha-contract']).toMatchObject({
      requiredRevision: 'contract-v1',
    })
    const stale = await manager.updateChangeLeadDelivery(
      await leadWorkspace(manager, repo, 'beta'),
      {
        change: 'beta',
        generation: 1,
        leadSessionId: 'lead-beta',
        milestone: 'prepared_for_verification',
        verificationBatchId: oldBatch.batchId,
        completedOperations: ['reconcile:alpha@impl-v1', 'reverify:alpha@impl-v1'],
      },
    )
    expect(stale).toMatchObject({ ok: false, code: 'RECONCILIATION_REQUIRED' })
    const preserved = await manager.getChangeLead(repo, 'beta')
    expect(preserved?.delivery.verificationBatchId).toBe(newBatch.batchId)
    expect(preserved?.obligations).toEqual([])
    expect(
      (await manager.snapshotState(repo)).changeDependencies?.['beta->alpha-implementation']
        ?.appliedRevision,
    ).toBe('impl-v2')
  })
})

describe('session execution review', () => {
  const REVIEW_CONFIG = { enabled: true, activeIntervalMinutes: 30 } as const
  const REVIEW_CONFIG_ENABLED = { ...CONFIG, enabled: false } as const
  const REVIEWERS = { flash: { provider: 'spawn', model: 'deepseek-flash' } } as const

  function parsePrompt(prompt: string): {
    readonly input: {
      readonly rootSessionId: string
      readonly triggerSessionIds: readonly string[]
      readonly obligations: readonly { readonly id: string }[]
      readonly sessions: readonly { readonly sessionId: string }[]
      readonly capacity: {
        readonly activeSessions: number
        readonly pausedSessions: number
        readonly activeManagedLanes: number
        readonly capacityWaits: readonly string[]
      }
      readonly bottlenecks?: readonly {
        readonly id?: string
        readonly cause: string
        readonly subject?: string
      }[]
    }
    readonly shape: {
      readonly reviewId: string
      readonly inputDigest: string
      readonly obligations: readonly { readonly id: string; readonly status: string }[]
    }
  } {
    const inputStart = prompt.indexOf('Frozen input:\n')
    const inputEnd = prompt.indexOf('\nReturn one JSON object', inputStart)
    const shapeStart = prompt.indexOf('exact shape:\n')
    return {
      input: JSON.parse(prompt.slice(inputStart + 'Frozen input:\n'.length, inputEnd)),
      shape: JSON.parse(prompt.slice(shapeStart + 'exact shape:\n'.length)),
    }
  }

  function validReviewResult(
    prompt: string,
    extra: Readonly<Record<string, unknown>> = {},
  ): unknown {
    const parsed = parsePrompt(prompt)
    return {
      reviewId: parsed.shape.reviewId,
      inputDigest: parsed.shape.inputDigest,
      summary: 'Complete evidence-backed review of the active tree.',
      coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
      obligations: parsed.input.obligations.map((obligation) => ({
        id: obligation.id,
        status: 'covered',
        evidence: ['verified tree evidence'],
      })),
      findings: [],
      actions: [],
      bottlenecks: [],
      usage: { inputTokens: 120, outputTokens: 30, unknown: false },
      ...extra,
    }
  }

  function sessionManager(
    clock: { now(): number },
    options: {
      readonly workspaceId?: string
      readonly runtime?: Record<string, unknown>
      readonly runner?: {
        run(request: SessionReviewModelRequest): Promise<{
          completed: boolean
          result?: unknown
          text?: string
          error?: string
          usage?: { inputTokens?: number; outputTokens?: number; unknown?: boolean }
        }>
      }
      readonly leadRunner?: {
        run(request: SessionReviewModelRequest): Promise<{
          completed: boolean
          result?: unknown
          text?: string
          error?: string
        }>
      }
      readonly reviewers?: Record<string, unknown>
      readonly enabled?: boolean
    } = {},
  ) {
    const manager = createContinuousExecutionManager({
      config: options.enabled === true ? CONFIG : REVIEW_CONFIG_ENABLED,
      sessionReview: REVIEW_CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
      now: () => clock.now(),
      reviewers: (options.reviewers ?? REVIEWERS) as never,
      ...(options.runtime === undefined ? {} : { runtime: options.runtime as never }),
      ...(options.runner === undefined ? {} : { sessionReviewRunner: options.runner as never }),
      ...(options.leadRunner === undefined
        ? {}
        : { sessionReviewLeadRunner: options.leadRunner as never }),
    })
    cleanups.push(() => manager.dispose())
    return manager
  }

  it('keeps accumulated active time across events, pause/resume, and restart', async () => {
    const dir = await workspace()
    const clock = {
      value: 1_000_000,
      now() {
        return this.value
      },
    }
    const calls: SessionReviewModelRequest[] = []
    const runner = {
      async run(request: SessionReviewModelRequest) {
        calls.push(request)
        return { completed: true, result: validReviewResult(request.prompt) }
      },
    }
    const manager = sessionManager(clock, { runner })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-active',
      ownerRequest: 'Finish the active task',
      obligations: [{ id: 'ob-1', description: 'Finish the active task' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-active' })
    clock.value += 29 * 60_000
    await manager.recordSessionActivity({
      workspaceId: dir,
      sessionId: 'root-active',
      kind: 'checkpoint',
    })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(0)
    clock.value += 60_000
    await manager.recordSessionActivity({
      workspaceId: dir,
      sessionId: 'root-active',
      kind: 'turn_close',
    })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(1)
    clock.value += 10 * 60_000
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-active',
      ownerRequest: 'A new prompt must not reset active time',
      obligations: [{ id: 'ob-2', description: 'Second prompt obligation' }],
    })
    await manager.recordSessionActivity({
      workspaceId: dir,
      sessionId: 'root-active',
      kind: 'worker_end',
    })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(1)
    clock.value += 20 * 60_000
    await manager.recordSessionActivity({
      workspaceId: dir,
      sessionId: 'root-active',
      kind: 'checkpoint',
    })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(2)
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-active' })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(3)
    let state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-active'] ?? []
    expect(history).toHaveLength(3)
    expect(history.map((id) => state.sessionReviews?.reviews[id]?.status)).toEqual([
      'validated',
      'validated',
      'validated',
    ])
    expect(state.sessionReviews?.sessions['root-active']?.activeMs).toBe(90 * 60_000)

    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-paused',
      ownerRequest: 'Wait for an owner decision',
    })
    clock.value += 20 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-paused' })
    await manager.recordSessionOwnerWait(dir, 'root-paused', true)
    clock.value += 60 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-paused' })
    await manager.reconcileNow(dir)
    const callsBeforeResume = calls.filter((call) => call.rootSessionId === 'root-paused').length
    expect(callsBeforeResume).toBe(0)
    expect(
      (await manager.snapshotState(dir)).sessionReviews?.sessions['root-paused']?.activeMs,
    ).toBe(20 * 60_000)
    await manager.recordSessionOwnerWait(dir, 'root-paused', false)
    clock.value += 10 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-paused' })
    await manager.reconcileNow(dir)
    expect(calls.filter((call) => call.rootSessionId === 'root-paused')).toHaveLength(1)

    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-restart',
      ownerRequest: 'Continue across host restart',
    })
    clock.value += 20 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-restart' })
    await manager.dispose()
    clock.value += 45 * 60_000
    const restartCalls: SessionReviewModelRequest[] = []
    const restarted = sessionManager(clock, {
      runner: {
        async run(request) {
          restartCalls.push(request)
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await restarted.recordSessionActivity({ workspaceId: dir, sessionId: 'root-restart' })
    await restarted.reconcileNow(dir)
    expect(restartCalls).toHaveLength(0)
    expect(
      (await restarted.snapshotState(dir)).sessionReviews?.sessions['root-restart']?.activeMs,
    ).toBe(20 * 60_000)
    clock.value += 10 * 60_000
    await restarted.recordSessionActivity({ workspaceId: dir, sessionId: 'root-restart' })
    await restarted.reconcileNow(dir)
    expect(restartCalls).toHaveLength(1)
    expect(
      (await restarted.snapshotState(dir)).sessionReviews?.reviews[restartCalls[0]?.reviewId ?? '']
        ?.status,
    ).toBe('validated')
    state = await restarted.snapshotState(dir)
    expect(state.sessionReviews?.sessions['root-restart']?.activeMs).toBe(30 * 60_000)
  })

  it('coalesces due root and subagent sessions into one full-tree review and rolls up feedback', async () => {
    const dir = await workspace()
    const clock = {
      value: 2_000_000,
      now() {
        return this.value
      },
    }
    const calls: SessionReviewModelRequest[] = []
    const steers: Array<{ sessionId: string; text: string }> = []
    const runtime = {
      runtime: () => undefined,
      agent: () => undefined,
      deliverSessionReview: async (input: { sessionId: string; text: string }) => {
        steers.push({ sessionId: input.sessionId, text: input.text })
        return { delivered: true, messageId: 'steer-1' }
      },
    }
    const manager = sessionManager(clock, {
      runtime,
      runner: {
        async run(request) {
          calls.push(request)
          return {
            completed: true,
            result: validReviewResult(request.prompt, {
              findings: [
                {
                  severity: 'high',
                  title: 'Subagent repeated a failed attempt',
                  description: 'The child repeated the same failing command without a fix.',
                  evidence: ['child attempt evidence'],
                  owner: 'lead',
                  suggestedAction: 'Stop the repeated attempt and assign a corrective route.',
                },
              ],
            }),
          }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-coalesce',
      ownerRequest: 'Implement A and B',
      obligations: [
        { id: 'root-A', description: 'Deliverable A' },
        { id: 'root-B', description: 'Deliverable B' },
      ],
    })
    for (const index of [1, 2, 3]) {
      await manager.observeSessionPrompt({
        workspaceId: dir,
        sessionId: `child-${String(index)}`,
        parentSessionId: 'root-coalesce',
        role: 'subagent',
        obligations: [
          { id: `child-${String(index)}-ob`, description: `Child task ${String(index)}` },
        ],
      })
    }
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-coalesce' })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(1)
    const state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-coalesce'] ?? []
    expect(history).toHaveLength(1)
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.treeSessionIds).toHaveLength(4)
    expect(record?.triggerSessionIds).toHaveLength(4)
    expect(record?.coveredSessionIds).toHaveLength(4)
    expect(record?.coveredObligations).toEqual(
      expect.arrayContaining(['root-A', 'root-B', 'child-1-ob', 'child-2-ob', 'child-3-ob']),
    )
    expect(steers).toHaveLength(1)
    expect(steers[0]?.sessionId).toBe('root-coalesce')
    expect(steers[0]?.text).toContain('repeated a failed attempt')
    expect(record?.actionIds.length).toBeGreaterThan(0)
    const actions = record?.actionIds.map((id) => state.sessionReviews?.actions[id]) ?? []
    expect(
      actions.some((action) => action?.delivery === 'agent_steer' && action.status === 'executed'),
    ).toBe(true)
  })

  it('routes forbidden child delegation to lead-only review and preserves it across restart', async () => {
    const dir = await workspace()
    const clock = {
      value: 3_000_000,
      now() {
        return this.value
      },
    }
    let starts = 0
    const runtime = {
      runtime: () => ({
        getProvider: () => ({ id: 'spawn', capabilities: { agentOptions: true } }),
        startActivation: async () => {
          starts += 1
          throw new Error('child must not start when owner forbids delegation')
        },
      }),
      agent: () => undefined,
    }
    const leadCalls: SessionReviewModelRequest[] = []
    const leadRunner = {
      async run(request: SessionReviewModelRequest) {
        leadCalls.push(request)
        return { completed: true, result: validReviewResult(request.prompt) }
      },
    }
    const first = sessionManager(clock, { runtime, leadRunner })
    const intake = await first.recordOwnerEvent({
      eventId: 'event-ordinary',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-forbidden',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'Implement the ordinary request without a slash command',
      childDelegation: 'forbidden',
    })
    expect(intake.status).toBe('ignored')
    expect(
      (await first.snapshotState(dir)).sessionReviews?.sessions['root-forbidden'],
    ).toMatchObject({
      childDelegation: 'forbidden',
      rootSessionId: 'root-forbidden',
    })
    clock.value += 20 * 60_000
    await first.recordSessionActivity({ workspaceId: dir, sessionId: 'root-forbidden' })
    expect(leadCalls).toHaveLength(0)
    await first.dispose()
    clock.value += 10 * 60_000
    const restarted = sessionManager(clock, { runtime, leadRunner })
    await restarted.recordSessionActivity({ workspaceId: dir, sessionId: 'root-forbidden' })
    clock.value += 10 * 60_000
    await restarted.recordSessionActivity({ workspaceId: dir, sessionId: 'root-forbidden' })
    await restarted.reconcileNow(dir)
    expect(starts).toBe(0)
    expect(leadCalls).toHaveLength(1)
    expect(leadCalls[0]?.route).toBe('lead_read_only')
    const state = await restarted.snapshotState(dir)
    const recordId = state.sessionReviews?.history['root-forbidden']?.[0] ?? ''
    expect(state.sessionReviews?.reviews[recordId]).toMatchObject({
      status: 'validated',
      routeKind: 'lead_read_only',
    })
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
  })

  it('keeps unavailable Flash overdue with bounded retry and rejects invalid coverage before retrying', async () => {
    const dir = await workspace()
    const clock = {
      value: 4_000_000,
      now() {
        return this.value
      },
    }
    const unavailable = sessionManager(clock, { reviewers: {} })
    await unavailable.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-unavailable',
      ownerRequest: 'Work while Flash is unavailable',
    })
    clock.value += 30 * 60_000
    await unavailable.recordSessionActivity({ workspaceId: dir, sessionId: 'root-unavailable' })
    await unavailable.reconcileNow(dir)
    let recordId =
      (await unavailable.snapshotState(dir)).sessionReviews?.history['root-unavailable']?.[0] ?? ''
    let record = (await unavailable.snapshotState(dir)).sessionReviews?.reviews[recordId]
    expect(record?.status).toBe('overdue')
    expect(record?.attempts).toBe(1)
    expect(record?.error).toContain('reviewers.flash')
    clock.value += 6_000
    await unavailable.reconcileNow(dir)
    record = (await unavailable.snapshotState(dir)).sessionReviews?.reviews[recordId]
    expect(record?.attempts).toBe(2)
    clock.value += 6_000
    await unavailable.reconcileNow(dir)
    expect((await unavailable.snapshotState(dir)).sessionReviews?.reviews[recordId]?.attempts).toBe(
      2,
    )
    await unavailable.dispose()

    const dir2 = await workspace()
    const clock2 = {
      value: 5_000_000,
      now() {
        return this.value
      },
    }
    let modelCalls = 0
    const retrying = sessionManager(clock2, {
      runner: {
        async run(request) {
          modelCalls += 1
          if (modelCalls === 1) {
            const parsed = parsePrompt(request.prompt)
            return {
              completed: true,
              result: {
                reviewId: parsed.shape.reviewId,
                inputDigest: parsed.shape.inputDigest,
                summary: 'Partial coverage only',
                coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
                obligations: [],
                findings: [],
                actions: [],
              },
            }
          }
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await retrying.observeSessionPrompt({
      workspaceId: dir2,
      sessionId: 'root-invalid',
      ownerRequest: 'Must reject incomplete coverage',
      obligations: [{ id: 'required-obligation', description: 'Required work' }],
    })
    clock2.value += 30 * 60_000
    await retrying.recordSessionActivity({ workspaceId: dir2, sessionId: 'root-invalid' })
    await retrying.reconcileNow(dir2)
    recordId =
      (await retrying.snapshotState(dir2)).sessionReviews?.history['root-invalid']?.[0] ?? ''
    record = (await retrying.snapshotState(dir2)).sessionReviews?.reviews[recordId]
    expect(record?.status).toBe('invalid')
    expect(record?.coveredObligations).toEqual([])
    expect(record?.error).toContain('omits captured obligation')
    clock2.value += 6_000
    await retrying.reconcileNow(dir2)
    record = (await retrying.snapshotState(dir2)).sessionReviews?.reviews[recordId]
    expect(modelCalls).toBe(2)
    expect(record?.status).toBe('validated')
    expect(record?.coveredObligations).toEqual(['required-obligation'])
  })

  it('records missed ordinary work without fabricating authorization and strips secrets', async () => {
    const dir = await workspace()
    const clock = {
      value: 6_000_000,
      now() {
        return this.value
      },
    }
    const prompts: string[] = []
    const steers: string[] = []
    const runtime = {
      runtime: () => undefined,
      agent: () => undefined,
      deliverSessionReview: async (input: { text: string }) => {
        steers.push(input.text)
        return { delivered: true, messageId: 'msg-steer' }
      },
    }
    let deliverAction = true
    const manager = sessionManager(clock, {
      runtime,
      runner: {
        async run(request) {
          prompts.push(request.prompt)
          const parsed = parsePrompt(request.prompt)
          return {
            completed: true,
            result: {
              reviewId: parsed.shape.reviewId,
              inputDigest: parsed.shape.inputDigest,
              summary: 'Found two unplanned owner outcomes.',
              coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
              obligations: [
                ...parsed.input.obligations.map((obligation) => ({
                  id: obligation.id,
                  status: 'covered',
                  evidence: ['planned outcome verified'],
                })),
                {
                  id: 'missing-outcome-2',
                  status: 'missing',
                  description: 'Second requested outcome was never planned',
                  owner: 'root-missing',
                  nextAction: 'Plan the second outcome',
                },
                {
                  id: 'missing-outcome-3',
                  status: 'missing',
                  description: 'Third requested outcome was never planned',
                  owner: 'root-missing',
                  nextAction: 'Plan the third outcome',
                },
              ],
              findings: deliverAction
                ? [
                    {
                      title: 'Missing owner outcomes',
                      description: 'Two requested outcomes are not represented in the plan.',
                      severity: 'high',
                      evidence: ['owner request lists three outcomes'],
                      owner: 'lead',
                      suggestedAction: 'Add the two missing obligations to the plan.',
                    },
                  ]
                : [],
              actions: [],
              bottlenecks: [],
            },
          }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-missing',
      ownerRequest:
        'Deliver three outcomes. Authorization: Bearer secret-token-123 and api_key=abc123',
      obligations: [{ id: 'planned-outcome-1', description: 'First planned outcome' }],
    })
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-missing' })
    await manager.reconcileNow(dir)
    expect(prompts.join('\n')).not.toContain('secret-token-123')
    expect(prompts.join('\n')).not.toContain('abc123')
    expect(prompts.join('\n')).toMatch(/\[REDACTED/)
    const state = await manager.snapshotState(dir)
    const session = state.sessionReviews?.sessions['root-missing']
    expect(session?.obligations).toHaveLength(3)
    expect(
      session?.obligations.filter((entry) => entry.status === 'open').map((entry) => entry.id),
    ).toEqual(expect.arrayContaining(['missing-outcome-2', 'missing-outcome-3']))
    expect(state.authorizations).toEqual({})
    expect(state.executions).toEqual({})
    expect(JSON.stringify(state.sessionReviews)).not.toContain('secret-token-123')
    expect(steers).toHaveLength(1)
    expect(steers[0]).toContain('Missing owner outcomes')
    deliverAction = false
  })

  it('collects deterministic red flags before a due review without extra model calls', async () => {
    const dir = await workspace()
    const clock = {
      value: 7_000_000,
      now() {
        return this.value
      },
    }
    const calls: SessionReviewModelRequest[] = []
    let capturedPrompt = ''
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          calls.push(request)
          capturedPrompt = request.prompt
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-redflag',
      ownerRequest: 'Finish work without repeating reviews',
    })
    await manager.recordSessionReviewSignals(dir, 'root-redflag', {
      reviewRounds: [
        {
          id: 'round-1',
          unitId: 'alpha#1',
          verdict: 'FINDINGS',
          digest: 'same-digest',
          at: clock.value,
        },
        {
          id: 'round-2',
          unitId: 'alpha#1',
          verdict: 'FINDINGS',
          digest: 'same-digest',
          at: clock.value + 1_000,
        },
      ],
    })
    let state = await manager.snapshotState(dir)
    const flags = Object.values(state.sessionReviews?.redFlags ?? {}).filter((flag) => flag.active)
    expect(
      flags.some((flag) => flag.kind === 'repeated_review_without_fix' && flag.severity === 'high'),
    ).toBe(true)
    expect(calls).toHaveLength(0)
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-redflag' })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(1)
    expect(capturedPrompt).toContain('repeated_review_without_fix')
    state = await manager.snapshotState(dir)
    const recordId = state.sessionReviews?.history['root-redflag']?.[0] ?? ''
    expect(state.sessionReviews?.reviews[recordId]?.redFlagIds.length).toBeGreaterThan(0)
  })

  it('keeps red flags owned by their verified root tree when roots share a repository', async () => {
    const dir = await workspace()
    const clock = {
      value: 9_000_000,
      now() {
        return this.value
      },
    }
    const requests: SessionReviewModelRequest[] = []
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          requests.push(request)
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-a',
      ownerRequest: 'Implement team A work',
      obligations: [{ id: 'a-obligation', description: 'Team A delivery' }],
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-b',
      ownerRequest: 'Implement team B work',
      obligations: [{ id: 'b-obligation', description: 'Team B delivery' }],
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'child-b',
      parentSessionId: 'root-b',
      role: 'subagent',
      obligations: [{ id: 'child-b-obligation', description: 'Team B child delivery' }],
    })
    await manager.recordSessionReviewSignals(dir, 'root-b', {
      commandAttempts: [
        {
          callId: 'B-case-1',
          sessionId: 'root-b',
          command: 'pnpm test team-b-only',
          at: clock.value + 1_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-b',
        },
        {
          callId: 'B-case-2',
          sessionId: 'root-b',
          command: 'pnpm test team-b-only',
          at: clock.value + 2_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-b',
        },
      ],
    })
    await manager.recordSessionReviewSignals(dir, 'child-b', {
      commandAttempts: [
        {
          callId: 'child-b-case-1',
          sessionId: 'child-b',
          command: 'pnpm test child-b-only',
          at: clock.value + 3_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-child-b',
        },
        {
          callId: 'child-b-case-2',
          sessionId: 'child-b',
          command: 'pnpm test child-b-only',
          at: clock.value + 4_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-child-b',
        },
      ],
    })
    let state = await manager.snapshotState(dir)
    const activeFlags = Object.values(state.sessionReviews?.redFlags ?? {}).filter(
      (flag) => flag.active,
    )
    const bFlags = activeFlags.filter((flag) => flag.rootSessionId === 'root-b')
    expect(bFlags).toHaveLength(2)
    expect(bFlags.every((flag) => flag.kind === 'identical_failed_command')).toBe(true)
    expect(bFlags.map((flag) => flag.subject).sort()).toEqual([
      'pnpm test child-b-only',
      'pnpm test team-b-only',
    ])
    expect(bFlags.map((flag) => flag.sessionId).sort()).toEqual(['child-b', 'root-b'])
    expect(bFlags.flatMap((flag) => flag.evidence)).toEqual(
      expect.arrayContaining(['command-attempt:B-case-1', 'command-attempt:child-b-case-1']),
    )
    expect(activeFlags.filter((flag) => flag.rootSessionId === 'root-a')).toEqual([])
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-a' })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-b' })
    await manager.reconcileNow(dir)
    expect(requests).toHaveLength(2)
    const aRequest = requests.find((request) => request.rootSessionId === 'root-a')
    const bRequest = requests.find((request) => request.rootSessionId === 'root-b')
    expect(aRequest?.prompt).not.toContain('team-b-only')
    expect(aRequest?.prompt).not.toContain('B-case-1')
    expect(aRequest?.prompt).not.toContain('child-b-only')
    expect(aRequest?.prompt).not.toContain('identical_failed_command')
    expect(bRequest?.prompt).toContain('team-b-only')
    expect(bRequest?.prompt).toContain('B-case-1')
    expect(bRequest?.prompt).toContain('child-b-only')
    expect(bRequest?.prompt).toContain('child-b-case-1')
    state = await manager.snapshotState(dir)
    const recordOf = (root: string) => {
      const id = state.sessionReviews?.history[root]?.[0] ?? ''
      return state.sessionReviews?.reviews[id]
    }
    const aRecord = recordOf('root-a')
    const bRecord = recordOf('root-b')
    expect(aRecord?.treeSessionIds).toEqual(['root-a'])
    expect(bRecord?.treeSessionIds).toHaveLength(2)
    expect(bRecord?.treeSessionIds).toEqual(expect.arrayContaining(['root-b', 'child-b']))
    const bFlagIds = bFlags.map((flag) => flag.id).sort()
    expect(aRecord?.redFlagIds ?? []).not.toEqual(expect.arrayContaining(bFlagIds))
    const aRecordFlags = (aRecord?.redFlagIds ?? []).map((id) => state.sessionReviews?.redFlags[id])
    expect(aRecordFlags.every((flag) => flag?.kind !== 'identical_failed_command')).toBe(true)
    expect(aRecordFlags.every((flag) => flag?.rootSessionId === 'root-a')).toBe(true)
    expect((bRecord?.redFlagIds ?? []).filter((id) => bFlagIds.includes(id)).sort()).toEqual(
      bFlagIds,
    )
    expect(
      (bRecord?.redFlagIds ?? [])
        .map((id) => state.sessionReviews?.redFlags[id])
        .every((flag) => flag?.rootSessionId === 'root-b'),
    ).toBe(true)
  })

  it('keeps full tree red flags in tree reviews while subagent records stay assignment-local', async () => {
    const dir = await workspace()
    const clock = {
      value: 11_000_000,
      now() {
        return this.value
      },
    }
    const requests: SessionReviewModelRequest[] = []
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          requests.push(request)
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-team',
      ownerRequest: 'Implement the team release work',
      obligations: [{ id: 'root-team-obligation', description: 'Team release delivery' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-team' })
    await manager.recordSessionReviewSignals(dir, 'root-team', {
      commandAttempts: [
        {
          callId: 'team-root-1',
          sessionId: 'root-team',
          command: 'pnpm test team-b-only',
          at: clock.value + 1_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-team',
        },
        {
          callId: 'team-root-2',
          sessionId: 'root-team',
          command: 'pnpm test team-b-only',
          at: clock.value + 2_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-team',
        },
      ],
    })
    clock.value += 10 * 60_000
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'child-docs',
      parentSessionId: 'root-team',
      role: 'subagent',
      obligations: [
        { id: 'child-docs-obligation', description: 'Update only the release documentation' },
      ],
    })
    clock.value += 5 * 60_000
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'child-tests',
      parentSessionId: 'root-team',
      role: 'subagent',
      obligations: [
        { id: 'child-tests-obligation', description: 'Repair the isolated test suite' },
      ],
    })
    await manager.recordSessionReviewSignals(dir, 'child-tests', {
      commandAttempts: [
        {
          callId: 'tests-child-1',
          sessionId: 'child-tests',
          command: 'pnpm test child-tests-only',
          at: clock.value + 1_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-child-tests',
        },
        {
          callId: 'tests-child-2',
          sessionId: 'child-tests',
          command: 'pnpm test child-tests-only',
          at: clock.value + 2_000,
          exitCode: 1,
          kind: 'test',
          failureSignature: 'exit:1',
          changeDigest: 'tree-child-tests',
        },
      ],
    })
    let state = await manager.snapshotState(dir)
    const activeFlags = Object.values(state.sessionReviews?.redFlags ?? {}).filter(
      (flag) => flag.active,
    )
    const rootFlag = activeFlags.find((flag) => flag.subject === 'pnpm test team-b-only')
    const testsFlag = activeFlags.find((flag) => flag.subject === 'pnpm test child-tests-only')
    expect(rootFlag?.sessionId).toBe('root-team')
    expect(testsFlag?.sessionId).toBe('child-tests')
    const sessionFlagIds = (sessionId: string) =>
      state.sessionReviews?.sessions[sessionId]?.redFlagIds ?? []
    expect(new Set(sessionFlagIds('root-team'))).toEqual(new Set([rootFlag?.id, testsFlag?.id]))
    expect(sessionFlagIds('child-tests')).toEqual([testsFlag?.id])
    expect(sessionFlagIds('child-docs')).toEqual([])

    clock.value += 15 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-team' })
    await manager.reconcileNow(dir)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.prompt).toContain('team-b-only')
    expect(requests[0]?.prompt).toContain('child-tests-only')

    clock.value += 10 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'child-docs' })
    await manager.reconcileNow(dir)
    expect(requests).toHaveLength(2)
    const childTriggered = requests[1]
    expect(childTriggered?.rootSessionId).toBe('root-team')
    expect(childTriggered?.prompt).toContain('team-b-only')
    expect(childTriggered?.prompt).toContain('child-tests-only')
    expect(parsePrompt(childTriggered?.prompt ?? '').input.triggerSessionIds).toEqual([
      'child-docs',
    ])
    state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-team'] ?? []
    expect(history).toHaveLength(2)
    const childTriggeredRecord = state.sessionReviews?.reviews[history[1] ?? '']
    expect(childTriggeredRecord?.triggerSessionIds).toEqual(['child-docs'])
    expect(childTriggeredRecord?.redFlagIds).toEqual(
      expect.arrayContaining([rootFlag?.id, testsFlag?.id]),
    )
    const docsFlagIds = state.sessionReviews?.sessions['child-docs']?.redFlagIds ?? []
    const docsFlags = docsFlagIds.map((id) => state.sessionReviews?.redFlags[id])
    expect(docsFlagIds).not.toContain(rootFlag?.id)
    expect(docsFlagIds).not.toContain(testsFlag?.id)
    expect(docsFlags.every((flag) => flag?.sessionId === 'child-docs')).toBe(true)
    expect(JSON.stringify(docsFlags)).not.toContain('team-b-only')
    expect(JSON.stringify(docsFlags)).not.toContain('child-tests-only')
    expect(state.sessionReviews?.sessions['child-tests']?.redFlagIds ?? []).toEqual([testsFlag?.id])
    const projection = await manager.projection(dir, clock.value)
    const docsView = projection.sessionReviews?.sessions.items.find(
      (entry) => entry.sessionId === 'child-docs',
    )
    expect(docsView?.redFlags.items.map((flag) => flag.subject)).not.toContain(
      'pnpm test team-b-only',
    )
  })
  it('excludes foreign tree resource waits from review input and stored snapshots', async () => {
    const dir = await workspace()
    const clock = {
      value: 12_000_000,
      now() {
        return this.value
      },
    }
    const seededWait = (
      rootSessionId: string,
      executionId: string,
      laneId: string,
    ): CapacityWait => ({
      laneId,
      executionId,
      scopeRevision: 1,
      ownerSessionId: rootSessionId,
      workspaceId: dir,
      fingerprint: `fp-${laneId}`,
      mode: 'write',
      requiredResource: 'writing',
      effectiveLimit: 1,
      occupyingReservationIds: [`reservation-${executionId}`],
      firstWaitingAt: clock.value - 20 * 60_000,
      releaseCondition: `a writing assignment under execution ${executionId} is released below 1`,
    })
    const laneFor = (
      executionId: string,
      laneId: string,
      state: ExecutionLane['state'],
      wait?: CapacityWait,
    ): ExecutionLane => ({
      id: laneId,
      executionId,
      unitId: `unit-${laneId}`,
      kind: 'plan',
      state,
      taskCoverage: [],
      paths: [],
      mode: 'write',
      dependencies: [],
      fingerprint: `fp-${laneId}`,
      ...(wait === undefined ? {} : { capacityWait: wait }),
    })
    const executionFor = (
      rootSessionId: string,
      executionId: string,
      lanes: readonly ExecutionLane[],
    ): ExecutionSummary => ({
      executionId,
      authorizationId: `auth-${executionId}`,
      rootSessionId,
      workspaceId: dir,
      repositoryId: dir,
      scopeRevision: 1,
      state: 'running',
      completion: 'implement',
      parallel: true,
      writingLimit: 1,
      maxWriteLanes: 1,
      assessmentIntervalSeconds: 900,
      outcomes: [],
      units: [],
      lanes,
      assessmentsDue: [],
      bottleneckIds: [],
      generation: 1,
      cancellationGeneration: 0,
    })
    const waitA = seededWait('root-a', 'execution-a', 'team-a-release')
    const waitB = seededWait('root-b', 'execution-b', 'team-b-release')
    const seeded: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      generation: 1,
      executions: {
        'execution-a': executionFor('root-a', 'execution-a', [
          laneFor('execution-a', 'team-a-release', 'capacity_wait', waitA),
        ]),
        'execution-b': executionFor('root-b', 'execution-b', [
          laneFor('execution-b', 'team-b-release', 'capacity_wait', waitB),
          laneFor('execution-b', 'team-b-running', 'running'),
        ]),
      },
      waits: { 'execution-a\u0000team-a-release': waitA, 'execution-b\u0000team-b-release': waitB },
    }
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      `${JSON.stringify({ version: 1, state: seeded, signature: AUTH.sign(STATE_DOMAIN, seeded) })}\n`,
      'utf8',
    )
    const requests: SessionReviewModelRequest[] = []
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          requests.push(request)
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-a',
      ownerRequest: 'Implement team A work',
      obligations: [{ id: 'a-obligation', description: 'Team A delivery' }],
    })
    clock.value += 30 * 60_000
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-b',
      ownerRequest: 'Implement team B work',
      obligations: [{ id: 'b-obligation', description: 'Team B delivery' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-a' })
    await manager.reconcileNow(dir)
    expect(requests).toHaveLength(1)
    const request = requests[0]
    expect(request?.rootSessionId).toBe('root-a')
    expect(request?.prompt).toContain('team-a-release')
    expect(request?.prompt).toContain('execution-a')
    const foreignFragments = [
      'execution-b',
      'team-b-release',
      'team-b-running',
      'root-b',
      'reservation-execution-b',
    ]
    for (const fragment of foreignFragments) {
      expect(request?.prompt).not.toContain(fragment)
    }
    expect(parsePrompt(request?.prompt ?? '').input.capacity).toEqual({
      activeSessions: 1,
      pausedSessions: 0,
      activeManagedLanes: 1,
      capacityWaits: [`team-a-release: ${waitA.releaseCondition}`],
    })
    const state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-a'] ?? []
    expect(history).toHaveLength(1)
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.treeSessionIds).toEqual(['root-a'])
    expect(record?.inputPreview ?? '').toContain('team-a-release')
    for (const fragment of foreignFragments) {
      expect(record?.inputPreview ?? '').not.toContain(fragment)
      expect(JSON.stringify(record)).not.toContain(fragment)
    }
  })
  it('preserves the complete original owner request when a clarification arrives', async () => {
    const dir = await workspace()
    const clock = {
      value: 10_000_000,
      now() {
        return this.value
      },
    }
    const prompts: string[] = []
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          prompts.push(request.prompt)
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    const prefix = 'Work through the release checklist. '
    const original = `${prefix}${'x'.repeat(732 - prefix.length - 'REPORT_B'.length)}REPORT_B`
    expect(original).toHaveLength(732)
    const clarification = 'Clarification: keep REPORT_B open until it is verified.'
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-clarify',
      ownerRequest: original,
      requestEventId: 'user:1',
    })
    clock.value += 10 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-clarify' })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-clarify',
      ownerRequest: clarification,
      requestEventId: 'clarification:2',
    })
    let state = await manager.snapshotState(dir)
    const session = state.sessionReviews?.sessions['root-clarify']
    expect(session?.ownerRequests?.map((request) => request.text)).toEqual([
      original,
      clarification,
    ])
    expect(session?.ownerRequests?.every((request) => request.complete)).toBe(true)
    expect(session?.obligations.filter((entry) => entry.status === 'open')).toHaveLength(2)
    clock.value += 20 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-clarify' })
    await manager.reconcileNow(dir)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('REPORT_B')
    expect(prompts[0]).toContain(clarification)
    const parsed = parsePrompt(prompts[0] ?? '')
    expect(parsed.input.rootSessionId).toBe('root-clarify')
    expect(
      (parsed.input as unknown as { ownerRequests: readonly { text: string }[] }).ownerRequests.map(
        (request) => request.text,
      ),
    ).toEqual([original, clarification])
    state = await manager.snapshotState(dir)
    const recordId = state.sessionReviews?.history['root-clarify']?.[0] ?? ''
    expect(state.sessionReviews?.reviews[recordId]?.status).toBe('validated')
    expect(state.sessionReviews?.reviews[recordId]?.coveredObligations).toHaveLength(2)
  })

  it('suppresses late validation and new reviews after stop or completion while retaining records', async () => {
    const dir = await workspace()
    const clock = {
      value: 8_000_000,
      now() {
        return this.value
      },
    }
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          calls += 1
          await gate
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-stop',
      ownerRequest: 'Work that will be stopped mid-review',
    })
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-stop' })
    const pending = manager.reconcileNow(dir)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await manager.stopSession(dir, 'root-stop', 'owner_stop')
    release?.()
    await pending
    let state = await manager.snapshotState(dir)
    const recordId = state.sessionReviews?.history['root-stop']?.[0] ?? ''
    expect(state.sessionReviews?.reviews[recordId]?.status).toBe('stopped')
    expect(state.sessionReviews?.sessions['root-stop']?.status).toBe('stopped')
    const callsAtStop = calls
    clock.value += 120 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-stop' })
    await manager.reconcileNow(dir)
    expect(calls).toBe(callsAtStop)
    state = await manager.snapshotState(dir)
    expect(state.sessionReviews?.history['root-stop']).toHaveLength(1)
    expect(state.sessionReviews?.reviews[recordId]).toBeDefined()
  })
  it('coalesces an offset subagent threshold into a full-tree review and rejects a subagent-only slice', async () => {
    const dir = await workspace()
    const clock = {
      value: 20_000_000,
      now() {
        return this.value
      },
    }
    const requests: SessionReviewModelRequest[] = []
    let calls = 0
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          requests.push(request)
          calls += 1
          if (calls === 2) {
            const parsed = parsePrompt(request.prompt)
            return {
              completed: true,
              result: {
                reviewId: parsed.shape.reviewId,
                inputDigest: parsed.shape.inputDigest,
                summary: 'Only the subagent slice was examined.',
                coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
                obligations: [{ id: 'child-A', status: 'covered', evidence: ['slice evidence'] }],
                findings: [],
                actions: [],
                bottlenecks: [],
              },
            }
          }
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-offset',
      ownerRequest: 'Implement A and B',
      obligations: [{ id: 'root-B', description: 'Outcome B' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-offset' })
    clock.value += 10 * 60_000
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'child-offset',
      parentSessionId: 'root-offset',
      role: 'subagent',
      obligations: [{ id: 'child-A', description: 'Outcome A' }],
    })
    clock.value += 20 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'child-offset' })
    await manager.reconcileNow(dir)
    expect(calls).toBe(1)
    let state = await manager.snapshotState(dir)
    expect(state.sessionReviews?.sessions['root-offset']?.due).toBe(false)
    expect(state.sessionReviews?.sessions['root-offset']?.nextDueActiveMs).toBe(60 * 60_000)
    expect(state.sessionReviews?.sessions['child-offset']?.due).toBe(false)
    clock.value += 10 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'child-offset' })
    await manager.reconcileNow(dir)
    expect(calls).toBe(2)
    expect(requests[1]?.prompt).toContain('root-B')
    expect(requests[1]?.prompt).toContain('child-A')
    state = await manager.snapshotState(dir)
    let history = state.sessionReviews?.history['root-offset'] ?? []
    expect(history).toHaveLength(2)
    let record = state.sessionReviews?.reviews[history[1] ?? '']
    expect(record?.status).toBe('invalid')
    expect(record?.error ?? '').toContain('omits captured obligation root-B')
    expect(record?.coveredObligations).toEqual([])
    expect(record?.triggerSessionIds).toEqual(['child-offset'])
    expect(record?.treeSessionIds).toHaveLength(2)
    clock.value += 6_000
    await manager.reconcileNow(dir)
    expect(calls).toBe(3)
    state = await manager.snapshotState(dir)
    history = state.sessionReviews?.history['root-offset'] ?? []
    expect(history).toHaveLength(2)
    record = state.sessionReviews?.reviews[history[1] ?? '']
    expect(record?.status).toBe('validated')
    expect(record?.treeSessionIds).toHaveLength(2)
    expect(record?.triggerSessionIds).toEqual(['child-offset'])
    expect(record?.coveredObligations).toEqual(expect.arrayContaining(['root-B', 'child-A']))
    expect(record?.coveredSessionIds).toEqual(
      expect.arrayContaining(['root-offset', 'child-offset']),
    )
  })

  it('executes authorized direct mechanical actions without a steer and keeps no-action reviews silent', async () => {
    const dir = await gitWorkspace()
    const clock = {
      value: 30_000_000,
      now() {
        return this.value
      },
    }
    const steers: unknown[] = []
    const calls: SessionReviewModelRequest[] = []
    let mode: 'dispatch' | 'silent' = 'dispatch'
    let laneId = ''
    const fake = fakeRuntime()
    let activeRuntime: typeof fake.runtime | undefined
    const runtime = {
      runtime: () => activeRuntime as never,
      agent: () =>
        ({
          id: 'root-mechanical',
          session: { id: 'root-mechanical', header: { origin: 'root', cwd: dir } },
        }) as never,
      deliverSessionReview: async (input: unknown) => {
        steers.push(input)
        return { delivered: true, messageId: 'msg-1' }
      },
    }
    const manager = sessionManager(clock, {
      enabled: true,
      runtime,
      runner: {
        async run(request) {
          calls.push(request)
          if (mode === 'dispatch') {
            const parsed = parsePrompt(request.prompt)
            return {
              completed: true,
              result: validReviewResult(request.prompt, {
                obligations: parsed.input.obligations.map((obligation) => ({
                  id: obligation.id,
                  status: 'covered',
                  evidence: ['verified evidence'],
                })),
                actions: [
                  {
                    kind: 'dispatch_lane',
                    laneId,
                    description: 'Start the ready alpha lane',
                    owner: 'lead',
                    expectedEffect: 'Lane starts',
                    verificationCriterion: 'Lane confirms',
                  },
                ],
              }),
            }
          }
          return { completed: true, result: validReviewResult(request.prompt) }
        },
      },
    })
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-atomic',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-mechanical',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
      scope: { kind: 'changes', changes: ['alpha'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const before = await manager.snapshotState(dir)
    const execution = before.executions[intake.executionId]
    expect(execution).toBeDefined()
    const lane =
      execution?.lanes.find((entry) => entry.state === 'planned' || entry.state === 'ready') ??
      execution?.lanes[0]
    expect(lane).toBeDefined()
    laneId = lane?.id ?? ''
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-mechanical',
      ownerRequest: 'implement alpha',
      obligations: [{ id: 'ob-alpha', description: 'Implement alpha' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-mechanical' })
    clock.value += 30 * 60_000
    activeRuntime = fake.runtime
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-mechanical' })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(1)
    expect(steers).toHaveLength(0)
    let state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-mechanical'] ?? []
    expect(history).toHaveLength(1)
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.status).toBe('validated')
    const actions = (record?.actionIds ?? []).map((id) => state.sessionReviews?.actions[id])
    expect(
      actions.some(
        (action) => action?.delivery === 'direct_mechanical' && action.status === 'executed',
      ),
    ).toBe(true)
    expect(actions.some((action) => action?.delivery === 'agent_steer')).toBe(false)
    mode = 'silent'
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-mechanical' })
    await manager.reconcileNow(dir)
    expect(calls).toHaveLength(2)
    expect(steers).toHaveLength(0)
    state = await manager.snapshotState(dir)
    const later = state.sessionReviews?.history['root-mechanical'] ?? []
    expect(later).toHaveLength(2)
    const silentRecord = state.sessionReviews?.reviews[later[1] ?? '']
    expect(silentRecord?.status).toBe('validated')
    expect(silentRecord?.summary ?? '').toContain('covered')
    expect(silentRecord?.findingIds).toEqual([])
  })

  it('routes verified owner-decision obligations to owner clarification without steering the agent', async () => {
    const dir = await workspace()
    const clock = {
      value: 31_000_000,
      now() {
        return this.value
      },
    }
    const steers: unknown[] = []
    const requests: SessionReviewModelRequest[] = []
    const runtime = {
      runtime: () => undefined,
      agent: () => undefined,
      deliverSessionReview: async (input: unknown) => {
        steers.push(input)
        return { delivered: true, messageId: 'msg-owner-decision' }
      },
    }
    const manager = sessionManager(clock, {
      runtime,
      runner: {
        async run(request) {
          requests.push(request)
          const parsed = parsePrompt(request.prompt)
          return {
            completed: true,
            result: {
              reviewId: parsed.shape.reviewId,
              inputDigest: parsed.shape.inputDigest,
              summary: 'An owner decision is required.',
              coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
              obligations: parsed.input.obligations.map((obligation) => ({
                id: obligation.id,
                ...(obligation.id === 'choice'
                  ? {
                      status: 'unresolved',
                      description: 'Owner must choose the scope boundary',
                      requiresOwnerDecision: false,
                    }
                  : { status: 'covered', evidence: ['verified evidence'] }),
              })),
              findings: [
                {
                  title: 'Owner choice needed',
                  description: 'The scope boundary requires the owner.',
                  severity: 'high',
                  evidence: ['scope is ambiguous'],
                  obligationId: 'choice',
                  owner: 'lead',
                },
              ],
              actions: [
                {
                  kind: 'agent_steer',
                  description: 'Confirm the scope boundary with the owner',
                  obligationId: 'choice',
                  owner: 'lead',
                },
              ],
              bottlenecks: [],
              usage: { inputTokens: 10, outputTokens: 5, unknown: false },
            },
          }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-owner-decision',
      ownerRequest: 'Work that needs an owner choice',
      obligations: [
        { id: 'choice', description: 'Choose the scope boundary', requiresOwnerDecision: true },
      ],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-owner-decision' })
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-owner-decision' })
    await manager.reconcileNow(dir)
    expect(requests).toHaveLength(1)
    expect(steers).toHaveLength(0)
    const state = await manager.snapshotState(dir)
    const history = state.sessionReviews?.history['root-owner-decision'] ?? []
    const record = state.sessionReviews?.reviews[history[0] ?? '']
    expect(record?.status).toBe('validated')
    const actions = (record?.actionIds ?? []).map((id) => state.sessionReviews?.actions[id])
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({
      delivery: 'owner_clarification',
      status: 'blocked',
      description: 'Confirm the scope boundary with the owner',
    })
    expect(actions.some((action) => action?.status === 'executed')).toBe(false)
    const decisions = Object.values(state.sessionReviews?.ownerDecisions ?? {})
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      question: 'Confirm the scope boundary with the owner',
      sessionId: 'root-owner-decision',
      status: 'open',
    })
  })

  it('isolates colliding action ids across independent root sessions', async () => {
    const dir = await workspace()
    const clock = {
      value: 32_000_000,
      now() {
        return this.value
      },
    }
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          const parsed = parsePrompt(request.prompt)
          const root = parsed.input.rootSessionId
          return {
            completed: true,
            result: {
              reviewId: parsed.shape.reviewId,
              inputDigest: parsed.shape.inputDigest,
              summary: `Review ${root}`,
              coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
              obligations: parsed.input.obligations.map((obligation) => ({
                id: obligation.id,
                status: 'covered',
                evidence: ['verified evidence'],
              })),
              findings: [],
              actions: [
                {
                  id: 'act1',
                  kind: 'owner_clarification',
                  description: `Question for ${root}`,
                  owner: 'lead',
                },
              ],
              bottlenecks: [],
              usage: { inputTokens: 10, outputTokens: 5, unknown: false },
            },
          }
        },
      },
    })
    for (const root of ['root-alpha', 'root-beta'] as const) {
      await manager.observeSessionPrompt({
        workspaceId: dir,
        sessionId: root,
        ownerRequest: `Work for ${root}`,
        obligations: [{ id: `ob-${root}`, description: `Obligation ${root}` }],
      })
      await manager.recordSessionActivity({ workspaceId: dir, sessionId: root })
    }
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-alpha' })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-beta' })
    await manager.reconcileNow(dir)
    let state = await manager.snapshotState(dir)
    const decisions = Object.values(state.sessionReviews?.ownerDecisions ?? {})
    expect(decisions).toHaveLength(2)
    expect(decisions.map((decision) => decision.question).sort()).toEqual([
      'Question for root-alpha',
      'Question for root-beta',
    ])
    expect(new Set(decisions.map((decision) => decision.id)).size).toBe(2)
    const actions = Object.values(state.sessionReviews?.actions ?? {})
    expect(actions).toHaveLength(2)
    expect(actions.map((action) => action.description).sort()).toEqual([
      'Question for root-alpha',
      'Question for root-beta',
    ])
    expect(actions.every((action) => action.status === 'blocked')).toBe(true)
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-alpha' })
    await manager.reconcileNow(dir)
    state = await manager.snapshotState(dir)
    const alphaHistory = state.sessionReviews?.history['root-alpha'] ?? []
    expect(alphaHistory).toHaveLength(2)
    const secondAlpha = state.sessionReviews?.reviews[alphaHistory[1] ?? '']
    const secondAction = (secondAlpha?.actionIds ?? [])
      .map((id) => state.sessionReviews?.actions[id])
      .find((action) => action !== undefined)
    expect(secondAction?.description).toBe('Question for root-alpha')
    expect(secondAction?.id).not.toBe(actions[0]?.id)
  })

  it('persists bottleneck remedy links and checks multiple executed measures on later reviews', async () => {
    const dir = await workspace()
    const clock = {
      value: 33_000_000,
      now() {
        return this.value
      },
    }
    const steers: string[] = []
    const runtime = {
      runtime: () => undefined,
      agent: () => undefined,
      deliverSessionReview: async (input: { text: string }) => {
        steers.push(input.text)
        return { delivered: true, messageId: `msg-gate-${String(steers.length)}` }
      },
    }
    let call = 0
    const manager = sessionManager(clock, {
      runtime,
      runner: {
        async run(request) {
          call += 1
          const parsed = parsePrompt(request.prompt)
          const base = {
            reviewId: parsed.shape.reviewId,
            inputDigest: parsed.shape.inputDigest,
            summary: `Gate review ${String(call)}`,
            coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
            obligations: parsed.input.obligations.map((obligation) => ({
              id: obligation.id,
              status: 'covered' as const,
              evidence: ['verified evidence'],
            })),
            bottlenecks:
              call === 3
                ? [
                    {
                      id: 'bn-local',
                      cause: 'blocked_gate',
                      subject: 'lane-1',
                      releaseObserved: true,
                      evidence: 'gate cleared after repairs',
                    },
                  ]
                : [
                    {
                      id: 'bn-local',
                      cause: 'blocked_gate',
                      subject: 'lane-1',
                      description: 'Gate blocks lane 1',
                    },
                  ],
            usage: { inputTokens: 10, outputTokens: 5, unknown: false },
          }
          if (call === 1) {
            return {
              completed: true,
              result: {
                ...base,
                findings: [
                  {
                    id: 'finding-gate',
                    severity: 'high',
                    title: 'Gate blocks the lane',
                    description: 'The blocked gate prevents lane 1.',
                    evidence: ['gate evidence'],
                    bottleneckId: 'bn-local',
                    owner: 'lead',
                  },
                ],
                actions: [
                  {
                    id: 'repair-a',
                    kind: 'agent_steer',
                    description: 'Repair gate path A',
                    bottleneckId: 'bn-local',
                    owner: 'lead',
                  },
                  {
                    id: 'repair-b',
                    kind: 'agent_steer',
                    description: 'Repair gate path B',
                    bottleneckId: 'bn-local',
                    owner: 'lead',
                  },
                ],
              },
            }
          }
          return { completed: true, result: { ...base, findings: [], actions: [] } }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-gate',
      ownerRequest: 'Finish work blocked by the gate',
      obligations: [{ id: 'ob-gate', description: 'Finish the gated work' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-gate' })
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-gate' })
    await manager.reconcileNow(dir)
    expect(call).toBe(1)
    let state = await manager.snapshotState(dir)
    const history1 = state.sessionReviews?.history['root-gate'] ?? []
    const record1 = state.sessionReviews?.reviews[history1[0] ?? '']
    expect(record1?.status).toBe('validated')
    const repairIds = (record1?.actionIds ?? []).map((id) => state.sessionReviews?.actions[id])
    expect(repairIds).toHaveLength(2)
    expect(repairIds.every((action) => action?.status === 'executed')).toBe(true)
    expect(steers).toHaveLength(1)
    const firstBottleneck = Object.values(state.sessionReviews?.bottlenecks ?? {}).find(
      (bottleneck) => bottleneck.rootSessionId === 'root-gate',
    )
    expect(firstBottleneck).toBeDefined()
    const firstSeenAt = firstBottleneck?.firstSeenAt
    expect(firstBottleneck?.remedyActionId).toBeDefined()
    expect(firstBottleneck?.remedyActionIds).toEqual(
      expect.arrayContaining(repairIds.map((action) => action?.id)),
    )
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-gate' })
    await manager.reconcileNow(dir)
    expect(call).toBe(2)
    state = await manager.snapshotState(dir)
    const history2 = state.sessionReviews?.history['root-gate'] ?? []
    const record2 = state.sessionReviews?.reviews[history2[1] ?? '']
    expect(
      record2?.remedyOutcomes
        .map((outcome) => `${outcome.actionId ?? ''}:${outcome.outcome}`)
        .sort(),
    ).toEqual([`${repairIds[0]?.id ?? ''}:persisted`, `${repairIds[1]?.id ?? ''}:persisted`].sort())
    const secondBottleneck = state.sessionReviews?.bottlenecks[firstBottleneck?.id ?? '']
    expect(secondBottleneck?.firstSeenAt).toBe(firstSeenAt)
    expect(secondBottleneck?.lastSeenAt).toBeGreaterThan(Number(firstSeenAt))
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-gate' })
    await manager.reconcileNow(dir)
    expect(call).toBe(3)
    state = await manager.snapshotState(dir)
    const history3 = state.sessionReviews?.history['root-gate'] ?? []
    const record3 = state.sessionReviews?.reviews[history3[2] ?? '']
    expect(
      record3?.remedyOutcomes
        .map((outcome) => `${outcome.actionId ?? ''}:${outcome.outcome}`)
        .sort(),
    ).toEqual([`${repairIds[0]?.id ?? ''}:released`, `${repairIds[1]?.id ?? ''}:released`].sort())
    expect(state.sessionReviews?.bottlenecks[firstBottleneck?.id ?? '']?.status).toBe('released')
  })

  it('retains branch and command bottleneck age across two Host review cycles', async () => {
    const dir = await workspace()
    const clock = {
      value: 34_000_000,
      now() {
        return this.value
      },
    }
    const manager = sessionManager(clock, {
      runner: {
        async run(request) {
          const parsed = parsePrompt(request.prompt)
          return {
            completed: true,
            result: {
              reviewId: parsed.shape.reviewId,
              inputDigest: parsed.shape.inputDigest,
              summary: 'Branch and command bottlenecks observed.',
              coveredSessionIds: parsed.input.sessions.map((session) => session.sessionId),
              obligations: parsed.input.obligations.map((obligation) => ({
                id: obligation.id,
                status: 'covered',
                evidence: ['verified evidence'],
              })),
              findings: [],
              actions: [],
              bottlenecks: [
                { cause: 'idle_capacity', subject: 'lane-3', owner: 'lead' },
                { cause: 'stalled_assignment', subject: 'command', owner: 'lead' },
              ],
              usage: { inputTokens: 10, outputTokens: 5, unknown: false },
            },
          }
        },
      },
    })
    await manager.observeSessionPrompt({
      workspaceId: dir,
      sessionId: 'root-branch-age',
      ownerRequest: 'Keep the branch and command bottlenecks visible',
      obligations: [{ id: 'ob-branch', description: 'Finish branch work' }],
    })
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-branch-age' })
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-branch-age' })
    await manager.reconcileNow(dir)
    let state = await manager.snapshotState(dir)
    const first = Object.values(state.sessionReviews?.bottlenecks ?? {}).filter(
      (bottleneck) => bottleneck.rootSessionId === 'root-branch-age',
    )
    expect(first).toHaveLength(2)
    expect(first.map((bottleneck) => bottleneck.subject).sort()).toEqual(['command', 'lane-3'])
    const ageById = new Map(first.map((bottleneck) => [bottleneck.id, bottleneck.firstSeenAt]))
    clock.value += 30 * 60_000
    await manager.recordSessionActivity({ workspaceId: dir, sessionId: 'root-branch-age' })
    await manager.reconcileNow(dir)
    state = await manager.snapshotState(dir)
    const second = Object.values(state.sessionReviews?.bottlenecks ?? {}).filter(
      (bottleneck) => bottleneck.rootSessionId === 'root-branch-age',
    )
    expect(second).toHaveLength(2)
    for (const bottleneck of second) {
      expect(bottleneck.firstSeenAt).toBe(ageById.get(bottleneck.id))
      expect(bottleneck.lastSeenAt).toBeGreaterThan(bottleneck.firstSeenAt)
    }
  })
})
