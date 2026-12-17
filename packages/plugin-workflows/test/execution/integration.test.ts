import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../../src/host/definitions.ts'
import { currentSpecDigest, scopedCurrentWorktreeDigest } from '../../src/host/evidence.ts'
import {
  evaluateLiveReviewExclusion,
  validatePinnedBoundaryEvidence,
  verifyBoundaryEvidence,
  verifyCombinedHandoffs,
  withSerializedIntegrationTarget,
} from '../../src/host/execution/integration.ts'
import {
  applyLeadTick,
  beginSiblingHandoff,
  resolveHandoffReviewUnit,
  type WorkerHandoffReport,
} from '../../src/host/execution/reviews.ts'
import { defaultGit } from '../../src/host/git.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { writeReceipt } from '../../src/host/receipts.ts'
import { type ReviewRecord, writePortableApproval } from '../../src/host/review.ts'
import type { ReviewLiveEntry } from '../../src/host/review-status.ts'
import { taskIdOf } from '../../src/host/tasks.ts'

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
  const container = await mkdtemp(join(tmpdir(), 'workflows-integration-'))
  containers.push(container)
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  await write(root, '.gitignore', '.dsh/\n.tmp/\n')
  return { root, container }
}

async function writeChangeArtifacts(root: string, tasks: string): Promise<void> {
  await write(root, 'openspec/changes/auth/proposal.md', '# Proposal\n')
  await write(root, 'openspec/changes/auth/design.md', '# Design\n')
  await write(root, 'openspec/changes/auth/specs/workflows/spec.md', '# Spec\n')
  await write(root, 'openspec/changes/auth/tasks.md', tasks)
}

