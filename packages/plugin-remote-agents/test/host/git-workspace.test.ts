import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GitWorkspaceCheckout } from '../../src/host/git-workspace.js'

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
})()

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeRepo(): { readonly root: string; readonly repo: string; readonly commit: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-remote-git-'))
  tempDirs.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'config', 'user.name', 'Test')
  writeFileSync(join(repo, 'README.md'), 'initial\n', 'utf8')
  git(repo, 'add', 'README.md')
  git(repo, 'commit', '-q', '-m', 'initial')
  return { root, repo, commit: git(repo, 'rev-parse', 'HEAD') }
}

describe.skipIf(!hasGit)('remote-agents git workspace provider', () => {
  it('creates isolated attempt worktrees at the pinned commit, collects results and cleans up', async () => {
    const { repo, commit } = makeRepo()
    const provider = new GitWorkspaceCheckout()
    const first = await provider.prepare({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      workspacePath: repo,
      commit,
      branch: 'feature',
    })
    expect(first).toMatchObject({
      commit,
      branch: 'feature-attempt-1',
    })
    expect(first.cwd).toBe(join(repo, '.dsh-worktrees', 'task-1-attempt-1'))
    expect(existsSync(join(first.cwd, 'README.md'))).toBe(true)
    expect(git(first.cwd, 'rev-parse', 'HEAD')).toBe(commit)
    expect(git(first.cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature-attempt-1')
    expect(readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain('.dsh-worktrees/')

    writeFileSync(join(first.cwd, 'result.txt'), 'done\n', 'utf8')
    git(first.cwd, 'add', 'result.txt')
    git(first.cwd, 'commit', '-q', '-m', 'result')
    const resultCommit = git(first.cwd, 'rev-parse', 'HEAD')
    const references = await provider.collect({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      workspacePath: repo,
      commit,
      branch: 'feature',
      checkout: first,
    })
    expect(references).toEqual([
      { kind: 'commit', value: resultCommit },
      { kind: 'branch', value: 'feature-attempt-1' },
    ])

    const second = await provider.prepare({
      taskId: 'task-2',
      attemptId: 'attempt-2',
      workspacePath: join(repo, '.'),
      commit,
    })
    expect(second.branch).toBeUndefined()
    expect(existsSync(join(second.cwd, 'result.txt'))).toBe(false)
    expect(git(second.cwd, 'rev-parse', 'HEAD')).toBe(commit)

    await provider.cleanup({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      cwd: first.cwd,
    })
    expect(existsSync(first.cwd)).toBe(false)
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(commit)
    expect(existsSync(join(repo, 'result.txt'))).toBe(false)
    await expect(
      provider.collect({
        taskId: 'task-1',
        attemptId: 'attempt-1',
        workspacePath: repo,
        commit,
        checkout: first,
      }),
    ).rejects.toThrow(/missing/)
    await expect(
      provider.cleanup({
        taskId: 'task-3',
        attemptId: 'attempt-3',
        cwd: first.cwd,
      }),
    ).rejects.toThrow(/not prepared/)
  })

  it('refuses invalid commits, branch conflicts and cleanup of an unprepared path', async () => {
    const { root, repo, commit } = makeRepo()
    const provider = new GitWorkspaceCheckout()
    await expect(
      provider.prepare({
        taskId: 'task-1',
        attemptId: 'attempt-1',
        workspacePath: repo,
        commit: '--force',
      }),
    ).rejects.toThrow(/commit/)
    expect(existsSync(join(repo, '.dsh-worktrees'))).toBe(false)
    await expect(
      provider.cleanup({
        taskId: 'task-1',
        attemptId: 'attempt-1',
        cwd: join(root, 'repo', '.dsh-worktrees', 'task-1-attempt-1'),
      }),
    ).rejects.toThrow(/not prepared/)

    git(repo, 'branch', 'taken', commit)
    writeFileSync(join(repo, 'README.md'), 'later\n', 'utf8')
    git(repo, 'add', 'README.md')
    git(repo, 'commit', '-q', '-m', 'later')
    await expect(
      provider.prepare({
        taskId: 'task-2',
        attemptId: 'taken',
        workspacePath: repo,
        commit,
        branch: 'taken',
      }),
    ).resolves.toMatchObject({ branch: 'taken-taken' })
    git(repo, 'branch', 'conflict-taken', commit)
    await expect(
      provider.prepare({
        taskId: 'task-3',
        attemptId: 'taken',
        workspacePath: repo,
        commit: git(repo, 'rev-parse', 'HEAD'),
        branch: 'conflict',
      }),
    ).rejects.toThrow(/already exists/)
  })
})
