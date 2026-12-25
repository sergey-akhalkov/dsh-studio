import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { currentSpecDigest, scopedCurrentWorktreeDigest } from '../src/host/evidence.ts'
import { defaultGit, type GitRunner } from '../src/host/git.ts'
import { integrationConformanceStatus } from '../src/host/integration-conformance.ts'
import {
  authorizeMerge,
  conflictObligationStatus,
  mergeResolutionError,
  mergeStatePath,
  mergeStateStatusOf,
  readMergeState,
  reconcileConflictObligation,
  resolveChangeDirectory,
  runManagedBaseUpdate,
  updateMergeState,
  verifyArchiveTransition,
  verifyCleanIntegrationCoverage,
  verifyIntegrationCoverage,
  verifyMergeCommit,
  writeMergeState,
} from '../src/host/merge-authorization.ts'
import { readExpectedConformance } from '../src/host/spec-conformance.ts'
import { taskIdOf } from '../src/host/tasks.ts'

/**
 * The durable merge state, the managed base update, the archive transition, and
 * the fail-closed merge authorization, exercised against real temporary
 * repositories and their pinned commits.
 */

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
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

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-merge-'))
  roots.push(root)
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  return root
}

const PLAN = `# Tasks

## 1. Lane (lane 1, owns \`src/**\`)

- [x] 1.1 Add the engine
`

async function plan(root: string): Promise<void> {
  await write(root, 'openspec/changes/auth/tasks.md', PLAN)
}

async function approval(root: string): Promise<void> {
  const taskId = taskIdOf('Add the engine')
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

/** Write one integration PASS record at the current worktree. */
async function integrationPass(
  root: string,
  reviewedHead: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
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
      conformance: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
      workspace: root,
      ...extra,
    }),
  )
}

/** 57 requirements with one scenario each plus one bare requirement: 115 expected IDs. */
const CONFORMANCE_SPEC = [
  '## ADDED Requirements',
  '',
  ...Array.from({ length: 57 }, (_, index) => {
    const n = index + 1
    return `### Requirement: Feature ${n}\nImplemented.\n\n#### Scenario: Case ${n}\nVerified.\n`
  }),
  '### Requirement: Tail requirement\nImplemented.\n',
].join('\n')

async function conformanceRows(
  root: string,
  expectedCount = 115,
): Promise<Record<string, unknown>[]> {
  const derived = await readExpectedConformance(join(root, 'openspec', 'changes', 'auth'))
  if (!derived.ok) throw new Error(derived.error)
  expect(derived.expected.ids).toHaveLength(expectedCount)
  return derived.expected.ids.map((id) => ({
    id,
    status: 'met',
    evidence: 'src/engine.ts; vitest',
  }))
}

async function updateIntegrationRecord(
  root: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const path = '.dsh/workflows/records/integration-review/auth/integration.json'
  const record = JSON.parse(await readFile(join(root, ...path.split('/')), 'utf8')) as Record<
    string,
    unknown
  >
  await write(root, path, `${JSON.stringify({ ...record, ...patch })}\n`)
}

/** An active change with a committed plan and approval and a current spec PASS. */
async function approvedChange(): Promise<{ root: string; head: string }> {
  const root = await repository()
  await plan(root)
  await commit(root, 'plan')
  await approval(root)
  const head = await commit(root, 'approval')
  await specPass(root)
  return { root, head }
}

describe('merge state', () => {
  it('reports corrupt or unreadable merge state as review-required with a bounded remedy', () => {
    const corrupt = mergeStateStatusOf({ ok: false, reason: 'x'.repeat(2_000) })
    expect(corrupt).toMatchObject({
      state: 'review-required',
      remedy: 'repair the workspace merge state and retry',
    })
    expect(corrupt.detail?.length ?? 0).toBeLessThan(600)
    expect(mergeStateStatusOf(undefined)).toMatchObject({
      state: 'review-required',
      remedy: 'repair the workspace merge state and retry',
    })
  })

  it('treats a missing record as the valid initial state and round-trips a write', async () => {
    const root = await repository()
    const initial = await readMergeState(root, 'auth')
    expect(initial).toEqual({ ok: true })
    const state = {
      version: 1 as const,
      baseRef: 'main',
      baseHead: 'b'.repeat(40),
      branchHead: 'c'.repeat(40),
      state: 'ready' as const,
    }
    expect((await writeMergeState(root, 'auth', state)).ok).toBe(true)
    expect(await readMergeState(root, 'auth')).toEqual({ ok: true, state })
  })

  it('fails closed on a malformed, foreign, or inconsistent record', async () => {
    const root = await repository()
    const path = '.dsh/workflows/records/integration-review/auth/merge.json'
    await write(root, path, '{ broken')
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
    await write(
      root,
      path,
      JSON.stringify({
        version: 2,
        baseRef: 'main',
        baseHead: 'b'.repeat(40),
        branchHead: 'c'.repeat(40),
        state: 'ready',
      }),
    )
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
    await write(
      root,
      path,
      JSON.stringify({
        version: 1,
        baseRef: 'main',
        baseHead: 'b'.repeat(40),
        branchHead: 'c'.repeat(40),
        state: 'ready',
        session: 'foreign',
      }),
    )
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
    await write(
      root,
      path,
      JSON.stringify({
        version: 1,
        baseRef: 'main',
        baseHead: 'b'.repeat(40),
        branchHead: 'c'.repeat(40),
        state: 'review-required',
      }),
    )
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
  })

  it('never overwrites an outstanding conflict and serializes competing updates', async () => {
    const root = await repository()
    const conflict = {
      version: 1 as const,
      baseRef: 'main',
      baseHead: 'b'.repeat(40),
      branchHead: 'c'.repeat(40),
      state: 'review-required' as const,
      conflictAt: { baseHead: 'b'.repeat(40), branchHead: 'c'.repeat(40) },
    }
    expect((await writeMergeState(root, 'auth', conflict)).ok).toBe(true)
    const updates = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        updateMergeState(root, 'auth', () => ({
          ...conflict,
          baseRef: `base-${String(index)}`,
        })),
      ),
    )
    expect(updates.every((entry) => entry.ok)).toBe(true)
    const final = await readMergeState(root, 'auth')
    expect(final.ok).toBe(true)
    if (final.ok) expect(final.state?.state).toBe('review-required')
  })

  it('reports a failed atomic write without leaving a readable partial record', async () => {
    const root = await repository()
    const path = join(root, '.dsh', 'workflows', 'records', 'integration-review', 'auth')
    await mkdir(join(path, 'merge.json'), { recursive: true })
    const result = await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead: 'b'.repeat(40),
      branchHead: 'c'.repeat(40),
      state: 'ready',
    })
    expect(result.ok).toBe(false)
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
  })

  it('ignores an interrupted write left beside the record', async () => {
    const root = await repository()
    const state = {
      version: 1 as const,
      baseRef: 'main',
      baseHead: 'b'.repeat(40),
      branchHead: 'c'.repeat(40),
      state: 'ready' as const,
    }
    expect((await writeMergeState(root, 'auth', state)).ok).toBe(true)
    // A crash between the temp write and the rename leaves only the temp file;
    // the published record still decides.
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/merge.json.999.tmp',
      '{"version":1,"state":"review-required"}',
    )
    expect(await readMergeState(root, 'auth')).toEqual({ ok: true, state })
  })
})

