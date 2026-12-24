import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { changePrerequisitesFor } from '../../src/host/execution/dependencies.ts'
import { createContinuousExecutionManager } from '../../src/host/execution/manager.ts'
import { projectChangePortfolio } from '../../src/host/execution/projection.ts'
import { recoverChangeLead } from '../../src/host/execution/recovery.ts'
import { executionCoordinationPaths } from '../../src/host/execution/registry.ts'
import type { ScopeResolver } from '../../src/host/execution/scope.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const runGit = promisify(execFile)
const AUTH = HostAuth.fromKey('a'.repeat(64))
const CONFIG = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await import('node:fs/promises').then((fs) =>
      fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    )
  })
  return dir
}

async function gitRepo(): Promise<string> {
  const container = await tempDir('dsh-r3-changelead-')
  const dir = join(container, 'repo')
  await mkdir(dir, { recursive: true })
  await runGit('git', ['init', '-b', 'main'], { cwd: dir })
  await runGit('git', ['config', 'user.email', 'test@example.test'], { cwd: dir })
  await runGit('git', ['config', 'user.name', 'Test'], { cwd: dir })
  await writeFile(join(dir, 'README.md'), 'base\n', 'utf8')
  await runGit('git', ['add', 'README.md'], { cwd: dir })
  await runGit('git', ['commit', '-m', 'base'], { cwd: dir })
  return dir
}

const resolver: ScopeResolver = {
  activeChanges: () => ['alpha', 'beta', 'gamma'],
  readChange: (_workspace, change) => ({
    tasks: [{ id: `${change}-1`, text: `${change} task` }],
    paths: [`src/${change}/**`],
  }),
}

function managerFor(_workspace: string, options: Record<string, unknown> = {}) {
  const manager = createContinuousExecutionManager({
    config: CONFIG,
    resolver,
    auth: async () => AUTH,
    ...options,
  })
  cleanups.push(() => manager.dispose())
  return manager
}

async function authorize(
  manager: ReturnType<typeof managerFor>,
  workspace: string,
  sessionId: string,
  changes: readonly string[],
  completion: 'implement' | 'archive' | 'integrate' = 'integrate',
  goalEpoch = 'goal:one',
  eventId = `event-${sessionId}-${changes.join('-')}-${goalEpoch}`,
) {
  return manager.recordOwnerEvent({
    eventId,
    sourceKind: 'direct_owner_event',
    rootSessionId: sessionId,
    goalEpoch,
    originTurn: 1,
    workspaceId: workspace,
    repositoryId: workspace,
    scope: { kind: 'changes', changes: [...changes] },
    completion,
  })
}

