import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Definition, validateDefinition } from '../../src/host/definitions.ts'
import {
  committedChangeSpecDigest,
  currentSpecDigest,
  reviewDigest,
} from '../../src/host/evidence.ts'
import {
  acceptChangeLeadHandoff,
  applyChangeLeadTick,
  applyLeadTick,
  assembleChangeLeadLanes,
  beginSiblingHandoff,
  type CorrectionHandoffProof,
  childHandoffKey,
  listSiblingHandoffs,
  type ManagedReviewStartRequest,
  planShapeDigest,
  recordChildLaneDelivery,
  recordChildLaneDispatch,
  releaseSiblingHandoff,
  resolveHandoffReviewUnit,
  reviewFindingsDigest,
  routeManagedFindings,
  submitCodeOnlyCorrection,
  submitManagedReviewStarts,
  taskBaselineOf,
  verifyArchivedChangeLeadCandidate,
  verifyChangeLeadExitReadiness,
  verifyCodeOnlyCorrection,
  type WorkerHandoffReport,
} from '../../src/host/execution/reviews.ts'
import { defaultGit } from '../../src/host/git.ts'
import { apply as applyHost } from '../../src/host/index.ts'
import {
  readLaneHandoff,
  recordLaneDelivery,
  recordLaneDispatch,
} from '../../src/host/lane-handoff.ts'
import { laneRootStoreRoot, reserveLaneRoot } from '../../src/host/lane-roots.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import {
  DEFAULT_REVIEW_QUEUE,
  type ReviewRecord,
  sectionReviewDigest,
  writeLocalReviewRecord,
  writePortableApproval,
} from '../../src/host/review.ts'
import { retryDelayMs } from '../../src/host/review-queue.ts'
import { reviewInputTree, scopedCommitTree } from '../../src/host/review-snapshot.ts'
import type { ReviewLiveEntry, ReviewSettledEntry } from '../../src/host/review-status.ts'
import {
  resolveTaskSection,
  reviewOwnedPaths,
  sectionRecordId,
  sectionSelector,
  taskIdOf,
} from '../../src/host/tasks.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

const containers: string[] = []