describe('managed base update', () => {
  it('accepts a no-op and a genuine clean update', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    // The branch already contains the base: the no-op changes no head and
    // writes no merge record.
    const noop = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
    })
    expect(noop).toMatchObject({ ok: true, head, transition: 'no-op' })
    expect((await readMergeState(root, 'auth')).ok).toBe(true)
    // A genuine base advance merges as the exact automatic result.
    git(root, 'checkout', 'base')
    await write(root, 'base.txt', 'base\n')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
    })
    expect(updated.ok).toBe(true)
    if (!updated.ok) return
    expect(updated.transition).toBe('updated')
    expect(updated.head).not.toBe(head)
    const parents = git(root, 'rev-list', '--parents', '-n', '1', updated.head).split(' ')
    expect(parents.slice(1)).toEqual([head, baseHead])
    expect(
      await verifyMergeCommit(
        { workspace: root, previousHead: head, baseHead, commit: updated.head },
        defaultGit,
      ),
    ).toBeUndefined()
    const state = await readMergeState(root, 'auth')
    if (state.ok) expect(state.state).toMatchObject({ state: 'ready', baseHead, branchHead: head })
  })

  it('rejects an extra edit and an unexpected parent in a merge commit', async () => {
    const { root, head } = await approvedChange()
    git(root, 'checkout', '-b', 'base')
    await write(root, 'base.txt', 'base\n')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', '-b', 'work', head)
    git(root, 'merge', '--no-ff', '--no-edit', baseHead)
    const merged = git(root, 'rev-parse', 'HEAD')
    expect(
      await verifyMergeCommit(
        { workspace: root, previousHead: head, baseHead, commit: merged },
        defaultGit,
      ),
    ).toBeUndefined()
    // An extra edit in the merge commit is not the automatic result.
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    git(root, 'add', 'src/evil.ts')
    git(root, 'commit', '--amend', '--no-edit')
    const edited = git(root, 'rev-parse', 'HEAD')
    expect(
      await verifyMergeCommit(
        { workspace: root, previousHead: head, baseHead, commit: edited },
        defaultGit,
      ),
    ).toMatch(/automatic merge result/u)
    // A commit with the merged base first has unexpected parents.
    expect(
      await verifyMergeCommit(
        { workspace: root, previousHead: head, baseHead, commit: git(root, 'rev-parse', head) },
        defaultGit,
      ),
    ).toMatch(/pinned branch and base parents/u)
  })

  it('keeps an outstanding conflict obligation through a clean retry', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'base',
      baseHead: 'b'.repeat(40),
      branchHead: head,
      state: 'review-required',
      conflictAt: { baseHead: 'b'.repeat(40), branchHead: head },
    })
    const refused = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
    })
    expect(refused).toMatchObject({
      ok: false,
      reason: expect.stringContaining('resolve the recorded conflict'),
    })
    const state = await readMergeState(root, 'auth')
    if (state.ok) expect(state.state?.state).toBe('review-required')
  })

  it('refuses a base update whose checkout is not the requested branch', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'branch', 'other', head)
    await write(root, 'base.txt', 'base\n')
    await commit(root, 'base advance')
    git(root, 'checkout', 'other')
    const result = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
    })
    expect(result).toMatchObject({ ok: false })
    expect(git(root, 'rev-parse', 'work')).toBe(head)
    expect(git(root, 'rev-parse', 'other')).toBe(head)
    expect(await readMergeState(root, 'auth')).toEqual({ ok: true })
  })

  it('refuses before mutating when an unfinished merge or unresolved index exists', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict-a.txt', 'work-a\n')
    await write(root, 'conflict-b.txt', 'work-b\n')
    const worked = await commit(root, 'work edits')
    git(root, 'checkout', 'main')
    await write(root, 'conflict-a.txt', 'main-a\n')
    await write(root, 'conflict-b.txt', 'main-b\n')
    const baseHead = await commit(root, 'base conflicts')
    git(root, 'checkout', 'work')
    expect(() => git(root, 'merge', '--no-ff', '--no-edit', baseHead)).toThrow()
    // Resolve one path and stage it; the other stays unmerged.
    await write(root, 'conflict-a.txt', 'resolved-a\n')
    git(root, 'add', 'conflict-a.txt')
    const unmergedBefore = git(root, 'ls-files', '-u')
    let aborts = 0
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge' && args.includes('--abort')) aborts += 1
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    const refused = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
      runGit: runner,
    })
    expect(refused).toMatchObject({ ok: false })
    expect(aborts).toBe(0)
    expect(await readFile(join(root, 'conflict-a.txt'), 'utf8')).toBe('resolved-a\n')
    expect(git(root, 'ls-files', '-u')).toBe(unmergedBefore)
    expect(git(root, 'rev-parse', '--verify', 'MERGE_HEAD')).toBe(baseHead)
    expect(git(root, 'rev-parse', 'HEAD')).toBe(worked)
    // A fully staged index still carries MERGE_HEAD: the merge is unfinished.
    git(root, 'add', '-A')
    const staged = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
      runGit: runner,
    })
    expect(staged).toMatchObject({ ok: false })
    expect(aborts).toBe(0)
    expect(git(root, 'rev-parse', '--verify', 'MERGE_HEAD')).toBe(baseHead)
    expect(await readMergeState(root, 'auth')).toEqual({ ok: true })
  })

  it('serializes competing base updates so a stale read cannot erase a recorded conflict', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const workHead = await commit(root, 'work conflict edit')
    git(root, 'branch', 'cleanBase', head)
    git(root, 'checkout', 'cleanBase')
    await write(root, 'clean.txt', 'clean\n')
    await commit(root, 'clean base advance')
    git(root, 'branch', 'conflictBase', head)
    git(root, 'checkout', 'conflictBase')
    await write(root, 'conflict.txt', 'base\n')
    const conflictHead = await commit(root, 'conflict base advance')
    git(root, 'checkout', 'work')
    let releasePause!: () => void
    const paused = new Promise<void>((resolve) => {
      releasePause = resolve
    })
    let notifyPaused!: () => void
    const didPause = new Promise<void>((resolve) => {
      notifyPaused = resolve
    })
    let pausedOnce = false
    const pausing: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (!pausedOnce && args[0] === 'merge-base') {
        pausedOnce = true
        notifyPaused()
        await paused
      }
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    const first = runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'cleanBase',
      runGit: pausing,
    })
    await didPause
    const second = runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'conflictBase',
    })
    releasePause()
    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(firstResult).toMatchObject({ ok: true, transition: 'updated' })
    expect(secondResult).toMatchObject({ ok: false })
    if (!firstResult.ok) throw new Error(firstResult.reason)
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead: conflictHead, branchHead: firstResult.head },
      },
    })
    expect(workHead).toBeTruthy()
  })

  it('records a real conflict before aborting and keeps the branch head', async () => {
    const { root } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'branch\n')
    const attempted = await commit(root, 'branch edit')
    git(root, 'checkout', 'main')
    await write(root, 'conflict.txt', 'main\n')
    const baseHead = await commit(root, 'base edit')
    git(root, 'checkout', 'work')
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
    })
    expect(failed).toMatchObject({
      ok: false,
      reason: expect.stringContaining('conflicts'),
      conflict: { baseHead, branchHead: attempted },
    })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(attempted)
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('work')
    const state = await readMergeState(root, 'auth')
    expect(state.ok).toBe(true)
    if (!state.ok || state.state === undefined) throw new Error('the conflict was not recorded')
    expect(state.state).toMatchObject({
      state: 'review-required',
      conflictAt: { baseHead, branchHead: attempted },
    })
    // Abort-only recovery is not a resolution.
    expect(
      await mergeResolutionError(
        { workspace: root, state: state.state, head: attempted },
        defaultGit,
      ),
    ).toMatch(/still at the attempted head/u)
    // A committed resolution that contains the attempted branch and base is
    // recognized, and the obligation stays until a covering review clears it.
    expect(() => git(root, 'merge', '--no-ff', '--no-edit', baseHead)).toThrow()
    await write(root, 'conflict.txt', 'resolved\n')
    const resolution = await commit(root, 'resolve the conflict')
    expect(
      await mergeResolutionError(
        { workspace: root, state: state.state, head: resolution },
        defaultGit,
      ),
    ).toBeUndefined()
    const retry = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
    })
    expect(retry).toMatchObject({ ok: true, transition: 'no-op', head: resolution })
    const retained = await readMergeState(root, 'auth')
    expect(retained).toMatchObject({ ok: true })
    if (retained.ok) expect(retained.state?.state).toBe('review-required')
  })

  it('replaces a covered prior conflict identity with a confirmed new conflict', async () => {
    const { root, head } = await approvedChange()
    git(root, 'checkout', '-b', 'base-old', head)
    await write(root, 'conflict.txt', 'old base\n')
    const oldBase = await commit(root, 'old base conflict')
    git(root, 'checkout', '-b', 'work', head)
    await write(root, 'conflict.txt', 'old branch\n')
    const oldBranch = await commit(root, 'old branch edit')
    const oldConflict = { baseHead: oldBase, branchHead: oldBranch }
    expect(
      (
        await writeMergeState(root, 'auth', {
          version: 1,
          baseRef: 'base-old',
          baseHead: oldBase,
          branchHead: oldBranch,
          state: 'review-required',
          conflictAt: oldConflict,
        })
      ).ok,
    ).toBe(true)
    expect(() => git(root, 'merge', '--no-ff', '--no-edit', oldBase)).toThrow()
    await write(root, 'conflict.txt', 'resolved old\n')
    const resolved = await commit(root, 'resolve old conflict')
    // The covering PASS is published while the old marker is still present.
    await integrationPass(root, resolved, {
      resolutionRevision: { head: resolved, conflictAt: oldConflict },
    })
    git(root, 'checkout', '-b', 'base-new', oldBase)
    await write(root, 'conflict.txt', 'new base\n')
    const newBase = await commit(root, 'new base conflict')
    git(root, 'checkout', 'work')
    // Report the automatic check as clean so the real merge exercises the
    // failed-attempt confirmation path rather than the pre-diagnosed one.
    const forcing: GitRunner = async (args, cwd, signal, env, stdin) =>
      args[0] === 'merge-tree'
        ? Buffer.from(`${resolved}\n`)
        : await defaultGit(args, cwd, signal, env, stdin)
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base-new',
      runGit: forcing,
    })
    expect(failed).toMatchObject({
      ok: false,
      conflict: { baseHead: newBase, branchHead: resolved },
    })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(resolved)
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')).toThrow()
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead: newBase, branchHead: resolved },
      },
    })
    // The PASS covering the old conflict cannot clear the new one.
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toMatchObject({
      cleared: false,
    })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead: newBase, branchHead: resolved },
      },
    })
    expect(await conflictObligationStatus({ workspace: root, change: 'auth' })).toMatchObject({
      conflict: true,
      covered: false,
    })
  })

  it('records a conflict and restores the branch when the caller aborts the failed merge', async () => {
    const { root } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'branch\n')
    const attempted = await commit(root, 'branch edit')
    git(root, 'checkout', 'main')
    await write(root, 'conflict.txt', 'main\n')
    const baseHead = await commit(root, 'base edit')
    git(root, 'checkout', 'work')
    const controller = new AbortController()
    // Report the automatic check as clean so the real merge exercises the
    // failed-attempt path; abort the caller after that merge command errors.
    const forcing: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge-tree') return Buffer.from(`${attempted}\n`)
      try {
        return await defaultGit(args, cwd, signal, env, stdin)
      } catch (error) {
        if (args[0] === 'merge' && !args.includes('--abort')) controller.abort()
        throw error
      }
    }
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
      runGit: forcing,
      signal: controller.signal,
    })
    expect(failed).toMatchObject({
      ok: false,
      reason: expect.stringContaining('conflicts'),
      conflict: { baseHead, branchHead: attempted },
    })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(attempted)
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('work')
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')).toThrow()
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead, branchHead: attempted },
      },
    })
  })

  it('leaves a foreign MERGE_HEAD untouched and refuses further updates', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await write(root, 'base.txt', 'base\n')
    git(root, 'checkout', 'base')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    let injected = false
    let aborts = 0
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge' && args.includes('--abort')) aborts += 1
      const output = await defaultGit(args, cwd, signal, env, stdin)
      if (args[0] === 'merge-tree' && !injected) {
        injected = true
        await writeFile(join(root, '.git', 'MERGE_HEAD'), `${head}\n`, 'utf8')
      }
      return output
    }
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: runner,
    })
    expect(failed).toMatchObject({
      ok: false,
      reason: expect.stringContaining('foreign'),
    })
    expect(aborts).toBe(0)
    expect(await readFile(join(root, '.git', 'MERGE_HEAD'), 'utf8')).toBe(`${head}\n`)
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead, branchHead: head },
      },
    })
    const retry = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: runner,
    })
    expect(retry).toMatchObject({ ok: false })
    expect(aborts).toBe(0)
    expect(await readFile(join(root, '.git', 'MERGE_HEAD'), 'utf8')).toBe(`${head}\n`)
  })

  it('records a recovery obligation without aborting when MERGE_HEAD cannot be read', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work conflict')
    git(root, 'branch', 'base', head)
    git(root, 'checkout', 'base')
    await write(root, 'conflict.txt', 'base\n')
    const baseHead = await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    let mergeFailed = false
    let aborts = 0
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge' && args.includes('--abort')) aborts += 1
      if (args[0] === 'merge-tree') return Buffer.from(`${branchHead}\n`)
      if (args[0] === 'merge') {
        try {
          return await defaultGit(args, cwd, signal, env, stdin)
        } catch (error) {
          mergeFailed = true
          throw error
        }
      }
      if (args[0] === 'rev-parse' && args.includes('MERGE_HEAD') && mergeFailed) {
        throw new Error('MERGE_HEAD is unreadable')
      }
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: runner,
    })
    expect(failed).toMatchObject({
      ok: false,
      reason: expect.stringContaining('left untouched'),
      conflict: { baseHead, branchHead },
    })
    expect(aborts).toBe(0)
    expect(git(root, 'rev-parse', 'HEAD')).toBe(branchHead)
    expect(git(root, 'rev-parse', '--verify', 'MERGE_HEAD')).toBe(baseHead)
    expect(git(root, 'ls-files', '-u')).not.toBe('')
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead, branchHead },
      },
    })
  })
})