describe('Change Lead r3 P0 regressions', () => {
  it('keeps review re-check obligations after a stale PASS and keeps uncertain operations blocked on reauthorization', () => {
    const base = changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: '/work/alpha',
      leadSessionId: 'lead-1',
      completedOperations: ['review:spec'],
    })
    const stale = recoverChangeLead({
      assignment: base,
      now: 2_000,
      runtime: [],
      worktrees: {
        '/work/alpha': {
          root: '/work/alpha',
          status: 'verified',
          branch: base.branch,
          head: 'a'.repeat(40),
        },
      },
      reviews: [
        {
          unitId: 'spec',
          taskIds: [],
          verdict: 'PASS',
          verified: true,
          reviewedRevision: 'r1',
          currentRevision: 'r2',
        },
      ],
    })
    expect(stale.report.completedOperations).not.toContain('review:spec')
    expect(stale.report.outstandingObligations).toContain('review:spec')

    const suspended = changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: '/work/alpha',
      state: 'suspended',
      leadSessionId: undefined,
    })
    const blocked = recoverChangeLead({
      assignment: suspended,
      now: 2_000,
      runtime: [],
      worktrees: {
        '/work/alpha': {
          root: '/work/alpha',
          status: 'verified',
          branch: suspended.branch,
          head: 'a'.repeat(40),
        },
      },
      integrations: [
        {
          integrationId: 'int-1',
          status: 'unknown',
          verified: false,
          target: 'main',
          inputDigests: [],
        },
      ],
      authorization: {
        valid: true,
        authorizationId: 'auth-renewed',
        rootSessionId: suspended.rootSessionId,
      },
    })
    expect(blocked.report.status).toBe('blocked')
    expect(blocked.assignment.state).toBe('suspended')
  })

  it('refuses replacement from prior-generation or resident observations', () => {
    const live = changeLeadAssignmentFixture({
      change: 'alpha',
      canonicalWorkspace: '/work/alpha',
      leadSessionId: 'lead-2',
      generation: 2,
    })
    const prior = recoverChangeLead({
      assignment: live,
      now: 2_000,
      runtime: [
        {
          parentSessionId: live.rootSessionId,
          childId: 'lead-1',
          assignmentId: live.assignmentId,
          status: 'exited',
        },
      ],
      worktrees: {
        '/work/alpha': {
          root: '/work/alpha',
          status: 'verified',
          branch: live.branch,
          head: 'a'.repeat(40),
        },
      },
      replacementLeadSessionId: 'lead-3',
    })
    expect(prior.assignment.generation).toBe(2)
    expect(prior.report.status).not.toBe('replaced')

    const resident = recoverChangeLead({
      assignment: live,
      now: 2_000,
      runtime: [
        {
          parentSessionId: live.rootSessionId,
          childId: 'lead-2',
          status: 'exited',
          resident: true,
        },
      ],
      worktrees: {
        '/work/alpha': {
          root: '/work/alpha',
          status: 'verified',
          branch: live.branch,
          head: 'a'.repeat(40),
        },
      },
      replacementLeadSessionId: 'lead-3',
    })
    expect(resident.report.status).not.toBe('replaced')
    expect(resident.assignment.generation).toBe(2)
  })

  it('uses required dependency revisions ahead of untrusted applied values', () => {
    expect(
      changePrerequisitesFor({
        id: 'beta->alpha:implementation',
        change: 'beta',
        predecessor: 'alpha',
        kind: 'implementation',
        prerequisite: 'implementation input',
        requiredRevision: 'required-pin',
        appliedRevision: 'untrusted-applied',
      }),
    ).toEqual([
      {
        kind: 'implementation_ready',
        targetId: 'alpha',
        requiredRevision: 'required-pin',
      },
    ])
  })

  it('validates root execution ownership on assignment, activates managed leads and reports assignment conflicts on begin', async () => {
    const repo = await gitRepo()
    let sequence = 0
    const runtime = {
      manager: { resident: new Map<string, unknown>(), materializations: new Set<unknown>() },
      config: { maxDepth: { get: () => 2 }, maxActiveSubagents: { get: () => 8 } },
      getProvider: () => ({ name: 'spawn', continuable: true, coldResume: true }),
      interrupt: () => true,
      async startActivation() {
        sequence += 1
        return {
          childId: `child-${String(sequence)}`,
          messageId: 'message-1',
          result: Promise.resolve({ stopReason: 'completed' }),
          dispose: async () => undefined,
        }
      },
    }
    const rootAgent = { id: 'root-1', session: { id: 'root-1' }, ctx: { on: () => () => {} } }
    const manager = managerFor(repo, {
      runtime: {
        runtime: () => runtime as never,
        agent: (sessionId: string) => (sessionId === 'root-1' ? (rootAgent as never) : undefined),
      },
    })
    const intake = await authorize(manager, repo, 'root-1', ['alpha'])
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const foreign = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-other',
      rootExecutionId: intake.executionId,
      change: 'alpha',
    })
    expect(foreign).toMatchObject({ ok: false, code: 'ROOT_EXECUTION_REQUIRED' })
    const outsideScope = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'beta',
    })
    expect(outsideScope).toMatchObject({ ok: false, code: 'ROOT_EXECUTION_REQUIRED' })

    const begun = await manager.begin(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { scope: { kind: 'changes', changes: ['alpha'] }, completion: 'integrate' },
    )
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    if (!begun.ok) return
    expect(begun.changeLeadCapability).toMatchObject({ managed: true })
    const created = await manager.getChangeLead(repo, 'alpha')
    expect(created?.leadSessionId).toMatch(/^child-[0-9]+$/)

    const second = await authorize(manager, repo, 'root-1', ['alpha'], 'integrate', 'goal:two')
    expect(second.status).toBe('authorized')
    if (second.status !== 'authorized') return
    const conflict = await manager.begin(
      { sessionId: 'root-1', workspace: repo, repositoryId: repo },
      { scope: { kind: 'changes', changes: ['alpha'] }, completion: 'integrate' },
    )
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) {
      expect(conflict.error.code).toBe('ASSIGNMENT_CONFLICT')
      expect(conflict.error.details?.existingOwner).toBe('root-1')
    }
  })

  it('authenticates delegated delivery updates, rejects merged claims and preserves unverified obligations', async () => {
    const repo = await gitRepo()
    const manager = managerFor(repo)
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'archive')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const assigned = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      leadSessionId: 'lead-alpha',
    })
    expect(assigned.ok).toBe(true)
    if (!assigned.ok) return
    const canonical = assigned.assignment.canonicalWorkspace
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        obligations: ['review:alpha'],
      }),
    ).toMatchObject({ ok: false, code: 'NOT_ACCOUNTABLE_LEAD' })
    expect(
      await manager.updateChangeLeadDelivery(repo, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        obligations: ['review:alpha'],
      }),
    ).toMatchObject({ ok: false, code: 'FOREIGN_WORKSPACE' })
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        obligations: ['review:alpha'],
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        milestone: 'merged',
        mergedRevision: 'f'.repeat(40),
      }),
    ).toMatchObject({ ok: false, code: 'ROOT_ONLY' })
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        obligations: [],
        completedOperations: [],
      }),
    ).toMatchObject({ ok: true })
    expect((await manager.getChangeLead(repo, 'alpha'))?.obligations).toEqual(['review:alpha'])
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        obligations: ['verify-failed:batch-x:alpha:f:b'],
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(canonical, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        obligations: [],
        outstanding: [],
        completedOperations: ['verify-failed:batch-x:alpha:f:b'],
      }),
    ).toMatchObject({ ok: true })
    expect((await manager.getChangeLead(repo, 'alpha'))?.obligations).toEqual(
      expect.arrayContaining(['review:alpha', 'verify-failed:batch-x:alpha:f:b']),
    )
  })

  it('releases direct writes only for the matching owner call and enforces queue ownership and merge boundary', async () => {
    const repo = await gitRepo()
    const manager = managerFor(repo)
    const intake = await authorize(manager, repo, 'root-1', ['alpha'], 'implement')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const assigned = await manager.assignChangeLead(repo, {
      rootSessionId: 'root-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      leadSessionId: 'lead-alpha',
      writing: true,
    })
    expect(assigned.ok).toBe(true)
    expect(
      await manager.releaseChangeLeadWrite(repo, {
        change: 'alpha',
        leadSessionId: 'lead-other',
        callId: 'call-1',
      }),
    ).toMatchObject({ ok: true, released: false })
    expect(
      await manager.releaseChangeLeadWrite(repo, {
        change: 'alpha',
        leadSessionId: 'lead-alpha',
        callId: 'call-other',
      }),
    ).toMatchObject({ ok: true, released: false })
    expect((await manager.getChangeLead(repo, 'alpha'))?.writing).toBe(true)

    expect(await manager.integrationQueueStatus(repo, {})).toMatchObject({
      ok: false,
      code: 'OWNERSHIP_DENIED',
    })
    expect(await manager.verifyQueuedIntegrationBatch(repo, { batchId: 'missing' })).toMatchObject({
      ok: false,
      code: 'OWNERSHIP_DENIED',
    })
    expect(await manager.enqueueIntegrationBatches(repo, { targetBaseRef: 'main' })).toMatchObject({
      ok: false,
      code: 'OWNERSHIP_DENIED',
    })
    let authorizeCalls = 0
    expect(
      await manager.integrateQueuedChange(repo, {
        change: 'alpha',
        base: 'main',
        ownerSessionId: 'root-1',
        authorize: async () => {
          authorizeCalls += 1
          return { ok: true }
        },
      }),
    ).toMatchObject({ ok: false, code: 'BOUNDARY_DENIED' })
    expect(authorizeCalls).toBe(0)
  })

  it('isolates checkpoint snapshots from neighboring workspaces and foreign reservations', async () => {
    const repo = await gitRepo()
    const otherWorkspace = await tempDir('dsh-r3-other-workspace-')
    const manager = managerFor(repo)
    const first = await authorize(manager, repo, 'root-a', ['alpha'])
    const second = await authorize(manager, repo, 'root-b', ['beta'])
    expect(first.status).toBe('authorized')
    expect(second.status).toBe('authorized')
    if (first.status !== 'authorized' || second.status !== 'authorized') return
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'root-a',
        rootExecutionId: first.executionId,
        change: 'alpha',
        leadSessionId: 'lead-alpha',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'root-b',
        rootExecutionId: second.executionId,
        change: 'beta',
        leadSessionId: 'lead-beta-secret',
        writing: true,
      }),
    ).toMatchObject({ ok: true })
    expect(await manager.checkpointContext(otherWorkspace, 'root-a')).toBeUndefined()
    const snapshot = await manager.checkpointContext(repo, 'root-a')
    expect(snapshot).toBeDefined()
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('lead-beta-secret')
    expect(serialized).not.toContain('change-lead:change-lead:beta')
    expect(serialized).not.toContain('beta')
  })

  it('scopes dependency ids per consumer, strips plan applied revisions and preserves confirmed applied state across scope revisions', async () => {
    const repo = await gitRepo()
    const facts: Record<string, readonly Record<string, unknown>[]> = {
      beta: [
        {
          id: 'shared',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'implementation',
          prerequisite: 'implementation input',
          requiredRevision: 'r1',
          appliedRevision: 'untrusted-plan-value',
        },
        {
          id: 'archive',
          change: 'beta',
          predecessor: 'alpha',
          kind: 'completion',
          prerequisite: 'archive',
          requiredRevision: 'b1',
        },
      ],
      gamma: [
        {
          id: 'archive',
          change: 'gamma',
          predecessor: 'alpha',
          kind: 'completion',
          prerequisite: 'archive',
          requiredRevision: 'g1',
        },
      ],
    }
    const dependencyResolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta', 'gamma'],
      readChange: (_workspace, change) => ({
        tasks: [{ id: `${change}-1`, text: `${change} task` }],
        paths: [`src/${change}/**`],
        ...(facts[change] === undefined ? {} : { dependencies: facts[change] as never }),
      }),
    }
    const manager = managerFor(repo, { resolver: dependencyResolver })
    const first = await manager.recordOwnerEvent({
      eventId: 'deps-initial',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-deps',
      goalEpoch: 'goal:deps',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(first.status).toBe('authorized')
    const initial = await manager.snapshotState(repo)
    const betaEntries = Object.values(initial.changeDependencies ?? {}).filter(
      (dependency) => dependency.change === 'beta',
    )
    expect(betaEntries.map((dependency) => dependency.id).sort()).toEqual(['archive', 'shared'])
    const shared = betaEntries.find((dependency) => dependency.id === 'shared')
    expect(shared?.requiredRevision).toBe('r1')
    expect(shared?.appliedRevision).toBeUndefined()

    const paths = await executionCoordinationPaths(repo)
    const statePath = join(paths.directory, 'workflows-state.json')
    const envelope = JSON.parse(
      await (await import('node:fs/promises')).readFile(statePath, 'utf8'),
    ) as {
      version: 1
      state: Record<string, unknown>
      signature: string
    }
    const mutated = {
      ...envelope.state,
      changeDependencies: Object.fromEntries(
        Object.entries(
          (envelope.state.changeDependencies as Record<string, Record<string, unknown>>) ?? {},
        ).map(([key, dependency]) =>
          key.includes('shared')
            ? [key, { ...dependency, requiredRevision: 'r2', appliedRevision: 'r2' }]
            : [key, dependency],
        ),
      ),
    }
    await (await import('node:fs/promises')).writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        state: mutated,
        signature: AUTH.sign('workflows/execution-state/v1', mutated),
      }),
      'utf8',
    )
    const expanded = await manager.recordOwnerEvent({
      eventId: 'deps-expand',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-deps',
      goalEpoch: 'goal:deps',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
    })
    expect(expanded.status).toBe('authorized')
    const afterExpand = await manager.snapshotState(repo)
    const deps = Object.values(afterExpand.changeDependencies ?? {})
    expect(
      deps.filter((dependency) => dependency.change === 'gamma').map((dependency) => dependency.id),
    ).toEqual(['archive'])
    const preserved = deps.find(
      (dependency) => dependency.change === 'beta' && dependency.id === 'shared',
    )
    expect(preserved?.requiredRevision).toBe('r2')
    expect(preserved?.appliedRevision).toBe('r2')

    facts.beta = []
    const narrowed = await manager.recordOwnerEvent({
      eventId: 'deps-remove',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-deps',
      goalEpoch: 'goal:deps',
      originTurn: 1,
      workspaceId: repo,
      repositoryId: repo,
      scope: { kind: 'changes', changes: ['alpha', 'beta', 'gamma'] },
      boundaryRevision: true,
    })
    expect(narrowed.status).toBe('authorized')
    const afterRemoval = await manager.snapshotState(repo)
    expect(
      Object.values(afterRemoval.changeDependencies ?? {}).some(
        (dependency) => dependency.change === 'beta',
      ),
    ).toBe(false)
    expect(
      Object.values(afterRemoval.changeDependencies ?? {}).some(
        (dependency) => dependency.change === 'gamma',
      ),
    ).toBe(true)
  })

  it('completes archive-boundary portfolios after the archived candidate without requiring a merge', async () => {
    const repo = await gitRepo()
    const manager = managerFor(repo)
    const intake = await authorize(manager, repo, 'root-a', ['alpha'], 'archive')
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    expect(
      await manager.assignChangeLead(repo, {
        rootSessionId: 'root-a',
        rootExecutionId: intake.executionId,
        change: 'alpha',
        leadSessionId: 'lead-alpha',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await manager.updateChangeLeadDelivery(repo, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        implementationRevision: 'a'.repeat(40),
        verificationRevision: 'b'.repeat(40),
        archivedRevision: 'c'.repeat(40),
        milestone: 'ready_for_merge',
      }),
    ).toMatchObject({ ok: false })
    const state = await manager.snapshotState(repo)
    const baseAssignment = state.changeLeads?.alpha
    if (baseAssignment === undefined) return
    const direct = {
      ...state,
      changeLeads: {
        ...state.changeLeads,
        alpha: {
          ...baseAssignment,
          delivery: {
            milestone: 'ready_for_merge' as const,
            implementationRevision: 'a'.repeat(40),
            verificationRevision: 'b'.repeat(40),
            archivedRevision: 'c'.repeat(40),
            outstanding: [],
          },
          obligations: [],
        },
      },
    }
    const portfolio = projectChangePortfolio(direct, {
      now: 1_000,
      workspaceId: repo,
      authorizedExecutionIds: new Set([intake.executionId]),
      authorizedChanges: ['alpha'],
      dependencyBlockers: {},
    })
    expect(portfolio.complete).toBe(true)
    expect(portfolio.changes.items[0]?.state).toBe('delivered')
  })
})
