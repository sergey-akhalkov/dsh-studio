import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultGit } from '../src/host/git.ts'
import {
  createReviewSnapshot,
  discardReviewSnapshot,
  type SnapshotFallbackCategory,
} from '../src/host/review-snapshot.ts'

/**
 * Repeatable isolated snapshot workload for the latency change's fallback
 * distribution. It records only fixture outcomes, never machine paths.
 */

const ROOTS: string[] = []
afterAll(async () => {
  await Promise.all(ROOTS.map((root) => rm(root, { recursive: true, force: true }).catch(() => {})))
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

async function fixture(): Promise<{ readonly dir: string; readonly changeDir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'workflows-latency-measure-'))
  ROOTS.push(dir)
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.name', 'latency-measure')
  git(dir, 'config', 'user.email', 'latency@example.test')
  await writeFile(join(dir, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(dir, 'openspec', 'changes', 'auth')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'tasks.md'), '# Tasks\n\n- [x] 1.1 Task\n', 'utf8')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
  return { dir, changeDir }
}

async function measure(
  setup: (input: { readonly dir: string; readonly changeDir: string }) => Promise<void>,
  key: string,
): Promise<{ readonly snapshot: boolean; readonly category?: SnapshotFallbackCategory }> {
  const input = await fixture()
  await setup(input)
  let category: SnapshotFallbackCategory | undefined
  const snapshot = await createReviewSnapshot(
    input.dir,
    { dir: input.changeDir },
    key,
    defaultGit,
    AbortSignal.timeout(60_000),
    undefined,
    (value) => {
      category = value
    },
  )
  if (snapshot !== undefined) await discardReviewSnapshot(input.dir, key, defaultGit)
  return { snapshot: snapshot !== undefined, ...(category === undefined ? {} : { category }) }
}

describe('snapshot fallback workload', { timeout: 300_000 }, () => {
  it('classifies successful snapshots and required protective refusals', async () => {
    const distribution: Record<string, number> = {}
    const count = (key: string): void => {
      distribution[key] = (distribution[key] ?? 0) + 1
    }
    for (let index = 0; index < 20; index += 1) {
      const result = await measure(async () => {}, `safe-${String(index)}`)
      expect(result.snapshot).toBe(true)
      count('snapshot')
    }
    for (let index = 0; index < 5; index += 1) {
      const result = await measure(
        async ({ dir, changeDir }) => {
          await writeFile(join(dir, 'conflict.txt'), 'base\n')
          git(dir, 'add', 'conflict.txt')
          git(dir, 'commit', '-qm', 'base')
          const base = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
          git(dir, 'checkout', '-qb', 'side')
          await writeFile(join(dir, 'conflict.txt'), 'side\n')
          git(dir, 'commit', '-qam', 'side')
          git(dir, 'checkout', '-q', base)
          await writeFile(join(dir, 'conflict.txt'), 'main\n')
          git(dir, 'commit', '-qam', 'main')
          try {
            git(dir, 'merge', 'side')
          } catch {
            // The real merge leaves unresolved index entries.
          }
          await mkdir(changeDir, { recursive: true })
        },
        `unmerged-${String(index)}`,
      )
      expect(result).toEqual({ snapshot: false, category: 'unmerged-index' })
      count('unmerged-index')
    }
    for (let index = 0; index < 2; index += 1) {
      const result = await measure(
        async ({ dir }) => {
          await rm(join(dir, 'openspec'), { recursive: true, force: true })
        },
        `repo-root-${String(index)}`,
      )
      expect(result).toEqual({ snapshot: false, category: 'repo-root' })
      count('repo-root')
    }
    for (let index = 0; index < 2; index += 1) {
      const result = await measure(
        async ({ dir }) => {
          await rm(join(dir, '.gitignore'))
          await writeFile(join(dir, '.dsh'), 'not a directory\n')
        },
        `scratch-ignore-${String(index)}`,
      )
      expect(result).toEqual({ snapshot: false, category: 'scratch-ignore' })
      count('scratch-ignore')
    }
    for (let index = 0; index < 2; index += 1) {
      const result = await measure(
        async ({ dir }) => {
          await mkdir(join(dir, '.dsh', 'workflows', 'review-threads.json'), { recursive: true })
        },
        `thread-context-${String(index)}`,
      )
      expect(result).toEqual({ snapshot: false, category: 'thread-context' })
      count('thread-context')
    }
    expect(distribution).toEqual({
      snapshot: 20,
      'unmerged-index': 5,
      'repo-root': 2,
      'scratch-ignore': 2,
      'thread-context': 2,
    })
    expect(
      Object.entries(distribution)
        .filter(([category]) => category !== 'snapshot')
        .reduce((sum, [, value]) => sum + value, 0),
    ).toBe(11)
  })
})