describe('archive transition', () => {
  const MAIN_SPEC = `# workflows Specification

## Purpose
Test.

## Requirements

### Requirement: Existing

Existing body.

### Requirement: Changed

Old body.
`

  const DELTA = `## MODIFIED Requirements

### Requirement: Changed

New body.

## ADDED Requirements

### Requirement: Added

Added body.
`

  const EXPECTED = `# workflows Specification

## Purpose
Test.

## Requirements

### Requirement: Existing

Existing body.

### Requirement: Changed

New body.

### Requirement: Added

Added body.
`

  async function archived(): Promise<{ root: string; reviewed: string; archivedHead: string }> {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const reviewed = await commit(root, 'reviewed change')
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archivedHead = await commit(root, 'archive')
    return { root, reviewed, archivedHead }
  }

  async function archivedAuthorized(
    options: { readonly committedApproval?: boolean; readonly specPass?: boolean } = {},
  ): Promise<{ root: string; reviewed: string; archivedHead: string }> {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    if (options.committedApproval !== false) await approval(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const reviewed = await commit(root, 'reviewed change')
    if (options.specPass !== false) await specPass(root)
    const derived = await readExpectedConformance(join(root, 'openspec', 'changes', 'auth'))
    if (!derived.ok) throw new Error(derived.error)
    await integrationPass(root, reviewed, {
      conformance: derived.expected.ids.map((id) => ({
        id,
        status: 'met',
        evidence: 'src/engine.ts; vitest',
      })),
    })
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archivedHead = await commit(root, 'archive')
    return { root, reviewed, archivedHead }
  }

  it('accepts the standard archive and exact spec sync', async () => {
    const { root, reviewed, archivedHead } = await archived()
    expect(
      await verifyArchiveTransition({
        workspace: root,
        change: 'auth',
        reviewedHead: reviewed,
        archivedHead,
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true, archivedPath: 'openspec/changes/archive/2026-01-01-auth' })
  })

  it('rejects an unrelated implementation edit in the archive commit', async () => {
    const { root, reviewed, archivedHead } = await archived()
    git(root, 'checkout', '-B', 'bad', archivedHead)
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    const bad = await commit(root, 'hide an edit in the archive')
    expect(
      await verifyArchiveTransition({
        workspace: root,
        change: 'auth',
        reviewedHead: reviewed,
        archivedHead: bad,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('unrelated path') })
  })

  it('rejects a plan edit in the archived copy', async () => {
    const { root, reviewed, archivedHead } = await archived()
    git(root, 'checkout', '-B', 'bad', archivedHead)
    await write(
      root,
      'openspec/changes/archive/2026-01-01-auth/tasks.md',
      `${PLAN}\n- [x] 1.2 Smuggled\n`,
    )
    const bad = await commit(root, 'edit the archived plan')
    expect(
      await verifyArchiveTransition({
        workspace: root,
        change: 'auth',
        reviewedHead: reviewed,
        archivedHead: bad,
        runGit: defaultGit,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('differs from the reviewed file'),
    })
  })

  it('fails closed when the archived delta listing cannot be read', async () => {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const reviewed = await commit(root, 'reviewed change')
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    const archivedHead = await commit(root, 'unsynced archive')
    const failing: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'ls-tree' && args.includes('openspec/changes/auth/specs')) {
        throw new Error('git ls-tree failed')
      }
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    expect(
      await verifyArchiveTransition({
        workspace: root,
        change: 'auth',
        reviewedHead: reviewed,
        archivedHead,
        runGit: failing,
      }),
    ).toMatchObject({ ok: false })
  })

  it('authorizes an archived candidate without recreating the active directory', async () => {
    const { root, archivedHead } = await archivedAuthorized()
    git(root, 'branch', 'work', archivedHead)
    git(root, 'branch', 'target', archivedHead)
    git(root, 'checkout', 'work')
    expect(
      await stat(join(root, 'openspec', 'changes', 'auth')).catch(() => undefined),
    ).toBeUndefined()
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'target',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    // A smuggled implementation edit in the archive refuses the merge.
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    await commit(root, 'hide an edit')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'target',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('archive') })
  })

  it('requires the complete conformance ledger to authorize an archived candidate', async () => {
    const { root, archivedHead } = await archivedAuthorized()
    git(root, 'branch', 'work', archivedHead)
    git(root, 'branch', 'target', archivedHead)
    git(root, 'checkout', 'work')
    const authorize = () =>
      authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'target',
        runGit: defaultGit,
      })
    expect(await authorize()).toEqual({ ok: true })
    const derived = await readExpectedConformance(
      join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth'),
    )
    if (!derived.ok) throw new Error(derived.error)
    const rows = derived.expected.ids.map((id) => ({
      id,
      status: 'met',
      evidence: 'src/engine.ts; vitest',
    }))
    await updateIntegrationRecord(root, { conformance: [] })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('does not match the current expected IDs'),
    })
    await updateIntegrationRecord(root, { conformance: rows.slice(0, 1) })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('does not match the current expected IDs'),
    })
    await updateIntegrationRecord(root, { conformance: undefined })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('predates the conformance ledger'),
    })
    await updateIntegrationRecord(root, { conformance: rows })
    expect(await authorize()).toEqual({ ok: true })
  })

  it('keeps a conflict obligation when an archived PASS has an incomplete conformance ledger', async () => {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    await approval(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const initial = await commit(root, 'reviewed change')
    await specPass(root)
    const derived = await readExpectedConformance(join(root, 'openspec', 'changes', 'auth'))
    if (!derived.ok) throw new Error(derived.error)
    const rows = derived.expected.ids.map((id) => ({
      id,
      status: 'met',
      evidence: 'src/engine.ts; vitest',
    }))
    git(root, 'branch', 'work', initial)
    git(root, 'checkout', '-b', 'base', initial)
    await write(root, 'conflict.txt', 'base\n')
    const baseHead = await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work edit')
    await integrationPass(root, branchHead, { conformance: rows })
    const conflictAt = { baseHead, branchHead }
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('conflicts with the base') })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'review-required', conflictAt },
    })
    expect(() => git(root, 'merge', '--no-ff', '--no-edit', baseHead)).toThrow()
    await write(root, 'conflict.txt', 'resolved\n')
    const resolution = await commit(root, 'resolve conflict')
    await integrationPass(root, resolution, {
      conformance: rows,
      resolutionRevision: { head: resolution, conflictAt },
    })
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archivedHead = await commit(root, 'archive')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(archivedHead)
    // The archived PASS lacks one expected conformance row.
    await updateIntegrationRecord(root, { conformance: rows.slice(0, 1) })
    const record = JSON.parse(
      await readFile(
        join(root, '.dsh/workflows/records/integration-review/auth/integration.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    expect(
      await verifyCleanIntegrationCoverage({
        workspace: root,
        change: 'auth',
        record,
        runGit: defaultGit,
      }),
    ).toMatchObject({
      ok: false,
      detail: expect.stringContaining('does not match the current expected IDs'),
    })
    const authorize = () =>
      authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('does not match the current expected IDs'),
    })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'review-required', conflictAt },
    })
    await updateIntegrationRecord(root, { conformance: rows })
    expect(await authorize()).toEqual({ ok: true })
    const cleared = await readMergeState(root, 'auth')
    if (!cleared.ok) throw new Error(cleared.reason)
    expect(cleared.state?.state).toBe('ready')
  })

  it('rejects an archived candidate with missing approvals or a wrong digest', async () => {
    for (const [label, options] of [
      ['missing task approval', { committedApproval: false }],
      ['missing whole-spec PASS', { specPass: false }],
    ] as const) {
      const { root, archivedHead } = await archivedAuthorized(options)
      git(root, 'branch', 'work', archivedHead)
      git(root, 'branch', 'target', archivedHead)
      git(root, 'checkout', 'work')
      expect(
        await authorizeMerge({
          workspace: root,
          change: 'auth',
          branch: 'work',
          base: 'target',
          runGit: defaultGit,
        }),
        label,
      ).toMatchObject({ ok: false })
    }
    const { root, archivedHead } = await archivedAuthorized()
    const recordPath = join(
      root,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
      'integration.json',
    )
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
    record.digest = 'd'.repeat(64)
    record.scopeDigest = 'd'.repeat(64)
    await writeFile(recordPath, `${JSON.stringify(record)}\n`, 'utf8')
    git(root, 'branch', 'work', archivedHead)
    git(root, 'branch', 'target', archivedHead)
    git(root, 'checkout', 'work')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'target',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('preserves a PASS through a clean base update followed by a standard archive', async () => {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    await approval(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const reviewed = await commit(root, 'reviewed change')
    await specPass(root)
    const rows = await conformanceRows(root, 2)
    await integrationPass(root, reviewed, { conformance: rows })
    git(root, 'branch', 'work', reviewed)
    await write(root, 'base.txt', 'base\n')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'main',
      runGit: defaultGit,
    })
    expect(updated).toMatchObject({ ok: true, transition: 'updated' })
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archivedHead = await commit(root, 'archive after clean base update')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    expect(baseHead).toBeTruthy()
    expect(archivedHead).toBeTruthy()
  })

  it('preserves a PASS across clean base update, archive, base update, unarchive, and re-archive to H5', async () => {
    const root = await repository()
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    await plan(root)
    await approval(root)
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', DELTA)
    const reviewed = await commit(root, 'reviewed change')
    await specPass(root)
    const rows = await conformanceRows(root, 2)
    await integrationPass(root, reviewed, { conformance: rows })
    git(root, 'branch', 'work', reviewed)
    await write(root, 'base-1.txt', 'first base advance\n')
    const firstBase = await commit(root, 'first base advance')
    git(root, 'checkout', 'work')
    expect(
      await runManagedBaseUpdate({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, transition: 'updated' })
    const cleanBase = git(root, 'rev-parse', 'HEAD')
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const archived = await commit(root, 'standard archive')
    git(root, 'checkout', 'main')
    await write(root, 'base-2.txt', 'second base advance\n')
    await commit(root, 'second base advance')
    git(root, 'checkout', 'work')
    expect(
      await runManagedBaseUpdate({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, transition: 'updated' })
    const combined = git(root, 'rev-parse', 'HEAD')
    git(root, 'mv', 'openspec/changes/archive/2026-01-01-auth', 'openspec/changes/auth')
    await write(root, 'openspec/specs/workflows/spec.md', MAIN_SPEC)
    const restored = await commit(root, 'restore change')
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-02-auth')
    await write(root, 'openspec/specs/workflows/spec.md', EXPECTED)
    const rearchived = await commit(root, 'standard re-archive after fresh owner approval')
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    expect(cleanBase).not.toBe(reviewed)
    expect(archived).not.toBe(cleanBase)
    expect(combined).not.toBe(archived)
    expect(restored).not.toBe(combined)
    expect(rearchived).not.toBe(restored)
    expect(firstBase).toBeTruthy()
    await write(root, 'base-2.txt', 'changed after re-archive\n')
    await commit(root, 'unreviewed implementation edit')
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        baseRef: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('rejects restoration that reverses a sibling scenario instead of the archived change', async () => {
    const header = '# workflows Specification\n\n## Purpose\nTest.\n\n## Requirements\n'
    const gate = (alpha: string, beta: string): string =>
      `### Requirement: Gate\n\nWhole body.\n\n#### Scenario: Alpha\n\n- **WHEN** alpha\n- **THEN** ${alpha}\n\n#### Scenario: Beta\n\n- **WHEN** beta\n- **THEN** ${beta}\n`
    const original = `${header}\n${gate('denied', 'denied')}`
    const delta = `## MODIFIED Requirements\n\n${gate('allowed', 'denied')}`
    const archivedSpec = `${header}\n${gate('allowed', 'denied')}`
    const parentSpec = `${header}\n${gate('allowed', 'allowed')}`
    const correctSpec = `${header}\n${gate('denied', 'allowed')}`
    const wrongSpec = archivedSpec
    async function scenario(correct: boolean): Promise<{ ok: boolean }> {
      const root = await repository()
      await write(root, 'openspec/specs/workflows/spec.md', original)
      await plan(root)
      await approval(root)
      await write(root, 'openspec/changes/auth/specs/workflows/spec.md', delta)
      const reviewed = await commit(root, 'reviewed sibling scenarios')
      await specPass(root)
      const derived = await readExpectedConformance(join(root, 'openspec', 'changes', 'auth'))
      if (!derived.ok) throw new Error(derived.error)
      const rows = derived.expected.ids.map((id) => ({
        id,
        status: 'met',
        evidence: 'src/engine.ts; vitest',
      }))
      await integrationPass(root, reviewed, { conformance: rows })
      git(root, 'branch', 'work', reviewed)
      git(root, 'checkout', 'work')
      await mkdir(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
      git(root, 'mv', 'openspec/changes/auth', 'openspec/changes/archive/2026-01-01-auth')
      await write(root, 'openspec/specs/workflows/spec.md', archivedSpec)
      await commit(root, 'standard archive')
      git(root, 'checkout', 'main')
      await write(root, 'openspec/specs/workflows/spec.md', parentSpec)
      await commit(root, 'base independently edits sibling')
      git(root, 'checkout', 'work')
      git(root, 'merge', '--no-ff', '--no-edit', 'main')
      git(root, 'mv', 'openspec/changes/archive/2026-01-01-auth', 'openspec/changes/auth')
      await write(root, 'openspec/specs/workflows/spec.md', correct ? correctSpec : wrongSpec)
      await commit(root, correct ? 'correct restoration' : 'reversed sibling restoration')
      return await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      })
    }
    expect(await scenario(true)).toEqual({ ok: true })
    expect(await scenario(false)).toMatchObject({ ok: false })
  })
})

describe('managed merge authorization', () => {
  it('clears a conflict obligation only for a current PASS binding the recorded resolution', async () => {
    const { root, head } = await approvedChange()
    await write(root, 'notes/resolution.md', 'resolved\n')
    const resolved = await commit(root, 'resolve conflict')
    const conflict = { baseHead: head, branchHead: head }
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead: head,
      branchHead: head,
      state: 'review-required',
      conflictAt: conflict,
    })
    // An earlier PASS at the same content digest does not cover the conflict.
    await integrationPass(root, resolved)
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toMatchObject({
      cleared: false,
    })
    const stillRequired = await readMergeState(root, 'auth')
    if (!stillRequired.ok) throw new Error(stillRequired.reason)
    expect(stillRequired.state?.state).toBe('review-required')
    // A PASS binding the resolved revision and conflict identity clears it.
    await integrationPass(root, resolved, {
      resolutionRevision: { head: resolved, conflictAt: conflict },
    })
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toEqual({
      cleared: true,
    })
    const cleared = await readMergeState(root, 'auth')
    if (!cleared.ok) throw new Error(cleared.reason)
    expect(cleared.state).toMatchObject({ state: 'ready' })
    expect(cleared.state?.conflictAt).toBeUndefined()
  })

  it('reports conflict coverage without mutating the merge state', async () => {
    const { root, head } = await approvedChange()
    await write(root, 'notes/resolution.md', 'resolved\n')
    const resolved = await commit(root, 'resolve conflict')
    const conflict = { baseHead: head, branchHead: head }
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead: head,
      branchHead: head,
      state: 'review-required',
      conflictAt: conflict,
    })
    const statePath = join(root, ...mergeStatePath('auth').split('/'))
    await integrationPass(root, resolved)
    const uncovered = await conflictObligationStatus({ workspace: root, change: 'auth' })
    expect(uncovered).toMatchObject({ conflict: true, covered: false })
    const before = await readFile(statePath, 'utf8')
    await integrationPass(root, resolved, {
      resolutionRevision: { head: resolved, conflictAt: conflict },
    })
    const covered = await conflictObligationStatus({ workspace: root, change: 'auth' })
    expect(covered).toEqual({ conflict: true, covered: true })
    expect(await readFile(statePath, 'utf8')).toBe(before)
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({
      state: 'review-required',
    })
  })

  it('refuses an integration PASS bound to another or unresolvable worktree on the same revision', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'branch', 'base', head)
    git(root, 'checkout', 'work')
    const container = await mkdtemp(join(tmpdir(), 'workflows-merge-alias-'))
    roots.push(container)
    const other = join(container, 'other')
    git(root, 'worktree', 'add', '--detach', other, head)
    const recordPath = '.dsh/workflows/records/integration-review/auth/integration.json'
    const readRecord = async (): Promise<Record<string, unknown>> =>
      JSON.parse(await readFile(join(root, ...recordPath.split('/')), 'utf8')) as Record<
        string,
        unknown
      >
    for (const workspace of [
      other,
      '',
      'relative-workspace',
      join(container, 'missing-workspace'),
    ]) {
      await integrationPass(root, head, { workspace })
      const record = await readRecord()
      expect(
        await verifyCleanIntegrationCoverage({
          workspace: root,
          change: 'auth',
          record,
          runGit: defaultGit,
        }),
      ).toMatchObject({ ok: false, detail: expect.stringContaining('workspace') })
      expect(
        await authorizeMerge({
          workspace: root,
          change: 'auth',
          branch: 'work',
          base: 'base',
          runGit: defaultGit,
        }),
      ).toMatchObject({ ok: false, reason: expect.stringContaining('workspace') })
    }
    // The record bound to its own canonical workspace is accepted.
    await integrationPass(root, head)
    const own = await readRecord()
    expect(
      await verifyCleanIntegrationCoverage({
        workspace: root,
        change: 'auth',
        record: own,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, detail: expect.stringContaining('branch head equals') })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
  })

  it('keeps a conflict obligation uncovered when the PASS belongs to another worktree', async () => {
    const { root, head } = await approvedChange()
    await write(root, 'notes/resolution.md', 'resolved\n')
    const resolved = await commit(root, 'resolve conflict')
    const conflict = { baseHead: head, branchHead: head }
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'main',
      baseHead: head,
      branchHead: head,
      state: 'review-required',
      conflictAt: conflict,
    })
    const container = await mkdtemp(join(tmpdir(), 'workflows-merge-alias-'))
    roots.push(container)
    const other = join(container, 'other')
    git(root, 'worktree', 'add', '--detach', other, resolved)
    await integrationPass(root, resolved, {
      workspace: other,
      resolutionRevision: { head: resolved, conflictAt: conflict },
    })
    expect(await conflictObligationStatus({ workspace: root, change: 'auth' })).toMatchObject({
      conflict: true,
      covered: false,
      reason: expect.stringContaining('workspace'),
    })
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toMatchObject({
      cleared: false,
    })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'review-required', conflictAt: conflict },
    })
  })

  it('authorizes the reviewed pair and refuses missing evidence', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    const authorized = await authorizeMerge({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    if (!authorized.ok) throw new Error(authorized.reason)
    // A later edit to the reviewed implementation makes the evidence stale.
    await write(root, 'src/late.ts', 'export const late = 1\n')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    await rm(join(root, 'src', 'late.ts'))
    await rm(
      join(root, '.dsh', 'workflows', 'records', 'integration-review', 'auth', 'integration.json'),
    )
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('integration-review') })
  })

  it('gives repair and terminal-error guidance without an ordinary fresh start for current non-PASS integration verdicts', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    const remedy = 'workflows(action: "start", definitionId: "integration-review", change: "auth")'
    await integrationPass(root, head, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'correctness',
          title: 'Fix the cover',
          evidence: 'src/engine.ts',
          fix: 'Add the check',
        },
      ],
    })
    const findings = await authorizeMerge({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(findings).toMatchObject({ ok: false })
    if (!findings.ok) {
      expect(findings.reason).toContain(
        'fix reproduced P0 blockers and blocking conformance gaps at either severity',
      )
      expect(findings.reason).not.toContain(remedy)
    }
    await integrationPass(root, head, { verdict: 'ERROR', failureClass: 'invalid-output' })
    const terminal = await authorizeMerge({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(terminal).toMatchObject({ ok: false })
    if (!terminal.ok) {
      expect(terminal.reason).toContain('host-mediated owner exception')
      expect(terminal.reason).not.toContain(remedy)
    }
    await integrationPass(root, head, { verdict: 'ERROR', failureClass: 'timeout' })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining(remedy) })
  })

  it('records a final authorization conflict and keeps the obligation after a clean base advance', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work edit')
    await integrationPass(root, branchHead)
    git(root, 'branch', 'base', head)
    git(root, 'checkout', 'base')
    await write(root, 'conflict.txt', 'base\n')
    const baseHead = await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    const denied = await authorizeMerge({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(denied).toMatchObject({ ok: false })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: {
        state: 'review-required',
        conflictAt: { baseHead, branchHead },
      },
    })
    // The base advances to a compatible commit; the old PASS still cannot
    // erase the recorded conflict obligation.
    git(root, 'checkout', 'base')
    await rm(join(root, 'conflict.txt'))
    await commit(root, 'base compatible')
    git(root, 'checkout', 'work')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('refuses an unexpectedly missing merge state for an established attempt', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    const recordPath = join(
      root,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
      'integration.json',
    )
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
    record.baseRef = 'base'
    record.baseHead = head
    await writeFile(recordPath, `${JSON.stringify(record)}\n`, 'utf8')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('preserves a PASS across a clean base merge that changes an owned path, but not an edit', async () => {
    const { root, head } = await approvedChange()
    await write(root, 'src/engine.ts', 'export const engine = 1\n')
    const planBase = await commit(root, 'engine before review')
    await integrationPass(root, planBase)
    git(root, 'branch', 'work', planBase)
    git(root, 'branch', 'base', planBase)
    git(root, 'checkout', 'base')
    await write(root, 'src/engine.ts', 'export const engine = 2\n')
    await commit(root, 'base advances an owned path')
    git(root, 'checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(updated).toMatchObject({ ok: true, transition: 'updated' })
    if (!updated.ok) throw new Error(updated.reason)
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: true, cleanTransition: true })
    expect(
      await integrationConformanceStatus({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toEqual({ ok: true })
    const cleanAuthorized = await authorizeMerge({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    if (!cleanAuthorized.ok) throw new Error(cleanAuthorized.reason)
    // A normal commit after the reviewed revision is not a clean base merge.
    await write(root, 'src/engine.ts', 'export const engine = 3\n')
    expect(
      await integrationConformanceStatus({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ok: false, detail: expect.stringContaining('stale') })
    await commit(root, 'unreviewed edit')
    expect(
      await integrationConformanceStatus({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ok: false, detail: expect.stringContaining('stale') })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('unreviewed change') })
    expect(
      await verifyIntegrationCoverage({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    expect(head).toBeTruthy()
  })

  it('refuses a clean automatic merge of a branch outside the target base', async () => {
    const { root } = await approvedChange()
    await write(root, 'src/engine.ts', 'export const engine = 1\n')
    const reviewed = await commit(root, 'engine before review')
    await integrationPass(root, reviewed)
    git(root, 'branch', 'work', reviewed)
    git(root, 'branch', 'base', reviewed)
    git(root, 'checkout', '-b', 'side', reviewed)
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    const side = await commit(root, 'unreviewed side work')
    git(root, 'checkout', 'work')
    git(root, 'merge', '--no-ff', '--no-edit', side)
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('not contained in the target base'),
    })
  })

  it('refuses a record without the reviewed revision and a worktree-only match', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    const record = JSON.parse(
      await readFile(
        join(
          root,
          '.dsh',
          'workflows',
          'records',
          'integration-review',
          'auth',
          'integration.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>
    delete record.reviewedHead
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/integration.json',
      JSON.stringify(record),
    )
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('reviewed branch revision') })
    // Reinstating the revision is not enough when the committed implementation
    // changed after the PASS: a matching worktree alone cannot authorize it.
    await integrationPass(root, head)
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    git(root, 'add', 'src/evil.ts')
    await commit(root, 'implementation edit')
    await write(root, 'src/evil.ts', 'export const evil = 1\n')
    git(root, 'checkout', '--', 'src/evil.ts')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('refuses an outstanding conflict without a covering resolution PASS', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'base',
      baseHead: head,
      branchHead: head,
      state: 'review-required',
      conflictAt: { baseHead: head, branchHead: head },
    })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('authorizes a resolved conflict covered by a current PASS', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'checkout', '-b', 'base')
    await write(root, 'base.txt', 'base\n')
    const baseHead = await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    git(root, 'merge', '--no-ff', '--no-edit', baseHead)
    const resolution = git(root, 'rev-parse', 'HEAD')
    await integrationPass(root, resolution, {
      resolutionRevision: {
        head: resolution,
        conflictAt: { baseHead, branchHead: head },
      },
    })
    await writeMergeState(root, 'auth', {
      version: 1,
      baseRef: 'base',
      baseHead,
      branchHead: head,
      state: 'review-required',
      conflictAt: { baseHead, branchHead: head },
    })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
  })

  it('refuses when the branch or base moves during authorization', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    // A later commit on another branch is the moved head; the runner advances
    // the checked branch right after the automatic merge check.
    git(root, 'checkout', '-b', 'other', head)
    await write(root, 'notes.txt', 'moved\n')
    const movedHead = await commit(root, 'moved branch')
    git(root, 'checkout', 'work')
    let moved = false
    const moving: GitRunner = async (args, cwd, signal, env, stdin) => {
      const output = await defaultGit(args, cwd, signal, env, stdin)
      if (args[0] === 'merge-tree' && !moved) {
        moved = true
        execFileSync('git', ['update-ref', 'refs/heads/work', movedHead], { cwd: root })
      }
      return output
    }
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: moving,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('moved during authorization') })
  })

  it('refuses a missing base reference and unresolved index entries', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'missing',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('cannot be resolved') })
    git(root, 'checkout', '-b', 'side', head)
    await write(root, 'conflict.txt', 'side\n')
    await commit(root, 'side')
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    await commit(root, 'work edit')
    expect(() => git(root, 'merge', 'side')).toThrow()
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('unresolved entries') })
  })

  it('refuses unavailable Git state and a moved base', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work')
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', head)
    await integrationPass(root, head)
    const broken: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'ls-files') throw new Error('git is unavailable')
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: broken,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Git index state cannot be read'),
    })
    // A base advance between the clean check and the final re-read discards the
    // decision.
    git(root, 'checkout', '-b', 'other', head)
    await write(root, 'notes.txt', 'moved base\n')
    const movedBase = await commit(root, 'moved base')
    git(root, 'checkout', 'work')
    let moved = false
    const moving: GitRunner = async (args, cwd, signal, env, stdin) => {
      const output = await defaultGit(args, cwd, signal, env, stdin)
      if (args[0] === 'merge-tree' && !moved) {
        moved = true
        execFileSync('git', ['update-ref', 'refs/heads/base', movedBase], { cwd: root })
      }
      return output
    }
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: moving,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('moved during authorization') })
  })

  it('records a conflict obligation when the index cannot be read after a failed merge', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work edit')
    git(root, 'branch', 'base', head)
    git(root, 'checkout', 'base')
    await write(root, 'conflict.txt', 'base\n')
    const baseHead = await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    let lsFiles = 0
    const runGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge-tree') return Buffer.from(`${branchHead}\n`)
      if (args[0] === 'ls-files' && args[1] === '-u') {
        lsFiles += 1
        if (lsFiles >= 2) throw new Error('the index cannot be read')
      }
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    const result = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit,
    })
    expect(result).toMatchObject({ ok: false, conflict: { baseHead, branchHead } })
    expect(await readMergeState(root, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'review-required', conflictAt: { baseHead, branchHead } },
    })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(branchHead)
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')).toThrow()
  })

  it('refuses authorization when merge.json is lost after a real conflict', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work edit')
    await integrationPass(root, branchHead)
    git(root, 'branch', 'base', head)
    git(root, 'checkout', 'base')
    await write(root, 'conflict.txt', 'base\n')
    await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    await rm(join(root, ...mergeStatePath('auth').split('/')))
    git(root, 'checkout', 'base')
    await rm(join(root, 'conflict.txt'))
    await commit(root, 'base compatible')
    git(root, 'checkout', 'work')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
  })

  it('keeps a completed conflict resolution valid after a failed later update', async () => {
    const { root, head } = await approvedChange()
    git(root, 'branch', 'work', head)
    git(root, 'checkout', '-b', 'base', head)
    await write(root, 'conflict.txt', 'base\n')
    const baseHead = await commit(root, 'base conflict')
    git(root, 'checkout', 'work')
    await write(root, 'conflict.txt', 'work\n')
    const branchHead = await commit(root, 'work edit')
    const conflictAt = { baseHead, branchHead }
    expect(
      (
        await writeMergeState(root, 'auth', {
          version: 1,
          baseRef: 'base',
          baseHead,
          branchHead,
          state: 'review-required',
          conflictAt,
        })
      ).ok,
    ).toBe(true)
    expect(() => git(root, 'merge', '--no-ff', '--no-edit', baseHead)).toThrow()
    await write(root, 'conflict.txt', 'resolved\n')
    const resolution = await commit(root, 'resolve conflict')
    await integrationPass(root, resolution, {
      resolutionRevision: { head: resolution, conflictAt },
    })
    git(root, 'checkout', '-b', 'base2', baseHead)
    await write(root, 'later.txt', 'next base\n')
    await commit(root, 'next base')
    git(root, 'checkout', 'work')
    const failingMerge: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'merge') throw new Error('merge failed without a conflict')
      return await defaultGit(args, cwd, signal, env, stdin)
    }
    const failed = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base2',
      runGit: failingMerge,
    })
    expect(failed).toMatchObject({ ok: false })
    const state = await readMergeState(root, 'auth')
    if (!state.ok || state.state === undefined) throw new Error('merge state unreadable')
    expect(state.state.conflictAt).toEqual(conflictAt)
    expect(
      await mergeResolutionError(
        { workspace: root, state: state.state, head: resolution },
        defaultGit,
      ),
    ).toBeUndefined()
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base2',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
  })

  it('requires the complete current conformance ledger to authorize an active change merge', async () => {
    const { root } = await approvedChange()
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', CONFORMANCE_SPEC)
    const reviewed = await commit(root, 'delta spec')
    await specPass(root)
    const rows = await conformanceRows(root)
    git(root, 'branch', 'work', reviewed)
    git(root, 'checkout', 'work')
    git(root, 'branch', 'base', reviewed)
    const authorize = () =>
      authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      })
    const status = () => integrationConformanceStatus({ workspace: root, change: 'auth' })
    await integrationPass(root, reviewed, { conformance: rows })
    expect(await authorize()).toEqual({ ok: true })
    expect(await status()).toEqual({ ok: true })
    // A ledger missing the last of 115 required rows must not authorize a merge.
    await integrationPass(root, reviewed, { conformance: rows.slice(0, 114) })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('does not match the current expected IDs'),
    })
    expect(await status()).toMatchObject({
      ok: false,
      detail: expect.stringContaining('does not match the current expected IDs'),
    })
    // A record that predates the conformance ledger must not authorize a merge.
    await integrationPass(root, reviewed, { conformance: undefined })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('predates the conformance ledger'),
    })
    expect(await status()).toMatchObject({
      ok: false,
      detail: expect.stringContaining('predates the conformance ledger'),
    })
    await integrationPass(root, reviewed, { conformance: rows })
    expect(await authorize()).toEqual({ ok: true })
    expect(await status()).toEqual({ ok: true })
  })

  it('requires the complete ledger on a clean base update and authorizes with the full ledger', async () => {
    const { root } = await approvedChange()
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', CONFORMANCE_SPEC)
    const reviewed = await commit(root, 'delta spec')
    await specPass(root)
    const rows = await conformanceRows(root)
    await integrationPass(root, reviewed, { conformance: rows })
    git(root, 'branch', 'work', reviewed)
    git(root, 'branch', 'base', reviewed)
    git(root, 'checkout', 'base')
    await write(root, 'src/engine.ts', 'export const engine = 2\n')
    await commit(root, 'base advances an owned path')
    git(root, 'checkout', 'work')
    const updated = await runManagedBaseUpdate({
      workspace: root,
      change: 'auth',
      branch: 'work',
      base: 'base',
      runGit: defaultGit,
    })
    expect(updated).toMatchObject({ ok: true, transition: 'updated' })
    const authorize = () =>
      authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      })
    const status = () => integrationConformanceStatus({ workspace: root, change: 'auth' })
    const coverage = () =>
      verifyIntegrationCoverage({ workspace: root, change: 'auth', runGit: defaultGit })
    await updateIntegrationRecord(root, { conformance: rows.slice(0, 114) })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('does not match the current expected IDs'),
    })
    expect(await status()).toMatchObject({
      ok: false,
      detail: expect.stringContaining('does not match the current expected IDs'),
    })
    expect(await coverage()).toMatchObject({ ok: false })
    await updateIntegrationRecord(root, { conformance: undefined })
    expect(await authorize()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('predates the conformance ledger'),
    })
    expect(await status()).toMatchObject({
      ok: false,
      detail: expect.stringContaining('predates the conformance ledger'),
    })
    await updateIntegrationRecord(root, { conformance: rows })
    expect(await coverage()).toMatchObject({ ok: true, cleanTransition: true })
    expect(await status()).toEqual({ ok: true })
    expect(await authorize()).toEqual({ ok: true })
  })

  it('authorizes fast-forward and merge pairs with the complete ledger', async () => {
    const { root, head } = await approvedChange()
    await write(root, 'openspec/changes/auth/specs/workflows/spec.md', CONFORMANCE_SPEC)
    const reviewed = await commit(root, 'delta spec')
    await specPass(root)
    const rows = await conformanceRows(root)
    await integrationPass(root, reviewed, { conformance: rows })
    git(root, 'branch', 'work', reviewed)
    git(root, 'branch', 'base-ff', head)
    git(root, 'checkout', '-b', 'base', reviewed)
    await write(root, 'base.txt', 'base\n')
    await commit(root, 'base advance')
    git(root, 'checkout', 'work')
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base-ff',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    expect(
      await authorizeMerge({
        workspace: root,
        change: 'auth',
        branch: 'work',
        base: 'base',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
  })

  it('rejects array conflict identities and matches archives only by exact change suffix', async () => {
    const root = await repository()
    const head = 'a'.repeat(40)
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/merge.json',
      JSON.stringify({
        version: 1,
        baseRef: 'main',
        baseHead: [head],
        branchHead: head,
        state: 'review-required',
        conflictAt: { baseHead: [head], branchHead: head },
      }),
    )
    expect(await readMergeState(root, 'auth')).toMatchObject({ ok: false })
    await write(root, 'openspec/changes/archive/2026-01-01-auth/tasks.md', '# archived\n')
    await write(
      root,
      'openspec/changes/archive/2025-01-01-require-auth/tasks.md',
      '# other archive\n',
    )
    expect(await resolveChangeDirectory(root, 'auth')).toEqual({
      archived: 'openspec/changes/archive/2026-01-01-auth',
    })
  })
})
