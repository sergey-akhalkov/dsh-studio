import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { currentSpecDigest, scopedCurrentWorktreeDigest } from '../../src/host/evidence.ts'
import { EMPTY_EXECUTION_REGISTRY } from '../../src/host/execution/contracts.ts'
import { evaluateChangeDependencies } from '../../src/host/execution/dependencies.ts'
import {
  type ContinuousExecutionManager,
  createContinuousExecutionManager,
} from '../../src/host/execution/manager.ts'
import {
  projectChangePortfolio,
  projectExecutionStatus,
} from '../../src/host/execution/projection.ts'
import { recoverChangeLead } from '../../src/host/execution/recovery.ts'
import { submitManagedReviewStarts } from '../../src/host/execution/reviews.ts'
import { defaultGit } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply } from '../../src/host/index.ts'
import {
  authorizeMerge,
  readMergeState,
  runManagedBaseUpdate,
} from '../../src/host/merge-authorization.ts'
import { readExpectedConformance } from '../../src/host/spec-conformance.ts'
import { taskIdOf } from '../../src/host/tasks.ts'
import {
  ControlledRuntime,
  changeLeadAssignmentFixture,
  createIsolatedWorkspace,
  createProbeClock,
  taskReviewDefinition,
} from './fixtures.ts'

const cleanups: Array<() => Promise<void> | void> = []
const TEST_QUALIFICATION = {
  unattendedExecution: true,
  reasons: ['controlled Host integration fixture'],
} as const

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('Change Lead portfolio projection acceptance', () => {
  it('exposes bounded status for fifteen concurrent changes with aggregate progress, blockers and retained obligations', () => {
    const leads = Array.from({ length: 15 }, (_, index) => {
      const change = `change-${String(index).padStart(2, '0')}`
      const delivered = index < 2
      return changeLeadAssignmentFixture({
        change,
        canonicalWorkspace: `/worktrees/wt-${change}`,
        leadSessionId: `lead-${change}`,
        state: delivered
          ? 'delivered'
          : index === 2
            ? 'suspended'
            : index === 3
              ? 'parked'
              : 'active',
        phase: delivered ? 'delivered' : index === 5 ? 'reviewing' : 'implementing',
        obligations:
          index === 4
            ? ['review:spec-review']
            : index === 5
              ? ['review:task-review:section-1']
              : [],
        delivery: {
          milestone: delivered
            ? 'merged'
            : index === 6
              ? 'prepared_for_verification'
              : 'implementing',
          ...(delivered ? { mergedRevision: 'f'.repeat(40) } : {}),
          outstanding: index === 4 ? ['tick:change-04#2'] : [],
        },
      })
    })
    const state = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: {
        'exec-root': {
          executionId: 'exec-root',
          authorizationId: 'auth-root',
          rootSessionId: 'root-session',
          workspaceId: 'workspace',
          repositoryId: 'repo-test',
          scopeRevision: 1,
          state: 'active',
          completion: 'integrate',
          parallel: true,
          writingLimit: 8,
          maxWriteLanes: 8,
          assessmentIntervalSeconds: 900,
          outcomes: [],
          units: [],
          lanes: [],
          assessmentsDue: [],
          bottleneckIds: [],
          generation: 1,
          cancellationGeneration: 0,
        },
      } as never,
      changeLeads: Object.fromEntries(leads.map((entry) => [entry.change, entry])),
    }
    const portfolio = projectChangePortfolio(state, {
      now: 50_000,
      limit: 10,
      dependencyBlockers: { 'change-07': 'archive and accepted main spec of backlog' },
    })
    expect(portfolio.totalChanges).toBe(15)
    expect(portfolio.changes.total).toBe(15)
    expect(portfolio.changes.items).toHaveLength(10)
    expect(portfolio.changes.truncated).toBe(true)
    expect(portfolio.nextOffset).toBe(10)
    expect(portfolio.progress).toMatchObject({
      delivered: 2,
      merged: 2,
      preparedForVerification: 1,
      waiting: 1,
      blocked: 1,
      outstandingObligations: 3,
    })
    expect(portfolio.complete).toBe(false)
    const entry04 = portfolio.changes.items.find((entry) => entry.change === 'change-04')
    expect(entry04).toMatchObject({
      accountableLead: 'lead-change-04',
      outstandingCount: 2,
    })
    expect(entry04?.nextAction).toContain('resolve obligation')
    const entry07 = portfolio.changes.items.find((entry) => entry.change === 'change-07')
    expect(entry07?.unmetDependency).toContain('backlog')
    expect(entry07?.nextAction).toContain('unmet dependency')
    const entry05 = portfolio.changes.items.find((entry) => entry.change === 'change-05')
    expect(entry05).toMatchObject({ reviewState: 'pending' })
    const remaining = projectChangePortfolio(state, { now: 50_000, limit: 10, offset: 10 })
    expect(remaining.changes.items).toHaveLength(5)
    expect(remaining.nextOffset).toBeUndefined()
    expect(
      projectChangePortfolio(state, { now: 50_000, change: 'change-14' }).changes.items,
    ).toHaveLength(1)

    const projection = projectExecutionStatus(state, { workspaceId: 'workspace', now: 50_000 })
    expect(projection.availability).toBe('available')
    expect(projection.changePortfolio?.totalChanges).toBe(15)
    expect(projection.changePortfolio?.changes.items).toHaveLength(10)
    const legacy = projectExecutionStatus(EMPTY_EXECUTION_REGISTRY, {
      workspaceId: 'workspace',
      now: 50_000,
    })
    expect(legacy.changePortfolio).toBeUndefined()
  })

  it('reports completion only when every authorized change is delivered, merged and obligation-free', () => {
    const completeLeads = ['alpha', 'beta'].map((change) =>
      changeLeadAssignmentFixture({
        change,
        canonicalWorkspace: `/worktrees/wt-${change}`,
        state: 'delivered',
        phase: 'delivered',
        delivery: {
          milestone: 'merged',
          outstanding: [],
          mergedRevision: 'f'.repeat(40),
        },
      }),
    )
    const complete = projectChangePortfolio(
      {
        ...EMPTY_EXECUTION_REGISTRY,
        changeLeads: Object.fromEntries(completeLeads.map((entry) => [entry.change, entry])),
      },
      { now: 60_000 },
    )
    expect(complete.complete).toBe(true)
    expect(complete.progress).toMatchObject({ delivered: 2, merged: 2 })
    const firstComplete = completeLeads[0]
    if (firstComplete === undefined) throw new Error('the complete lead fixture is missing')
    const pendingObligation = projectChangePortfolio(
      {
        ...EMPTY_EXECUTION_REGISTRY,
        changeLeads: {
          alpha: {
            ...firstComplete,
            obligations: ['review:final'],
            delivery: { milestone: 'merged', outstanding: ['review:final'] },
          },
        },
      },
      { now: 60_000 },
    )
    expect(pendingObligation.complete).toBe(false)
    expect(pendingObligation.progress.outstandingObligations).toBe(1)
  })

  it('isolates portfolio and status projections to the requesting worktree and surfaces authorized changes without assignments', () => {
    const execution = (
      executionId: string,
      rootSessionId: string,
      workspaceId: string,
      changes: readonly string[],
    ) =>
      ({
        executionId,
        authorizationId: `auth-${executionId}`,
        rootSessionId,
        workspaceId,
        repositoryId: 'repo-shared',
        scopeRevision: 1,
        state: 'running',
        completion: 'integrate',
        parallel: true,
        writingLimit: 8,
        maxWriteLanes: 8,
        assessmentIntervalSeconds: 900,
        outcomes: [],
        units: changes.map((change) => ({
          id: change,
          change,
          tasks: [],
          paths: [`src/${change}/**`],
        })),
        lanes: [],
        assessmentsDue: [],
        bottleneckIds: [],
        generation: 1,
        cancellationGeneration: 0,
      }) as never
    const alpha = changeLeadAssignmentFixture({
      change: 'change-alpha',
      rootSessionId: 'root-a',
      rootExecutionId: 'exec-a',
      canonicalWorkspace: '/worktrees/wt-alpha',
      leadSessionId: 'lead-alpha',
    })
    const beta = changeLeadAssignmentFixture({
      change: 'change-beta',
      rootSessionId: 'root-b',
      rootExecutionId: 'exec-b',
      canonicalWorkspace: '/worktrees/wt-beta',
      leadSessionId: 'lead-beta',
      obligations: ['review:secret-beta'],
    })
    const state = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: {
        'exec-a': execution('exec-a', 'root-a', 'workspace-a', ['change-alpha', 'change-missing']),
        'exec-b': execution('exec-b', 'root-b', 'workspace-b', ['change-beta']),
      },
      changeLeads: { 'change-alpha': alpha, 'change-beta': beta },
    }
    const portfolio = projectChangePortfolio(state, {
      now: 70_000,
      authorizedExecutionIds: new Set(['exec-a']),
      authorizedChanges: ['change-alpha', 'change-missing'],
    })
    expect(portfolio.totalChanges).toBe(2)
    expect(portfolio.changes.items.map((entry) => entry.change)).toEqual([
      'change-alpha',
      'change-missing',
    ])
    expect(portfolio.complete).toBe(false)
    expect(portfolio.progress.outstandingObligations).toBe(1)
    expect(portfolio.changes.items.some((entry) => entry.change === 'change-beta')).toBe(false)
    expect(JSON.stringify(portfolio)).not.toContain('secret-beta')
    const missing = portfolio.changes.items.find((entry) => entry.change === 'change-missing')
    expect(missing).toMatchObject({
      state: 'blocked',
      outstandingObligations: ['assignment:missing'],
    })
    expect(missing?.nextAction).toContain('assign an accountable Change Lead')
    const status = projectExecutionStatus(state, {
      workspaceId: 'workspace-a',
      now: 70_000,
    })
    expect(status.executions.items.map((entry) => entry.executionId)).toEqual(['exec-a'])
    expect(status.changePortfolio?.totalChanges).toBe(2)
    expect(
      status.changePortfolio?.changes.items.some((entry) => entry.change === 'change-beta'),
    ).toBe(false)
    expect(status.changePortfolio?.complete).toBe(false)
    expect(status.foreignPressure.executionCount).toBe(1)
  })
})

