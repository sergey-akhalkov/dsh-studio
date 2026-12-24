import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../../src/host/definitions.ts'
import { currentSpecDigest, scopedCurrentWorktreeDigest } from '../../src/host/evidence.ts'
import {
  batchFailureRecipients,
  computeIntegrationBatchDigest,
  evaluateLiveReviewExclusion,
  freezeIntegrationBatch,
  groupCompatiblePreparedRevisions,
  integrateRootCandidate,
  type PreparedChangeRevision,
  validateBatchCoverage,
  validatePinnedBoundaryEvidence,
  verifyAdministrativeTransition,
  verifyBoundaryEvidence,
  verifyCombinedHandoffs,
  verifyIntegrationBatch,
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
import { readMergeState } from '../../src/host/merge-authorization.ts'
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
      workspace: root,
      digest: scopeDigest,
      scopeDigest,
      reviewedHead,
      verdict: 'PASS',
      findings: [],
      conformance: [],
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
        observedByHost: true,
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

describe('root integration queue and frozen batches', () => {
  async function preparedRepository(): Promise<{
    readonly root: string
    readonly container: string
    readonly base: string
    readonly wtAlpha: string
    readonly alphaHead: string
    readonly wtBeta: string
    readonly betaHead: string
  }> {
    const { root, container } = await repository()
    await write(root, 'README.md', 'base\n')
    const base = await commit(root, 'base')
    const wtAlpha = join(container, 'wt-alpha')
    git(root, 'worktree', 'add', '-b', 'change/alpha', wtAlpha, base)
    await write(wtAlpha, 'src/alpha.ts', 'export const alpha = 1\n')
    const alphaHead = await commit(wtAlpha, 'alpha')
    const wtBeta = join(container, 'wt-beta')
    git(root, 'worktree', 'add', '-b', 'change/beta', wtBeta, base)
    await write(wtBeta, 'src/beta.ts', 'export const beta = 1\n')
    const betaHead = await commit(wtBeta, 'beta')
    return { root, container, base, wtAlpha, alphaHead, wtBeta, betaHead }
  }

  it('groups compatible prepared revisions, freezes one candidate without updating the target, and gates each frozen batch once', async () => {
    const { root, container, base, wtAlpha, alphaHead, wtBeta, betaHead } =
      await preparedRepository()
    const prepared: PreparedChangeRevision[] = [
      {
        change: 'alpha',
        workspace: wtAlpha,
        branch: 'change/alpha',
        head: alphaHead,
        milestone: 'prepared_for_verification',
        baseHead: base,
        paths: ['src/alpha'],
        obligations: ['check:alpha'],
      },
      {
        change: 'beta',
        workspace: wtBeta,
        branch: 'change/beta',
        head: betaHead,
        milestone: 'prepared_for_verification',
        baseHead: base,
        paths: ['src/beta'],
      },
      {
        change: 'gamma',
        workspace: '/worktrees/wt-gamma',
        branch: 'change/gamma',
        head: 'g'.repeat(40),
        milestone: 'prepared_for_verification',
        baseHead: base,
        paths: ['src/alpha/shared'],
      },
      {
        change: 'zeta',
        workspace: '/worktrees/wt-zeta',
        branch: 'change/zeta',
        head: 'z'.repeat(40),
        milestone: 'prepared_for_verification',
        baseHead: base,
        paths: ['src/zeta'],
        conflictsWith: ['beta'],
      },
      {
        change: 'delta',
        workspace: '/worktrees/wt-delta',
        branch: 'change/delta',
        head: 'd'.repeat(40),
        milestone: 'implementing',
        baseHead: base,
        paths: ['src/delta'],
      },
      {
        change: 'epsilon',
        workspace: '/worktrees/wt-epsilon',
        branch: 'change/epsilon',
        head: 'e'.repeat(40),
        milestone: 'prepared_for_verification',
        baseHead: 'old-base',
        paths: ['src/epsilon'],
      },
    ]
    const groups = groupCompatiblePreparedRevisions({
      prepared,
      targetBaseRef: 'main',
      targetBaseHead: base,
    })
    expect(groups).toHaveLength(2)
    expect(groups[0]?.candidates.map((entry) => entry.change)).toEqual(['alpha', 'beta'])
    expect(groups[1]?.candidates.map((entry) => entry.change)).toEqual(['gamma', 'zeta'])
    expect(groups.flatMap((group) => group.candidates.map((entry) => entry.change))).not.toContain(
      'delta',
    )
    expect(groups.flatMap((group) => group.candidates.map((entry) => entry.change))).not.toContain(
      'epsilon',
    )

    const frozen = await freezeIntegrationBatch({
      workspace: root,
      targetBaseRef: 'main',
      targetBaseHead: base,
      candidates: [
        {
          change: 'alpha',
          workspace: wtAlpha,
          branch: 'change/alpha',
          head: alphaHead,
          obligations: ['check:alpha'],
        },
        {
          change: 'beta',
          workspace: wtBeta,
          branch: 'change/beta',
          head: betaHead,
        },
      ],
      now: 10_000,
    })
    expect(frozen.ok).toBe(true)
    if (!frozen.ok) return
    expect(git(root, 'rev-parse', 'main')).toBe(base)
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base)
    expect(frozen.batch.frozenRevision).not.toBe(base)
    expect(frozen.batch.status).toBe('frozen')
    expect(frozen.batch.gateRequests).toBe(0)
    expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain('dsh-integration-batch-')
    expect(
      git(
        frozen.batch.frozenRevision === base ? root : root,
        'show',
        `${frozen.batch.frozenRevision}:src/alpha.ts`,
      ),
    ).toContain('alpha')
    // Both candidate heads are ancestors of the frozen revision.
    expect(
      git(root, 'merge-base', '--is-ancestor', alphaHead, frozen.batch.frozenRevision).trim(),
    ).toBe('')
    expect(
      git(root, 'merge-base', '--is-ancestor', betaHead, frozen.batch.frozenRevision).trim(),
    ).toBe('')

    const gateCalls: unknown[] = []
    const runGate = async (request: unknown) => {
      gateCalls.push(request)
      return { exitCode: 0, output: 'checks passed' }
    }
    const blocked = await verifyIntegrationBatch({
      batch: frozen.batch,
      live: [liveEntry({ runId: 'run-build', reviewMode: 'live' })],
      runGate,
      now: 11_000,
    })
    expect(blocked).toMatchObject({ ok: false, code: 'LIVE_REVIEW_IN_PROGRESS', ranGate: false })
    expect(gateCalls).toHaveLength(0)
    const blockedSnapshot = await verifyIntegrationBatch({
      batch: frozen.batch,
      live: [liveEntry({ runId: 'run-snapshot', reviewMode: 'snapshot' })],
      runGate,
      now: 12_000,
    })
    expect(blockedSnapshot).toMatchObject({
      ok: false,
      code: 'LIVE_REVIEW_IN_PROGRESS',
      ranGate: false,
    })
    expect(gateCalls).toHaveLength(0)
    const passedReady = await verifyIntegrationBatch({
      batch: frozen.batch,
      live: [],
      runGate,
      now: 12_500,
    })
    expect(passedReady.ok).toBe(true)
    if (!passedReady.ok) return
    const passed = passedReady
    expect(gateCalls).toHaveLength(1)
    expect(gateCalls[0]).toMatchObject({
      batchId: frozen.batch.batchId,
      revision: frozen.batch.frozenRevision,
      baseHead: base,
      workerPool: 'configured',
      heads: { alpha: alphaHead, beta: betaHead },
    })
    expect(passed.batch).toMatchObject({ status: 'passed', gateRequests: 1 })
    expect(passed.batch.verification).toMatchObject({
      exitCode: 0,
      verifiedRevision: frozen.batch.frozenRevision,
      verifiedBaseHead: base,
      verifiedHeads: { alpha: alphaHead, beta: betaHead },
    })
    const repeated = await verifyIntegrationBatch({
      batch: passed.batch,
      runGate,
      now: 13_000,
    })
    expect(repeated).toMatchObject({ ok: true, ranGate: false, batch: { gateRequests: 1 } })
    expect(gateCalls).toHaveLength(1)

    // Failed verification is bound to the frozen batch, never retried on the same batch.
    const failedBatch = await freezeIntegrationBatch({
      workspace: root,
      targetBaseRef: 'main',
      targetBaseHead: base,
      candidates: [{ change: 'beta', workspace: wtBeta, branch: 'change/beta', head: betaHead }],
      now: 14_000,
    })
    expect(failedBatch.ok).toBe(true)
    if (!failedBatch.ok) return
    const failedCalls: unknown[] = []
    const failed = await verifyIntegrationBatch({
      batch: failedBatch.batch,
      runGate: async (request) => {
        failedCalls.push(request)
        return { exitCode: 2, output: 'gate failed', failedChanges: ['beta'] }
      },
      now: 15_000,
    })
    expect(failed).toMatchObject({
      ok: false,
      code: 'VERIFICATION_FAILED',
      ranGate: true,
      failedChanges: ['beta'],
      batch: { status: 'failed', gateRequests: 1 },
    })
    if (failed.batch) {
      expect(batchFailureRecipients(failed.batch)).toEqual([{ change: 'beta', workspace: wtBeta }])
      const replayFailed = await verifyIntegrationBatch({
        batch: failed.batch,
        runGate: async (request) => {
          failedCalls.push(request)
          return { exitCode: 0 }
        },
        now: 16_000,
      })
      expect(replayFailed).toMatchObject({ ok: false, ranGate: false })
      expect(failedCalls).toHaveLength(1)
    }

    // Conflicting prepared heads abort the temporary assembly and keep the target untouched.
    const wtConflictA = join(container, 'wt-conflict-a')
    git(root, 'worktree', 'add', '-b', 'change/conflict-a', wtConflictA, base)
    await write(wtConflictA, 'shared.txt', 'candidate a\n')
    const conflictAHead = await commit(wtConflictA, 'conflict a')
    const wtConflictB = join(container, 'wt-conflict-b')
    git(root, 'worktree', 'add', '-b', 'change/conflict-b', wtConflictB, base)
    await write(wtConflictB, 'shared.txt', 'candidate b\n')
    const conflictBHead = await commit(wtConflictB, 'conflict b')
    const conflict = await freezeIntegrationBatch({
      workspace: root,
      targetBaseRef: 'main',
      targetBaseHead: base,
      candidates: [
        {
          change: 'conflict-a',
          workspace: wtConflictA,
          branch: 'change/conflict-a',
          head: conflictAHead,
        },
        {
          change: 'conflict-b',
          workspace: wtConflictB,
          branch: 'change/conflict-b',
          head: conflictBHead,
        },
      ],
      now: 17_000,
    })
    expect(conflict).toMatchObject({
      ok: false,
      code: 'MERGE_CONFLICT',
      failedChange: 'conflict-b',
    })
    expect(git(root, 'rev-parse', 'main')).toBe(base)
    expect(git(root, 'status', '--porcelain')).toBe('')
  }, 120_000)

  it('binds verification coverage to tested base, heads, revision and inputs while verified administrative transitions preserve it', async () => {
    const { root, base, wtAlpha, alphaHead } = await preparedRepository()
    const frozen = await freezeIntegrationBatch({
      workspace: root,
      targetBaseRef: 'main',
      targetBaseHead: base,
      candidates: [
        {
          change: 'alpha',
          workspace: wtAlpha,
          branch: 'change/alpha',
          head: alphaHead,
          obligations: ['check:alpha', 'check:shared'],
          verificationInputs: {
            'pnpm-lock.yaml': 'lock-v1',
            'packages/setup/cordis.patch.yml': 'gen-v1',
          },
        },
      ],
      now: 20_000,
    })
    expect(frozen.ok).toBe(true)
    if (!frozen.ok) return
    const passed = await verifyIntegrationBatch({
      batch: frozen.batch,
      runGate: async () => ({ exitCode: 0 }),
      now: 21_000,
    })
    expect(passed.ok).toBe(true)
    if (!passed.ok) return
    const batch = passed.batch
    expect(batch.verification?.coveredInputDigest).toBe(
      computeIntegrationBatchDigest({ baseHead: base, candidates: batch.candidates }),
    )
    const baseRequest = {
      batch,
      change: 'alpha',
      workspace: wtAlpha,
      branch: 'change/alpha',
      head: alphaHead,
      baseHead: base,
      verificationInputs: {
        'pnpm-lock.yaml': 'lock-v1',
        'packages/setup/cordis.patch.yml': 'gen-v1',
      },
    }
    expect(validateBatchCoverage(baseRequest)).toEqual({
      ok: true,
      coveredObligations: ['check:alpha', 'check:shared'],
      preservedByAdministration: false,
    })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        head: 'admin-approval-head',
        administrativeTransition: {
          kind: 'approval',
          verified: true,
          changedPaths: ['openspec/changes/alpha/reviews/task-1.json'],
        },
      }),
    ).toMatchObject({ ok: true, preservedByAdministration: true })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        head: 'admin-tick-head',
        administrativeTransition: {
          kind: 'task_tick',
          verified: true,
          changedPaths: ['openspec/changes/alpha/tasks.md'],
        },
      }),
    ).toMatchObject({ ok: true, preservedByAdministration: true })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        head: 'admin-archive-head',
        administrativeTransition: {
          kind: 'archive',
          verified: true,
          changedPaths: [
            'openspec/changes/alpha/tasks.md',
            'openspec/changes/archive/2026-12-17-alpha/tasks.md',
            'openspec/specs/workflows/spec.md',
          ],
        },
      }),
    ).toMatchObject({ ok: true, preservedByAdministration: true })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        head: 'admin-unverified',
        administrativeTransition: {
          kind: 'approval',
          verified: false,
          changedPaths: ['openspec/changes/alpha/reviews/task-1.json'],
        },
      }),
    ).toMatchObject({ ok: false, code: 'ADMIN_TRANSITION_UNVERIFIED' })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        head: 'implementation-edit',
        administrativeTransition: {
          kind: 'approval',
          verified: true,
          changedPaths: ['src/alpha.ts'],
        },
      }),
    ).toMatchObject({ ok: false, code: 'IMPLEMENTATION_CHANGED' })
    expect(validateBatchCoverage({ ...baseRequest, head: 'implementation-edit' })).toMatchObject({
      ok: false,
      code: 'IMPLEMENTATION_CHANGED',
    })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        verificationInputs: {
          'pnpm-lock.yaml': 'lock-v2',
          'packages/setup/cordis.patch.yml': 'gen-v1',
        },
      }),
    ).toMatchObject({ ok: false, code: 'INPUTS_CHANGED' })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        verificationInputs: { 'pnpm-lock.yaml': 'lock-v2' },
      }),
    ).toMatchObject({ ok: false, code: 'INPUTS_CHANGED' })
    expect(validateBatchCoverage({ ...baseRequest, baseHead: 'moved-base' })).toMatchObject({
      ok: false,
      code: 'BASE_MOVED',
    })
    expect(
      validateBatchCoverage({
        ...baseRequest,
        baseHead: 'moved-base',
        verifiedBaseTransition: true,
      }),
    ).toMatchObject({ ok: true })
    expect(validateBatchCoverage({ ...baseRequest, change: 'uncovered' })).toMatchObject({
      ok: false,
      code: 'CHANGE_NOT_COVERED',
    })
    // A failed batch never covers anything.
    const failedBatch = {
      ...batch,
      status: 'failed' as const,
      verification: undefined,
      failure: { exitCode: 1, reason: 'failed', failedAt: 22_000 },
    }
    expect(validateBatchCoverage({ ...baseRequest, batch: failedBatch })).toMatchObject({
      ok: false,
      code: 'BATCH_NOT_PASSED',
    })
  })

  async function archivedCandidate(
    root: string,
    container: string,
    change: string,
    files: Readonly<Record<string, string>>,
  ): Promise<{ readonly worktree: string; readonly head: string }> {
    const worktree = join(container, `wt-${change}`)
    git(root, 'worktree', 'add', '-b', `change/${change}`, worktree, 'main')
    for (const [path, content] of Object.entries(files)) await write(worktree, path, content)
    const taskId = 'a'.repeat(16)
    await write(
      worktree,
      `openspec/changes/${change}/tasks.md`,
      `# Tasks\n\n## 1. Lane (owns \`src/**\`)\n\n- [x] 1.1 Done\n`,
    )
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
    await commit(worktree, `${change} implementation and approval`)
    await mkdir(join(worktree, 'openspec', 'changes', 'archive'), { recursive: true })
    git(
      worktree,
      'mv',
      `openspec/changes/${change}`,
      `openspec/changes/archive/2026-12-17-${change}`,
    )
    const head = await commit(worktree, `${change} archive`)
    await write(
      worktree,
      `.dsh/workflows/records/integration-review/${change}/integration.json`,
      JSON.stringify({
        rule: 'integration-review',
        change,
        phase: 'integration',
        scope: 'whole',
        workspace: worktree,
        digest: 'scope',
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    return { worktree, head }
  }

  async function passedBatchFor(
    root: string,
    baseHead: string,
    candidates: readonly { change: string; workspace: string; branch: string; head: string }[],
  ) {
    const frozen = await freezeIntegrationBatch({
      workspace: root,
      targetBaseRef: 'main',
      targetBaseHead: baseHead,
      candidates,
      now: 30_000,
    })
    if (!frozen.ok) throw new Error(frozen.reason)
    const verified = await verifyIntegrationBatch({
      batch: frozen.batch,
      runGate: async () => ({ exitCode: 0 }),
      now: 31_000,
    })
    if (!verified.ok) throw new Error(verified.reason)
    return verified.batch
  }

  it('independently reconciles archived evidence and exact heads, refuses reports alone, and returns conflicts without blocking unaffected candidates', async () => {
    const { root, container } = await repository()
    await write(root, 'README.md', 'base\n')
    await write(root, 'src/shared.ts', 'export const shared = 1\n')
    await write(root, 'src/gamma.ts', 'export const gamma = 1\n')
    const base = await commit(root, 'base')
    const auth = await archivedCandidate(root, container, 'auth', {
      'docs/shared.md': 'auth change\n',
    })
    const gamma = await archivedCandidate(root, container, 'gamma', {
      'src/gamma.ts': 'export const gamma = 2\n',
    })
    const activeBetaWorktree = join(container, 'wt-beta')
    git(root, 'worktree', 'add', '-b', 'change/beta', activeBetaWorktree, 'main')
    await write(activeBetaWorktree, 'src/beta.ts', 'export const beta = 1\n')
    await write(
      activeBetaWorktree,
      'openspec/changes/beta/tasks.md',
      `# Tasks\n\n## 1. Lane (owns \`src/**\`)\n\n- [x] 1.1 Done\n`,
    )
    const activeBetaHead = await commit(activeBetaWorktree, 'beta implementation')
    await write(
      activeBetaWorktree,
      '.dsh/workflows/records/integration-review/beta/integration.json',
      JSON.stringify({
        rule: 'integration-review',
        change: 'beta',
        phase: 'integration',
        scope: 'whole',
        workspace: activeBetaWorktree,
        digest: 'scope',
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const authBatch = await passedBatchFor(root, base, [
      { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
    ])
    const gammaBatch = await passedBatchFor(root, base, [
      { change: 'gamma', workspace: gamma.worktree, branch: 'change/gamma', head: gamma.head },
    ])
    const betaBatch = await passedBatchFor(root, base, [
      {
        change: 'beta',
        workspace: activeBetaWorktree,
        branch: 'change/beta',
        head: activeBetaHead,
      },
    ])

    // A completion report without archived evidence executes no merge and no authorization.
    const noCalls: string[] = []
    const reportOnly = await integrateRootCandidate({
      workspace: activeBetaWorktree,
      targetWorkspace: root,
      change: 'beta',
      branch: 'change/beta',
      base: 'main',
      batch: betaBatch,
      report: { change: 'beta', completed: true, message: 'done' },
      dependenciesSatisfied: true,
      authorize: async (request) => {
        noCalls.push(request.change)
        return { ok: true }
      },
    })
    expect(reportOnly).toMatchObject({ ok: false, code: 'NOT_ARCHIVED', returnedToLead: true })
    expect(noCalls).toEqual([])
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    const denied = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      authorize: async () => ({ ok: false, reason: 'fresh covering review required' }),
    })
    expect(denied).toMatchObject({
      ok: false,
      code: 'MERGE_AUTHORIZATION_DENIED',
      returnedToLead: true,
    })
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    const dependencyBlocked = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: false,
      authorize: async () => ({ ok: true }),
    })
    expect(dependencyBlocked).toMatchObject({ ok: false, code: 'DEPENDENCY_UNSATISFIED' })
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    // A Stop during authorization propagates the signal into the merge gate and
    // executes no merge or ref transition for the exact candidate.
    const stopDuringAuthorization = new AbortController()
    const stopped = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      signal: stopDuringAuthorization.signal,
      authorize: async (request) => {
        expect(request.signal).toBe(stopDuringAuthorization.signal)
        stopDuringAuthorization.abort()
        return { ok: true }
      },
    })
    expect(stopped).toMatchObject({ ok: false, code: 'CANCELLED' })
    expect(git(root, 'rev-parse', 'main')).toBe(base)
    expect(git(root, 'status', '--porcelain')).toBe('')

    // A Stop after Git started the merge still cleans up MERGE_HEAD through an
    // independent non-aborted cleanup signal.
    const mergeStop = new AbortController()
    const stoppedDuringMerge = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      signal: mergeStop.signal,
      authorize: async () => ({ ok: true }),
      runGit: async (args, cwd, signal) => {
        if (
          args[0] === 'merge' &&
          args[1] === '--no-ff' &&
          args[2] === '--no-edit' &&
          args[3] !== undefined
        ) {
          await defaultGit([...args, '--no-commit'], cwd, new AbortController().signal)
          mergeStop.abort()
          throw new Error('stopped during git merge')
        }
        return await defaultGit(args, cwd, signal)
      },
    })
    expect(stoppedDuringMerge).toMatchObject({ ok: false, code: 'CANCELLED' })
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')).toThrow()
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    // If recovery itself cannot confirm the original HEAD / MERGE_HEAD absence,
    // report RESULT_UNVERIFIED instead of guessing CANCELLED.
    const unreadableRecovery = new AbortController()
    const unverifiedStop = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      signal: unreadableRecovery.signal,
      authorize: async () => ({ ok: true }),
      runGit: async (args, cwd, signal) => {
        if (
          args[0] === 'merge' &&
          args[1] === '--no-ff' &&
          args[2] === '--no-edit' &&
          args[3] !== undefined
        ) {
          unreadableRecovery.abort()
          throw new Error('stopped before commit')
        }
        if (
          args[0] === 'rev-parse' &&
          args.includes('MERGE_HEAD') &&
          unreadableRecovery.signal.aborted
        ) {
          throw new Error('recovery read failed')
        }
        return await defaultGit(args, cwd, signal)
      },
    })
    expect(unverifiedStop).toMatchObject({ ok: false, code: 'RESULT_UNVERIFIED' })
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    // A failing cleanup abort must surface RESULT_UNVERIFIED and leave the
    // unfinished merge state for explicit recovery instead of guessing.
    const abortFailure = new AbortController()
    const failedAbort = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      signal: abortFailure.signal,
      authorize: async () => ({ ok: true }),
      runGit: async (args, cwd, signal) => {
        if (
          args[0] === 'merge' &&
          args[1] === '--no-ff' &&
          args[2] === '--no-edit' &&
          args[3] !== undefined
        ) {
          await defaultGit([...args, '--no-commit'], cwd, new AbortController().signal)
          abortFailure.abort()
          throw new Error('stopped during merge')
        }
        if (args[0] === 'merge' && args[1] === '--abort') {
          throw new Error('abort failed')
        }
        return await defaultGit(args, cwd, signal)
      },
    })
    expect(failedAbort).toMatchObject({ ok: false, code: 'RESULT_UNVERIFIED' })
    const pendingAfterFailedAbort = (
      await defaultGit(
        ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'],
        root,
        new AbortController().signal,
      )
    )
      .toString('utf8')
      .trim()
    expect(pendingAfterFailedAbort).not.toBe('')
    await defaultGit(['merge', '--abort'], root, new AbortController().signal)
    expect(git(root, 'rev-parse', 'main')).toBe(base)

    // Advance the target in a way that conflicts with auth but not with gamma.
    await write(root, 'docs/shared.md', 'advance target\n')
    const advancedBase = await commit(root, 'advance target')
    const authorizeCalls: unknown[] = []
    const conflict = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: authBatch,
      dependenciesSatisfied: true,
      verifiedBaseTransition: true,
      authorize: async (request) => {
        authorizeCalls.push(request)
        return { ok: true }
      },
    })
    expect(conflict).toMatchObject({
      ok: false,
      code: 'MERGE_CONFLICT',
      returnedToLead: true,
      failedChange: 'auth',
    })
    expect(authorizeCalls).toEqual([
      { workspace: auth.worktree, change: 'auth', branch: 'change/auth', base: 'main' },
    ])
    expect(git(root, 'rev-parse', 'main')).toBe(advancedBase)
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(await readMergeState(auth.worktree, 'auth')).toMatchObject({
      ok: true,
      state: {
        version: 1,
        baseRef: 'main',
        baseHead: advancedBase,
        branchHead: auth.head,
        state: 'review-required',
        conflictAt: { baseHead: advancedBase, branchHead: auth.head },
      },
    })

    // The unaffected compatible candidate proceeds on the advanced target.
    const gammaAuthorize: unknown[] = []
    const integrated = await integrateRootCandidate({
      workspace: gamma.worktree,
      targetWorkspace: root,
      change: 'gamma',
      branch: 'change/gamma',
      base: 'main',
      batch: gammaBatch,
      dependenciesSatisfied: true,
      verifiedBaseTransition: true,
      authorize: async (request) => {
        gammaAuthorize.push(request)
        return { ok: true }
      },
    })
    expect(integrated.ok).toBe(true)
    if (!integrated.ok) return
    expect(gammaAuthorize).toEqual([
      { workspace: gamma.worktree, change: 'gamma', branch: 'change/gamma', base: 'main' },
    ])
    expect(integrated.baseHead).toBe(advancedBase)
    expect(integrated.mergedHead).toBe(git(root, 'rev-parse', 'main'))
    expect(git(root, 'show', `${integrated.mergedHead}:src/gamma.ts`)).toContain('gamma = 2')
    expect(git(root, 'show', `${integrated.mergedHead}:docs/shared.md`)).toContain('advance target')
    expect(git(root, 'status', '--porcelain')).toBe('')

    // Implementation edits after batch verification require renewed coverage.
    const edited = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch: {
        ...authBatch,
        candidates: authBatch.candidates.map((entry) => ({ ...entry, head: '0'.repeat(40) })),
      },
      dependenciesSatisfied: true,
      authorize: async () => ({ ok: true }),
    })
    expect(edited.ok).toBe(false)
    if (!edited.ok) {
      expect([
        'BATCH_UNVERIFIED',
        'IMPLEMENTATION_CHANGED',
        'STALE_HEADS',
        'INPUTS_CHANGED',
      ]).toContain(edited.code)
      expect(edited.returnedToLead).toBe(true)
    }
    expect(git(root, 'rev-parse', 'main')).toBe(integrated.mergedHead)
  }, 120_000)

  it('returns the completed merge result when Stop arrives after Git created the merge commit', async () => {
    const { root, container } = await repository()
    await write(root, 'README.md', 'base\n')
    const base = await commit(root, 'base')
    const auth = await archivedCandidate(root, container, 'auth', {
      'src/auth.ts': 'export const auth = 1\n',
    })
    const batch = await passedBatchFor(root, base, [
      { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
    ])
    const controller = new AbortController()
    const result = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      signal: controller.signal,
      authorize: async () => ({ ok: true }),
      runGit: async (args, cwd, signal) => {
        if (
          args[0] === 'merge' &&
          args[1] === '--no-ff' &&
          args[2] === '--no-edit' &&
          args[3] !== undefined
        ) {
          await defaultGit(args, cwd, new AbortController().signal)
          controller.abort()
          throw new Error('git reported abort after the merge commit was created')
        }
        return await defaultGit(args, cwd, signal)
      },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.mergedHead).not.toBe(base)
    expect(git(root, 'rev-parse', 'main')).toBe(result.mergedHead)
    expect(controller.signal.aborted).toBe(true)
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')).toThrow()
  }, 120_000)

  it('returns RESULT_UNVERIFIED when HEAD was merged but abort failed or MERGE_HEAD remains', async () => {
    const setup = async () => {
      const { root, container } = await repository()
      await write(root, 'README.md', 'base\n')
      const base = await commit(root, 'base')
      const auth = await archivedCandidate(root, container, 'auth', {
        'src/auth.ts': 'export const auth = 1\n',
      })
      const batch = await passedBatchFor(root, base, [
        { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
      ])
      return { root, base, auth, batch }
    }
    const run = async (
      probe: Awaited<ReturnType<typeof setup>>,
      mode: 'abort-error' | 'merge-head',
    ) => {
      const controller = new AbortController()
      return await integrateRootCandidate({
        workspace: probe.auth.worktree,
        targetWorkspace: probe.root,
        change: 'auth',
        branch: 'change/auth',
        base: 'main',
        batch: probe.batch,
        dependenciesSatisfied: true,
        signal: controller.signal,
        authorize: async () => ({ ok: true }),
        runGit: async (args, cwd, signal) => {
          if (
            args[0] === 'merge' &&
            args[1] === '--no-ff' &&
            args[2] === '--no-edit' &&
            args[3] !== undefined
          ) {
            await defaultGit(args, cwd, new AbortController().signal)
            await writeFile(join(probe.root, '.git', 'MERGE_HEAD'), `${args[3]}\n`, 'utf8')
            controller.abort()
            throw new Error('stopped after the merge commit was created')
          }
          if (args[0] === 'merge' && args[1] === '--abort') {
            if (mode === 'abort-error') throw new Error('abort failed')
            return Buffer.alloc(0)
          }
          return await defaultGit(args, cwd, signal)
        },
      })
    }
    const first = await setup()
    const abortFailed = await run(first, 'abort-error')
    expect(abortFailed).toMatchObject({ ok: false, code: 'RESULT_UNVERIFIED' })
    expect(git(first.root, 'rev-parse', 'HEAD')).not.toBe(first.base)
    const second = await setup()
    const pendingRemaining = await run(second, 'merge-head')
    expect(pendingRemaining).toMatchObject({ ok: false, code: 'RESULT_UNVERIFIED' })
    expect(git(second.root, 'rev-parse', 'HEAD')).not.toBe(second.base)
  }, 120_000)

  it('confirms administrative transitions from Git and refuses a wrong target branch or foreign merge state', async () => {
    const { root } = await repository()
    await write(root, 'src/shared.ts', 'export const shared = 1\n')
    await write(
      root,
      'openspec/changes/alpha/tasks.md',
      '# Tasks\n\n## 1. Lane (owns `src/**`)\n\n- [ ] 1.1 Done\n',
    )
    const base = await commit(root, 'base')
    await write(
      root,
      'openspec/changes/alpha/tasks.md',
      '# Tasks\n\n## 1. Lane (owns `src/**`)\n\n- [x] 1.1 Done\n',
    )
    const tick = await commit(root, 'tick')
    expect(
      await verifyAdministrativeTransition({
        workspace: root,
        change: 'alpha',
        reviewedHead: base,
        head: tick,
        runGit: defaultGit,
      }),
    ).toMatchObject({ kind: 'task_tick', verified: true })
    await write(root, 'openspec/changes/alpha/reviews/aaaaaaaaaaaaaaaa.json', '{"verdict":"PASS"}')
    const approval = await commit(root, 'approval')
    expect(
      await verifyAdministrativeTransition({
        workspace: root,
        change: 'alpha',
        reviewedHead: tick,
        head: approval,
        runGit: defaultGit,
      }),
    ).toMatchObject({ kind: 'approval', verified: true })
    await write(root, 'src/shared.ts', 'export const shared = 2\n')
    const implementation = await commit(root, 'implementation edit')
    expect(
      await verifyAdministrativeTransition({
        workspace: root,
        change: 'alpha',
        reviewedHead: approval,
        head: implementation,
        runGit: defaultGit,
      }),
    ).toBeUndefined()
    git(root, 'reset', '--hard', tick)
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/alpha', 'openspec/changes/archive/2026-12-17-alpha')
    const archive = await commit(root, 'archive alpha')
    expect(
      await verifyAdministrativeTransition({
        workspace: root,
        change: 'alpha',
        reviewedHead: tick,
        head: archive,
        runGit: defaultGit,
      }),
    ).toMatchObject({ kind: 'archive', verified: true })

    const { root: target, container } = await repository()
    await write(target, 'README.md', 'base\n')
    await write(target, 'src/shared.ts', 'export const shared = 1\n')
    const targetBase = await commit(target, 'base')
    git(target, 'branch', 'other')
    git(target, 'checkout', 'other')
    const auth = await archivedCandidate(target, container, 'auth', {
      'src/auth.ts': 'export const auth = 1\n',
    })
    const batch = await passedBatchFor(target, targetBase, [
      { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
    ])
    let authorizeCalls = 0
    const wrongBranch = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: target,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      authorize: async () => {
        authorizeCalls += 1
        return { ok: true }
      },
    })
    expect(wrongBranch).toMatchObject({ ok: false, code: 'TARGET_CHECKOUT_MISMATCH' })
    expect(authorizeCalls).toBe(0)
    git(target, 'checkout', 'main')
    await writeFile(join(target, '.git', 'MERGE_HEAD'), `${targetBase}\n`, 'utf8')
    let pendingMergeCalls = 0
    const pendingMerge = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: target,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      authorize: async () => {
        pendingMergeCalls += 1
        return { ok: true }
      },
    })
    expect(pendingMerge).toMatchObject({ ok: false, code: 'MERGE_IN_PROGRESS' })
    expect(pendingMergeCalls).toBe(0)
    expect(git(target, 'rev-parse', '--verify', 'MERGE_HEAD')).toBe(targetBase)
    expect(git(target, 'rev-parse', 'main')).toBe(targetBase)
    await unlink(join(target, '.git', 'MERGE_HEAD'))
    await write(target, 'src/staged.ts', 'export const staged = 1\n')
    git(target, 'add', 'src/staged.ts')
    let dirtyCalls = 0
    const dirtyWorktree = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: target,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      authorize: async () => {
        dirtyCalls += 1
        return { ok: true }
      },
    })
    expect(dirtyWorktree).toMatchObject({ ok: false, code: 'DIRTY_WORKTREE' })
    expect(dirtyCalls).toBe(0)
    expect(git(target, 'rev-parse', 'main')).toBe(targetBase)
    git(target, 'reset', '--hard', targetBase)
    git(target, 'clean', '-fd')
  }, 120_000)

  it('binds verified transitions to exact revisions and rejects branch movement during authorization', async () => {
    const { root, container } = await repository()
    await write(root, 'README.md', 'base\n')
    await write(root, 'src/shared.ts', 'export const shared = 1\n')
    const base = await commit(root, 'base')
    const auth = await archivedCandidate(root, container, 'auth', {
      'src/auth.ts': 'export const auth = 1\n',
    })
    const batch = await passedBatchFor(root, base, [
      { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
    ])
    let calls = 0
    const wrongBinding = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      verifiedBaseTransition: { from: base, to: 'f'.repeat(40) },
      authorize: async () => {
        calls += 1
        return { ok: true }
      },
    })
    expect(wrongBinding).toMatchObject({ ok: false, code: 'BASE_MOVED' })
    expect(calls).toBe(0)
    expect(git(root, 'rev-parse', 'main')).toBe(base)
    const moved = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      authorize: async () => {
        calls += 1
        await write(auth.worktree, 'src/auth.ts', 'export const auth = 2\n')
        await commit(auth.worktree, 'move candidate during authorization')
        return { ok: true }
      },
    })
    expect(moved).toMatchObject({ ok: false, code: 'STALE_HEADS' })
    expect(moved).toMatchObject({ returnedToLead: true })
    expect(calls).toBe(1)
    expect(git(root, 'rev-parse', 'main')).toBe(base)
  }, 120_000)

  it('rejects a base descendant that changes covered inputs even with a caller transition claim', async () => {
    const { root, container } = await repository()
    await write(root, 'README.md', 'base\n')
    await write(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\n')
    const base = await commit(root, 'base')
    const auth = await archivedCandidate(root, container, 'auth', {
      'src/auth.ts': 'export const auth = 1\n',
    })
    const batch = await passedBatchFor(root, base, [
      { change: 'auth', workspace: auth.worktree, branch: 'change/auth', head: auth.head },
    ])
    await write(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\n# dependency change\n')
    const movedBase = await commit(root, 'change covered lockfile input')
    let authorizeCalls = 0
    const result = await integrateRootCandidate({
      workspace: auth.worktree,
      targetWorkspace: root,
      change: 'auth',
      branch: 'change/auth',
      base: 'main',
      batch,
      dependenciesSatisfied: true,
      verifiedBaseTransition: true,
      authorize: async () => {
        authorizeCalls += 1
        return { ok: true }
      },
    })
    expect(result).toMatchObject({ ok: false, code: 'INPUTS_CHANGED' })
    expect(authorizeCalls).toBe(0)
    expect(git(root, 'rev-parse', 'main')).toBe(movedBase)
    expect(git(root, 'status', '--porcelain')).toBe('')
  }, 120_000)
})
