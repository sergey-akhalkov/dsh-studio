import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearWorktreeDigestCache,
  defaultGit,
  type GitRunner,
  invalidateWorktreeDigest,
  resetWorktreeDigestMetrics,
  worktreeDigest,
  worktreeDigestMetrics,
} from '../../src/host/git.ts'
import {
  createReviewSnapshot,
  discardReviewSnapshot,
  resetSnapshotCopyStats,
  snapshotCopyStats,
} from '../../src/host/review-snapshot.ts'

const roots: string[] = []

afterEach(async () => {
  clearWorktreeDigestCache()
  resetWorktreeDigestMetrics()
  resetSnapshotCopyStats()
  for (const root of roots.splice(0).reverse()) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' })
}

async function repository(prefix = 'wf-snapshot-perf-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  roots.push(dir)
  git(dir, ['init', '-q'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  git(dir, ['config', 'user.name', 'snapshot-perf-test'])
  git(dir, ['config', 'user.email', 'snapshot-perf@example.test'])
  return dir
}

function ignoredForDigest(path: string): boolean {
  const first = path.split('/')[0]?.toLowerCase()
  return first === '.dsh' || first === '.tmp' || first === '.tmp-workspace'
}

/** The pre-cache canonical algorithm, used as the compatibility oracle. */
async function legacyWorktreeDigest(cwd: string, root: string): Promise<string | undefined> {
  const status = await defaultGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd)
  const tokens = status.toString('utf8').split('\0')
  const entries: Array<{ code: string; path: string }> = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    entries.push({ code, path: token.slice(3) })
    if (code.startsWith('R') || code.startsWith('C')) index += 1
  }
  const visible = entries
    .filter((entry) => !ignoredForDigest(entry.path))
    .sort((left, right) => left.path.localeCompare(right.path))
  const parts: Array<string | Buffer> = ['worktree-v1']
  for (const entry of visible) {
    parts.push(`${entry.code} ${entry.path}`)
    if (entry.code === '??') {
      try {
        parts.push(await readFile(resolve(root, entry.path)))
      } catch {
        parts.push('[unreadable]')
      }
    }
  }
  try {
    parts.push(await defaultGit(['rev-parse', 'HEAD'], cwd))
  } catch {
    // Unborn HEAD has no committed tree.
  }
  try {
    parts.push(await defaultGit(['diff', '--binary', 'HEAD'], cwd))
  } catch {
    return undefined
  }
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function countingRunner(): {
  readonly runGit: GitRunner
  readonly calls: string[][]
  readonly statusCalls: () => number
} {
  const calls: string[][] = []
  const runGit: GitRunner = async (args, cwd, signal, env, stdin) => {
    calls.push([...args])
    return defaultGit(args, cwd, signal, env, stdin)
  }
  return {
    runGit,
    calls,
    statusCalls: () => calls.filter((args) => args[0] === 'status').length,
  }
}

async function committedRepository(): Promise<{
  readonly dir: string
  readonly changeDir: string
  readonly head: string
}> {
  const dir = await repository()
  await writeFile(join(dir, '.gitignore'), '.dsh/\nignored.txt\nbuild/\n')
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
  await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 1\n')
  await writeFile(join(dir, 'src', 'gone.ts'), 'export const gone = 1\n')
  await writeFile(join(dir, 'flags.txt'), 'flags\n')
  const changeDir = join(dir, 'openspec', 'changes', 'change-a')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
  await writeFile(join(changeDir, 'design.md'), '# Design\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'base'])
  return { dir, changeDir, head: git(dir, ['rev-parse', 'HEAD']).trim() }
}

function metricDelta(
  before: ReturnType<typeof worktreeDigestMetrics>,
  after: ReturnType<typeof worktreeDigestMetrics>,
): Record<string, number> {
  return {
    filesScanned: after.filesScanned - before.filesScanned,
    bytesHashed: after.bytesHashed - before.bytesHashed,
    cacheHits: after.cacheHits - before.cacheHits,
    cacheMisses: after.cacheMisses - before.cacheMisses,
    fullRecomputes: after.fullRecomputes - before.fullRecomputes,
    filesVerified: after.filesVerified - before.filesVerified,
    bytesVerified: after.bytesVerified - before.bytesVerified,
    statusCalls: after.statusCalls - before.statusCalls,
    singleFlightJoins: after.singleFlightJoins - before.singleFlightJoins,
  }
}

describe('worktree digest incremental cache', () => {
  it('matches the canonical digest across dirty, staged, untracked, deleted and renamed inputs', async () => {
    const { dir } = await committedRepository()
    const clean = await worktreeDigest(dir, defaultGit)
    expect(clean).toBe(await legacyWorktreeDigest(dir, dir))

    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 2\n')
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 1\n')
    git(dir, ['add', 'src/staged.ts'])
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 2\n')
    await rm(join(dir, 'src', 'gone.ts'))
    git(dir, ['mv', 'src/clean.ts', 'src/renamed.ts'])
    await writeFile(join(dir, 'src', 'new.txt'), 'untracked in src\n')
    await writeFile(join(dir, 'notes.txt'), 'untracked at root\n')
    await writeFile(join(dir, 'ignored.txt'), 'ignored\n')
    await mkdir(join(dir, 'build'), { recursive: true })
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored build output\n')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'workflows', 'state.txt'), 'engine state\n')
    await mkdir(join(dir, '.tmp'), { recursive: true })
    await writeFile(join(dir, '.tmp', 'scratch.txt'), 'scratch\n')

    const dirty = await worktreeDigest(dir, defaultGit)
    expect(dirty).toBeDefined()
    expect(dirty).not.toBe(clean)
    expect(dirty).toBe(await legacyWorktreeDigest(dir, dir))
    // A warm no-change call returns the same canonical digest.
    expect(await worktreeDigest(dir, defaultGit)).toBe(dirty)
  })

  it('matches the canonical undefined result for an unborn repository', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'a.txt'), 'a\n')
    await mkdir(join(dir, '.dsh'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'state.txt'), 'state\n')
    expect(await legacyWorktreeDigest(dir, dir)).toBeUndefined()
    expect(await worktreeDigest(dir, defaultGit)).toBeUndefined()
  })

  it('tracks hidden non-ignored directories and ignores git-ignored directories on warm calls', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), 'build/\n.dsh/\n')
    await writeFile(join(dir, 'tracked.txt'), 'tracked\n')
    await mkdir(join(dir, '.hidden', 'nested'), { recursive: true })
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const base = await worktreeDigest(dir, defaultGit)
    expect(base).toBe(await legacyWorktreeDigest(dir, dir))

    await mkdir(join(dir, 'build'), { recursive: true })
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored build output\n')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'workflows', 'state.txt'), 'engine state\n')
    expect(await worktreeDigest(dir, defaultGit)).toBe(base)
    expect(await worktreeDigest(dir, defaultGit)).toBe(await legacyWorktreeDigest(dir, dir))

    await writeFile(join(dir, '.hidden', 'nested', 'note.txt'), 'hidden\n')
    const hidden = await worktreeDigest(dir, defaultGit)
    expect(hidden).not.toBe(base)
    expect(hidden).toBe(await legacyWorktreeDigest(dir, dir))
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored build changed\n')
    expect(await worktreeDigest(dir, defaultGit)).toBe(hidden)
  })

  it('uses Git identity for clean tracked files and rehashes only the changed file', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    for (let index = 0; index < 30; index += 1) {
      await writeFile(
        join(dir, 'src', `clean-${String(index)}.ts`),
        `export const clean${String(index)} = "${'x'.repeat(2048)}"\n`,
      )
    }
    await writeFile(join(dir, 'big-clean.bin'), Buffer.alloc(2 * 1024 * 1024, 97))
    await writeFile(join(dir, 'dirty.txt'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const dirtyPath = join(dir, 'dirty.txt')
    await writeFile(dirtyPath, 'change-1\n')

    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    const counter = countingRunner()
    const before = worktreeDigestMetrics()
    const digest = await worktreeDigest(dir, counter.runGit)
    expect(digest).toBe(await legacyWorktreeDigest(dir, dir))
    const cold = metricDelta(before, worktreeDigestMetrics())
    expect(cold.statusCalls).toBe(2)
    expect(cold.filesScanned).toBe(1)
    expect(cold.bytesHashed).toBe(0)

    const warmBefore = worktreeDigestMetrics()
    expect(await worktreeDigest(dir, counter.runGit)).toBe(digest)
    const warm = metricDelta(warmBefore, worktreeDigestMetrics())
    expect(warm.statusCalls).toBe(0)
    expect(warm.filesScanned).toBe(0)
    expect(warm.filesVerified).toBe(1)
    expect(warm.bytesVerified).toBe('change-1\n'.length)

    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    await utimes(dirtyPath, fixedTime, fixedTime)
    await writeFile(dirtyPath, 'change-2\n')
    await utimes(dirtyPath, fixedTime, fixedTime)
    const editBefore = worktreeDigestMetrics()
    const edited = await worktreeDigest(dir, counter.runGit)
    expect(edited).not.toBe(digest)
    expect(edited).toBe(await legacyWorktreeDigest(dir, dir))
    const edit = metricDelta(editBefore, worktreeDigestMetrics())
    expect(edit.statusCalls).toBe(2)
    expect(edit.filesScanned).toBe(1)
    expect(edit.bytesHashed).toBe(0)
  })

  it('detects a clean tracked edit by stat hint and rehashes only that changed file', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    for (let index = 0; index < 20; index += 1) {
      await writeFile(
        join(dir, 'src', `clean-${String(index)}.ts`),
        `export const clean${String(index)} = "${'y'.repeat(2048)}"\n`,
      )
    }
    await writeFile(join(dir, 'big-clean.bin'), Buffer.alloc(2 * 1024 * 1024, 98))
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const clean = await worktreeDigest(dir, defaultGit)
    expect(clean).toBe(await legacyWorktreeDigest(dir, dir))

    const cleanPath = join(dir, 'src', 'clean-0.ts')
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    const original = await readFile(cleanPath, 'utf8')
    await utimes(cleanPath, fixedTime, fixedTime)
    const beforeStat = await stat(cleanPath)
    await writeFile(cleanPath, original.replace('y', 'z'))
    await utimes(cleanPath, fixedTime, fixedTime)
    const afterStat = await stat(cleanPath)
    expect(afterStat.size).toBe(beforeStat.size)
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs)

    resetWorktreeDigestMetrics()
    const before = worktreeDigestMetrics()
    const edited = await worktreeDigest(dir, defaultGit)
    expect(edited).not.toBe(clean)
    expect(edited).toBe(await legacyWorktreeDigest(dir, dir))
    const delta = metricDelta(before, worktreeDigestMetrics())
    expect(delta.statusCalls).toBe(2)
    expect(delta.filesScanned).toBe(1)
    expect(delta.bytesHashed).toBe(0)
  })

  it('retries when a new untracked file appears between status and ls-files --others', async () => {
    const { dir } = await committedRepository()
    const racedPath = join(dir, 'src', 'raced.txt')
    let injected = false
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (!injected && args[0] === 'ls-files' && args[1] === '-z' && args.includes('--others')) {
        injected = true
        await writeFile(racedPath, 'raced\n')
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    const first = await worktreeDigest(dir, runner)
    expect(injected).toBe(true)
    expect(first).toBeDefined()
    expect(first).toBe(await legacyWorktreeDigest(dir, dir))
    // The warm entry matches the retried digest and still detects the new file.
    expect(await worktreeDigest(dir, runner)).toBe(first)
    expect(await worktreeDigest(dir, runner)).toBe(await legacyWorktreeDigest(dir, dir))
  })

  it('invalidates the digest when submodule content or HEAD changes', async () => {
    const origin = await repository('wf-snapshot-sub-origin-')
    await writeFile(join(origin, 'inner.txt'), 'one\n')
    git(origin, ['add', '-A'])
    git(origin, ['commit', '-qm', 'sub'])
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'root.txt'), 'root\n')
    git(dir, ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'mod'])
    git(dir, ['commit', '-qm', 'base'])
    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    const clean = await worktreeDigest(dir, defaultGit)
    expect(clean).toBeDefined()
    expect(clean).toBe(await legacyWorktreeDigest(dir, dir))

    const originalInner = await readFile(join(dir, 'mod', 'inner.txt'))
    await writeFile(join(dir, 'mod', 'inner.txt'), 'two\n')
    const dirty = await worktreeDigest(dir, defaultGit)
    expect(dirty).not.toBe(clean)
    expect(dirty).toBe(await legacyWorktreeDigest(dir, dir))

    await writeFile(join(dir, 'mod', 'inner.txt'), originalInner)
    expect(await worktreeDigest(dir, defaultGit)).toBe(clean)
    git(join(dir, 'mod'), ['config', 'core.autocrlf', 'false'])
    await writeFile(join(dir, 'mod', 'inner.txt'), 'three\n')
    git(join(dir, 'mod'), ['add', '-A'])
    git(join(dir, 'mod'), [
      '-c',
      'user.name=sub-test',
      '-c',
      'user.email=sub@example.test',
      'commit',
      '-qm',
      'sub2',
    ])
    const moved = await worktreeDigest(dir, defaultGit)
    expect(moved).not.toBe(clean)
    expect(moved).toBe(await legacyWorktreeDigest(dir, dir))
  })

  it('reuses verified content and detects size/mtime-preserving edits and new files', async () => {
    const { dir } = await committedRepository()
    const untracked = join(dir, 'src', 'untracked.txt')
    const trackedDirty = join(dir, 'src', 'dirty.ts')
    await writeFile(untracked, 'aaaa')
    const fixedTime = new Date(2024, 0, 1, 0, 0, 0, 0)
    await utimes(untracked, fixedTime, fixedTime)
    const beforeStat = await stat(untracked)

    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    const counter = countingRunner()
    const first = await worktreeDigest(dir, counter.runGit)
    expect(first).toBe(await legacyWorktreeDigest(dir, dir))
    const cold = worktreeDigestMetrics()
    expect(cold.fullRecomputes).toBe(1)
    expect(cold.statusCalls).toBe(2)
    expect(cold.filesScanned).toBeGreaterThan(0)
    expect(cold.bytesHashed).toBeGreaterThan(0)
    expect(cold.cacheHits).toBe(0)

    let before = worktreeDigestMetrics()
    const second = await worktreeDigest(dir, counter.runGit)
    expect(second).toBe(first)
    const warm = metricDelta(before, worktreeDigestMetrics())
    expect(warm.cacheHits).toBe(1)
    expect(warm.cacheMisses).toBe(0)
    expect(warm.fullRecomputes).toBe(0)
    expect(warm.statusCalls).toBe(0)
    expect(warm.filesScanned).toBe(0)
    expect(warm.bytesHashed).toBe(0)
    expect(warm.filesVerified).toBeGreaterThan(0)
    expect(warm.bytesVerified).toBeGreaterThan(0)

    // Same size and restored mtime: stat is not proof of content equality.
    await writeFile(untracked, 'bbbb')
    await utimes(untracked, fixedTime, fixedTime)
    const afterStat = await stat(untracked)
    expect(afterStat.size).toBe(beforeStat.size)
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs)
    before = worktreeDigestMetrics()
    const editedUntracked = await worktreeDigest(dir, counter.runGit)
    expect(editedUntracked).not.toBe(first)
    expect(editedUntracked).toBe(await legacyWorktreeDigest(dir, dir))
    const afterUntrackedEdit = metricDelta(before, worktreeDigestMetrics())
    expect(afterUntrackedEdit.fullRecomputes).toBe(1)
    expect(afterUntrackedEdit.statusCalls).toBe(2)

    // A tracked working-tree edit with identical size and restored mtime invalidates too.
    await writeFile(trackedDirty, 'cccc')
    await utimes(trackedDirty, fixedTime, fixedTime)
    const trackedBefore = await stat(trackedDirty)
    const firstTracked = await worktreeDigest(dir, counter.runGit)
    expect(firstTracked).toBe(await legacyWorktreeDigest(dir, dir))
    await writeFile(trackedDirty, 'dddd')
    await utimes(trackedDirty, fixedTime, fixedTime)
    const trackedAfter = await stat(trackedDirty)
    expect(trackedAfter.size).toBe(trackedBefore.size)
    expect(trackedAfter.mtimeMs).toBe(trackedBefore.mtimeMs)
    const editedTracked = await worktreeDigest(dir, counter.runGit)
    expect(editedTracked).not.toBe(firstTracked)
    expect(editedTracked).toBe(await legacyWorktreeDigest(dir, dir))

    // A new untracked file in a tracked directory invalidates the directory listing.
    await writeFile(join(dir, 'src', 'added.txt'), 'added\n')
    const added = await worktreeDigest(dir, counter.runGit)
    expect(added).not.toBe(editedTracked)
    expect(added).toBe(await legacyWorktreeDigest(dir, dir))
    // Removing it restores the prior canonical digest, still computed correctly.
    await rm(join(dir, 'src', 'added.txt'))
    expect(await worktreeDigest(dir, counter.runGit)).toBe(editedTracked)

    // Ignored files never alter the canonical digest.
    await writeFile(join(dir, 'ignored.txt'), 'ignored changed\n')
    expect(await worktreeDigest(dir, counter.runGit)).toBe(editedTracked)
  })

  it('uses preloaded status and verified manifest entries to skip Git and file reads', async () => {
    const { dir } = await committedRepository()
    await writeFile(join(dir, 'src', 'untracked.txt'), 'untracked\n')
    const statusRaw = await defaultGit(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      dir,
    )
    clearWorktreeDigestCache()
    const counter = countingRunner()
    const first = await worktreeDigest(dir, counter.runGit, undefined, {
      preloadedStatus: statusRaw,
    })
    expect(first).toBe(await legacyWorktreeDigest(dir, dir))
    expect(counter.statusCalls()).toBe(0)

    const listed = git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
      .split('\0')
      .filter((path) => path !== '' && !ignoredForDigest(path))
    const digests = new Map<string, string>()
    for (const path of listed) {
      digests.set(path, sha256(await readFile(resolve(dir, path))))
    }
    const before = worktreeDigestMetrics()
    const verified = await worktreeDigest(dir, counter.runGit, undefined, {
      preloadedEntries: digests,
    })
    expect(verified).toBe(first)
    const delta = metricDelta(before, worktreeDigestMetrics())
    expect(delta.cacheHits).toBe(1)
    expect(delta.fullRecomputes).toBe(0)
    expect(delta.statusCalls).toBe(0)
    expect(delta.filesVerified).toBe(0)
    expect(delta.filesScanned).toBe(0)
    expect(counter.statusCalls()).toBe(0)
  })

  it('exposes explicit invalidation and clear hooks', async () => {
    const { dir } = await committedRepository()
    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    const counter = countingRunner()
    const digest = await worktreeDigest(dir, counter.runGit)
    expect(digest).toBe(await legacyWorktreeDigest(dir, dir))
    expect(counter.statusCalls()).toBe(2)

    invalidateWorktreeDigest(dir, ['unrelated/none.txt'])
    expect(await worktreeDigest(dir, counter.runGit)).toBe(digest)
    expect(counter.statusCalls()).toBe(2)
    expect(worktreeDigestMetrics().cacheHits).toBe(1)

    invalidateWorktreeDigest(dir, ['src/clean.ts'])
    expect(await worktreeDigest(dir, counter.runGit)).toBe(digest)
    expect(counter.statusCalls()).toBe(4)
    expect(worktreeDigestMetrics().fullRecomputes).toBe(2)

    clearWorktreeDigestCache(dir)
    expect(await worktreeDigest(dir, counter.runGit)).toBe(digest)
    expect(counter.statusCalls()).toBe(6)
  })

  it('single-flights concurrent Git status walks and serializes refreshes per worktree', async () => {
    const { dir } = await committedRepository()
    await writeFile(join(dir, 'src', 'untracked.txt'), 'untracked\n')
    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    let activeStatus = 0
    let maxActiveStatus = 0
    let statusCalls = 0
    const slowGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status') {
        statusCalls += 1
        activeStatus += 1
        maxActiveStatus = Math.max(maxActiveStatus, activeStatus)
        try {
          await new Promise<void>((resolveDelay, rejectDelay) => {
            const timer = setTimeout(resolveDelay, 60)
            signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                rejectDelay(signal.reason ?? new Error('aborted'))
              },
              { once: true },
            )
          })
        } finally {
          activeStatus -= 1
        }
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const oracle = await legacyWorktreeDigest(dir, dir)
    const results = await Promise.all(Array.from({ length: 5 }, () => worktreeDigest(dir, slowGit)))
    expect(results.every((value) => value === oracle)).toBe(true)
    expect(statusCalls).toBe(2)
    expect(maxActiveStatus).toBe(1)
    const concurrent = worktreeDigestMetrics()
    expect(concurrent.fullRecomputes).toBe(1)
    expect(concurrent.singleFlightJoins).toBe(4)

    statusCalls = 0
    maxActiveStatus = 0
    const refreshed = await Promise.all([
      worktreeDigest(dir, slowGit, undefined, { refresh: true }),
      worktreeDigest(dir, slowGit, undefined, { refresh: true }),
    ])
    expect(refreshed[0]).toBe(oracle)
    expect(refreshed[1]).toBe(oracle)
    expect(statusCalls).toBe(4)
    expect(maxActiveStatus).toBe(1)
  })

  it('keeps shared preparation alive when one consumer cancels', async () => {
    const { dir } = await committedRepository()
    await writeFile(join(dir, 'src', 'untracked.txt'), 'untracked\n')
    clearWorktreeDigestCache()
    resetWorktreeDigestMetrics()
    let calls = 0
    let notifyStatus: (() => void) | undefined
    const statusStarted = new Promise<void>((resolveStarted) => {
      notifyStatus = resolveStarted
    })
    const slowGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status') {
        calls += 1
        notifyStatus?.()
        await new Promise<void>((resolveDelay, rejectDelay) => {
          const timer = setTimeout(resolveDelay, 120)
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              rejectDelay(signal.reason ?? new Error('aborted'))
            },
            { once: true },
          )
        })
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const oracle = await legacyWorktreeDigest(dir, dir)
    const controller = new AbortController()
    const cancelled = worktreeDigest(dir, slowGit, controller.signal)
    const survivor = worktreeDigest(dir, slowGit)
    await statusStarted
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
    controller.abort(new Error('one consumer cancelled'))
    await expect(cancelled).rejects.toThrow(/cancelled|aborted/u)
    await expect(survivor).resolves.toBe(oracle)
    expect(calls).toBe(2)
    expect(worktreeDigestMetrics().singleFlightJoins).toBeGreaterThanOrEqual(1)
  })
})