type Listener = (...args: unknown[]) => unknown
type ToolDefinitionLike = {
  readonly name?: string
  readonly execute?: (args: unknown, exec: { readonly agent?: unknown }) => Promise<unknown>
}
type CommandDefinitionLike = {
  readonly name?: string
  readonly handler?: (invocation: {
    readonly agent?: unknown
    readonly rawInput?: unknown
  }) => Promise<unknown>
}

function deferred<T>() {
  let resolveValue: (value: T | PromiseLike<T>) => void = () => undefined
  const promise = new Promise<T>((resolvePromise) => {
    resolveValue = resolvePromise
  })
  return { promise, resolve: resolveValue }
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  }).trim()
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, ...path.split('/'))
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function commit(root: string, message: string): Promise<string> {
  git(root, 'add', '-A')
  git(root, 'commit', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

async function repository(): Promise<{ readonly root: string; readonly container: string }> {
  const container = await mkdtemp(join(tmpdir(), 'change-lead-acceptance-'))
  cleanups.push(() =>
    rm(container, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  )
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  await write(root, '.gitignore', '.dsh/\n.tmp/\n')
  await write(root, '.gitattributes', '* -text\n')
  return { root, container }
}

async function writeActiveChange(root: string, change: string): Promise<void> {
  await write(root, `openspec/changes/${change}/proposal.md`, `# Proposal ${change}\n`)
  await write(root, `openspec/changes/${change}/design.md`, `# Design ${change}\n`)
  await write(
    root,
    `openspec/changes/${change}/tasks.md`,
    `# Tasks\n\n## 1. Lane (owns \`src/**\`)\n\n- [ ] 1.1 Done\n`,
  )
}

async function prepareArchivedCandidate(
  worktree: string,
  change: string,
  files: Readonly<Record<string, string>>,
  options?: { readonly cleanBaseUpdate?: { readonly root: string } },
): Promise<{
  readonly activeHead: string
  readonly updatedHead?: string
  readonly archivedHead: string
  readonly archivedPath: string
}> {
  const taskId = taskIdOf('Done')
  await write(
    worktree,
    `openspec/changes/${change}/tasks.md`,
    `# Tasks\n\n## 1. Lane (owns \`src/**\`)\n\n- [x] 1.1 Done\n`,
  )
  for (const [path, content] of Object.entries(files)) await write(worktree, path, content)
  await write(
    worktree,
    `openspec/changes/${change}/specs/${change}/spec.md`,
    `# ${change}\n\n## ADDED Requirements\n\n### Requirement: ${change} behavior\n${change} behavior.\n`,
  )
  const conformanceDerived = await readExpectedConformance(
    join(worktree, 'openspec', 'changes', change),
  )
  const conformance = conformanceDerived.ok
    ? conformanceDerived.expected.ids.map((id) => ({ id, status: 'met', evidence: 'test' }))
    : []
  await write(
    worktree,
    `openspec/changes/${change}/reviews/${taskId}.json`,
    JSON.stringify({
      rule: 'task-review',
      change,
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  const activeHead = await commit(worktree, `${change} implementation and approval`)
  const specDigest = await currentSpecDigest(worktree, change)
  if (specDigest === undefined) throw new Error(`spec digest missing for ${change}`)
  const scopeDigest = await scopedCurrentWorktreeDigest(worktree, change, specDigest, defaultGit)
  if (scopeDigest === undefined) throw new Error(`scope digest missing for ${change}`)
  await write(
    worktree,
    `.dsh/workflows/records/spec-review/${change}/spec.json`,
    JSON.stringify({
      rule: 'spec-review',
      change,
      phase: 'spec',
      scope: 'whole',
      digest: specDigest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  await write(
    worktree,
    `.dsh/workflows/records/integration-review/${change}/integration.json`,
    JSON.stringify({
      rule: 'integration-review',
      change,
      phase: 'integration',
      scope: 'whole',
      workspace: worktree,
      digest: scopeDigest,
      scopeDigest,
      reviewedHead: activeHead,
      verdict: 'PASS',
      findings: [],
      conformance,
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  let updatedHead: string | undefined
  if (options?.cleanBaseUpdate !== undefined) {
    const root = options.cleanBaseUpdate.root
    await write(root, `docs/base-${change}.md`, `${change} base advance\n`)
    await commit(root, `${change} base advance`)
    const updated = await runManagedBaseUpdate({
      workspace: worktree,
      change,
      branch: `change/${change}`,
      base: 'main',
      runGit: defaultGit,
    })
    if (!updated.ok) throw new Error(updated.reason)
    updatedHead = updated.head
  }
  await mkdir(join(worktree, 'openspec', 'changes', 'archive'), { recursive: true })
  git(worktree, 'mv', `openspec/changes/${change}`, `openspec/changes/archive/2026-12-17-${change}`)
  try {
    const deltaSpec = await readFile(
      join(
        worktree,
        'openspec',
        'changes',
        'archive',
        `2026-12-17-${change}`,
        'specs',
        change,
        'spec.md',
      ),
      'utf8',
    )
    await write(worktree, `openspec/specs/${change}/spec.md`, deltaSpec)
  } catch {
    // Changes without delta specs need no main-spec synchronization.
  }
  const archivedHead = await commit(worktree, `${change} archive`)
  return {
    activeHead,
    ...(updatedHead === undefined ? {} : { updatedHead }),
    archivedHead,
    archivedPath: `openspec/changes/archive/2026-12-17-${change}`,
  }
}

function fakeHost(workspace: string) {
  const previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  process.env.DSH_WORKFLOWS_HOST_KEY = 'b'.repeat(64)
  cleanups.push(() => {
    if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
    else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
  })
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const toolDefinitions: ToolDefinitionLike[] = []
  const commandDefinitions: CommandDefinitionLike[] = []
  const disposers: Array<() => void> = []
  const toolCalls: Array<{ name: string; arguments?: unknown }> = []
  let status = 'idle'
  let subagents: unknown
  const agent: Record<string, unknown> = {
    id: 'session-1',
    session: {
      id: 'session-1',
      header: { origin: 'root', cwd: workspace },
      snapshotEvents: () => [],
      on: () => () => {},
    },
    ctx: { on: () => () => {} },
    steer: () => {},
    cancel: () => {},
    inbox: { remove: () => true },
  }
  Object.defineProperty(agent, 'status', {
    enumerable: true,
    get: () => status,
    set: (value: string) => {
      status = value
    },
  })
  const agents = [agent]
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agents.find((entry) => entry.id === id),
          list: () => agents,
        }
      }
      if (name === 'workingDirectory') {
        return {
          get: () => (agent.session as { header: { cwd: string } }).header.cwd,
        }
      }
      if (name === 'fs') return { watch: async () => async () => {} }
      if (name === 'connection') {
        return { fetch: { register: () => () => {} } }
      }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: ToolDefinitionLike) => {
            toolDefinitions.push(definition)
            return () => {}
          },
        }
      }
      if (name === 'commands') {
        return {
          register: (definition: CommandDefinitionLike) => {
            commandDefinitions.push(definition)
            return () => {}
          },
        }
      }
      if (name === 'subagents') return subagents
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'delegationRulesStatus') {
        return {
          workflowOwned: false,
          specReview: true,
          taskProgress: true,
          laneFanout: true,
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
  }
  const dispatch = async (name: string, args: unknown[]): Promise<unknown> => {
    const list = [...(listeners.get(name) ?? [])].reverse()
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
      const [payload, finalNext] = args
      let next: () => unknown = () => (finalNext as () => unknown)()
      for (const listener of list) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of list) result = await listener(...args)
    return result
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    let outcome: unknown
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      outcome = await dispatch(name, args)
      const reason =
        typeof outcome === 'object' && outcome !== null && 'reason' in outcome
          ? String((outcome as { reason?: unknown }).reason ?? '')
          : typeof outcome === 'string'
            ? outcome
            : JSON.stringify(outcome ?? '')
      if (
        !reason.includes('workflows state is being prepared') &&
        !reason.includes('run history could not be read completely') &&
        !reason.includes('being prepared; retry the call')
      ) {
        return outcome
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return outcome
  }
  const shellNext = async () => {
    toolCalls.push({ name: 'executed' })
    return {
      isError: false,
      value: { text: 'executed' },
      content: [{ type: 'text', text: 'executed' }],
    }
  }
  return {
    ctx,
    agent,
    provided,
    toolDefinitions,
    commandDefinitions,
    toolCalls,
    emit,
    emitOnce: (name: string, ...args: unknown[]) => dispatch(name, args),
    shellNext,
    setSubagents: (runtime: unknown) => {
      subagents = runtime
    },
    dispose: () => {
      for (const disposer of disposers.splice(0).reverse()) {
        try {
          disposer()
        } catch {
          // best-effort teardown
        }
      }
    },
  }
}

function fakeSubagentRuntime(options: { readonly managed: boolean }) {
  let sequence = 0
  return {
    manager: { resident: new Map<string, unknown>(), materializations: new Set<unknown>() },
    config: {
      maxDepth: { get: () => (options.managed ? 2 : 1) },
      maxActiveSubagents: { get: () => (options.managed ? 32 : 8) },
    },
    getProvider: (name: string) =>
      name === 'spawn'
        ? { name: 'spawn', continuable: true, coldResume: options.managed }
        : undefined,
    interrupt: () => true,
    async startActivation() {
      sequence += 1
      return {
        childId: `child-${String(sequence)}`,
        messageId: `message-${String(sequence)}`,
        result: Promise.resolve({ stopReason: 'completed' }),
        dispose: async () => undefined,
      }
    },
  }
}

describe('Host integration queue and Change Lead write admission', () => {
  it('creates fifteen durable Change Lead assignments through the authorized Host begin path and reports manual fallback without claiming managed delegation', async () => {
    const { root } = await repository()
    await write(root, 'README.md', 'base\n')
    const changes = Array.from(
      { length: 15 },
      (_, index) => `change-${String(index).padStart(2, '0')}`,
    )
    for (const change of changes) await writeActiveChange(root, change)
    await commit(root, 'fifteen active changes')
    const host = fakeHost(root)
    cleanups.push(host.dispose)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const execution = host.provided.get(
      'workflowsExecution',
    ) as unknown as ContinuousExecutionManager
    cleanups.push(() => execution.dispose())
    const intake = await execution.recordOwnerEvent({
      eventId: 'host-begin-fifteen',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: root,
      repositoryId: root,
      scope: { kind: 'changes', changes },
      completion: 'integrate',
    })
    expect(intake.status).toBe('authorized')
    host.setSubagents(fakeSubagentRuntime({ managed: true }))
    const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows')
    expect(tool?.execute).toBeTypeOf('function')
    if (tool?.execute === undefined) return
    const begun = JSON.parse(
      String(
        (
          (await tool.execute(
            {
              action: 'execution_begin',
              scope: { kind: 'changes', changes },
              completion: 'integrate',
              parallel: false,
            },
            { agent: host.agent },
          )) as { text: string }
        ).text,
      ),
    ) as {
      readonly ok: boolean
      readonly executionId?: string
      readonly changeLeadCapability?: { readonly managed: boolean; readonly fallback: string }
    }
    expect(begun.ok, JSON.stringify(begun)).toBe(true)
    expect(begun.changeLeadCapability).toMatchObject({ managed: true, fallback: 'managed' })
    const leads = await execution.listChangeLeads(root)
    expect(leads.map((entry) => entry.change)).toEqual(changes)
    expect(new Set(leads.map((entry) => entry.canonicalWorkspace)).size).toBe(15)
    expect(leads.every((entry) => entry.state === 'active' && entry.generation === 1)).toBe(true)
    expect(begun.executionId).toBeDefined()
    const statusPage = JSON.parse(
      String(
        (
          (await tool.execute(
            { action: 'execution_status', executionId: begun.executionId, offset: 10 },
            { agent: host.agent },
          )) as { text: string }
        ).text,
      ),
    ) as {
      readonly ok: boolean
      readonly changePortfolio?: {
        readonly totalChanges: number
        readonly nextOffset?: number
        readonly changes: { readonly items: readonly unknown[] }
      }
    }
    expect(statusPage.ok).toBe(true)
    expect(statusPage.changePortfolio).toMatchObject({ totalChanges: 15 })
    expect(statusPage.changePortfolio?.nextOffset).toBeUndefined()
    expect(statusPage.changePortfolio?.changes.items).toHaveLength(5)
    await execution.dispose()

    const fallbackRepo = await repository()
    await write(fallbackRepo.root, 'README.md', 'base\n')
    await writeActiveChange(fallbackRepo.root, 'change-solo')
    await commit(fallbackRepo.root, 'manual fallback change')
    const fallbackHost = fakeHost(fallbackRepo.root)
    cleanups.push(fallbackHost.dispose)
    apply(
      fallbackHost.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const fallbackExecution = fallbackHost.provided.get(
      'workflowsExecution',
    ) as unknown as ContinuousExecutionManager
    cleanups.push(() => fallbackExecution.dispose())
    const fallbackIntake = await fallbackExecution.recordOwnerEvent({
      eventId: 'host-begin-manual',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: fallbackRepo.root,
      repositoryId: fallbackRepo.root,
      scope: { kind: 'changes', changes: ['change-solo'] },
      completion: 'implement',
    })
    expect(fallbackIntake.status).toBe('authorized')
    fallbackHost.setSubagents(fakeSubagentRuntime({ managed: false }))
    const fallbackTool = fallbackHost.toolDefinitions.find((entry) => entry.name === 'workflows')
    if (fallbackTool?.execute === undefined) return
    const fallback = JSON.parse(
      String(
        (
          (await fallbackTool.execute(
            {
              action: 'execution_begin',
              scope: { kind: 'changes', changes: ['change-solo'] },
              completion: 'implement',
            },
            { agent: fallbackHost.agent },
          )) as { text: string }
        ).text,
      ),
    ) as {
      readonly ok: boolean
      readonly changeLeadCapability?: { readonly managed: boolean; readonly fallback: string }
    }
    expect(fallback.ok, JSON.stringify(fallback)).toBe(true)
    expect(fallback.changeLeadCapability).toMatchObject({ managed: false, fallback: 'manual' })
    expect(await fallbackExecution.listChangeLeads(fallbackRepo.root)).toEqual([])
    await fallbackExecution.dispose()
  }, 120_000)

  it('wires the queue through the workflows tool and command, persists batches, and calls the real merge gate for exact-head integration', async () => {
    const { root } = await repository()
    await write(root, 'README.md', 'base\n')
    await writeActiveChange(root, 'alpha')
    const base = await commit(root, 'base with active alpha')
    const host = fakeHost(root)
    cleanups.push(host.dispose)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const execution = host.provided.get(
      'workflowsExecution',
    ) as unknown as ContinuousExecutionManager
    const intake = await execution.recordOwnerEvent({
      eventId: 'event-alpha',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: root,
      repositoryId: root,
      scope: { kind: 'changes', changes: ['alpha'] },
      completion: 'integrate',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const assigned = await execution.assignChangeLead(root, {
      rootSessionId: 'session-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      baseRevision: base,
      leadSessionId: 'lead-alpha',
    })
    expect(assigned.ok).toBe(true)
    if (!assigned.ok) return
    const candidate = await prepareArchivedCandidate(
      assigned.assignment.canonicalWorkspace,
      'alpha',
      { 'src/alpha.ts': 'export const alpha = 1\n' },
      { cleanBaseUpdate: { root } },
    )
    expect(candidate.updatedHead).toBeDefined()
    expect(candidate.updatedHead).not.toBe(candidate.activeHead)
    expect(candidate.archivedHead).not.toBe(candidate.updatedHead)
    expect(
      git(assigned.assignment.canonicalWorkspace, 'rev-parse', `${candidate.archivedHead}^`),
    ).toBe(candidate.updatedHead)
    expect(
      await execution.updateChangeLeadDelivery(assigned.assignment.canonicalWorkspace, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        milestone: 'prepared_for_verification',
        baseRevision: git(root, 'rev-parse', 'main'),
        implementationRevision: candidate.archivedHead,
        archivedRevision: candidate.archivedHead,
        archivedPath: candidate.archivedPath,
      }),
    ).toMatchObject({ ok: true })
    const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows')
    expect(tool?.execute).toBeTypeOf('function')
    if (tool?.execute === undefined) return
    const enqueued = JSON.parse(
      String(
        (
          (await tool.execute(
            { action: 'integration_enqueue', base: 'main', changes: ['alpha'] },
            { agent: host.agent },
          )) as { text: string }
        ).text,
      ),
    ) as {
      ok: boolean
      batches?: Array<{ batchId: string; status: string }>
    }
    expect(enqueued.ok).toBe(true)
    const batch = enqueued.batches?.[0]
    expect(batch).toMatchObject({ status: 'frozen' })
    if (batch === undefined) return
    expect(
      await execution.enqueueIntegrationBatches(root, {
        targetBaseRef: 'main',
        changes: ['alpha'],
        ownerSessionId: 'foreign-root',
      }),
    ).toMatchObject({ ok: false, code: 'OWNERSHIP_DENIED' })
    expect(
      await execution.integrationQueueStatus(root, {
        batchId: batch.batchId,
        ownerSessionId: 'foreign-root',
      }),
    ).toMatchObject({ ok: false, code: 'OWNERSHIP_DENIED' })
    expect(
      await execution.integrationQueueStatus(root, { ownerSessionId: 'foreign-root' }),
    ).toMatchObject({ ok: true, batches: [] })
    let foreignGateCalls = 0
    expect(
      await execution.verifyQueuedIntegrationBatch(root, {
        batchId: batch.batchId,
        ownerSessionId: 'lead-alpha',
        runGate: async () => {
          foreignGateCalls += 1
          return { exitCode: 0 }
        },
      }),
    ).toMatchObject({ ok: false, code: 'OWNERSHIP_DENIED' })
    expect(foreignGateCalls).toBe(0)
    const command = host.commandDefinitions.find((entry) => entry.name === 'workflows')
    expect(command?.handler).toBeTypeOf('function')
    const commandStatus = (await command?.handler?.({
      agent: host.agent,
      rawInput: 'integration status',
    })) as { text?: string }
    expect(commandStatus.text).toContain(batch.batchId)
    const gateRequests: unknown[] = []
    const gateStarted = deferred<void>()
    const gateRelease = deferred<void>()
    const inFlight = execution.verifyQueuedIntegrationBatch(root, {
      batchId: batch.batchId,
      ownerSessionId: 'session-1',
      runGate: async (request: unknown) => {
        gateRequests.push(request)
        gateStarted.resolve()
        await gateRelease.promise
        return { exitCode: 0, output: 'checks passed' }
      },
    })
    await gateStarted.promise
    let duplicateGateCalls = 0
    expect(
      await execution.verifyQueuedIntegrationBatch(root, {
        batchId: batch.batchId,
        ownerSessionId: 'session-1',
        runGate: async () => {
          duplicateGateCalls += 1
          return { exitCode: 0 }
        },
      }),
    ).toMatchObject({ ok: false, code: 'VERIFICATION_IN_PROGRESS', ranGate: false })
    expect(duplicateGateCalls).toBe(0)
    gateRelease.resolve()
    const verified = await inFlight
    expect(verified.ok).toBe(true)
    expect(gateRequests).toHaveLength(1)
    expect(await execution.listIntegrationBatches(root)).toMatchObject([
      { batchId: batch.batchId, status: 'passed', gateRequests: 1 },
    ])
    const restarted = createContinuousExecutionManager({
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: {
        activeChanges: () => ['alpha'],
        readChange: () => ({ tasks: [{ id: 'task-1', text: 'Done' }], paths: ['src/**'] }),
      },
      auth: async () => HostAuth.fromKey(Buffer.from('b'.repeat(64), 'hex')),
    })
    cleanups.push(() => restarted.dispose())
    expect(
      (await restarted.listIntegrationBatches(root)).find(
        (entry) => entry.batchId === batch.batchId,
      ),
    ).toMatchObject({ status: 'passed', gateRequests: 1 })
    expect(
      await execution.updateChangeLeadDelivery(assigned.assignment.canonicalWorkspace, {
        change: 'alpha',
        generation: 1,
        leadSessionId: 'lead-alpha',
        milestone: 'ready_for_merge',
      }),
    ).toMatchObject({ ok: true })
    let foreignAuthorizeCalls = 0
    expect(
      await execution.integrateQueuedChange(root, {
        change: 'alpha',
        base: 'main',
        ownerSessionId: 'lead-alpha',
        authorize: async () => {
          foreignAuthorizeCalls += 1
          return { ok: true }
        },
      }),
    ).toMatchObject({ ok: false, code: 'OWNERSHIP_DENIED' })
    expect(foreignAuthorizeCalls).toBe(0)
    const integrated = JSON.parse(
      String(
        (
          (await tool.execute(
            { action: 'integration_integrate', change: 'alpha', base: 'main' },
            { agent: host.agent },
          )) as { text: string }
        ).text,
      ),
    ) as { ok: boolean; mergedHead?: string; reason?: string; code?: string }
    expect(integrated, JSON.stringify(integrated)).toMatchObject({ ok: true })
    if (!integrated.ok || integrated.mergedHead === undefined) return
    expect(git(root, 'rev-parse', 'main')).toBe(integrated.mergedHead)
    expect(git(root, 'show', `${integrated.mergedHead}:src/alpha.ts`)).toContain('alpha = 1')
    expect(
      git(
        root,
        'ls-tree',
        '-r',
        '--name-only',
        integrated.mergedHead,
        '--',
        'openspec/changes/archive',
      ),
    ).toContain(`2026-12-17-alpha/reviews/${taskIdOf('Done')}.json`)
    expect(await execution.getChangeLead(root, 'alpha')).toMatchObject({
      state: 'delivered',
      phase: 'delivered',
      delivery: { milestone: 'merged', mergedRevision: integrated.mergedHead },
    })
    expect(git(root, 'status', '--porcelain')).toBe('')
  }, 120_000)

  it('admits direct Change Lead writes through the shared repository writing reservation and refuses overflow or escaping writes', async () => {
    const { root } = await repository()
    await write(root, 'README.md', 'base\n')
    await writeActiveChange(root, 'alpha')
    await writeActiveChange(root, 'beta')
    const base = await commit(root, 'base with alpha and beta')
    const host = fakeHost(root)
    cleanups.push(host.dispose)
    apply(
      host.ctx as never,
      {
        continuousExecution: { enabled: true, maxWriteLanes: 1, assessmentIntervalSeconds: 900 },
      } as never,
      { executionQualification: TEST_QUALIFICATION },
    )
    const execution = host.provided.get(
      'workflowsExecution',
    ) as unknown as ContinuousExecutionManager
    const intake = await execution.recordOwnerEvent({
      eventId: 'event-write',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: root,
      repositoryId: root,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const alpha = await execution.assignChangeLead(root, {
      rootSessionId: 'session-1',
      rootExecutionId: intake.executionId,
      change: 'alpha',
      baseRevision: base,
      leadSessionId: 'session-1',
    })
    const beta = await execution.assignChangeLead(root, {
      rootSessionId: 'session-1',
      rootExecutionId: intake.executionId,
      change: 'beta',
      baseRevision: base,
      leadSessionId: 'lead-beta',
      writing: true,
    })
    expect(alpha.ok).toBe(true)
    expect(beta.ok).toBe(true)
    if (!alpha.ok || !beta.ok) return
    const projection = (await execution.projection(root)) as {
      readonly changePortfolio?: { readonly totalChanges: number; readonly complete: boolean }
    }
    expect(projection.changePortfolio).toMatchObject({ totalChanges: 2, complete: false })
    const checkpoint = await execution.checkpointContext(root, 'session-1')
    expect(checkpoint?.changePortfolio).toMatchObject({ totalChanges: 2, complete: false })
    const completion = (await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-goal-complete',
        name: 'update_goal',
        arguments: { action: 'complete' },
      },
      async () => ({ kind: 'continue' }),
    )) as { readonly kind?: string; readonly reason?: string }
    expect(completion.kind).toBe('deny')
    expect(completion.reason).toContain('authorized change(s) remain undelivered')
    const header = (host.agent.session as { header: { cwd: string } }).header
    header.cwd = alpha.assignment.canonicalWorkspace
    const writeExec = {
      agent: host.agent,
      callId: 'call-alpha-1',
      name: 'write',
      arguments: { path: 'src/alpha.ts', content: 'export const alpha = 1\n' },
    }
    const overflow = await host.emitOnce('tools/execute', writeExec, host.shellNext)
    expect(overflow).toMatchObject({ isError: true })
    expect(JSON.stringify(overflow)).toContain('repository writing limit 1 is saturated')
    expect(await execution.getChangeLead(root, 'alpha')).toMatchObject({
      writing: false,
    })
    expect(
      await execution.releaseChangeLeadWrite(root, { change: 'beta', leadSessionId: 'lead-beta' }),
    ).toEqual({ ok: true, released: true })
    let writingDuringCall: unknown
    const retryExec = { ...writeExec, callId: 'call-alpha-2' }
    const admitted = await host.emitOnce('tools/execute', retryExec, async () => {
      writingDuringCall = await execution.getChangeLead(root, 'alpha')
      return {
        isError: false,
        value: { text: 'written' },
        content: [{ type: 'text', text: 'written' }],
      }
    })
    expect(admitted).toMatchObject({ isError: false, value: { text: 'written' } })
    expect(writingDuringCall).toMatchObject({ writing: true, writingCallId: 'call-alpha-2' })
    expect(await execution.getChangeLead(root, 'alpha')).toMatchObject({ writing: false })
    let patchWriting: unknown
    const patchExec = {
      ...retryExec,
      callId: 'call-alpha-patch',
      name: 'apply_patch',
      arguments: {
        input: [
          '*** Begin Patch',
          '*** Update File: src/alpha.ts',
          '@@',
          '-export const alpha = 1',
          '+export const alpha = 2',
          '*** End Patch',
        ].join('\n'),
      },
    }
    const patched = await host.emitOnce('tools/execute', patchExec, async () => {
      patchWriting = await execution.getChangeLead(root, 'alpha')
      return {
        isError: false,
        value: { text: 'patched' },
        content: [{ type: 'text', text: 'patched' }],
      }
    })
    expect(patched).toMatchObject({ isError: false, value: { text: 'patched' } })
    expect(patchWriting).toMatchObject({ writing: true, writingCallId: 'call-alpha-patch' })
    expect(await execution.getChangeLead(root, 'alpha')).toMatchObject({ writing: false })
    let unsafeNext = 0
    const unsafePatch = await host.emitOnce(
      'tools/execute',
      {
        ...patchExec,
        callId: 'call-alpha-patch-unsafe',
        arguments: {
          input: [
            '*** Begin Patch',
            '*** Update File: src/alpha.ts',
            '@@',
            '-export const alpha = 1',
            '+export const alpha = 2',
            '*** Update File: ../outside.ts',
            '@@',
            '-old',
            '+new',
            '*** End Patch',
          ].join('\n'),
        },
      },
      async () => {
        unsafeNext += 1
        return host.shellNext()
      },
    )
    expect(unsafePatch).toMatchObject({ isError: true })
    expect(JSON.stringify(unsafePatch)).toContain('escapes its canonical workspace')
    expect(unsafeNext).toBe(0)
    const escaped = await host.emit(
      'tools/execute',
      {
        ...writeExec,
        callId: 'call-alpha-escape',
        arguments: { path: '../outside.txt', content: 'x' },
      },
      host.shellNext,
    )
    expect(escaped).toMatchObject({ isError: true })
    expect(JSON.stringify(escaped)).toContain('escapes its canonical workspace')
  })

  it('exercises the generated setup in an isolated DSH_HOME across nested delivery, concurrent reviews, shared capacity, parent dependencies, recovery, conflict return and exact integration', async () => {
    const workspace = await createIsolatedWorkspace({
      changes: ['backlog', 'daily', 'alpha', 'beta', 'gamma'],
    })
    cleanups.push(workspace.cleanup)
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = workspace.home
    cleanups.push(() => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
    expect(relative(workspace.root, workspace.home).startsWith('..')).toBe(false)
    expect(workspace.repo.startsWith(workspace.root)).toBe(true)
    for (const change of ['alpha', 'beta', 'gamma']) {
      await write(
        workspace.repo,
        `openspec/changes/${change}/tasks.md`,
        `# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n`,
      )
    }
    const baseHead = await commit(workspace.repo, 'checked review tasks')
    const targetBase = git(workspace.repo, 'symbolic-ref', '--short', 'HEAD')
    const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..')
    const vendored = (await import(
      pathToFileURL(
        join(
          repoRoot,
          'packages',
          'setup',
          'node_modules',
          '@dsh-studio',
          'plugin-workflows',
          'lib',
          'execution',
          'manager.js',
        ),
      ).href
    )) as { createContinuousExecutionManager: typeof createContinuousExecutionManager }
    expect(vendored.createContinuousExecutionManager).toBeTypeOf('function')
    const auth = HostAuth.fromKey(Buffer.from('c'.repeat(64), 'hex'))
    const resolver = {
      activeChanges: () => ['backlog', 'daily', 'alpha', 'beta', 'gamma'],
      readChange: (_workspace: string, change: string) => ({
        tasks: [{ id: `${change}-1`, text: `${change} work` }],
        paths: [`src/${change}/**`],
      }),
    }
    const config = { enabled: true, maxWriteLanes: 4, assessmentIntervalSeconds: 900 } as const
    const clock = 1_000
    const manager = vendored.createContinuousExecutionManager({
      config,
      resolver,
      auth: async () => auth,
      now: () => clock,
    })
    cleanups.push(() => manager.dispose())
    const intake = await manager.recordOwnerEvent({
      eventId: 'event-portfolio',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'root-session',
      originTurn: 1,
      workspaceId: workspace.repo,
      repositoryId: workspace.repo,
      scope: { kind: 'changes', changes: ['backlog', 'daily', 'alpha', 'beta', 'gamma'] },
      completion: 'integrate',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const rootExecutionId = intake.executionId

    const runtime = new ControlledRuntime({
      maxActiveSubagents: 2,
      maxDepth: 2,
      clock: createProbeClock(),
    })
    runtime.registerProvider({ name: 'spawn', continuable: true, coldResume: true })
    const rootAgent = runtime.createRoot({ id: 'root-session', cwd: workspace.repo })
    const leadActivation = await runtime.startActivation({
      provider: 'spawn',
      parent: rootAgent,
      prompt: [{ type: 'text', text: 'lead alpha' }],
      name: 'lead-alpha',
    })
    const leadAgent = runtime.agents.get(leadActivation.childId)
    if (leadAgent === undefined) throw new Error('lead activation missing')
    const workerActivation = await runtime.startActivation({
      provider: 'spawn',
      parent: leadAgent,
      prompt: [{ type: 'text', text: 'worker alpha' }],
      name: 'worker-alpha',
    })
    const workerAgent = runtime.agents.get(workerActivation.childId)
    expect([rootAgent.depth, leadAgent.depth, workerAgent?.depth]).toEqual([0, 1, 2])
    await expect(
      runtime.startActivation({
        provider: 'spawn',
        parent: leadAgent,
        prompt: [{ type: 'text', text: 'overflow' }],
        name: 'overflow',
      }),
    ).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    runtime.settleChild(workerActivation.childId, { stopReason: 'completed', text: 'worker done' })
    await expect(workerActivation.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(leadAgent.inbox.some((message) => message.text.includes('worker done'))).toBe(true)
    runtime.settleChild(leadActivation.childId, { stopReason: 'completed', text: 'lead done' })
    await expect(leadActivation.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(rootAgent.inbox.some((message) => message.text.includes('lead done'))).toBe(true)
    const peakOccupancy = runtime.peakOccupancyByRoot.get('root-session') ?? 0
    expect(peakOccupancy).toBe(2)
    expect(runtime.occupancy(rootAgent)).toBe(0)

    const alphaAssigned = await manager.assignChangeLead(workspace.repo, {
      rootSessionId: 'root-session',
      rootExecutionId,
      change: 'alpha',
      baseRevision: baseHead,
      leadSessionId: leadActivation.childId,
    })
    const betaAssigned = await manager.assignChangeLead(workspace.repo, {
      rootSessionId: 'root-session',
      rootExecutionId,
      change: 'beta',
      baseRevision: baseHead,
      leadSessionId: 'lead-beta-session',
      writing: true,
    })
    const gammaAssigned = await manager.assignChangeLead(workspace.repo, {
      rootSessionId: 'root-session',
      rootExecutionId,
      change: 'gamma',
      baseRevision: baseHead,
      leadSessionId: 'lead-gamma-session',
    })
    expect(alphaAssigned.ok).toBe(true)
    expect(betaAssigned.ok).toBe(true)
    expect(gammaAssigned.ok).toBe(true)
    if (!alphaAssigned.ok || !betaAssigned.ok || !gammaAssigned.ok) return
    const deliveryMilestones = new Map<string, number>()
    const recordDeliveryMilestone = (change: string, milestone: string): void => {
      const key = `${change}:${milestone}`
      deliveryMilestones.set(key, (deliveryMilestones.get(key) ?? 0) + 1)
    }

    const reviewDefinition = taskReviewDefinition()
    const reviewCalls: Array<{ change?: string }> = []
    const reviewGate = deferred<void>()
    const reviewPromise = submitManagedReviewStarts({
      workspace: workspace.repo,
      targets: [
        { definition: reviewDefinition, change: 'alpha', section: '1' },
        { definition: reviewDefinition, change: 'beta', section: '1' },
      ],
      live: [],
      settled: [],
      start: async (request) => {
        reviewCalls.push(request)
        if (reviewCalls.length === 2) reviewGate.resolve()
        await reviewGate.promise
        return { kind: 'started', runId: `run-${String(request.change)}` }
      },
    })
    const reviewDeadline = Date.now() + 5_000
    while (reviewCalls.length < 2 && Date.now() < reviewDeadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
    }
    expect(reviewCalls).toHaveLength(2)
    reviewGate.resolve()
    const reviewResults = await reviewPromise
    expect(reviewResults.map((entry) => entry.status)).toEqual(['started', 'started'])

    const beforeParent = evaluateChangeDependencies({
      changes: [
        { change: 'backlog' },
        {
          change: 'daily',
          dependencies: [
            {
              id: 'daily-backlog',
              change: 'daily',
              predecessor: 'backlog',
              kind: 'completion',
              prerequisite: 'archive and main spec',
              requiredRevision: 'archive-backlog',
            },
          ],
        },
      ],
      world: { facts: [] },
    })
    expect(beforeParent.changes.find((entry) => entry.change === 'daily')).toMatchObject({
      implementationReady: true,
      completionReady: false,
    })
    const afterParent = evaluateChangeDependencies({
      changes: [
        { change: 'backlog' },
        {
          change: 'daily',
          dependencies: [
            {
              id: 'daily-backlog',
              change: 'daily',
              predecessor: 'backlog',
              kind: 'completion',
              prerequisite: 'archive and main spec',
              requiredRevision: 'archive-backlog',
            },
          ],
        },
      ],
      world: {
        facts: [
          {
            kind: 'change_archived',
            targetId: 'backlog',
            revision: 'archive-backlog',
          },
          {
            kind: 'main_spec_accepted',
            targetId: 'backlog',
            revision: 'archive-backlog',
          },
        ],
      },
    })
    expect(afterParent.changes.find((entry) => entry.change === 'daily')?.completionReady).toBe(
      true,
    )

    const recoveredAssignment = recoverChangeLead({
      assignment: alphaAssigned.assignment,
      now: 2_000,
      runtime: [
        {
          parentSessionId: 'root-session',
          childId: leadActivation.childId,
          assignmentId: alphaAssigned.assignment.assignmentId,
          status: 'exited',
          contextExhausted: true,
          coldResumeSupported: true,
        },
      ],
      worktrees: {
        [alphaAssigned.assignment.canonicalWorkspace]: {
          root: alphaAssigned.assignment.canonicalWorkspace,
          status: 'verified',
          branch: alphaAssigned.assignment.branch,
          head: baseHead,
        },
      },
      outstandingObligations: ['review:alpha'],
      replacementLeadSessionId: 'lead-alpha-recovered',
    })
    expect(recoveredAssignment.report).toMatchObject({ status: 'replaced', generation: 2 })
    const replaced = await manager.replaceChangeLead(workspace.repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-recovered',
      confirmedInactiveSessions: [leadActivation.childId],
      now: 2_100,
    })
    expect(replaced).toMatchObject({ ok: true, previousGeneration: 1 })
    const staleReplace = await manager.replaceChangeLead(workspace.repo, {
      change: 'alpha',
      expectedGeneration: 1,
      leadSessionId: 'lead-alpha-stale',
    })
    expect(staleReplace).toMatchObject({ ok: false, code: 'STALE_GENERATION' })
    const restartedManager = vendored.createContinuousExecutionManager({
      config,
      resolver,
      auth: async () => auth,
      now: () => clock,
    })
    cleanups.push(() => restartedManager.dispose())
    expect(await restartedManager.getChangeLead(workspace.repo, 'alpha')).toMatchObject({
      generation: 2,
      leadSessionId: 'lead-alpha-recovered',
    })

    const betaCandidate = await prepareArchivedCandidate(
      betaAssigned.assignment.canonicalWorkspace,
      'beta',
      {
        'docs/shared.md': 'beta\n',
        'src/shared.ts': 'export const shared = "beta"\n',
        'src/beta.ts': 'beta\n',
      },
    )
    const gammaCandidate = await prepareArchivedCandidate(
      gammaAssigned.assignment.canonicalWorkspace,
      'gamma',
      { 'src/gamma.ts': 'export const gamma = 1\n' },
    )
    for (const [change, assignment, candidate] of [
      ['beta', betaAssigned.assignment, betaCandidate],
      ['gamma', gammaAssigned.assignment, gammaCandidate],
    ] as const) {
      recordDeliveryMilestone(change, 'prepared_for_verification')
      expect(
        await manager.updateChangeLeadDelivery(assignment.canonicalWorkspace, {
          change,
          generation: assignment.generation,
          leadSessionId: assignment.leadSessionId,
          milestone: 'prepared_for_verification',
          baseRevision: baseHead,
          implementationRevision: candidate.archivedHead,
          archivedRevision: candidate.archivedHead,
          archivedPath: candidate.archivedPath,
          obligations: [],
        }),
      ).toMatchObject({ ok: true })
    }
    const betaBatch = await manager.enqueueIntegrationBatches(workspace.repo, {
      targetBaseRef: targetBase,
      changes: ['beta'],
      ownerSessionId: 'root-session',
    })
    const gammaBatch = await manager.enqueueIntegrationBatches(workspace.repo, {
      targetBaseRef: targetBase,
      changes: ['gamma'],
      ownerSessionId: 'root-session',
    })
    expect(betaBatch.ok).toBe(true)
    expect(gammaBatch.ok).toBe(true)
    if (!betaBatch.ok || !gammaBatch.ok) return
    let verificationCount = 0
    for (const batch of [...betaBatch.batches, ...gammaBatch.batches]) {
      const verified = await manager.verifyQueuedIntegrationBatch(workspace.repo, {
        batchId: batch.batchId,
        ownerSessionId: 'root-session',
        runGate: async () => {
          verificationCount += 1
          return { exitCode: 0, output: 'gate ok' }
        },
      })
      expect(verified.ok).toBe(true)
    }
    expect(verificationCount).toBe(2)
    for (const [change, assignment] of [
      ['beta', betaAssigned.assignment],
      ['gamma', gammaAssigned.assignment],
    ] as const) {
      recordDeliveryMilestone(change, 'ready_for_merge')
      const updated = await manager.updateChangeLeadDelivery(assignment.canonicalWorkspace, {
        change,
        generation: assignment.generation,
        leadSessionId: assignment.leadSessionId,
        milestone: 'ready_for_merge',
      })
      expect(updated, JSON.stringify(updated)).toMatchObject({ ok: true })
    }
    await write(workspace.repo, 'docs/shared.md', 'main\n')
    const advancedBase = await commit(workspace.repo, 'advance target base')
    const conflict = await manager.integrateQueuedChange(workspace.repo, {
      change: 'beta',
      base: targetBase,
      ownerSessionId: 'root-session',
      authorize: async () => ({ ok: true }),
    })
    expect(conflict).toMatchObject({
      ok: false,
      code: 'MERGE_CONFLICT',
      returnedToLead: true,
      failedChange: 'beta',
    })
    expect(git(workspace.repo, 'rev-parse', targetBase)).toBe(advancedBase)
    expect(git(workspace.repo, 'status', '--porcelain')).toBe('')
    expect(await readMergeState(betaAssigned.assignment.canonicalWorkspace, 'beta')).toMatchObject({
      ok: true,
      state: {
        version: 1,
        baseRef: targetBase,
        baseHead: advancedBase,
        branchHead: betaCandidate.archivedHead,
        state: 'review-required',
        conflictAt: { baseHead: advancedBase, branchHead: betaCandidate.archivedHead },
      },
    })
    const betaAfterConflict = await manager.getChangeLead(workspace.repo, 'beta')
    expect(betaAfterConflict).toMatchObject({
      state: 'active',
      delivery: { milestone: 'ready_for_merge' },
    })
    expect(betaAfterConflict?.obligations.some((id) => id.startsWith('resolve-conflict:'))).toBe(
      true,
    )
    expect(
      betaAfterConflict?.delivery.outstanding.some((id) => id.startsWith('resolve-conflict:')),
    ).toBe(true)
    const integrated = await manager.integrateQueuedChange(workspace.repo, {
      change: 'gamma',
      base: targetBase,
      ownerSessionId: 'root-session',
      authorize: async () => ({ ok: true }),
    })
    expect(integrated.ok, JSON.stringify(integrated)).toBe(true)
    if (!integrated.ok) return
    const finalHead = git(workspace.repo, 'rev-parse', targetBase)
    expect(finalHead).toBe(integrated.mergedHead)
    expect(await readFile(join(workspace.repo, 'src', 'gamma.ts'), 'utf8')).toContain('gamma = 1')
    expect(await readFile(join(workspace.repo, 'docs', 'shared.md'), 'utf8')).toContain('main')
    expect(git(workspace.repo, 'status', '--porcelain')).toBe('')
    const metrics = {
      peakOccupancy,
      concurrentReviews: reviewCalls.length,
      verificationCount,
      duplicateWrites: [...deliveryMilestones.values()].reduce(
        (sum, count) => sum + Math.max(0, count - 1),
        0,
      ),
      unresolvedObligations: betaAfterConflict?.obligations ?? [],
      finalTargetRevision: finalHead,
    }
    expect(metrics).toMatchObject({
      peakOccupancy: 2,
      concurrentReviews: 2,
      verificationCount: 2,
      duplicateWrites: 0,
      unresolvedObligations: [expect.stringMatching(/^resolve-conflict:/u)],
      finalTargetRevision: finalHead,
    })
    const finalManager = vendored.createContinuousExecutionManager({
      config,
      resolver,
      auth: async () => auth,
      now: () => clock,
    })
    cleanups.push(() => finalManager.dispose())
    const betaAfterRestart = await finalManager.getChangeLead(workspace.repo, 'beta')
    expect(betaAfterRestart?.obligations).toEqual(
      expect.arrayContaining([expect.stringMatching(/^resolve-conflict:/u)]),
    )
    expect(betaAfterRestart?.delivery.outstanding).toEqual(
      expect.arrayContaining([expect.stringMatching(/^resolve-conflict:/u)]),
    )
    expect(await readMergeState(betaAssigned.assignment.canonicalWorkspace, 'beta')).toMatchObject({
      ok: true,
      state: {
        version: 1,
        baseRef: targetBase,
        baseHead: advancedBase,
        branchHead: betaCandidate.archivedHead,
        state: 'review-required',
        conflictAt: { baseHead: advancedBase, branchHead: betaCandidate.archivedHead },
      },
    })
    expect(
      await authorizeMerge({
        workspace: betaAssigned.assignment.canonicalWorkspace,
        change: 'beta',
        branch: betaAssigned.assignment.branch,
        base: targetBase,
        runGit: defaultGit,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining(
        'no current integration PASS covers the recorded conflict resolution',
      ),
    })
  }, 120_000)
})
