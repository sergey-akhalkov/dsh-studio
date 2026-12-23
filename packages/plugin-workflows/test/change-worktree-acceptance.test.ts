import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShippedDefinitions } from '../src/host/definitions.ts'
import { currentSpecDigest, scopedCurrentWorktreeDigest } from '../src/host/evidence.ts'
import { defaultGit } from '../src/host/git.ts'
import { evaluateIntegrationReadiness } from '../src/host/integration-readiness.ts'
import {
  authorizeMerge,
  readMergeState,
  reconcileConflictObligation,
} from '../src/host/merge-authorization.ts'
import { preparedReviewDigest, runReviewStep } from '../src/host/review.ts'
import { reviewInputTree } from '../src/host/review-snapshot.ts'
import { createRun } from '../src/host/runs.ts'
import { taskIdOf } from '../src/host/tasks.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, ...path.split('/'))
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, 'utf8')
}

function fenced(value: unknown): string {
  return `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
}

describe('change worktree acceptance', () => {
  it('runs two independent exit reviews concurrently with separate local evidence', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workflows-change-acceptance-'))
    roots.push(parent)
    const root = join(parent, 'repo')
    await mkdir(root, { recursive: true })
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'Test')
    await write(root, '.gitignore', '.dsh/\n')
    await write(root, 'README.md', 'base\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-m', 'base')

    const definition = loadShippedDefinitions().find((entry) => entry.id === 'integration-review')
    if (definition === undefined) throw new Error('missing integration-review definition')
    const step = definition.steps[0]
    if (step === undefined) throw new Error('missing review step')

    const changes = ['change-a', 'change-b']
    const worktrees = changes.map((change) => join(root, '..', `${change}-${String(Date.now())}`))
    for (const [index, change] of changes.entries()) {
      const worktree = worktrees[index] as string
      git(root, 'worktree', 'add', '-b', `lane/${change}`, worktree, 'main')
      const taskText = `Deliver ${change}`
      const taskId = taskIdOf(taskText)
      await write(
        worktree,
        `openspec/changes/${change}/tasks.md`,
        `# Tasks\n\n## 1. Lane (lane 1, owns \`src/**\`)\n\n- [x] 1.1 ${taskText}\n`,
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
      await write(worktree, `src/${change}.ts`, `export const value = '${change}'\n`)
      git(worktree, 'add', '-A')
      git(worktree, 'commit', '-m', change)
      const specDigest = await currentSpecDigest(worktree, change)
      if (specDigest === undefined) throw new Error('missing spec digest')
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
    }

    const starts = new Map<string, number>()
    let releaseFirst: (() => void) | undefined
    let firstStarted: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const firstSeen = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    const runs = await Promise.all(
      changes.map(async (change, index) => {
        const worktree = worktrees[index] as string
        const readiness = await evaluateIntegrationReadiness({
          workspace: worktree,
          change,
          runGit: defaultGit,
        })
        expect(readiness).toMatchObject({ ready: true })
        const specDigest = await currentSpecDigest(worktree, change)
        if (specDigest === undefined) throw new Error('missing spec digest')
        const tree = await reviewInputTree(
          worktree,
          { dir: join(worktree, 'openspec', 'changes', change) },
          defaultGit,
          AbortSignal.timeout(10_000),
        )
        const prepared = {
          specDigest,
          tree,
          reviewCwd: worktree,
          reviewedHead: git(worktree, 'rev-parse', 'HEAD'),
        }
        const digest = preparedReviewDigest(prepared, step)
        return await runReviewStep({
          run: createRun({
            definition: definition.id,
            trigger: 'turn.stopping',
            session: `session-${change}`,
            workspace: worktree,
            context: { name: change },
            steps: ['review'],
            now: 1_000,
          }),
          definition,
          step,
          reviewer: {
            id: 'codex',
            provider: 'codex-subagent',
            model: 'gpt-5.1-codex',
          },
          runner: {
            run: async () => {
              starts.set(change, (starts.get(change) ?? 0) + 1)
              if (change === changes[0]) {
                firstStarted?.()
                await firstGate
              } else {
                await firstSeen
                releaseFirst?.()
              }
              return {
                childId: `child-${change}`,
                completed: true,
                text: fenced({ digest, verdict: 'PASS', findings: [], conformance: [] }),
              }
            },
          },
          context: { workspace: worktree, values: { name: change }, runGit: defaultGit },
          change,
          prepared,
          timeoutMs: 10_000,
          session: `session-${change}`,
          now: 2_000,
        })
      }),
    )
    expect(changes.map((change) => starts.get(change))).toEqual([1, 1])
    for (const [index, change] of changes.entries()) {
      const worktree = worktrees[index] as string
      expect(runs[index]?.record).toMatchObject({
        verdict: 'PASS',
        change,
        reviewedHead: expect.any(String),
      })
      expect(runs[index]?.run.steps[0]?.state).toBe('done')
      const reviews = await readdir(join(worktree, 'openspec', 'changes', change, 'reviews'))
      expect(reviews).toHaveLength(1)
      const authorized = await authorizeMerge({
        workspace: worktree,
        change,
        branch: `lane/${change}`,
        base: 'main',
        runGit: defaultGit,
      })
      expect(authorized).toEqual({ ok: true })
      const other = changes[(index + 1) % changes.length] as string
      const otherRecord = join(
        worktree,
        '.dsh/workflows/records/integration-review',
        other,
        'integration.json',
      )
      await expect(readFile(otherRecord, 'utf8')).rejects.toThrow()
    }
  })

  it('requires a fresh covering PASS after a conflict resolution even at the identical digest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-conflict-acceptance-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'Test')
    await write(root, '.gitignore', '.dsh/\n')
    await write(root, 'src/engine.ts', 'export const engine = 1\n')
    await write(
      root,
      'openspec/changes/auth/tasks.md',
      '# Tasks\n\n## 1. Lane (lane 1, owns `src/**`)\n\n- [x] 1.1 Add the engine\n',
    )
    git(root, 'add', '-A')
    git(root, 'commit', '-m', 'base')
    const head = git(root, 'rev-parse', 'HEAD')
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
        conformance: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    git(root, 'add', '-A')
    git(root, 'commit', '-m', 'approval')
    const conflict = { baseHead: head, branchHead: head }
    await write(root, 'notes/resolution.md', 'resolved\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-m', 'resolution')
    const resolved = git(root, 'rev-parse', 'HEAD')
    const specDigest = await currentSpecDigest(root, 'auth')
    if (specDigest === undefined) throw new Error('missing spec digest')
    const scopeDigest = await scopedCurrentWorktreeDigest(root, 'auth', specDigest, defaultGit)
    if (scopeDigest === undefined) throw new Error('missing scope digest')
    // Earlier PASS is valid at the identical scoped digest but names no conflict coverage.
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
        reviewedHead: head,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    await write(
      root,
      '.dsh/workflows/records/integration-review/auth/merge.json',
      JSON.stringify({
        version: 1,
        baseRef: 'main',
        baseHead: head,
        branchHead: head,
        state: 'review-required',
        conflictAt: conflict,
      }),
    )
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toMatchObject({
      cleared: false,
    })
    const state = await readMergeState(root, 'auth')
    if (!state.ok) throw new Error(state.reason)
    expect(state.state?.state).toBe('review-required')
    // A fresh PASS bound to the resolution clears the obligation.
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
        reviewedHead: resolved,
        resolutionRevision: { head: resolved, conflictAt: conflict },
        verdict: 'PASS',
        findings: [],
        conformance: [],
        target: { provider: 'spawn' },
        time: '2026-01-02T00:00:00.000Z',
      }),
    )
    expect(await reconcileConflictObligation({ workspace: root, change: 'auth' })).toEqual({
      cleared: true,
    })
  })
})
