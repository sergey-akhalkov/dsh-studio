import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Definition, validateDefinition } from '../../src/host/definitions.ts'
import { currentSpecDigest } from '../../src/host/evidence.ts'
import {
  applyLeadTick,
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
  verifyCodeOnlyCorrection,
  type WorkerHandoffReport,
} from '../../src/host/execution/reviews.ts'
import { defaultGit } from '../../src/host/git.ts'
import { readLaneHandoff } from '../../src/host/lane-handoff.ts'
import {
  DEFAULT_REVIEW_QUEUE,
  type ReviewRecord,
  sectionReviewDigest,
  writeLocalReviewRecord,
  writePortableApproval,
} from '../../src/host/review.ts'
import { retryDelayMs } from '../../src/host/review-queue.ts'
import { reviewInputTree } from '../../src/host/review-snapshot.ts'
import type { ReviewLiveEntry, ReviewSettledEntry } from '../../src/host/review-status.ts'
import {
  resolveTaskSection,
  sectionRecordId,
  sectionSelector,
  taskIdOf,
} from '../../src/host/tasks.ts'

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
  const container = await mkdtemp(join(tmpdir(), 'workflows-reviews-'))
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
              severity: 'P1',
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
    checks: [{ command: 'node --check src/base.ts', passed: true, result: 'ok' }],
    relinquished: true,
  }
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

  it('keeps two children of one section as stable handoff keys and resolves them as one current review unit', async () => {
    const { root, container } = await alphaRepo()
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
    const beforeTick = await resolveHandoffReviewUnit({
      workspace: root,
      handoffIds: [handoffC.handoff.handoffId, handoffD.handoff.handoffId],
      leadSessionId: 'lead-1',
      definition,
      change: 'auth',
      reviewWorkspace: wtR,
    })
    expect(beforeTick).toMatchObject({ ok: false, code: 'missing_local_tick' })
    // The lead reconciles both ticks in the one verified checkout; the original
    // checkout's own plan is still unticked.
    const rPlan = await readFile(join(wtR, 'openspec/changes/auth/tasks.md'), 'utf8')
    await write(
      wtR,
      'openspec/changes/auth/tasks.md',
      rPlan
        .replace('- [ ] 1.1 Alpha one', '- [x] 1.1 Alpha one')
        .replace('- [ ] 1.2 Alpha two', '- [x] 1.2 Alpha two'),
    )
    await commit(wtR, 'lead reconciles both child ticks')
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
    })
    expect(reconciled.unit.reviewWorkspace).toBe(await realpath(wtR))
    expect(reconciled.unit.command).toContain('section:')
  })
})