async function approval(root: string, taskText: string): Promise<string> {
  const taskId = taskIdOf(taskText)
  await write(
    root,
    `openspec/changes/auth/reviews/${taskId}.json`,
    JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  return taskId
}

async function specPass(root: string): Promise<string> {
  const digest = await currentSpecDigest(root, 'auth')
  if (digest === undefined) throw new Error('the test change is missing')
  await write(
    root,
    '.dsh/workflows/records/spec-review/auth/spec.json',
    JSON.stringify({
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  return digest
}

async function integrationPass(root: string, reviewedHead: string): Promise<void> {
  const specDigest = await currentSpecDigest(root, 'auth')
  if (specDigest === undefined) throw new Error('the test change is missing')
  const scopeDigest = await scopedCurrentWorktreeDigest(root, 'auth', specDigest, defaultGit)
  if (scopeDigest === undefined) throw new Error('the scoped digest is unavailable')
  await write(
    root,
    '.dsh/workflows/records/integration-review/auth/integration.json',
    JSON.stringify({
      rule: 'integration-review',
      change: 'auth',
      phase: 'integration',
      scope: 'whole',
      digest: scopeDigest,
      scopeDigest,
      reviewedHead,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
}

async function approvedChange(): Promise<{
  readonly root: string
  readonly container: string
  readonly head: string
}> {
  const { root, container } = await repository()
  await writeChangeArtifacts(
    root,
    `# Tasks

## 1. Lane (owns \`src/**\`)

- [x] 1.1 Add the engine
`,
  )
  await commit(root, 'plan')
  await approval(root, 'Add the engine')
  const head = await commit(root, 'approval')
  await specPass(root)
  return { root, container, head }
}

function liveEntry(overrides: Partial<ReviewLiveEntry> = {}): ReviewLiveEntry {
  return {
    session: 'session-1',
    runId: 'run-1',
    change: 'auth',
    definition: 'task-review',
    unit: 'tasks',
    state: 'live',
    attempt: 1,
    since: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function taskReviewDefinition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'task-review',
    name: 'Task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'task-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: '.dsh/workflows/records/task-review/{name}/tasks/{taskId}.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

function handoffReport(input: {
  readonly planKey: string
  readonly branch: string
  readonly worktree: string
  readonly baseHead: string
  readonly implHead: string
  readonly completedTaskIds: readonly string[]
  readonly changedPaths: readonly string[]
  readonly owner: string
}): WorkerHandoffReport {
  return {
    laneId: input.planKey,
    planKey: input.planKey,
    change: 'auth',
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
      },
    ],
    relinquished: true,
  }
}

function portablePass(taskId: string, digest: string): ReviewRecord {
  return {
    definition: 'task-review',
    rule: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId,
    digest,
    verdict: 'PASS',
    findings: [],
    target: { provider: 'spawn' },
    reviewer: 'codex',
    time: '2026-01-01T00:00:00.000Z',
  }
}

describe('integration target serialization', () => {
  it('serializes one shared target across linked worktrees and module instances while another target proceeds', async () => {
    const { root, container } = await repository()
    await write(root, 'base.txt', 'base\n')
    await commit(root, 'base')
    const linked = join(container, 'wt-second')
    git(root, 'worktree', 'add', '-b', 'second', linked, 'main')
    vi.resetModules()
    const secondInstance = (await import('../../src/host/execution/integration.ts'))
      .withSerializedIntegrationTarget
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolvePromise) => {
      releaseFirst = resolvePromise
    })
    const events: string[] = []
    const first = withSerializedIntegrationTarget(
      { workspace: root, target: 'auth:main' },
      async () => {
        events.push('A-start')
        await firstGate
        events.push('A-end')
        return 'A'
      },
    )
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 50))
    const second = secondInstance({ workspace: linked, target: 'auth:main' }, async () => {
      events.push('B-start')
      events.push('B-end')
      return 'B'
    })
    const other = withSerializedIntegrationTarget(
      { workspace: root, target: 'auth:other' },
      async () => {
        events.push('C-start')
        events.push('C-end')
        return 'C'
      },
    )
    const deadline = Date.now() + 5000
    while (!events.includes('C-end') && Date.now() < deadline) {
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10))
    }
    expect(events).toContain('A-start')
    expect(events).toContain('C-start')
    expect(events).toContain('C-end')
    expect(events).not.toContain('B-start')
    expect(await other).toBe('C')
    releaseFirst?.()
    expect(await first).toBe('A')
    expect(await second).toBe('B')
    expect(events.indexOf('C-end')).toBeLessThan(events.indexOf('A-end'))
    expect(events.indexOf('A-end')).toBeLessThan(events.indexOf('B-start'))
    expect(events.indexOf('B-start')).toBeLessThan(events.indexOf('B-end'))
  })
})

describe('live review exclusion', () => {
  it('keeps frozen snapshot writes independent while live inputs and builds wait', () => {
    const snapshot = liveEntry({ runId: 'run-snapshot', reviewMode: 'snapshot' })
    expect(
      evaluateLiveReviewExclusion({ live: [snapshot], change: 'auth', operation: 'write' }),
    ).toEqual({ ok: true })
    expect(
      evaluateLiveReviewExclusion({ live: [snapshot], change: 'auth', operation: 'integration' }),
    ).toEqual({ ok: true })
    const buildBlocked = evaluateLiveReviewExclusion({
      live: [snapshot],
      change: 'auth',
      operation: 'build',
    })
    expect(buildBlocked).toMatchObject({
      ok: false,
      code: 'LIVE_REVIEW_IN_PROGRESS',
      runIds: ['run-snapshot'],
    })
    const liveInput = liveEntry({ runId: 'run-live', reviewMode: 'live' })
    const writeBlocked = evaluateLiveReviewExclusion({
      live: [liveInput],
      change: 'auth',
      operation: 'integration',
    })
    expect(writeBlocked).toMatchObject({
      ok: false,
      code: 'LIVE_REVIEW_IN_PROGRESS',
      runIds: ['run-live'],
    })
    expect(
      evaluateLiveReviewExclusion({
        live: [liveEntry({ reviewMode: 'live', change: 'other', runId: 'run-other' })],
        change: 'auth',
        operation: 'write',
      }),
    ).toEqual({ ok: true })
    expect(
      evaluateLiveReviewExclusion({
        live: [{ ...liveInput, expired: true }],
        change: 'auth',
        operation: 'integration',
      }),
    ).toEqual({ ok: true })
    // Unknown mode is treated as live-input for write exclusion.
    expect(
      evaluateLiveReviewExclusion({
        live: [liveEntry({ runId: 'run-unknown' })],
        change: 'auth',
        operation: 'write',
      }),
    ).toMatchObject({ ok: false, runIds: ['run-unknown'] })
  })
})

describe('completion boundary evidence', () => {
  it('proves implementation evidence with no archive or merge authority and invalidates moved revisions', async () => {
    const { root, head } = await approvedChange()
    const liveSnapshot = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
      live: [liveEntry({ reviewMode: 'snapshot', runId: 'run-snapshot-review' })],
    })
    // A live task review still keeps integration evidence incomplete even with a frozen snapshot.
    expect(liveSnapshot).toMatchObject({ ok: false, code: 'LIVE_REVIEW' })
    const liveInput = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
      live: [liveEntry({ reviewMode: 'live', runId: 'run-live-review' })],
    })
    expect(liveInput).toMatchObject({ ok: false, code: 'LIVE_REVIEW_IN_PROGRESS' })

    const implement = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
    })
    expect(implement.ok).toBe(true)
    if (!implement.ok) throw new Error(implement.reason)
    expect(implement).toMatchObject({
      boundary: 'implement',
      head,
      archiveAuthorized: false,
      mergeAuthorized: false,
    })
    expect(
      await validatePinnedBoundaryEvidence({ workspace: root, pinned: implement.pinned }),
    ).toEqual({
      ok: true,
      head,
    })
    await write(root, 'src/extra.ts', 'export const extra = 1\n')
    const moved = await commit(root, 'move revision after gate')
    expect(
      await validatePinnedBoundaryEvidence({ workspace: root, pinned: implement.pinned }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(moved).not.toBe(head)
  })

  it('refuses missing task approvals at the implementation boundary', async () => {
    const { root } = await repository()
    await writeChangeArtifacts(
      root,
      `# Tasks

## 1. Lane (owns \`src/**\`)

- [x] 1.1 Add the engine
`,
    )
    await commit(root, 'plan without approval')
    await specPass(root)
    const result = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
    })
    expect(result).toMatchObject({
      ok: false,
      boundary: 'implement',
      code: 'MISSING_APPROVAL',
    })
    if (!result.ok) expect(result.reason).toContain('portable task-review PASS')
  })

  it('requires integration PASS at archive, exact-pair authority at integrate, and invalidates stale gates', async () => {
    const { root } = await repository()
    await write(root, 'base.txt', 'base\n')
    await commit(root, 'base')
    git(root, 'checkout', '-b', 'work')
    await writeChangeArtifacts(
      root,
      `# Tasks

## 1. Lane (owns \`src/**\`)

- [x] 1.1 Add the engine
`,
    )
    await write(root, 'src/engine.ts', 'export const engine = 1\n')
    await commit(root, 'plan and implementation')
    await approval(root, 'Add the engine')
    const reviewedHead = await commit(root, 'approval')
    const specDigest = await specPass(root)
    await integrationPass(root, reviewedHead)
    const auth = HostAuth.fromKey('test-integration-host-key-0123456789')
    await writeReceipt(root, {
      kind: 'intake',
      change: 'auth',
      digest: specDigest,
      auth,
    })

    const implement = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
    })
    expect(implement).toMatchObject({
      ok: true,
      boundary: 'implement',
      archiveAuthorized: false,
      mergeAuthorized: false,
    })

    const archive = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'archive',
      definitions: [],
      auth,
    })
    expect(archive.ok).toBe(true)
    if (!archive.ok) throw new Error(archive.reason)
    expect(archive).toMatchObject({
      boundary: 'archive',
      head: reviewedHead,
      archiveAuthorized: true,
      mergeAuthorized: false,
    })

    const integrateMissingBase = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'integrate',
    })
    expect(integrateMissingBase).toMatchObject({
      ok: false,
      boundary: 'integrate',
      code: 'AUTHORIZATION_REQUIRED',
    })
    const integrate = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'integrate',
      branch: 'work',
      base: 'main',
    })
    expect(integrate.ok).toBe(true)
    if (!integrate.ok) throw new Error(integrate.reason)
    expect(integrate).toMatchObject({
      boundary: 'integrate',
      head: reviewedHead,
      archiveAuthorized: false,
      mergeAuthorized: true,
    })

    // Missing integration PASS refuses archive and merge.
    const integrationRecord = join(
      root,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
      'integration.json',
    )
    await unlink(integrationRecord)
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'archive',
        definitions: [],
        auth,
      }),
    ).toMatchObject({ ok: false, code: 'MISSING_APPROVAL' })
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'integrate',
        branch: 'work',
        base: 'main',
      }),
    ).toMatchObject({ ok: false, code: 'MERGE_DENIED' })
    await integrationPass(root, reviewedHead)

    // Missing authenticated intake refuses archive.
    const receiptFile = join(root, '.dsh', 'workflows', 'receipts', 'auth.json')
    await unlink(receiptFile)
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'archive',
        definitions: [],
        auth,
      }),
    ).toMatchObject({ ok: false, code: 'ARCHIVE_DENIED' })

    // Moving the pinned base invalidates its authority even when another ref
    // still points at the old base commit.
    const oldMain = git(root, 'rev-parse', 'main')
    const currentWork = git(root, 'rev-parse', 'work')
    git(root, 'branch', 'main-old', oldMain)
    git(root, 'update-ref', 'refs/heads/main', currentWork)
    expect(
      await validatePinnedBoundaryEvidence({ workspace: root, pinned: integrate.pinned }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(
      await validatePinnedBoundaryEvidence({
        workspace: root,
        pinned: integrate.pinned,
        base: 'main-old',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })

    // A later code revision invalidates the pinned gate and the integration evidence.
    await write(root, 'src/engine.ts', 'export const engine = 2\n')
    await commit(root, 'later code revision')
    git(root, 'branch', 'work-old', reviewedHead)
    expect(
      await validatePinnedBoundaryEvidence({
        workspace: root,
        pinned: archive.pinned,
        branch: 'work-old',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(
      await validatePinnedBoundaryEvidence({
        workspace: root,
        pinned: integrate.pinned,
        base: 'main-old',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(
      await validatePinnedBoundaryEvidence({ workspace: root, pinned: integrate.pinned }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(
      await validatePinnedBoundaryEvidence({ workspace: root, pinned: archive.pinned }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'archive',
        definitions: [],
        auth,
      }),
    ).toMatchObject({ ok: false, code: 'MISSING_APPROVAL' })
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'integrate',
        branch: 'work',
        base: 'main',
      }),
    ).toMatchObject({ ok: false, code: 'MERGE_DENIED' })
  }, 180_000)

  it('combines two independent sibling sections through portable PASS and rejects conflicting plans', async () => {
    const { root, container } = await repository()
    const tasks = `# Tasks

## 1. Alpha (owns \`src/alpha/**\`)

- [ ] 1.1 Alpha one

## 2. Beta (owns \`src/beta/**\`)

- [ ] 2.1 Beta one
`
    await write(root, 'src/base.ts', 'export const base = 1\n')
    await write(root, 'openspec/changes/auth/proposal.md', '# Proposal\n')
    await write(root, 'openspec/changes/auth/design.md', '# Design\n')
    await write(root, 'openspec/changes/auth/tasks.md', tasks)
    const baseHead = await commit(root, 'base')
    const alphaOne = taskIdOf('Alpha one')
    const betaOne = taskIdOf('Beta one')
    const definition = taskReviewDefinition()

    const wtAlpha = join(container, 'wt-alpha')
    git(root, 'worktree', 'add', '-b', 'lane/alpha', wtAlpha, 'main')
    await write(wtAlpha, 'src/alpha/a.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha implementation')
    const handoffAlpha = await beginSiblingHandoff({
      workspace: root,
      report: handoffReport({
        planKey: 'auth#1',
        branch: 'lane/alpha',
        worktree: wtAlpha,
        baseHead,
        implHead: alphaHead,
        completedTaskIds: [alphaOne],
        changedPaths: ['src/alpha/a.ts'],
        owner: 'worker-alpha',
      }),
      leadSessionId: 'lead-1',
    })
    expect(handoffAlpha.ok).toBe(true)
    if (!handoffAlpha.ok) throw new Error(handoffAlpha.reason)
    expect(
      (
        await applyLeadTick({
          workspace: root,
          handoffId: handoffAlpha.handoff.handoffId,
          leadSessionId: 'lead-1',
        })
      ).ok,
    ).toBe(true)
    expect(
      (
        await resolveHandoffReviewUnit({
          workspace: root,
          handoffIds: [handoffAlpha.handoff.handoffId],
          leadSessionId: 'lead-1',
          definition,
          change: 'auth',
        })
      ).ok,
    ).toBe(true)
    const passAlpha = await writePortableApproval(wtAlpha, portablePass(alphaOne, 'a'.repeat(64)))
    expect(passAlpha.ok).toBe(true)
    await commit(wtAlpha, 'alpha portable approval')

    const wtBeta = join(container, 'wt-beta')
    git(root, 'worktree', 'add', '-b', 'lane/beta', wtBeta, 'main')
    await write(wtBeta, 'src/beta/b.ts', 'export const beta = 1\n')
    const betaHead = await commit(wtBeta, 'beta implementation')
    const handoffBeta = await beginSiblingHandoff({
      workspace: root,
      report: handoffReport({
        planKey: 'auth#2',
        branch: 'lane/beta',
        worktree: wtBeta,
        baseHead,
        implHead: betaHead,
        completedTaskIds: [betaOne],
        changedPaths: ['src/beta/b.ts'],
        owner: 'worker-beta',
      }),
      leadSessionId: 'lead-1',
    })
    expect(handoffBeta.ok).toBe(true)
    if (!handoffBeta.ok) throw new Error(handoffBeta.reason)
    expect(
      (
        await applyLeadTick({
          workspace: root,
          handoffId: handoffBeta.handoff.handoffId,
          leadSessionId: 'lead-1',
        })
      ).ok,
    ).toBe(true)
    const passBeta = await writePortableApproval(wtBeta, portablePass(betaOne, 'b'.repeat(64)))
    expect(passBeta.ok).toBe(true)
    await commit(wtBeta, 'beta portable approval')

    git(root, 'merge', '--no-ff', 'lane/alpha', '-m', 'integrate alpha')
    git(root, 'merge', '--no-ff', 'lane/beta', '-m', 'integrate beta')
    await specPass(root)

    expect(await verifyCombinedHandoffs({ workspace: root, change: 'auth' })).toEqual({ ok: true })
    const implement = await verifyBoundaryEvidence({
      workspace: root,
      change: 'auth',
      boundary: 'implement',
    })
    expect(implement.ok).toBe(true)
    if (!implement.ok) throw new Error(implement.reason)
    expect(implement).toMatchObject({
      boundary: 'implement',
      archiveAuthorized: false,
      mergeAuthorized: false,
    })
    // A later commit that removes handed-off code cancels the implementation
    // even while the task tick and portable approval remain in place.
    const integratedHead = git(root, 'rev-parse', 'HEAD')
    await unlink(join(root, 'src', 'alpha', 'a.ts'))
    await commit(root, 'cancel handed-off code')
    expect(await verifyCombinedHandoffs({ workspace: root, change: 'auth' })).toMatchObject({
      ok: false,
      code: 'REVISION_CHANGED',
    })
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'implement',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CHANGED' })
    git(root, 'reset', '--hard', integratedHead)

    // A plan changed after a child handoff conflicts with the combined evidence.
    const combinedPlan = tasks.replace(
      '## 1. Alpha (owns `src/alpha/**`)',
      '## 1. Alpha renamed (owns `src/alpha/**`)',
    )
    await write(root, 'openspec/changes/auth/tasks.md', combinedPlan)
    await commit(root, 'conflicting plan change')
    expect(
      await verifyBoundaryEvidence({
        workspace: root,
        change: 'auth',
        boundary: 'implement',
      }),
    ).toMatchObject({ ok: false, code: 'PLAN_CONFLICT' })
  }, 180_000)
})