describe('snapshot manifest copy', () => {
  it('copies only required change inputs with modes, no shared hardlinks and clean staging', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\n')
    await writeFile(join(dir, 'ignored.txt'), 'ignored\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'app.ts'), 'export const app = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(join(changeDir, 'assets'), { recursive: true })
    await mkdir(join(changeDir, 'bin'), { recursive: true })
    await mkdir(join(changeDir, 'empty'), { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(changeDir, 'design.md'), '# Design\n')
    await writeFile(join(changeDir, 'assets', 'diagram.txt'), 'diagram\n')
    await writeFile(join(changeDir, 'bin', 'tool.sh'), '#!/bin/sh\necho ok\n')
    await chmod(join(changeDir, 'bin', 'tool.sh'), 0o755)
    // Harness state must never travel into the frozen copy.
    await mkdir(join(changeDir, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(changeDir, '.dsh', 'delegation', 'codex-review-threads.json'),
      '{"version":1,"threads":[{"key":"other","threadId":"thread-other"}]}\n',
    )
    await mkdir(join(changeDir, '.tmp'), { recursive: true })
    await writeFile(join(changeDir, '.tmp', 'scratch.txt'), 'scratch\n')
    // Engine-owned portable approvals are not reviewed input either.
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'reviews', 'approval.json'), '{}\n')
    // A linked directory cannot smuggle outside files into the frozen copy.
    const outside = await mkdtemp(join(tmpdir(), 'wf-snapshot-outside-'))
    roots.push(outside)
    await writeFile(join(outside, 'leak.txt'), 'secret\n')
    await symlink(
      outside,
      join(changeDir, 'outside-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    git(dir, ['add', '.gitignore', 'src/app.ts', 'openspec'])
    git(dir, ['commit', '-qm', 'base'])

    resetSnapshotCopyStats()
    const first = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'perf-copy-a',
      defaultGit,
      new AbortController().signal,
    )
    if (first === undefined) throw new Error('expected the first review snapshot')
    const stats = snapshotCopyStats()
    expect(stats.copies).toBe(1)
    expect(stats.filesCopied).toBe(4)
    expect(stats.directoriesCreated).toBe(3)
    expect(stats.bytesCopied).toBe(
      Buffer.byteLength('- [x] 1.1 Task\n') +
        Buffer.byteLength('# Design\n') +
        Buffer.byteLength('diagram\n') +
        Buffer.byteLength('#!/bin/sh\necho ok\n'),
    )
    expect(stats.lastFilesCopied).toBe(4)
    expect(stats.concurrency).toBe(16)

    expect(await readFile(join(first.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(first.changeDir, 'design.md'), 'utf8')).toBe('# Design\n')
    expect(await readFile(join(first.changeDir, 'assets', 'diagram.txt'), 'utf8')).toBe('diagram\n')
    expect(await readFile(join(first.changeDir, 'bin', 'tool.sh'), 'utf8')).toBe(
      '#!/bin/sh\necho ok\n',
    )
    expect((await stat(join(first.changeDir, 'empty'))).isDirectory()).toBe(true)
    await expect(lstat(join(first.changeDir, 'outside-link'))).rejects.toThrow()
    await expect(lstat(join(first.changeDir, '.dsh'))).rejects.toThrow()
    await expect(lstat(join(first.changeDir, '.tmp'))).rejects.toThrow()
    await expect(lstat(join(first.changeDir, 'reviews'))).rejects.toThrow()
    const frozenEntries = await readdir(first.changeDir, { recursive: true })
    expect(frozenEntries.some((path) => path.includes('codex-review-threads.json'))).toBe(false)
    expect(frozenEntries.some((path) => path.includes('leak.txt'))).toBe(false)
    // Atomic publish leaves no staging sibling behind.
    const parents = await readdir(dirname(first.changeDir))
    expect(parents.filter((name) => name.startsWith('.dsh-copy-'))).toEqual([])
    if (process.platform !== 'win32') {
      expect((await stat(join(first.changeDir, 'bin', 'tool.sh'))).mode & 0o111).not.toBe(0)
    }

    // Each reviewer gets an independent writable copy, never a shared hardlink.
    const liveTasks = join(changeDir, 'tasks.md')
    const frozenTasks = join(first.changeDir, 'tasks.md')
    expect((await lstat(frozenTasks)).nlink).toBe(1)
    expect((await lstat(liveTasks)).nlink).toBe(1)

    // A second reviewer snapshot of the same change is independent too.
    const second = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'perf-copy-b',
      defaultGit,
      new AbortController().signal,
    )
    if (second === undefined) throw new Error('expected the second review snapshot')
    expect(snapshotCopyStats().copies).toBe(2)
    expect(snapshotCopyStats().filesCopied).toBe(8)
    expect((await lstat(join(second.changeDir, 'tasks.md'))).nlink).toBe(1)
    await writeFile(frozenTasks, 'reviewer-a edit\n')
    expect(await readFile(liveTasks, 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(second.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    await writeFile(join(second.changeDir, 'tasks.md'), 'reviewer-b edit\n')
    expect(await readFile(frozenTasks, 'utf8')).toBe('reviewer-a edit\n')

    await discardReviewSnapshot(dir, 'perf-copy-a', defaultGit)
    await discardReviewSnapshot(dir, 'perf-copy-b', defaultGit)
    expect(existsSync(first.worktree)).toBe(false)
    expect(existsSync(second.worktree)).toBe(false)
  })

  it('reports the decisive artifact-copy fallback when a required input is unreadable', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    git(dir, ['add', '.gitignore', 'openspec'])
    git(dir, ['commit', '-qm', 'base'])
    const reasons: string[] = []
    resetSnapshotCopyStats()
    const snapshot = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'perf-copy-after',
      defaultGit,
      new AbortController().signal,
      async () => {
        throw new Error('injected post-copy failure')
      },
      (category) => {
        reasons.push(category)
      },
    )
    expect(snapshot).toBeUndefined()
    expect(reasons).toEqual(['artifact-copy'])
    // The copy itself ran (and is counted) before the injected later failure; no checkout remains.
    expect(snapshotCopyStats().copies).toBe(1)
    expect(snapshotCopyStats().filesCopied).toBe(1)
    expect(existsSync(join(dir, '.dsh', 'workflows', 'snapshots', 'perf-copy-after'))).toBe(false)
  })
})