afterEach(async () => {
  for (const container of containers.splice(0)) {
    await rm(container, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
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

async function repository(): Promise<{ root: string; container: string }> {
  const container = await realpath(await mkdtemp(join(tmpdir(), 'workflows-reviews-')))
  containers.push(container)
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  await write(root, '.gitignore', '.dsh/\n.tmp/\n')
  return { root, container }
}

function taskReviewDefinition(
  overrides: {
    readonly id?: string
    readonly allowModelStart?: boolean
    readonly risk?: 'low' | 'medium' | 'high'
    readonly scope?: 'task' | 'whole'
    readonly phase?: string
  } = {},
): Definition {
  const id = overrides.id ?? 'task-review'
  const scope = overrides.scope ?? 'task'
  return validateDefinition({
    v: 1,
    id,
    name: 'Review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: overrides.allowModelStart ?? true,
      risk: overrides.risk ?? 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: id,
    },
    steps: [
      {
        id: 'review',
        title: 'Review',
        executor: 'review',
        review: {
          target: 'codex',
          instruction: scope === 'task' ? 'review-task' : 'review-spec',
          scope,
          ...(overrides.phase === undefined ? {} : { phase: overrides.phase }),
        },
        evidence:
          scope === 'task'
            ? {
                kind: 'record',
                rule: id,
                change: '{name}',
                scope: 'task',
                task: '{taskId}',
                verdicts: ['PASS', 'ERROR'],
                path: `.dsh/workflows/records/${id}/{name}/tasks/{taskId}.json`,
              }
            : {
                kind: 'record',
                rule: id,
                change: '{name}',
                phase: overrides.phase ?? 'spec',
                scope: 'whole',
                verdicts: ['PASS', 'ERROR'],
                digest: 'current',
                path: `.dsh/workflows/records/${id}/{name}/${overrides.phase ?? 'spec'}.json`,
              },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

async function addWorktree(
  root: string,
  container: string,
  name: string,
  branch: string,
  from = 'main',
): Promise<string> {
  const path = join(container, name)
  git(root, 'worktree', 'add', '-b', branch, path, from)
  return path
}

async function alphaRepo(): Promise<{ root: string; container: string; plan: string }> {
  const { root, container } = await repository()
  const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [ ] 1.1 Alpha one
- [ ] 1.2 Alpha two

## 2. Beta (owns \`src/beta/**\`)

- [ ] 2.1 Beta one
`
  await write(root, 'src/base.ts', 'export const base = 1\n')
  await write(root, 'openspec/changes/auth/tasks.md', plan)
  await commit(root, 'base')
  return { root, container, plan }
}

function liveEntryFor(input: {
  readonly change: string
  readonly definition: string
  readonly unitKey: string
  readonly covered: readonly string[]
  readonly digest?: string
  readonly runId?: string
  readonly reviewMode?: 'snapshot' | 'live'
}): ReviewLiveEntry {
  return {
    session: 'session-1',
    runId: input.runId ?? 'run-live-1',
    change: input.change,
    definition: input.definition,
    unit: 'tasks',
    unitKey: input.unitKey,
    covered: input.covered,
    state: 'live',
    attempt: 1,
    since: '2026-01-01T00:00:00.000Z',
    ...(input.digest === undefined ? {} : { digest: input.digest }),
    ...(input.reviewMode === undefined ? {} : { reviewMode: input.reviewMode }),
  }
}

function settledEntryFor(input: {
  readonly change: string
  readonly definition: string
  readonly unitKey: string
  readonly covered: readonly string[]
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly runId?: string
  readonly digest?: string
  readonly failureClass?: string
}): ReviewSettledEntry {
  return {
    session: 'session-1',
    runId: input.runId ?? 'run-settled-1',
    change: input.change,
    definition: input.definition,
    unit: 'tasks',
    unitKey: input.unitKey,
    covered: input.covered,
    title: 'Task review',
    state: 'settled',
    attempt: 1,
    since: '2026-01-01T00:00:00.000Z',
    verdict: input.verdict,
    findings: input.verdict === 'FINDINGS' ? 1 : 0,
    classes: [],
    settledAt: '2026-01-01T00:00:00.000Z',
    ...(input.digest === undefined ? {} : { digest: input.digest }),
    ...(input.failureClass === undefined ? {} : { failureClass: input.failureClass }),
  }
}

function sectionReviewRecord(input: {
  readonly section: ReturnType<typeof resolveTaskSection>
  readonly tree: string
  readonly specDigest: string
  readonly runId: string
  readonly verdict: 'FINDINGS' | 'PASS'
}): ReviewRecord {
  const recordId = sectionRecordId(input.section.key)
  const section = {
    key: input.section.key,
    title: input.section.title,
    headingOrdinal: input.section.headingOrdinal,
    recordId,
    covered: input.section.covered.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
    unchecked: input.section.unchecked.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
  }
  return {
    definition: 'task-review',
    rule: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId: recordId,
    section: input.section.key,
    sectionTitle: input.section.title,
    taskIds: input.section.covered.map((task) => task.id),
    reviewedTasks: input.section.covered.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
    uncheckedTaskIds: input.section.unchecked.map((task) => task.id),
    headingOrdinal: input.section.headingOrdinal,
    workspace: '',
    reviewedWorktree: '',
    reviewedTree: input.tree,
    reviewedRevision: input.tree,
    digest: sectionReviewDigest(section, input.specDigest, input.tree),
    verdict: input.verdict,
    findings:
      input.verdict === 'FINDINGS'
        ? [
            {
              severity: 'P0',
              class: 'other',
              title: 'Fix the bug',
              evidence: 'src/alpha/app.ts line 1',
              fix: 'change the returned value',
            },
          ]
        : [],
    target: { provider: 'spawn' },
    reviewer: 'codex',
    session: 'session-1',
    runId: input.runId,
    time: '2026-01-01T00:00:00.000Z',
  }
}

async function findingsScenario(): Promise<{
  readonly root: string
  readonly definition: Definition
  readonly record: ReviewRecord
  readonly routeUnitKey: string
  readonly findingsDigest: string
  readonly baseHead: string
  readonly fixHead: string
  readonly reviewedTree: string
  readonly correctedTree: string
}> {
  const { root } = await repository()
  const plan = `# Tasks

## 1. Alpha (owns \`src/**\`)

- [x] 1.1 Fix the bug

## 2. Beta (owns \`src/beta/**\`)

- [x] 2.1 Already done
`
  await write(root, 'src/app.ts', 'export const value = 1\n')
  await write(root, 'openspec/changes/auth/tasks.md', plan)
  const baseHead = await commit(root, 'buggy baseline')
  const definition = taskReviewDefinition()
  const markdown = plan
  const section = resolveTaskSection(markdown, '1', 'auth')
  const specDigest = (await currentSpecDigest(root, 'auth')) as string
  const reviewedTree = await reviewInputTree(
    root,
    { dir: join(root, 'openspec', 'changes', 'auth') },
    defaultGit,
    AbortSignal.timeout(60_000),
  )
  const record = sectionReviewRecord({
    section,
    tree: reviewedTree,
    specDigest,
    runId: 'run-findings-1',
    verdict: 'FINDINGS',
  })
  const written = await writeLocalReviewRecord(root, record)
  expect(written.ok).toBe(true)
  const routed = await routeManagedFindings({
    workspace: root,
    change: 'auth',
    definition,
    record,
    accountableOwner: 'lead-1',
  })
  expect(routed.ok).toBe(true)
  if (!routed.ok) throw new Error(routed.reason)
  await write(root, 'src/app.ts', 'export const value = 2\n')
  const fixHead = await commit(root, 'code-only fix')
  const correctedTree = await reviewInputTree(
    root,
    { dir: join(root, 'openspec', 'changes', 'auth') },
    defaultGit,
    AbortSignal.timeout(60_000),
  )
  return {
    root,
    definition,
    record,
    routeUnitKey: routed.route.unitKey,
    findingsDigest: routed.route.findingsDigest,
    baseHead,
    fixHead,
    reviewedTree,
    correctedTree,
  }
}

function correctionHandoff(input: {
  readonly root: string
  readonly record: ReviewRecord
  readonly routeUnitKey: string
  readonly findingsDigest: string
  readonly baseHead: string
  readonly correctedHead: string
  readonly changedPaths: readonly string[]
}): CorrectionHandoffProof {
  return {
    change: 'auth',
    unitKey: input.routeUnitKey,
    settledRunId: input.record.runId as string,
    findingsDigest: input.findingsDigest,
    worktree: input.root,
    branch: 'main',
    baseRevision: input.baseHead,
    correctedRevision: input.correctedHead,
    changedPaths: input.changedPaths,
    checks: [{ command: 'node --check src/app.ts', passed: true, result: 'ok' }],
    leadSessionId: 'lead-1',
    verifiedByLead: true,
    workerExited: true,
    writingOwnershipResolved: true,
  }
}

function reportFor(input: {
  readonly root: string
  readonly planKey: string
  readonly laneId: string
  readonly owner: string
  readonly baseHead: string
  readonly implHead: string
  readonly completedTaskIds: readonly string[]
  readonly changedPaths: readonly string[]
  readonly childId?: string
  readonly branch: string
  readonly worktree: string
}): WorkerHandoffReport {
  return {
    laneId: input.laneId,
    planKey: input.planKey,
    change: 'auth',
    ...(input.childId === undefined ? {} : { childId: input.childId }),
    owner: input.owner,
    worktree: input.worktree,
    branch: input.branch,
    baseRevision: input.baseHead,
    implementationRevision: input.implHead,
    completedTaskIds: [...input.completedTaskIds],
    changedPaths: [...input.changedPaths],
    checks: [
      {
        command: 'node --check src/base.ts',
        passed: true,
        result: 'ok',
        revision: input.implHead,
        observedByHost: true,
      },
    ],
    relinquished: true,
  }
}

interface EngineHostHandle {
  readonly agent: Record<string, unknown>
  readonly toolDefinitions: Array<Record<string, unknown>>
  /** Latest receipt for a tool mutation queued in this host. */
  mutationReceipt(requestId: string): MutationReceipt | undefined
  dispose(): void
}

interface MutationReceipt {
  readonly ok: boolean
  readonly requestId: string
  readonly operation: 'start' | 'resume' | 'cancel'
  readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed'
  readonly durable: boolean
  readonly phase: string
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

interface AcceptedMutationReceipt extends MutationReceipt {
  readonly status: 'accepted'
  readonly durable: true
  readonly runId: string
}

interface MutationReceiptsService {
  receipt(
    scope: { readonly workspace: string; readonly session: string },
    requestId: string,
  ): MutationReceipt | undefined
}

function createEngineHost(
  workspace: string,
  startActivation: (input: {
    readonly call: number
    readonly instruction: string
    readonly digest: string
  }) => Promise<unknown>,
): EngineHostHandle {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const provided = new Map<string, unknown>()
  const toolDefinitions: Array<Record<string, unknown>> = []
  const cleanups: Array<() => void> = []
  let calls = 0
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root', cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inbox: { remove: () => true },
    inject: () => {},
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') {
        return { fetch: { register: () => () => {} } }
      }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: {
            readonly prompt: ReadonlyArray<{ readonly text?: string }>
          }) => {
            calls += 1
            const instruction = spec.prompt.map((block) => block.text ?? '').join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
            return startActivation({ call: calls, instruction, digest })
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: unknown) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: (...args: unknown[]) => unknown): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => unknown): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
      return () => {}
    },
  }
  applyHost(ctx as never, {
    reviewers: { codex: { provider: 'codex-subagent' } },
    reviewAutostart: false,
    reviewQueue: { enabled: true, maxAttempts: 2, baseDelayMs: 40, maxDelayMs: 40 },
  })
  return {
    agent,
    toolDefinitions,
    mutationReceipt: (requestId: string) => {
      const service = provided.get('workflowsMutationReceipts') as
        | MutationReceiptsService
        | undefined
      return service?.receipt({ workspace, session: 'session-1' }, requestId)
    },
    dispose: () => {
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          cleanup()
        } catch {
          // The test case is over; cleanup must not mask its assertions.
        }
      }
    },
  }
}

async function settleWorkflowsMutation(
  host: EngineHostHandle,
  call: Promise<{ readonly text?: string }>,
): Promise<MutationReceipt> {
  const result = await call
  const submitted = JSON.parse(result?.text ?? '') as MutationReceipt
  expect(submitted).toMatchObject({
    ok: true,
    status: 'submitted',
    durable: false,
    phase: 'queued',
  })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const current = host.mutationReceipt(submitted.requestId)
    if (current !== undefined && current.status !== 'submitted') return current
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(
    `the ${submitted.operation} request ${submitted.requestId} did not settle: ${JSON.stringify(host.mutationReceipt(submitted.requestId))}`,
  )
}

async function acceptWorkflowsMutation(
  host: EngineHostHandle,
  call: Promise<{ readonly text?: string }>,
): Promise<AcceptedMutationReceipt> {
  const receipt = await settleWorkflowsMutation(host, call)
  if (receipt.status !== 'accepted' || receipt.runId === undefined) {
    throw new Error(
      `the ${receipt.operation} request ${receipt.requestId} was not admitted: ${JSON.stringify(receipt)}`,
    )
  }
  return receipt as AcceptedMutationReceipt
}

describe('managed review starts', () => {
  it('issues scoped named starts immediately with passive autostart off and leaves unrelated units untouched', async () => {
    const { root } = await repository()
    const authPlan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [x] 1.1 Alpha one

## 2. Beta (owns \`src/beta/**\`)

- [x] 2.1 Beta one
`
    const otherPlan = `# Tasks

## 1. Other (owns \`src/other/**\`)

- [x] 1.1 Other one
`
    await write(root, 'openspec/changes/auth/tasks.md', authPlan)
    await write(root, 'openspec/changes/other/tasks.md', otherPlan)
    const definition = taskReviewDefinition()
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolvePromise) => {
      releaseFirst = resolvePromise
    })
    let bothSubmitted: (() => void) | undefined
    const bothSeen = new Promise<void>((resolvePromise) => {
      bothSubmitted = resolvePromise
    })
    const calls: ManagedReviewStartRequest[] = []
    const pending = submitManagedReviewStarts({
      workspace: root,
      targets: [
        { definition, change: 'auth', section: '1' },
        { definition, change: 'auth', section: '2' },
      ],
      live: [],
      settled: [],
      start: async (request) => {
        calls.push(request)
        if (calls.length === 2) bothSubmitted?.()
        if (calls.length === 1) await firstGate
        return { kind: 'started', runId: `run-${String(calls.length)}` }
      },
    })
    await bothSeen
    // Both scoped starts were submitted before the first result was awaited.
    expect(calls).toHaveLength(2)
    expect(calls[0]?.explicit).toBe(true)
    expect(calls[0]?.command).toContain('definitionId: "task-review", change: "auth"')
    expect(calls[0]?.command).toContain('section:')
    expect(calls[0]?.section).toBe(sectionSelector('1'))
    expect(calls[1]?.section).toBe(sectionSelector('2'))
    expect(calls.some((request) => request.change === 'other')).toBe(false)
    releaseFirst?.()
    const results = await pending
    expect(results.map((entry) => entry.status)).toEqual(['started', 'started'])
    expect(results.every((entry) => entry.target.change === 'auth')).toBe(true)
  })

  it('handles an immediate first rejection while still submitting every parallel start', async () => {
    const { root } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [x] 1.1 Alpha one

## 2. Beta (owns \`src/beta/**\`)

- [x] 2.1 Beta one
`
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const calls: ManagedReviewStartRequest[] = []
    const results = await submitManagedReviewStarts({
      workspace: root,
      targets: [
        { definition: taskReviewDefinition(), change: 'auth', section: '1' },
        { definition: taskReviewDefinition(), change: 'auth', section: '2' },
      ],
      start: (request) => {
        calls.push(request)
        if (request.section === sectionSelector('1')) {
          return Promise.reject(new Error('the provider active child limit is reached'))
        }
        return Promise.resolve({ kind: 'started' as const, runId: 'run-second' })
      },
    })
    expect(calls).toHaveLength(2)
    expect(results[0]).toMatchObject({
      status: 'failed',
      failureClass: 'child-limit',
      retryable: true,
    })
    expect(results[1]).toMatchObject({ status: 'started', runId: 'run-second' })
  })

  it('deduplicates live, settled, and manual starts without manufacturing approvals', async () => {
    const { root } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [x] 1.1 Alpha one

## 2. Beta (owns \`src/beta/**\`)

- [x] 2.1 Beta one
`
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const definition = taskReviewDefinition()
    const alphaUnit = `section:${sectionRecordId('1')}`
    const betaUnit = `section:${sectionRecordId('2')}`
    const starts: ManagedReviewStartRequest[] = []
    const results = await submitManagedReviewStarts({
      workspace: root,
      targets: [
        { definition, change: 'auth', section: '1' },
        { definition, change: 'auth', section: '2' },
      ],
      live: [
        liveEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: alphaUnit,
          covered: [taskIdOf('Alpha one')],
          runId: 'run-live-section-1',
        }),
      ],
      settled: [
        settledEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: betaUnit,
          covered: [taskIdOf('Beta one')],
          verdict: 'FINDINGS',
          runId: 'run-settled-section-2',
        }),
      ],
      start: async (request) => {
        starts.push(request)
        return { kind: 'started' }
      },
    })
    expect(starts).toHaveLength(0)
    expect(results[0]).toMatchObject({ status: 'live', runId: 'run-live-section-1' })
    expect(results[1]).toMatchObject({ status: 'settled', verdict: 'FINDINGS' })

    const manualStarts: ManagedReviewStartRequest[] = []
    const manual = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition, change: 'auth', section: '1' }],
      live: [],
      manualStarts: [
        {
          runId: 'run-manual-interrupted',
          change: 'auth',
          definitionId: 'task-review',
          unitKey: alphaUnit,
          status: 'interrupted',
        },
      ],
      start: async (request) => {
        manualStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(manualStarts).toHaveLength(0)
    expect(manual[0]).toMatchObject({ status: 'duplicate', runId: 'run-manual-interrupted' })
  })

  it('honors restricted definitions and preserves bounded transient retry classification', async () => {
    const { root } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [x] 1.1 Alpha one
`
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const calls: ManagedReviewStartRequest[] = []
    const blockedDefinition = taskReviewDefinition({ allowModelStart: false })
    const blocked = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition: blockedDefinition, change: 'auth', section: '1' }],
      start: async (request) => {
        calls.push(request)
        return { kind: 'started' }
      },
    })
    expect(calls).toHaveLength(0)
    expect(blocked[0]).toMatchObject({ status: 'blocked', code: 'OWNER_DECISION_REQUIRED' })
    expect(blocked[0]?.reason).toContain('refuses a model start')

    const highRisk = taskReviewDefinition({ risk: 'high' })
    const highBlocked = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition: highRisk, change: 'auth', section: '1' }],
      start: async (request) => {
        calls.push(request)
        return { kind: 'started' }
      },
    })
    expect(calls).toHaveLength(0)
    expect(highBlocked[0]).toMatchObject({ status: 'blocked', code: 'OWNER_DECISION_REQUIRED' })
    expect(highBlocked[0]?.reason).toContain('direct user yes')

    const confirmed = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition: highRisk, change: 'auth', section: '1' }],
      confirmations: [{ definitionId: 'task-review', confirmedBy: 'direct_user', direct: true }],
      start: async (request) => {
        calls.push(request)
        return { kind: 'started', runId: 'run-confirmed' }
      },
    })
    expect(confirmed[0]).toMatchObject({ status: 'started', runId: 'run-confirmed' })
    expect(calls).toHaveLength(1)

    const transientCalls: ManagedReviewStartRequest[] = []
    const failed = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition: taskReviewDefinition(), change: 'auth', section: '1' }],
      start: async (request) => {
        transientCalls.push(request)
        throw new Error('the provider active child limit is reached')
      },
    })
    // Managed submission attempts once; the existing queue owns retries and backoff.
    expect(transientCalls).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      status: 'failed',
      failureClass: 'child-limit',
      retryable: true,
    })
    expect(DEFAULT_REVIEW_QUEUE.maxAttempts).toBe(3)
    expect(DEFAULT_REVIEW_QUEUE.baseDelayMs).toBe(5_000)
    expect(retryDelayMs(1, DEFAULT_REVIEW_QUEUE, undefined, () => 1)).toBe(5_000)
  })

  it('builds whole-scope named starts without a selector', async () => {
    const { root } = await repository()
    await write(root, 'openspec/changes/auth/proposal.md', '# Proposal\n')
    const definition = taskReviewDefinition({ id: 'spec-review', scope: 'whole', phase: 'spec' })
    const calls: ManagedReviewStartRequest[] = []
    const results = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition, change: 'auth', digest: 'a'.repeat(64) }],
      start: async (request) => {
        calls.push(request)
        return { kind: 'started', runId: 'run-spec' }
      },
    })
    expect(results[0]).toMatchObject({ status: 'started' })
    expect(calls[0]?.command).toBe(
      'workflows(action: "start", definitionId: "spec-review", change: "auth")',
    )
    expect(calls[0]?.section).toBeUndefined()
    expect(calls[0]?.task).toBeUndefined()
  })
})

describe('Change Lead handoff ownership and portable approval regressions', () => {
  it('refuses ticking another change handoff and routes findings from its verified worktree', async () => {
    const { root, container } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [ ] 1.1 Alpha one
`
    await write(root, 'src/base.ts', 'export const base = 1\n')
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const baseHead = await commit(root, 'base')
    const alphaOne = taskIdOf('Alpha one')
    const wtAlpha = await addWorktree(root, container, 'wt-alpha', 'lane/alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    const report = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-alpha',
      baseHead,
      implHead: alphaHead,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/a.ts'],
      branch: 'lane/alpha',
      worktree: wtAlpha,
    })
    const handoff = await beginSiblingHandoff({
      workspace: root,
      report,
      leadSessionId: 'lead-1',
      liveOwners: [],
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) return
    const otherAssignment = changeLeadAssignmentFixture({
      change: 'other',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const beforeHead = git(wtAlpha, 'rev-parse', 'HEAD')
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: handoff.handoff.handoffId,
        changeLead: { assignment: otherAssignment, generation: 1 },
      }),
    ).toMatchObject({ ok: false, code: 'change_mismatch' })
    expect(git(wtAlpha, 'rev-parse', 'HEAD')).toBe(beforeHead)
    const authAssignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const binding = { assignment: authAssignment, generation: 1 }
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: handoff.handoff.handoffId,
        changeLead: binding,
      }),
    ).toMatchObject({ ok: true })
    expect(await readFile(join(root, 'openspec/changes/auth/tasks.md'), 'utf8')).toContain(
      '- [ ] 1.1 Alpha one',
    )
    const tickedMarkdown = await readFile(join(wtAlpha, 'openspec/changes/auth/tasks.md'), 'utf8')
    const section = resolveTaskSection(tickedMarkdown, '1', 'auth')
    const specDigest = (await currentSpecDigest(wtAlpha, 'auth')) as string
    const reviewedTree = await reviewInputTree(
      wtAlpha,
      { dir: join(wtAlpha, 'openspec', 'changes', 'auth') },
      defaultGit,
      AbortSignal.timeout(60_000),
    )
    const definition = taskReviewDefinition()
    const record: ReviewRecord = {
      ...sectionReviewRecord({
        section,
        tree: reviewedTree,
        specDigest,
        runId: 'run-handoff-findings',
        verdict: 'FINDINGS',
      }),
      reviewedWorktree: await realpath(wtAlpha),
    }
    const routed = await routeManagedFindings({
      workspace: root,
      change: 'auth',
      definition,
      record,
      accountableOwner: 'lead-1',
      changeLead: binding,
    })
    expect(routed.ok, JSON.stringify(routed)).toBe(true)
    const passRecord: ReviewRecord = {
      ...record,
      verdict: 'PASS',
      findings: [
        {
          severity: 'P1',
          class: 'other',
          title: 'Non-blocking observation',
          evidence: 'minor',
          fix: 'optional',
        },
      ],
    }
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: passRecord,
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
  })

  it('includes verified portable approval commits while preserving executor implementation identity', async () => {
    const { root, container } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [ ] 1.1 Alpha one
`
    await write(root, 'src/base.ts', 'export const base = 1\n')
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const baseHead = await commit(root, 'base')
    const alphaOne = taskIdOf('Alpha one')
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      branch: 'main',
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const binding = { assignment, generation: 1 }
    const wtAlpha = await addWorktree(root, container, 'wt-alpha', 'lane/alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    await recordLaneDispatch(root, 'auth', 'auth#1', 'executor-1')
    await recordLaneDelivery(root, 'auth', 'auth#1', alphaHead, 'executor-1')
    const accepted = await acceptChangeLeadHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-alpha',
        baseHead,
        implHead: alphaHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        branch: 'lane/alpha',
        worktree: wtAlpha,
      }),
      changeLead: binding,
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    const ticked = await applyChangeLeadTick({
      workspace: root,
      handoffId: accepted.handoff.handoffId,
      changeLead: binding,
    })
    expect(ticked.ok).toBe(true)
    if (!ticked.ok) return
    await write(
      wtAlpha,
      `openspec/changes/auth/reviews/${alphaOne}.json`,
      JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: alphaOne,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    await write(
      root,
      `.dsh/workflows/records/task-review/auth/tasks/${alphaOne}.json`,
      JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: alphaOne,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const approvalHead = await commit(wtAlpha, 'portable approval')
    expect(approvalHead).not.toBe(ticked.revision)
    const assembled = await assembleChangeLeadLanes({
      workspace: root,
      change: 'auth',
      changeLead: binding,
    })
    expect(assembled.ok, JSON.stringify(assembled)).toBe(true)
    if (!assembled.ok) return
    expect(
      git(root, 'show', `${assembled.head}:openspec/changes/auth/reviews/${alphaOne}.json`),
    ).toContain('PASS')
    const delivered = await readLaneHandoff(root, 'auth')
    expect(delivered.ok).toBe(true)
    if (!delivered.ok) return
    expect(delivered.deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lane: 'auth#1',
          head: alphaHead,
          assignment: 'executor-1',
        }),
      ]),
    )
    const specDigest = await currentSpecDigest(root, 'auth')
    await write(
      root,
      '.dsh/workflows/records/spec-review/auth/spec.json',
      JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const ready = await verifyChangeLeadExitReadiness({
      workspace: root,
      change: 'auth',
      changeLead: binding,
    })
    expect(ready, JSON.stringify(ready)).toEqual({ ok: true, head: git(root, 'rev-parse', 'HEAD') })
  })
})

describe('findings routing and code-only corrections', () => {
  it('routes unchanged findings idempotently and starts exactly one verified code-only round through PASS', async () => {
    const scenario = await findingsScenario()
    const secondRoute = await routeManagedFindings({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      accountableOwner: 'lead-1',
    })
    expect(secondRoute.ok).toBe(true)
    if (secondRoute.ok) {
      expect(secondRoute.route.unitKey).toBe(scenario.routeUnitKey)
      expect(secondRoute.route.status).toBe('correction_assigned')
      expect(secondRoute.route.accountableOwner).toBe('lead-1')
    }
    expect(
      taskBaselineOf(`# Tasks\n\n## 1. A (owns \`src/**\`)\n\n- [ ] 1.1 Fix the bug\n`).shapeDigest,
    ).toBe(
      taskBaselineOf(`# Tasks\n\n## 1. A (owns \`src/**\`)\n\n- [x] 1.1 Fix the bug\n`).shapeDigest,
    )

    const noFixStarts: ManagedReviewStartRequest[] = []
    const noFix = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: correctionHandoff({
        root: scenario.root,
        record: scenario.record,
        routeUnitKey: scenario.routeUnitKey,
        findingsDigest: scenario.findingsDigest,
        baseHead: scenario.baseHead,
        correctedHead: scenario.fixHead,
        changedPaths: ['src/app.ts'],
      }),
      leadSessionId: 'lead-1',
    })
    expect(noFix.ok).toBe(true)

    // Reset to the reviewed base to prove a no-fix claim cannot start a round.
    git(scenario.root, 'reset', '--hard', scenario.baseHead)
    const noContent = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: correctionHandoff({
        root: scenario.root,
        record: scenario.record,
        routeUnitKey: scenario.routeUnitKey,
        findingsDigest: scenario.findingsDigest,
        baseHead: scenario.baseHead,
        correctedHead: scenario.baseHead,
        changedPaths: [],
      }),
      leadSessionId: 'lead-1',
      start: async (request) => {
        noFixStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(noContent).toMatchObject({ status: 'ineligible', code: 'no_content_change' })
    expect(noFixStarts).toHaveLength(0)

    // An unrelated edit outside the owned affected code is not a code-only fix.
    await write(scenario.root, 'docs/notes.md', '# unrelated\n')
    const unrelatedHead = await commit(scenario.root, 'unrelated docs edit')
    const unrelatedStarts: ManagedReviewStartRequest[] = []
    const unrelated = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: correctionHandoff({
        root: scenario.root,
        record: scenario.record,
        routeUnitKey: scenario.routeUnitKey,
        findingsDigest: scenario.findingsDigest,
        baseHead: scenario.baseHead,
        correctedHead: unrelatedHead,
        changedPaths: ['docs/notes.md'],
      }),
      leadSessionId: 'lead-1',
      start: async (request) => {
        unrelatedStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(unrelated).toMatchObject({ status: 'ineligible', code: 'unrelated_edit' })
    expect(unrelatedStarts).toHaveLength(0)

    // Restore the actual code-only fix and submit it once.
    git(scenario.root, 'reset', '--hard', scenario.baseHead)
    await write(scenario.root, 'src/app.ts', 'export const value = 2\n')
    const fixHead = await commit(scenario.root, 'code-only fix')
    const starts: ManagedReviewStartRequest[] = []
    const handoff = correctionHandoff({
      root: scenario.root,
      record: scenario.record,
      routeUnitKey: scenario.routeUnitKey,
      findingsDigest: scenario.findingsDigest,
      baseHead: scenario.baseHead,
      correctedHead: fixHead,
      changedPaths: ['src/app.ts'],
    })
    const started = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async (request) => {
        starts.push(request)
        return { kind: 'started', runId: 'run-correction-1' }
      },
    })
    expect(started.status).toBe('started')
    if (started.status !== 'started') throw new Error(started.status)
    expect(starts).toHaveLength(1)
    expect(starts[0]?.explicit).toBe(true)
    expect(starts[0]?.command).toContain('definitionId: "task-review", change: "auth"')
    expect(starts[0]?.section).toBe(sectionSelector('1'))
    expect(starts[0]?.digest).toMatch(/^[a-f0-9]{64}$/u)
    expect(starts[0]?.reviewWorkspace).toBe(await realpath(scenario.root))

    // Replay after replay/restart never starts a second named round.
    const replayStarts: ManagedReviewStartRequest[] = []
    const replay = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async (request) => {
        replayStarts.push(request)
        return { kind: 'started', runId: 'run-correction-duplicate' }
      },
    })
    expect(replay).toMatchObject({ status: 'already_started', runId: 'run-correction-1' })
    expect(replayStarts).toHaveLength(0)

    // The independent engine publishes PASS at the corrected input identity.
    const passRecord: ReviewRecord = {
      ...scenario.record,
      reviewedTree: scenario.correctedTree,
      digest: started.correctedDigest,
      verdict: 'PASS',
      findings: [],
      runId: 'run-correction-1',
      time: '2026-01-01T00:01:00.000Z',
    }
    const passWritten = await writeLocalReviewRecord(scenario.root, passRecord)
    expect(passWritten.ok).toBe(true)
    const afterPassStarts: ManagedReviewStartRequest[] = []
    const afterPass = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async (request) => {
        afterPassStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(afterPass).toMatchObject({ status: 'published', verdict: 'PASS' })
    expect(afterPassStarts).toHaveLength(0)
  })

  it('reconciles live and manual code-only starts without starting a duplicate', async () => {
    const liveScenario = await findingsScenario()
    const liveVerdict = await verifyCodeOnlyCorrection({
      workspace: liveScenario.root,
      change: 'auth',
      definition: liveScenario.definition,
      record: liveScenario.record,
      handoff: correctionHandoff({
        root: liveScenario.root,
        record: liveScenario.record,
        routeUnitKey: liveScenario.routeUnitKey,
        findingsDigest: liveScenario.findingsDigest,
        baseHead: liveScenario.baseHead,
        correctedHead: liveScenario.fixHead,
        changedPaths: ['src/app.ts'],
      }),
      leadSessionId: 'lead-1',
    })
    expect(liveVerdict.ok).toBe(true)
    if (!liveVerdict.ok) throw new Error(liveVerdict.reason)
    const liveStarts: ManagedReviewStartRequest[] = []
    const live = await submitCodeOnlyCorrection({
      workspace: liveScenario.root,
      change: 'auth',
      definition: liveScenario.definition,
      record: liveScenario.record,
      handoff: correctionHandoff({
        root: liveScenario.root,
        record: liveScenario.record,
        routeUnitKey: liveScenario.routeUnitKey,
        findingsDigest: liveScenario.findingsDigest,
        baseHead: liveScenario.baseHead,
        correctedHead: liveScenario.fixHead,
        changedPaths: ['src/app.ts'],
      }),
      leadSessionId: 'lead-1',
      live: [
        liveEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: liveScenario.routeUnitKey,
          covered: liveScenario.record.taskIds ?? [],
          digest: liveVerdict.correctedDigest,
          runId: 'run-manual-live',
        }),
      ],
      start: async (request) => {
        liveStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(live).toMatchObject({ status: 'already_live', runId: 'run-manual-live' })
    expect(liveStarts).toHaveLength(0)

    const manualScenario = await findingsScenario()
    await unlink(
      join(manualScenario.root, '.dsh', 'workflows', 'execution-review-corrections.json'),
    ).catch(() => undefined)
    const manualStarts: ManagedReviewStartRequest[] = []
    const manual = await submitCodeOnlyCorrection({
      workspace: manualScenario.root,
      change: 'auth',
      definition: manualScenario.definition,
      record: manualScenario.record,
      handoff: correctionHandoff({
        root: manualScenario.root,
        record: manualScenario.record,
        routeUnitKey: manualScenario.routeUnitKey,
        findingsDigest: manualScenario.findingsDigest,
        baseHead: manualScenario.baseHead,
        correctedHead: manualScenario.fixHead,
        changedPaths: ['src/app.ts'],
      }),
      leadSessionId: 'lead-1',
      manualStarts: [
        {
          runId: 'run-manual-interrupted',
          change: 'auth',
          definitionId: 'task-review',
          unitKey: manualScenario.routeUnitKey,
          status: 'interrupted',
        },
      ],
      start: async (request) => {
        manualStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(manual).toMatchObject({ status: 'already_interrupted', runId: 'run-manual-interrupted' })
    expect(manualStarts).toHaveLength(0)
  })

  it('accepts a manual settled PASS only at the matching corrected digest', async () => {
    const scenario = await findingsScenario()
    const handoff = correctionHandoff({
      root: scenario.root,
      record: scenario.record,
      routeUnitKey: scenario.routeUnitKey,
      findingsDigest: scenario.findingsDigest,
      baseHead: scenario.baseHead,
      correctedHead: scenario.fixHead,
      changedPaths: ['src/app.ts'],
    })
    const verified = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) throw new Error(verified.reason)
    const correctedDigest = verified.correctedDigest
    const statePath = join(scenario.root, '.dsh', 'workflows', 'execution-review-corrections.json')
    const clearRounds = async (): Promise<void> => {
      const state = JSON.parse(await readFile(statePath, 'utf8')) as {
        rounds: Record<string, unknown>
      }
      state.rounds = {}
      await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    }
    const manualStart = (
      status: 'settled' | 'interrupted',
      digest?: string,
    ): {
      runId: string
      change: string
      definitionId: string
      unitKey: string
      status: 'settled' | 'interrupted'
      verdict?: 'PASS'
      digest?: string
    } => ({
      runId: 'run-old-manual',
      change: 'auth',
      definitionId: 'task-review',
      unitKey: scenario.routeUnitKey,
      status,
      ...(status === 'settled' ? { verdict: 'PASS' as const } : {}),
      ...(digest === undefined ? {} : { digest }),
    })

    let starts = 0
    const noDigest = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      manualStarts: [manualStart('settled')],
      start: async () => {
        starts += 1
        return { kind: 'started', runId: 'run-new-no-digest' }
      },
    })
    expect(noDigest).toMatchObject({ status: 'started', runId: 'run-new-no-digest' })
    expect(starts).toBe(1)
    const replay = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async () => {
        starts += 1
        return { kind: 'started' }
      },
    })
    expect(replay).toMatchObject({ status: 'already_started', runId: 'run-new-no-digest' })
    expect(starts).toBe(1)

    await clearRounds()
    const foreignSettled = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      manualStarts: [manualStart('settled', 'e'.repeat(64))],
      start: async () => {
        starts += 1
        return { kind: 'started', runId: 'run-after-foreign-settled' }
      },
    })
    expect(foreignSettled).toMatchObject({ status: 'started' })
    expect(starts).toBe(2)

    await clearRounds()
    const foreignActive = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      manualStarts: [manualStart('interrupted', 'f'.repeat(64))],
      start: async () => {
        starts += 1
        return { kind: 'started', runId: 'run-after-foreign-active' }
      },
    })
    expect(foreignActive).toMatchObject({ status: 'started' })
    expect(starts).toBe(3)

    await clearRounds()
    const matching = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      manualStarts: [manualStart('settled', correctedDigest)],
      start: async () => {
        starts += 1
        return { kind: 'started' }
      },
    })
    expect(matching).toMatchObject({
      status: 'published',
      verdict: 'PASS',
      runId: 'run-old-manual',
    })
    expect(starts).toBe(3)
    const publishedReplay = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async () => {
        starts += 1
        return { kind: 'started' }
      },
    })
    expect(publishedReplay).toMatchObject({ status: 'published', verdict: 'PASS' })
    expect(starts).toBe(3)
  })

  it('never adopts an active review at the superseded digest as the corrected round', async () => {
    const scenario = await findingsScenario()
    const handoff = correctionHandoff({
      root: scenario.root,
      record: scenario.record,
      routeUnitKey: scenario.routeUnitKey,
      findingsDigest: scenario.findingsDigest,
      baseHead: scenario.baseHead,
      correctedHead: scenario.fixHead,
      changedPaths: ['src/app.ts'],
    })
    const verified = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) throw new Error(verified.reason)
    const starts: ManagedReviewStartRequest[] = []
    const result = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      live: [
        liveEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: scenario.routeUnitKey,
          covered: scenario.record.taskIds ?? [],
          digest: scenario.record.digest,
          runId: 'run-old-active',
        }),
      ],
      start: async (request) => {
        starts.push(request)
        return { kind: 'started', runId: 'run-corrected-fresh' }
      },
    })
    expect(result).toMatchObject({
      status: 'started',
      correctedDigest: verified.correctedDigest,
      runId: 'run-corrected-fresh',
    })
    expect(starts).toHaveLength(1)
    expect(starts[0]?.digest).toBe(verified.correctedDigest)
    const stored = await readFile(
      join(scenario.root, '.dsh', 'workflows', 'execution-review-corrections.json'),
      'utf8',
    )
    expect(stored).not.toContain('run-old-active')
  })

  it('reconciles a settled corrected round and distinguishes transport errors', async () => {
    const scenario = await findingsScenario()
    const handoff = correctionHandoff({
      root: scenario.root,
      record: scenario.record,
      routeUnitKey: scenario.routeUnitKey,
      findingsDigest: scenario.findingsDigest,
      baseHead: scenario.baseHead,
      correctedHead: scenario.fixHead,
      changedPaths: ['src/app.ts'],
    })
    const verified = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) throw new Error(verified.reason)
    const correctedDigest = verified.correctedDigest
    const statePath = join(scenario.root, '.dsh', 'workflows', 'execution-review-corrections.json')
    const clearRounds = async (): Promise<void> => {
      const state = JSON.parse(await readFile(statePath, 'utf8')) as {
        rounds: Record<string, unknown>
      }
      state.rounds = {}
      await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    }
    let starts = 0
    const settledFindings = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      settled: [
        settledEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: scenario.routeUnitKey,
          covered: scenario.record.taskIds ?? [],
          verdict: 'FINDINGS',
          digest: correctedDigest,
          runId: 'run-corrected-settled',
        }),
      ],
      start: async () => {
        starts += 1
        return { kind: 'started' }
      },
    })
    expect(settledFindings).toMatchObject({
      status: 'published',
      verdict: 'FINDINGS',
      runId: 'run-corrected-settled',
    })
    expect(starts).toBe(0)
    const replay = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      start: async () => {
        starts += 1
        return { kind: 'started' }
      },
    })
    expect(replay).toMatchObject({ status: 'published', verdict: 'FINDINGS' })
    expect(starts).toBe(0)

    await clearRounds()
    const transportError = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff,
      leadSessionId: 'lead-1',
      settled: [
        settledEntryFor({
          change: 'auth',
          definition: 'task-review',
          unitKey: scenario.routeUnitKey,
          covered: scenario.record.taskIds ?? [],
          verdict: 'ERROR',
          failureClass: 'timeout',
          digest: correctedDigest,
          runId: 'run-transport-error',
        }),
      ],
      start: async () => {
        starts += 1
        return { kind: 'started', runId: 'run-after-transport-error' }
      },
    })
    expect(transportError).toMatchObject({ status: 'started', runId: 'run-after-transport-error' })
    expect(starts).toBe(1)
  })

  it('rejects missing lead verification, failed checks, changed tasks and unrelated correction claims', async () => {
    const scenario = await findingsScenario()
    const handoff = correctionHandoff({
      root: scenario.root,
      record: scenario.record,
      routeUnitKey: scenario.routeUnitKey,
      findingsDigest: scenario.findingsDigest,
      baseHead: scenario.baseHead,
      correctedHead: scenario.fixHead,
      changedPaths: ['src/app.ts'],
    })
    const unverified = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: { ...handoff, verifiedByLead: false },
      leadSessionId: 'lead-1',
    })
    expect(unverified).toMatchObject({ ok: false, code: 'lead_verification_missing' })
    const failedCheck = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: {
        ...handoff,
        checks: [{ command: 'pnpm exec vitest run', passed: false, result: 'failed' }],
      },
      leadSessionId: 'lead-1',
    })
    expect(failedCheck).toMatchObject({ ok: false, code: 'checks_failed' })
    const untied = await verifyCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: { ...handoff, findingsDigest: 'f'.repeat(64) },
      leadSessionId: 'lead-1',
    })
    expect(untied).toMatchObject({ ok: false, code: 'findings_mismatch' })
    expect(reviewFindingsDigest(scenario.record, scenario.record.runId as string)).toBe(
      scenario.findingsDigest,
    )
    await write(
      scenario.root,
      'openspec/changes/auth/tasks.md',
      `# Tasks

## 1. Alpha (owns \`src/**\`)

- [x] 1.1 Fix the bug differently
`,
    )
    const changedHead = await commit(scenario.root, 'changed task text')
    const changedStarts: ManagedReviewStartRequest[] = []
    const changedTasks = await submitCodeOnlyCorrection({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      handoff: correctionHandoff({
        root: scenario.root,
        record: scenario.record,
        routeUnitKey: scenario.routeUnitKey,
        findingsDigest: scenario.findingsDigest,
        baseHead: scenario.baseHead,
        correctedHead: changedHead,
        changedPaths: ['openspec/changes/auth/tasks.md'],
      }),
      leadSessionId: 'lead-1',
      start: async (request) => {
        changedStarts.push(request)
        return { kind: 'started' }
      },
    })
    expect(changedTasks).toMatchObject({ status: 'ineligible', code: 'tasks_changed' })
    expect(changedStarts).toHaveLength(0)
  })

  it('drives one independent retried correction round through the Workflows engine and reopens the published state after restart', async () => {
    const { root } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/**\`)

- [x] 1.1 Fix the bug
`
    await write(root, 'src/app.ts', 'export const value = 1\n')
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const baseHead = await commit(root, 'buggy baseline')
    const definition = taskReviewDefinition({ id: 'managed-correction-review' })
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    const previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
    process.env.DSH_WORKFLOWS_HOST_KEY = 'b'.repeat(64)
    const section = resolveTaskSection(plan, '1', 'auth')
    const specDigest = (await currentSpecDigest(root, 'auth')) as string
    const reviewedTree = await reviewInputTree(
      root,
      { dir: join(root, 'openspec', 'changes', 'auth') },
      defaultGit,
      AbortSignal.timeout(60_000),
    )
    const baseRecord = sectionReviewRecord({
      section,
      tree: reviewedTree,
      specDigest,
      runId: 'run-engine-findings',
      verdict: 'FINDINGS',
    })
    const record: ReviewRecord = { ...baseRecord, definition: definition.id, rule: definition.id }
    expect((await writeLocalReviewRecord(root, record)).ok).toBe(true)
    const routed = await routeManagedFindings({
      workspace: root,
      change: 'auth',
      definition,
      record,
      accountableOwner: 'lead-1',
    })
    expect(routed.ok).toBe(true)
    if (!routed.ok) throw new Error(routed.reason)
    await write(root, 'src/app.ts', 'export const value = 2\n')
    const fixHead = await commit(root, 'engine code-only fix')
    const handoff = correctionHandoff({
      root,
      record,
      routeUnitKey: routed.route.unitKey,
      findingsDigest: routed.route.findingsDigest,
      baseHead,
      correctedHead: fixHead,
      changedPaths: ['src/app.ts'],
    })
    const verified = await verifyCodeOnlyCorrection({
      workspace: root,
      change: 'auth',
      definition,
      record,
      handoff,
      leadSessionId: 'lead-1',
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) throw new Error(verified.reason)
    const correctedDigest = verified.correctedDigest
    let firstHost: EngineHostHandle | undefined
    let secondHost: EngineHostHandle | undefined
    try {
      const activations: Array<{
        readonly call: number
        readonly instruction: string
        readonly digest: string
      }> = []
      let secondSeen: ((call: number) => void) | undefined
      const secondCall = new Promise<number>((resolve) => {
        secondSeen = resolve
      })
      let releaseReview: (() => void) | undefined
      firstHost = createEngineHost(root, async (input) => {
        activations.push(input)
        if (input.call === 1) {
          throw new Error('the provider active child limit is reached')
        }
        secondSeen?.(input.call)
        await new Promise<void>((resolve) => {
          releaseReview = resolve
        })
        const previous = [...input.instruction.matchAll(/^- (f\d+) \[/gmu)].map((match) => ({
          id: match[1],
          status: 'closed',
        }))
        return {
          childId: `child-${String(input.call)}`,
          result: Promise.resolve({
            output: [
              {
                type: 'text',
                text: `\`\`\`json\n${JSON.stringify({ digest: input.digest, verdict: 'PASS', findings: [], previous })}\n\`\`\``,
              },
            ],
            stopReason: 'completed',
          }),
          dispose: async () => undefined,
        }
      })
      const tool = firstHost.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool is missing')
      const requests: ManagedReviewStartRequest[] = []
      const submitted = await submitCodeOnlyCorrection({
        workspace: root,
        change: 'auth',
        definition,
        record,
        handoff,
        leadSessionId: 'lead-1',
        start: async (request) => {
          requests.push(request)
          const args: Record<string, unknown> = {
            action: 'start',
            definitionId: request.definitionId,
            change: request.change,
          }
          if (request.section !== undefined) args.section = request.section
          if (request.task !== undefined) args.task = request.task
          const currentHost = firstHost
          if (currentHost === undefined) throw new Error('the engine host is missing')
          const receipt = await settleWorkflowsMutation(
            currentHost,
            tool.execute(args, {
              agent: currentHost.agent,
              signal: new AbortController().signal,
            }),
          )
          if (receipt.status === 'accepted' && receipt.runId !== undefined) {
            return { kind: 'started', runId: receipt.runId }
          }
          return { kind: 'rejected', reason: receipt.reason ?? JSON.stringify(receipt) }
        },
      })
      expect(submitted.status).toBe('started')
      expect(requests).toHaveLength(1)
      const secondCallNumber = await Promise.race([
        secondCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('the retried activation was not observed')), 30_000),
        ),
      ])
      expect(secondCallNumber).toBe(2)
      expect(activations).toHaveLength(2)
      expect(activations[0]?.digest).toBe(correctedDigest)
      expect(activations[1]?.digest).toBe(correctedDigest)
      releaseReview?.()
      const recordPath = join(
        root,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${sectionRecordId('1')}.json`,
      )
      const deadline = Date.now() + 30_000
      let published: Record<string, unknown> | undefined
      while (Date.now() < deadline) {
        try {
          const parsed = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
          if (parsed.verdict === 'PASS' && parsed.digest === correctedDigest) {
            published = parsed
            break
          }
        } catch {
          // The record is written atomically; wait for it to land.
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
      }
      if (published === undefined) {
        const records = await readdir(join(root, '.dsh', 'workflows', 'records'), {
          recursive: true,
        }).catch(() => [])
        const runs = await readdir(join(root, '.dsh', 'workflows', 'runs')).catch(() => [])
        const recordText = await readFile(recordPath, 'utf8').catch(() => '')
        const runText = await Promise.all(
          runs.map((file) =>
            readFile(join(root, '.dsh', 'workflows', 'runs', file), 'utf8').catch(() => ''),
          ),
        )
        throw new Error(
          `the engine did not publish the PASS record at ${recordPath}; expectedDigest=${correctedDigest}; record=${recordText}; runs=${JSON.stringify(runText)}; records=${JSON.stringify(records)}`,
        )
      }
      expect(published.verdict).toBe('PASS')
      expect(published.digest).toBe(correctedDigest)
      expect(published.attempts).toBe(2)
      // Publication writes the portable approval beside the local record; wait
      // until both exist before simulating the clean corrected checkout.
      const approvalPath = join(
        root,
        'openspec',
        'changes',
        'auth',
        'reviews',
        `${taskIdOf('Fix the bug')}.json`,
      )
      const approvalDeadline = Date.now() + 30_000
      while (Date.now() < approvalDeadline) {
        if (
          await readFile(approvalPath, 'utf8').then(
            () => true,
            () => false,
          )
        )
          break
        await new Promise<void>((resolve) => setTimeout(resolve, 25))
      }
      // The engine's portable approval is separate committed evidence; remove
      // the uncommitted file so the correction checkout is clean at its handed-off
      // revision for the restart reconciliation.
      await unlink(approvalPath).catch(() => undefined)
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
      firstHost.dispose()
      firstHost = undefined

      let restartedActivations = 0
      secondHost = createEngineHost(root, async () => {
        restartedActivations += 1
        throw new Error('a restart must reconcile the published verdict before starting a reviewer')
      })
      let restartedStarts = 0
      const reopened = await submitCodeOnlyCorrection({
        workspace: root,
        change: 'auth',
        definition,
        record,
        handoff,
        leadSessionId: 'lead-1',
        start: async () => {
          restartedStarts += 1
          return { kind: 'started' }
        },
      })
      if (reopened.status !== 'published') {
        throw new Error(`reopened=${JSON.stringify(reopened)}`)
      }
      expect(reopened).toMatchObject({ status: 'published', verdict: 'PASS' })
      expect(restartedStarts).toBe(0)
      expect(restartedActivations).toBe(0)
    } finally {
      firstHost?.dispose()
      secondHost?.dispose()
      unregister()
      if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
      else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
    }
  }, 120_000)

  it('enforces the configured retry bound through the Workflows engine', async () => {
    const { root } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/**\`)

- [x] 1.1 Retry task
`
    await write(root, 'src/app.ts', 'export const value = 1\n')
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    await commit(root, 'retry baseline')
    const definition = taskReviewDefinition({ id: 'managed-retry-limit-review' })
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    const previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
    process.env.DSH_WORKFLOWS_HOST_KEY = 'c'.repeat(64)
    let host: EngineHostHandle | undefined
    try {
      let calls = 0
      host = createEngineHost(root, async () => {
        calls += 1
        throw new Error('the provider active child limit is reached')
      })
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      if (tool === undefined) throw new Error('the workflows tool is missing')
      const started = await acceptWorkflowsMutation(
        host,
        tool.execute(
          {
            action: 'start',
            definitionId: definition.id,
            change: 'auth',
            section: sectionSelector('1'),
          },
          { agent: host.agent, signal: new AbortController().signal },
        ),
      )
      expect(started.runId).toEqual(expect.any(String))
      const recordPath = join(
        root,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${sectionRecordId('1')}.json`,
      )
      const deadline = Date.now() + 30_000
      let record: Record<string, unknown> | undefined
      while (Date.now() < deadline) {
        try {
          record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
          break
        } catch {
          await new Promise<void>((resolve) => setTimeout(resolve, 50))
        }
      }
      if (record === undefined) throw new Error('the engine did not settle the failed review')
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('child-limit')
      expect(record.attempts).toBe(2)
      expect(calls).toBe(2)
      await new Promise<void>((resolve) => setTimeout(resolve, 150))
      expect(calls).toBe(2)
    } finally {
      host?.dispose()
      unregister()
      if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
      else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
    }
  }, 120_000)
})

describe('sibling handoffs, lead ticks, and section review units', () => {
  it('exclusively hands off siblings, enforces lead-only local ticks, and resolves two independent sections', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const betaOne = taskIdOf('Beta one')
    const wtAlpha = await addWorktree(root, container, 'wt-alpha', 'lane/alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    const alphaReport = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-alpha',
      baseHead,
      implHead: alphaHead,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/a.ts'],
      branch: 'lane/alpha',
      worktree: wtAlpha,
    })
    const deniedLive = await beginSiblingHandoff({
      workspace: root,
      report: alphaReport,
      leadSessionId: 'lead-1',
      liveOwners: [{ root: wtAlpha, owner: 'worker-alpha' }],
    })
    expect(deniedLive).toMatchObject({ ok: false, code: 'live_owner' })
    const alpha = await beginSiblingHandoff({
      workspace: root,
      report: alphaReport,
      leadSessionId: 'lead-1',
      liveOwners: [],
    })
    expect(alpha.ok).toBe(true)
    if (!alpha.ok) throw new Error(alpha.reason)
    expect(alpha.handoff.sectionKey).toBe('1')

    // Before a local lead tick, the sibling review submission is refused even
    // though the task is completed in the worker report.
    const unticked = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [alpha.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(unticked).toMatchObject({ ok: false, code: 'missing_local_tick' })

    const workerTick = await applyLeadTick({
      workspace: root,
      handoffId: alpha.handoff.handoffId,
      leadSessionId: 'worker-alpha',
      taskIds: [alphaOne],
    })
    expect(workerTick).toMatchObject({ ok: false, code: 'not_lead' })
    const tickA = await applyLeadTick({
      workspace: root,
      handoffId: alpha.handoff.handoffId,
      leadSessionId: 'lead-1',
      taskIds: [alphaOne],
    })
    expect(tickA.ok).toBe(true)
    const alphaPlan = await readFile(
      join(wtAlpha, 'openspec', 'changes', 'auth', 'tasks.md'),
      'utf8',
    )
    expect(alphaPlan).toContain('- [x] 1.1 Alpha one')
    expect(alphaPlan).toContain('- [ ] 1.2 Alpha two')
    const unitA = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [alpha.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(unitA.ok).toBe(true)
    if (!unitA.ok) throw new Error(unitA.reason)
    expect(unitA.unit).toMatchObject({
      unitKey: `section:${sectionRecordId('1')}`,
      sectionKey: '1',
      selector: sectionSelector('1'),
      covered: [alphaOne],
    })
    expect(unitA.unit.reviewWorkspace).toBe(await realpath(wtAlpha))
    expect(unitA.unit.command).toContain('section:')

    // A second sibling delivers the independent Beta section.
    const wtBeta = await addWorktree(root, container, 'wt-beta', 'lane/beta')
    await write(wtBeta, 'src/beta/b.ts', 'export const beta = 1\n')
    const betaHead = await commit(wtBeta, 'beta implementation')
    const betaReport = reportFor({
      root,
      planKey: 'auth#2',
      laneId: 'auth#2',
      owner: 'worker-beta',
      baseHead,
      implHead: betaHead,
      completedTaskIds: [betaOne],
      changedPaths: ['src/beta/b.ts'],
      branch: 'lane/beta',
      worktree: wtBeta,
    })
    const beta = await beginSiblingHandoff({
      workspace: root,
      report: betaReport,
      leadSessionId: 'lead-1',
    })
    expect(beta.ok).toBe(true)
    if (!beta.ok) throw new Error(beta.reason)
    const tickB = await applyLeadTick({
      workspace: root,
      handoffId: beta.handoff.handoffId,
      leadSessionId: 'lead-1',
    })
    expect(tickB.ok).toBe(true)
    const unitB = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [beta.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(unitB.ok).toBe(true)
    if (!unitB.ok) throw new Error(unitB.reason)
    expect(unitB.unit).toMatchObject({
      unitKey: `section:${sectionRecordId('2')}`,
      sectionKey: '2',
      covered: [betaOne],
    })
    expect(unitB.unit.unitKey).not.toBe(unitA.unit.unitKey)
    expect(unitB.unit.reviewWorkspace).toBe(await realpath(wtBeta))

    // Each sibling publishes its own portable PASS; the other sibling does not
    // borrow it.
    const portable = {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task' as const,
      verdict: 'PASS' as const,
      findings: [],
      target: { provider: 'spawn' },
      reviewer: 'codex',
      time: '2026-01-01T00:00:00.000Z',
    }
    const passA = await writePortableApproval(wtAlpha, {
      ...portable,
      taskId: alphaOne,
      digest: 'a'.repeat(64),
    })
    expect(passA.ok).toBe(true)
    const passB = await writePortableApproval(wtBeta, {
      ...portable,
      taskId: betaOne,
      digest: 'b'.repeat(64),
    })
    expect(passB.ok).toBe(true)
    await commit(wtAlpha, 'portable alpha approval')
    await commit(wtBeta, 'portable beta approval')
    expect(
      git(wtAlpha, 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'openspec/changes/auth/reviews'),
    ).toContain(`${alphaOne}.json`)
    expect(
      git(wtBeta, 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'openspec/changes/auth/reviews'),
    ).toContain(`${betaOne}.json`)
    expect(() =>
      git(wtAlpha, 'show', `HEAD:openspec/changes/auth/reviews/${betaOne}.json`),
    ).toThrow()

    const released = await releaseSiblingHandoff({
      workspace: root,
      handoffId: alpha.handoff.handoffId,
      leadSessionId: 'lead-1',
    })
    expect(released.ok).toBe(true)
    const active = await listSiblingHandoffs(root, 'auth')
    expect(active.find((entry) => entry.handoffId === alpha.handoff.handoffId)?.status).toBe(
      'released',
    )
  })

  it('rejects mismatched code, conflicting plans, worker ticks, and live owners', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')

    const wt = await addWorktree(root, container, 'wt-mismatch', 'lane/mismatch')
    await write(wt, 'src/alpha/m.ts', 'export const m = 1\n')
    const head = await commit(wt, 'mismatch work')
    const valid = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-m',
      baseHead,
      implHead: head,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/m.ts'],
      branch: 'lane/mismatch',
      worktree: wt,
    })
    const wrongCode = await beginSiblingHandoff({
      workspace: root,
      report: { ...valid, changedPaths: ['src/alpha/other.ts'] },
      leadSessionId: 'lead-1',
    })
    expect(wrongCode).toMatchObject({ ok: false, code: 'changed_paths_mismatch' })
    const notRelinquished = await beginSiblingHandoff({
      workspace: root,
      report: { ...valid, relinquished: false },
      leadSessionId: 'lead-1',
    })
    expect(notRelinquished).toMatchObject({ ok: false, code: 'worker_not_relinquished' })
    const accepted = await beginSiblingHandoff({
      workspace: root,
      report: valid,
      leadSessionId: 'lead-1',
    })
    expect(accepted.ok).toBe(true)
    const duplicateRoot = await beginSiblingHandoff({
      workspace: root,
      report: valid,
      leadSessionId: 'lead-1',
    })
    expect(duplicateRoot).toMatchObject({ ok: false, code: 'exclusive_root_conflict' })

    // A worker tick is refused before the lead owns the tick.
    const wtTick = await addWorktree(root, container, 'wt-tick', 'lane/tick')
    await write(wtTick, 'src/alpha/t.ts', 'export const t = 1\n')
    await write(
      wtTick,
      'openspec/changes/auth/tasks.md',
      (await readFile(join(wtTick, 'openspec/changes/auth/tasks.md'), 'utf8')).replace(
        '- [ ] 1.1 Alpha one',
        '- [x] 1.1 Alpha one',
      ),
    )
    const tickHead = await commit(wtTick, 'worker ticked tasks')
    const workerTick = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-t',
        baseHead,
        implHead: tickHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['openspec/changes/auth/tasks.md', 'src/alpha/t.ts'],
        branch: 'lane/tick',
        worktree: wtTick,
      }),
      leadSessionId: 'lead-1',
    })
    expect(workerTick).toMatchObject({ ok: false, code: 'worker_ticked_tasks' })

    // A conflicting plan shape in another sibling is refused while a handoff is active.
    git(root, 'checkout', '-b', 'alt', baseHead)
    const altPlan = (await readFile(join(root, 'openspec/changes/auth/tasks.md'), 'utf8')).replace(
      '## 1. Alpha (owns `src/alpha/**`)',
      '## 1. Alpha renamed (owns `src/alpha/**`)',
    )
    await write(root, 'openspec/changes/auth/tasks.md', altPlan)
    const altBase = await commit(root, 'alt plan')
    git(root, 'checkout', 'main')
    const wtAlt = await addWorktree(root, container, 'wt-alt', 'lane/alt', 'alt')
    await write(wtAlt, 'src/alpha/alt.ts', 'export const alt = 1\n')
    const altHead = await commit(wtAlt, 'alt work')
    const conflict = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-alt',
        baseHead: altBase,
        implHead: altHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/alt.ts'],
        branch: 'lane/alt',
        worktree: wtAlt,
      }),
      leadSessionId: 'lead-1',
    })
    expect(conflict).toMatchObject({ ok: false, code: 'plan_conflict' })
    expect(planShapeDigest(altPlan)).not.toBe(
      planShapeDigest(await readFile(join(root, 'openspec/changes/auth/tasks.md'), 'utf8')),
    )
  })

  it('rejects a worker base revision that hides commits authored on the handoff branch', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const wt = await addWorktree(root, container, 'wt-substituted-base', 'lane/substituted')
    await write(wt, 'openspec/changes/auth/reviews/fakeapproval.json', '{}\n')
    await commit(wt, 'worker approval commit')
    const approvalHead = git(wt, 'rev-parse', 'HEAD')
    await write(wt, 'src/alpha/a.ts', 'export const a = 1\n')
    const head = await commit(wt, 'worker code commit')
    const substituted = await beginSiblingHandoff({
      workspace: root,
      report: {
        ...reportFor({
          root,
          planKey: 'auth#1',
          laneId: 'auth#1',
          owner: 'worker-base',
          baseHead,
          implHead: head,
          completedTaskIds: [alphaOne],
          changedPaths: ['src/alpha/a.ts'],
          branch: 'lane/substituted',
          worktree: wt,
        }),
        baseRevision: approvalHead,
      },
      leadSessionId: 'lead-1',
    })
    expect(substituted).toMatchObject({ ok: false, code: 'base_mismatch' })
  })

  it('requires passing Host-bound checks before the lead tick', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const wt = await addWorktree(root, container, 'wt-checks', 'lane/checks')
    await write(wt, 'src/alpha/a.ts', 'export const a = 1\n')
    const head = await commit(wt, 'checks work')
    const report = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-checks',
      baseHead,
      implHead: head,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/a.ts'],
      branch: 'lane/checks',
      worktree: wt,
    })
    expect(
      await beginSiblingHandoff({
        workspace: root,
        report: { ...report, checks: [] },
        leadSessionId: 'lead-1',
      }),
    ).toMatchObject({ ok: false, code: 'checks_missing' })
    expect(
      await beginSiblingHandoff({
        workspace: root,
        report: {
          ...report,
          checks: [{ command: 'node --check src/alpha/a.ts', passed: false }],
        },
        leadSessionId: 'lead-1',
      }),
    ).toMatchObject({ ok: false, code: 'checks_failed' })
    expect(
      await beginSiblingHandoff({
        workspace: root,
        report: {
          ...report,
          checks: [{ command: 'node --check src/alpha/a.ts', passed: true, revision: baseHead }],
        },
        leadSessionId: 'lead-1',
      }),
    ).toMatchObject({ ok: false, code: 'checks_stale_revision' })
    expect(
      await beginSiblingHandoff({
        workspace: root,
        report: {
          ...report,
          checks: [{ command: 'node --check src/alpha/a.ts', passed: true }],
        },
        leadSessionId: 'lead-1',
      }),
    ).toMatchObject({ ok: false, code: 'checks_missing_revision' })
    const accepted = await beginSiblingHandoff({
      workspace: root,
      report,
      leadSessionId: 'lead-1',
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) throw new Error(accepted.reason)
    const storePath = join(
      await laneRootStoreRoot(root),
      'dsh-studio',
      'execution',
      'review-handoffs.json',
    )
    type Check = { command: string; passed: boolean; result?: string; revision?: string }
    type Store = {
      handoffs: Record<string, { checks: Check[] }>
    }
    const readStore = async (): Promise<Store> =>
      JSON.parse(await readFile(storePath, 'utf8')) as Store
    const writeStore = async (store: Store): Promise<void> => {
      await writeFile(storePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
    }
    const original = await readStore()
    const handoffId = accepted.handoff.handoffId
    const originalChecks = original.handoffs[handoffId]?.checks ?? []
    expect(originalChecks.length).toBe(1)
    expect(originalChecks[0]?.revision).toBe(head)

    const failedStore = await readStore()
    const failedRecord = failedStore.handoffs[handoffId]
    if (failedRecord === undefined) throw new Error('handoff record missing')
    failedRecord.checks = [
      { command: 'node --check src/alpha/a.ts', passed: false, revision: head },
    ]
    await writeStore(failedStore)
    expect(
      await applyLeadTick({ workspace: root, handoffId, leadSessionId: 'lead-1' }),
    ).toMatchObject({ ok: false, code: 'checks_failed' })

    const missingStore = await readStore()
    const missingRecord = missingStore.handoffs[handoffId]
    if (missingRecord === undefined) throw new Error('handoff record missing')
    missingRecord.checks = []
    await writeStore(missingStore)
    expect(
      await applyLeadTick({ workspace: root, handoffId, leadSessionId: 'lead-1' }),
    ).toMatchObject({ ok: false, code: 'checks_missing' })

    const wrongRevisionStore = await readStore()
    const wrongRevisionRecord = wrongRevisionStore.handoffs[handoffId]
    if (wrongRevisionRecord === undefined) throw new Error('handoff record missing')
    wrongRevisionRecord.checks = originalChecks.map((check) => ({
      ...check,
      revision: 'f'.repeat(40),
    }))
    await writeStore(wrongRevisionStore)
    expect(
      await applyLeadTick({ workspace: root, handoffId, leadSessionId: 'lead-1' }),
    ).toMatchObject({ ok: false, code: 'checks_failed' })

    const restoredStore = await readStore()
    const restoredRecord = restoredStore.handoffs[handoffId]
    if (restoredRecord === undefined) throw new Error('handoff record missing')
    restoredRecord.checks = originalChecks
    await writeStore(restoredStore)
    const tick = await applyLeadTick({
      workspace: root,
      handoffId,
      leadSessionId: 'lead-1',
    })
    expect(tick.ok).toBe(true)
  })

  it('rejects worker-published approvals and writes outside the plan lane', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const approvalPath = 'openspec/changes/auth/reviews/4af123d55efc2742.json'
    const approvalOnly = await addWorktree(root, container, 'wt-approval', 'lane/approval')
    await write(approvalOnly, approvalPath, '{"verdict":"PASS"}\n')
    const approvalHead = await commit(approvalOnly, 'worker approval')
    const deniedApproval = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-approval',
        baseHead,
        implHead: approvalHead,
        completedTaskIds: [alphaOne],
        changedPaths: [approvalPath],
        branch: 'lane/approval',
        worktree: approvalOnly,
      }),
      leadSessionId: 'lead-1',
    })
    expect(deniedApproval).toMatchObject({ ok: false, code: 'worker_published_approval' })

    const mixed = await addWorktree(root, container, 'wt-mixed', 'lane/mixed')
    await write(mixed, 'src/alpha/a.ts', 'export const a = 1\n')
    await write(mixed, approvalPath, '{"verdict":"PASS"}\n')
    const mixedHead = await commit(mixed, 'code and approval')
    const deniedMixed = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-mixed',
        baseHead,
        implHead: mixedHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts', approvalPath],
        branch: 'lane/mixed',
        worktree: mixed,
      }),
      leadSessionId: 'lead-1',
    })
    expect(deniedMixed).toMatchObject({ ok: false, code: 'worker_published_approval' })

    const outside = await addWorktree(root, container, 'wt-outside', 'lane/outside')
    await write(outside, 'src/other/x.ts', 'export const x = 1\n')
    const outsideHead = await commit(outside, 'outside owned paths')
    const deniedOutside = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-outside',
        baseHead,
        implHead: outsideHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/other/x.ts'],
        branch: 'lane/outside',
        worktree: outside,
      }),
      leadSessionId: 'lead-1',
    })
    expect(deniedOutside).toMatchObject({ ok: false, code: 'unowned_path' })
  })

  it('serializes concurrent shared-store handoffs and releases without losing entries', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const betaOne = taskIdOf('Beta one')
    const wtAlpha = await addWorktree(root, container, 'wt-race-alpha', 'lane/race-alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const a = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha race work')
    const wtBeta = await addWorktree(root, container, 'wt-race-beta', 'lane/race-beta')
    await write(wtBeta, 'src/beta/b.ts', 'export const b = 1\n')
    const betaHead = await commit(wtBeta, 'beta race work')
    const [alpha, beta] = await Promise.all([
      beginSiblingHandoff({
        workspace: root,
        report: reportFor({
          root,
          planKey: 'auth#1',
          laneId: 'auth#1',
          owner: 'worker-alpha',
          baseHead,
          implHead: alphaHead,
          completedTaskIds: [alphaOne],
          changedPaths: ['src/alpha/a.ts'],
          branch: 'lane/race-alpha',
          worktree: wtAlpha,
        }),
        leadSessionId: 'lead-1',
      }),
      beginSiblingHandoff({
        workspace: root,
        report: reportFor({
          root,
          planKey: 'auth#2',
          laneId: 'auth#2',
          owner: 'worker-beta',
          baseHead,
          implHead: betaHead,
          completedTaskIds: [betaOne],
          changedPaths: ['src/beta/b.ts'],
          branch: 'lane/race-beta',
          worktree: wtBeta,
        }),
        leadSessionId: 'lead-1',
      }),
    ])
    expect(alpha.ok && beta.ok).toBe(true)
    if (!alpha.ok || !beta.ok) throw new Error('concurrent handoff was refused')
    const persisted = await listSiblingHandoffs(root, 'auth')
    expect(persisted).toHaveLength(2)
    expect(persisted.map((entry) => entry.handoffId).sort()).toEqual(
      [alpha.handoff.handoffId, beta.handoff.handoffId].sort(),
    )
    const [releasedAlpha, releasedBeta] = await Promise.all([
      releaseSiblingHandoff({
        workspace: root,
        handoffId: alpha.handoff.handoffId,
        leadSessionId: 'lead-1',
      }),
      releaseSiblingHandoff({
        workspace: root,
        handoffId: beta.handoff.handoffId,
        leadSessionId: 'lead-1',
      }),
    ])
    expect(releasedAlpha.ok && releasedBeta.ok).toBe(true)
    const afterRelease = await listSiblingHandoffs(root, 'auth')
    expect(afterRelease).toHaveLength(2)
    expect(afterRelease.every((entry) => entry.status === 'released')).toBe(true)
  })

  it('rejects plan ticks that lack a confirmed lead tick revision', async () => {
    const { root, container, plan } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const wt = await addWorktree(root, container, 'wt-manual-tick', 'lane/manual-tick')
    await write(wt, 'src/alpha/a.ts', 'export const a = 1\n')
    const implHead = await commit(wt, 'implementation before manual tick')
    const handoff = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-manual',
        baseHead,
        implHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        branch: 'lane/manual-tick',
        worktree: wt,
      }),
      leadSessionId: 'lead-1',
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) throw new Error(handoff.reason)
    await write(
      wt,
      'openspec/changes/auth/tasks.md',
      plan.replace('- [ ] 1.1 Alpha one', '- [x] 1.1 Alpha one'),
    )
    await commit(wt, 'manual unchecked-provenance tick')
    const denied = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoff.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(denied).toMatchObject({ ok: false, code: 'missing_lead_tick' })
  })

  it('rejects handed-off code removed after the lead tick', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const wt = await addWorktree(root, container, 'wt-cancel', 'lane/cancel')
    await write(wt, 'src/alpha/a.ts', 'export const a = 1\n')
    const implHead = await commit(wt, 'handoff implementation')
    const handoff = await beginSiblingHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-cancel',
        baseHead,
        implHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        branch: 'lane/cancel',
        worktree: wt,
      }),
      leadSessionId: 'lead-1',
    })
    expect(handoff.ok).toBe(true)
    if (!handoff.ok) throw new Error(handoff.reason)
    const tick = await applyLeadTick({
      workspace: root,
      handoffId: handoff.handoff.handoffId,
      leadSessionId: 'lead-1',
    })
    expect(tick.ok).toBe(true)
    const beforeCancel = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoff.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(beforeCancel.ok).toBe(true)
    await unlink(join(wt, 'src', 'alpha', 'a.ts'))
    await commit(wt, 'cancel handed-off code')
    const afterCancel = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoff.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition: taskReviewDefinition(),
      change: 'auth',
    })
    expect(afterCancel).toMatchObject({ ok: false, code: 'revision_changed' })
  })

  it('keeps two children of one section as stable handoff keys and resolves them as one current review unit', async () => {
    const { root, container, plan } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const alphaTwo = taskIdOf('Alpha two')
    const definition = taskReviewDefinition()
    const wtC = await addWorktree(root, container, 'wt-child-c', 'lane/child-c')
    await write(wtC, 'src/alpha/c.ts', 'export const c = 1\n')
    const headC = await commit(wtC, 'child c implementation')
    const wtD = await addWorktree(root, container, 'wt-child-d', 'lane/child-d')
    await write(wtD, 'src/alpha/d.ts', 'export const d = 1\n')
    const headD = await commit(wtD, 'child d implementation')
    const reportC = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      childId: 'child-c',
      owner: 'worker-c',
      baseHead,
      implHead: headC,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/c.ts'],
      branch: 'lane/child-c',
      worktree: wtC,
    })
    const reportD = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      childId: 'child-d',
      owner: 'worker-d',
      baseHead,
      implHead: headD,
      completedTaskIds: [alphaTwo],
      changedPaths: ['src/alpha/d.ts'],
      branch: 'lane/child-d',
      worktree: wtD,
    })
    const keyC = childHandoffKey('auth#1', 'child-c')
    const keyD = childHandoffKey('auth#1', 'child-d')
    expect(keyC).toBe('auth#1:child-c')
    expect(keyD).toBe('auth#1:child-d')
    expect(keyC).not.toBe(keyD)

    const handoffC = await beginSiblingHandoff({
      workspace: root,
      report: reportC,
      leadSessionId: 'lead-1',
    })
    expect(handoffC.ok).toBe(true)
    if (!handoffC.ok) throw new Error(handoffC.reason)
    const handoffD = await beginSiblingHandoff({
      workspace: root,
      report: reportD,
      leadSessionId: 'lead-1',
    })
    expect(handoffD.ok).toBe(true)
    if (!handoffD.ok) throw new Error(handoffD.reason)
    expect(handoffC.handoff.laneKey).toBe(keyC)
    expect(handoffD.handoff.laneKey).toBe(keyD)

    // Both child deliveries persist separately in the existing lane-handoff store.
    const dispatchC = await recordChildLaneDispatch(root, 'auth', 'auth#1', 'child-c')
    const dispatchD = await recordChildLaneDispatch(root, 'auth', 'auth#1', 'child-d')
    expect(dispatchC.ok && dispatchD.ok).toBe(true)
    const [tickC, tickD] = await Promise.all([
      applyLeadTick({
        workspace: root,
        handoffId: handoffC.handoff.handoffId,
        leadSessionId: 'lead-1',
        taskIds: [alphaOne],
      }),
      applyLeadTick({
        workspace: root,
        handoffId: handoffD.handoff.handoffId,
        leadSessionId: 'lead-1',
        taskIds: [alphaTwo],
      }),
    ])
    expect(tickC.ok && tickD.ok).toBe(true)
    const tickCRevision = tickC.ok ? tickC.revision : ''
    const tickDRevision = tickD.ok ? tickD.revision : ''
    const persisted = await listSiblingHandoffs(root, 'auth')
    expect(
      persisted.find((entry) => entry.handoffId === handoffC.handoff.handoffId)?.tickRevision,
    ).toBe(tickC.ok ? tickC.revision : undefined)
    expect(
      persisted.find((entry) => entry.handoffId === handoffD.handoff.handoffId)?.tickRevision,
    ).toBe(tickD.ok ? tickD.revision : undefined)
    const deliveryC = await recordChildLaneDelivery(root, 'auth', 'auth#1', 'child-c', headC)
    const deliveryD = await recordChildLaneDelivery(root, 'auth', 'auth#1', 'child-d', headD)
    expect(deliveryC.ok && deliveryD.ok).toBe(true)
    const handoffs = await readLaneHandoff(root, 'auth')
    expect(handoffs).toEqual({
      ok: true,
      deliveries: [
        { lane: 'auth#1:child-c', head: headC },
        { lane: 'auth#1:child-d', head: headD },
      ],
    })

    // One child alone cannot manufacture a per-child review unit.
    const onlyOne = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
    })
    expect(onlyOne).toMatchObject({ ok: false, code: 'reconciliation_required' })

    // Reconcile both implementation subsets in one verified checkout.
    const wtR = await addWorktree(root, container, 'wt-reconcile', 'lane/reconcile')
    git(wtR, 'merge', '--no-ff', headC, '-m', 'merge child c')
    git(wtR, 'merge', '--no-ff', headD, '-m', 'merge child d')
    const implementationBase = git(wtR, 'rev-parse', 'HEAD')
    // A hand-ticked combined plan without the lead tick revisions in its
    // history is not proof that the lead applied the ticks.
    await write(
      wtR,
      'openspec/changes/auth/tasks.md',
      plan
        .replace('- [ ] 1.1 Alpha one', '- [x] 1.1 Alpha one')
        .replace('- [ ] 1.2 Alpha two', '- [x] 1.2 Alpha two'),
    )
    await commit(wtR, 'untracked manual tick')
    const unreconciledTicks = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
      reviewWorkspace: wtR,
    })
    expect(unreconciledTicks).toMatchObject({ ok: false, code: 'reconciliation_required' })
    git(wtR, 'reset', '--hard', implementationBase)
    // The lead reconciles both child tick commits in the one verified checkout.
    git(wtR, 'merge', '--no-ff', tickCRevision, '-m', 'merge child c tick')
    let tickMergeConflict = false
    try {
      git(wtR, 'merge', '--no-ff', tickDRevision, '-m', 'merge child d tick')
    } catch {
      tickMergeConflict = true
    }
    if (tickMergeConflict) {
      await write(
        wtR,
        'openspec/changes/auth/tasks.md',
        plan
          .replace('- [ ] 1.1 Alpha one', '- [x] 1.1 Alpha one')
          .replace('- [ ] 1.2 Alpha two', '- [x] 1.2 Alpha two'),
      )
      git(wtR, 'add', 'openspec/changes/auth/tasks.md')
      git(wtR, 'commit', '-m', 'lead reconciles both child tick revisions')
    }
    const reconciled = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
      reviewWorkspace: wtR,
    })
    expect(reconciled.ok).toBe(true)
    if (!reconciled.ok) throw new Error(reconciled.reason)
    expect(reconciled.unit).toMatchObject({
      unitKey: `section:${sectionRecordId('1')}`,
      sectionKey: '1',
      selector: sectionSelector('1'),
      covered: [alphaOne, alphaTwo],
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      tickRevisions: [tickCRevision, tickDRevision],
    })
    expect(reconciled.unit.reviewWorkspace).toBe(await realpath(wtR))
    expect(reconciled.unit.command).toContain('section:')
    const thirdCopy = await reserveLaneRoot(root, {
      root: await realpath(wtR),
      callId: 'worker-third-copy',
      laneKey: 'other-lane',
      session: 'worker-third',
    })
    expect(thirdCopy.ok).toBe(true)
    const implicitlyOwned = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
      reviewWorkspace: wtR,
    })
    expect(implicitlyOwned).toMatchObject({ ok: false, code: 'live_owner' })
    const liveReconciled = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
      reviewWorkspace: wtR,
      liveOwners: [{ root: wtR, owner: 'worker-other' }],
    })
    expect(liveReconciled).toMatchObject({ ok: false, code: 'live_owner' })
  })
})

describe('Change Lead delivery, review handoffs and archive readiness', () => {
  it('routes verified handoffs and lead-exclusive ticks to the accountable Change Lead and rejects forged work', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const wtAlpha = await addWorktree(root, container, 'wt-alpha', 'lane/alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 2,
    })
    const binding = { assignment, generation: 2 }
    const report = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-alpha',
      baseHead,
      implHead: alphaHead,
      completedTaskIds: [alphaOne],
      changedPaths: ['src/alpha/a.ts'],
      branch: 'lane/alpha',
      worktree: wtAlpha,
    })
    expect(
      await acceptChangeLeadHandoff({
        workspace: root,
        report: { ...report, relinquished: false },
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false, code: 'worker_not_relinquished' })
    expect(
      await acceptChangeLeadHandoff({
        workspace: root,
        report,
        changeLead: {
          assignment: { ...assignment, canonicalWorkspace: '/worktrees/wt-foreign' },
          generation: 2,
        },
      }),
    ).toMatchObject({ ok: false, code: 'foreign_workspace' })
    expect(
      await acceptChangeLeadHandoff({
        workspace: root,
        report,
        changeLead: { assignment, generation: 1 },
      }),
    ).toMatchObject({ ok: false, code: 'stale_generation' })
    const accepted = await acceptChangeLeadHandoff({
      workspace: root,
      report,
      changeLead: binding,
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        changeLead: { assignment, generation: 1 },
      }),
    ).toMatchObject({ ok: false, code: 'stale_generation' })
    expect(
      await applyLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        leadSessionId: 'worker-alpha',
      }),
    ).toMatchObject({ ok: false, code: 'not_lead' })
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        changeLead: binding,
      }),
    ).toMatchObject({ ok: true })

    const wtForged = await addWorktree(root, container, 'wt-forged', 'lane/forged')
    await write(
      wtForged,
      'openspec/changes/auth/reviews/aaaaaaaaaaaaaaaa.json',
      '{"verdict":"PASS"}',
    )
    const forgedHead = await commit(wtForged, 'forged approval')
    const forgedReport = reportFor({
      root,
      planKey: 'auth#1',
      laneId: 'auth#1',
      owner: 'worker-forged',
      baseHead,
      implHead: forgedHead,
      completedTaskIds: [alphaOne],
      changedPaths: ['openspec/changes/auth/reviews/aaaaaaaaaaaaaaaa.json'],
      branch: 'lane/forged',
      worktree: wtForged,
    })
    expect(
      await acceptChangeLeadHandoff({
        workspace: root,
        report: forgedReport,
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false, code: 'worker_published_approval' })
  })

  it('connects the Change Lead to independent review starts and findings routing with scoped authority', async () => {
    const { root } = await alphaRepo()
    await write(
      root,
      'openspec/changes/auth/tasks.md',
      `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [x] 1.1 Alpha one
- [ ] 1.2 Alpha two

## 2. Beta (owns \`src/beta/**\`)

- [ ] 2.1 Beta one
`,
    )
    await commit(root, 'checked task for review')
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const definition = taskReviewDefinition()
    const calls: ManagedReviewStartRequest[] = []
    const submitted = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition, change: 'auth', section: '1' }],
      live: [],
      settled: [],
      changeLead: { assignment, generation: 1 },
      start: async (request) => {
        calls.push(request)
        return { kind: 'started', runId: 'run-1' }
      },
    })
    expect(submitted[0]).toMatchObject({ status: 'started', runId: 'run-1' })
    expect(calls).toHaveLength(1)
    const refusedCalls: ManagedReviewStartRequest[] = []
    const foreign = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition, change: 'other', section: '1' }],
      live: [],
      settled: [],
      changeLead: { assignment, generation: 1 },
      start: async (request) => {
        refusedCalls.push(request)
        return { kind: 'started' }
      },
    })
    expect(foreign[0]).toMatchObject({ status: 'refused' })
    expect(refusedCalls).toHaveLength(0)
    const stale = await submitManagedReviewStarts({
      workspace: root,
      targets: [{ definition, change: 'auth', section: '1' }],
      live: [],
      settled: [],
      changeLead: { assignment, generation: 0 },
      start: async () => ({ kind: 'started' }),
    })
    expect(stale[0]).toMatchObject({ status: 'refused' })

    const scenario = await findingsScenario()
    const findingsBinding = {
      assignment: changeLeadAssignmentFixture({
        change: 'auth',
        canonicalWorkspace: await realpath(scenario.root),
        leadSessionId: 'lead-1',
        generation: 1,
      }),
      generation: 1,
    }
    const replayed = await routeManagedFindings({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      accountableOwner: 'lead-1',
      changeLead: findingsBinding,
    })
    expect(replayed.ok).toBe(true)
    const wrongOwner = await routeManagedFindings({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      accountableOwner: 'worker-1',
      changeLead: findingsBinding,
    })
    expect(wrongOwner.ok).toBe(false)
    const staleFindings = await routeManagedFindings({
      workspace: scenario.root,
      change: 'auth',
      definition: scenario.definition,
      record: scenario.record,
      accountableOwner: 'lead-1',
      changeLead: { ...findingsBinding, generation: 0 },
    })
    expect(staleFindings.ok).toBe(false)
  })

  it('assembles lane heads, reuses integration readiness, and verifies archive before merge readiness', async () => {
    const { root, container } = await repository()
    const plan = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [ ] 1.1 Alpha one
`
    await write(root, 'src/base.ts', 'export const base = 1\n')
    await write(root, 'openspec/changes/auth/tasks.md', plan)
    const baseHead = await commit(root, 'base')
    const alphaOne = taskIdOf('Alpha one')
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      branch: 'main',
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const binding = { assignment, generation: 1 }
    const wtAlpha = await addWorktree(root, container, 'wt-alpha', 'lane/alpha')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    const accepted = await acceptChangeLeadHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-alpha',
        baseHead,
        implHead: alphaHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        branch: 'lane/alpha',
        worktree: wtAlpha,
      }),
      changeLead: binding,
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    const ticked = await applyChangeLeadTick({
      workspace: root,
      handoffId: accepted.handoff.handoffId,
      changeLead: binding,
    })
    expect(ticked.ok).toBe(true)
    expect(
      await verifyChangeLeadExitReadiness({
        workspace: root,
        change: 'auth',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false, code: 'INCOMPLETE_LANE_ANCESTRY' })
    const assembled = await assembleChangeLeadLanes({
      workspace: root,
      change: 'auth',
      changeLead: binding,
    })
    expect(assembled.ok).toBe(true)
    if (!assembled.ok) return
    expect(assembled.included).toHaveLength(1)
    expect(git(root, 'show', 'HEAD:openspec/changes/auth/tasks.md')).toContain(
      '- [x] 1.1 Alpha one',
    )
    expect(
      await verifyChangeLeadExitReadiness({
        workspace: root,
        change: 'auth',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })

    const portable = {
      rule: 'task-review',
      change: 'auth',
      scope: 'task' as const,
      taskId: alphaOne,
      digest: 'a'.repeat(64),
      verdict: 'PASS' as const,
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }
    await write(root, `openspec/changes/auth/reviews/${alphaOne}.json`, JSON.stringify(portable))
    const reviewedHead = await commit(root, 'portable approval')
    const recordPath = '.dsh/workflows/records/spec-review/auth/spec.json'
    await write(
      root,
      recordPath,
      JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'stale-digest',
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    expect(
      await verifyChangeLeadExitReadiness({
        workspace: root,
        change: 'auth',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    const specDigest = await currentSpecDigest(root, 'auth')
    await write(
      root,
      recordPath,
      JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const ready = await verifyChangeLeadExitReadiness({
      workspace: root,
      change: 'auth',
      changeLead: binding,
    })
    expect(ready, JSON.stringify(ready)).toEqual({ ok: true, head: git(root, 'rev-parse', 'HEAD') })
    await write(root, 'src/unverified.ts', 'export const unverified = 1\n')
    await commit(root, 'unverified head movement')
    expect(
      await verifyChangeLeadExitReadiness({
        workspace: root,
        change: 'auth',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    git(root, 'reset', '--hard', reviewedHead)
    expect(
      await releaseSiblingHandoff({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        leadSessionId: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await verifyChangeLeadExitReadiness({
        workspace: root,
        change: 'auth',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false, code: 'RELEASED_HANDOFF' })

    const integrationRecordPath = '.dsh/workflows/records/integration-review/auth/integration.json'
    const integrationSpecDigest = await committedChangeSpecDigest(
      root,
      'auth',
      reviewedHead,
      defaultGit,
    )
    const reviewedPlan = git(root, 'show', `${reviewedHead}:openspec/changes/auth/tasks.md`)
    const integrationTree = await scopedCommitTree(
      root,
      join(root, 'openspec', 'changes', 'auth'),
      reviewOwnedPaths(reviewedPlan, {}),
      reviewedHead,
      defaultGit,
      AbortSignal.timeout(60_000),
    )
    const integrationDigest =
      integrationSpecDigest === undefined || integrationTree === undefined
        ? undefined
        : reviewDigest({
            scope: 'whole',
            specDigest: integrationSpecDigest,
            tree: integrationTree,
          })
    await write(
      root,
      integrationRecordPath,
      JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace: root,
        digest: 'stale-integration-digest',
        verdict: 'PASS',
        findings: [],
        reviewedHead,
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    await write(
      root,
      integrationRecordPath,
      JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace: root,
        digest: integrationDigest,
        scopeDigest: integrationDigest,
        reviewedHead,
        verdict: 'PASS',
        findings: [],
        conformance: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-12-17-auth')
    const archivedHead = await commit(root, 'archive auth')
    const archived = await verifyArchivedChangeLeadCandidate({
      workspace: root,
      change: 'auth',
      changeLead: binding,
      reviewedHead,
      archivedHead,
    })
    expect(archived, JSON.stringify(archived)).toMatchObject({
      ok: true,
      change: 'auth',
      archivedHead,
      archivedPath: 'openspec/changes/archive/2026-12-17-auth',
      readyForMergeReport: true,
    })
    const foreignWorktree = join(container, 'foreign-archive-workspace')
    git(root, 'worktree', 'add', '--detach', foreignWorktree, archivedHead)
    const validRecord = JSON.parse(
      await readFile(join(root, ...integrationRecordPath.split('/')), 'utf8'),
    ) as Record<string, unknown>
    for (const workspace of [
      foreignWorktree,
      '',
      'relative-workspace',
      join(container, 'missing-workspace'),
    ]) {
      await write(root, integrationRecordPath, JSON.stringify({ ...validRecord, workspace }))
      expect(
        await verifyArchivedChangeLeadCandidate({
          workspace: root,
          change: 'auth',
          changeLead: binding,
          reviewedHead,
          archivedHead,
        }),
      ).toMatchObject({
        ok: false,
        code: 'MISSING_INTEGRATION_PASS',
        reason: expect.stringContaining('workspace'),
      })
    }
    // A record naming another reviewed revision is rejected as stale.
    await write(
      root,
      integrationRecordPath,
      JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace: root,
        digest: integrationDigest,
        scopeDigest: integrationDigest,
        reviewedHead: 'f'.repeat(40),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    expect(
      await verifyArchivedChangeLeadCandidate({
        workspace: root,
        change: 'auth',
        changeLead: binding,
        reviewedHead,
        archivedHead,
      }),
    ).toMatchObject({ ok: false, code: 'STALE_INTEGRATION_PASS' })
    await write(
      root,
      'openspec/changes/archive/2026-12-17-auth/reviews/aaaaaaaaaaaaaaaa.json',
      '{"verdict":"PASS"}',
    )
    const tamperedHead = await commit(root, 'tamper archived approval')
    expect(
      await verifyArchivedChangeLeadCandidate({
        workspace: root,
        change: 'auth',
        changeLead: binding,
        reviewedHead,
        archivedHead: tamperedHead,
      }),
    ).toMatchObject({ ok: false, code: 'ARCHIVE_TRANSITION_INVALID' })
    await unlink(join(root, ...integrationRecordPath.split('/')))
    expect(
      await verifyArchivedChangeLeadCandidate({
        workspace: root,
        change: 'auth',
        changeLead: binding,
        reviewedHead,
        archivedHead,
      }),
    ).toMatchObject({ ok: false, code: 'MISSING_INTEGRATION_PASS' })
  })

  it('routes reproduced P0 and blocking P1 conformance findings and keeps non-blocking P1 observations non-blocking', async () => {
    const { root } = await repository()
    await write(root, 'openspec/changes/auth/tasks.md', '# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n')
    const digest = await currentSpecDigest(root, 'auth')
    expect(digest).toBeDefined()
    const definition = taskReviewDefinition({ id: 'spec-review', scope: 'whole', phase: 'spec' })
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 2,
    })
    const binding = { assignment, generation: 2 }
    const record = (overrides: Partial<ReviewRecord>): ReviewRecord => ({
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest: digest as string,
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P0',
          class: 'other',
          title: 'Blocking specification defect',
          evidence: 'spec line 1',
          fix: 'repair the specification',
        },
      ],
      target: { provider: 'spawn' },
      reviewer: 'codex',
      runId: 'spec-p0-run',
      time: '2026-01-01T00:00:00.000Z',
      ...overrides,
    })
    const routed = await routeManagedFindings({
      workspace: root,
      change: 'auth',
      definition,
      record: record({}),
      accountableOwner: 'lead-1',
      changeLead: binding,
    })
    expect(routed).toMatchObject({
      ok: true,
      route: { unitKey: 'spec:whole', accountableOwner: 'lead-1', status: 'correction_assigned' },
    })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({
          runId: 'spec-conformance-p1-run',
          findings: [
            {
              severity: 'P1',
              class: 'spec-conformance',
              title: 'Approved scenario is not implemented',
              evidence: 'the requirement scenario fails',
              fix: 'implement the approved scenario',
            },
          ],
        }),
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({
      ok: true,
      route: { unitKey: 'spec:whole', accountableOwner: 'lead-1', status: 'correction_assigned' },
    })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({
          runId: 'spec-p1-run',
          findings: [
            {
              severity: 'P1',
              class: 'other',
              title: 'Non-blocking observation',
              evidence: 'spec line 2',
              fix: 'consider the improvement',
            },
          ],
        }),
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({
          runId: 'spec-pass-run',
          verdict: 'PASS',
          findings: [
            {
              severity: 'P1',
              class: 'other',
              title: 'Non-blocking observation',
              evidence: 'spec line 2',
              fix: 'consider the improvement',
            },
          ],
        }),
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({ digest: 'stale-digest', runId: 'spec-stale-run' }),
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({ rule: 'task-review', runId: 'spec-rule-run' }),
        accountableOwner: 'lead-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({ runId: 'spec-owner-run' }),
        accountableOwner: 'worker-1',
        changeLead: binding,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await routeManagedFindings({
        workspace: root,
        change: 'auth',
        definition,
        record: record({ runId: 'spec-generation-run' }),
        accountableOwner: 'lead-1',
        changeLead: { assignment, generation: 1 },
      }),
    ).toMatchObject({ ok: false })
  })

  it('admits task-review only in a verified handoff worktree and binds a replacement generation to accepted handoff ownership', async () => {
    const { root, container } = await alphaRepo()
    const baseHead = git(root, 'rev-parse', 'HEAD')
    const alphaOne = taskIdOf('Alpha one')
    const worktree = await addWorktree(root, container, 'wt-replacement', 'lane/replacement')
    await write(worktree, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const implementationRevision = await commit(worktree, 'alpha implementation')
    const assignment = changeLeadAssignmentFixture({
      change: 'auth',
      canonicalWorkspace: await realpath(root),
      leadSessionId: 'lead-1',
      generation: 1,
    })
    const originalBinding = { assignment, generation: 1 }
    const accepted = await acceptChangeLeadHandoff({
      workspace: root,
      report: reportFor({
        root,
        planKey: 'auth#1',
        laneId: 'auth#1',
        owner: 'worker-alpha',
        baseHead,
        implHead: implementationRevision,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        branch: 'lane/replacement',
        worktree,
      }),
      changeLead: originalBinding,
    })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        changeLead: originalBinding,
      }),
    ).toMatchObject({ ok: true })

    const replacement = { ...assignment, generation: 2, leadSessionId: 'lead-2' }
    const replacementBinding = { assignment: replacement, generation: 2 }
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        changeLead: replacementBinding,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await applyChangeLeadTick({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        changeLead: originalBinding,
      }),
    ).toMatchObject({ ok: false, code: 'not_lead' })

    const taskReview = taskReviewDefinition()
    const reviewCalls: ManagedReviewStartRequest[] = []
    const admitted = await submitManagedReviewStarts({
      workspace: root,
      changeLead: replacementBinding,
      targets: [
        {
          definition: taskReview,
          change: 'auth',
          section: '1',
          handoffIds: [accepted.handoff.handoffId],
          reviewWorkspace: worktree,
        },
      ],
      live: [],
      settled: [],
      start: async (request) => {
        reviewCalls.push(request)
        return { kind: 'started', runId: 'run-handoff-review' }
      },
    })
    expect(admitted[0]).toMatchObject({ status: 'started' })
    expect(reviewCalls).toHaveLength(1)
    expect(reviewCalls[0]?.reviewWorkspace).toBe(await realpath(worktree))

    for (const definition of [
      taskReviewDefinition({ id: 'spec-review', scope: 'whole', phase: 'spec' }),
      taskReviewDefinition({ id: 'integration-review', scope: 'whole', phase: 'integration' }),
    ]) {
      const refused = await submitManagedReviewStarts({
        workspace: root,
        changeLead: replacementBinding,
        targets: [{ definition, change: 'auth', reviewWorkspace: worktree }],
        live: [],
        settled: [],
        start: async (request) => {
          reviewCalls.push(request)
          return { kind: 'started' }
        },
      })
      expect(refused[0]).toMatchObject({ status: 'refused' })
    }
    expect(reviewCalls).toHaveLength(1)
    expect(
      await releaseSiblingHandoff({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        leadSessionId: 'lead-2',
        changeLead: replacementBinding,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await releaseSiblingHandoff({
        workspace: root,
        handoffId: accepted.handoff.handoffId,
        leadSessionId: 'lead-1',
        changeLead: originalBinding,
      }),
    ).toMatchObject({ ok: false, code: 'not_lead' })
  })
})
