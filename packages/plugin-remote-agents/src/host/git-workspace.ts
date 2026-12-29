/**
 * Worker-local git worktree isolation for repository tasks.
 *
 * Each attempt gets a detached worktree (or a branch derived from the
 * requested branch and attempt id) at the pinned commit, under
 * `<workspace>/.dsh-worktrees/`. The directory is added to the repository's
 * local info/exclude before use, so no tracked file changes. Results are
 * collected from the worktree HEAD; cleanup removes only a checkout this
 * provider prepared and only after verifying its path.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  WorkerResultReference,
  WorkerWorkspaceGit,
  WorkspaceCheckout,
  WorkspaceCheckoutRequest,
  WorkspaceResultRequest,
} from './worker.js'

const execFileAsync = promisify(execFile)

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,64}$/
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,160}$/
const SAFE_COMMIT = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/
const WORKTREE_DIR = '.dsh-worktrees'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function safeSegment(value: string): string {
  if (SAFE_SEGMENT.test(value)) return value
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 48)
  const hash = createHash('sha256').update(value).digest('hex').slice(0, 10)
  return `${cleaned === '' ? 'x' : cleaned}-${hash}`
}

function safeBranch(value: string): string {
  if (
    !SAFE_BRANCH.test(value) ||
    value.includes('..') ||
    value.includes('@{') ||
    value.endsWith('/') ||
    value.endsWith('.lock')
  ) {
    throw new Error('requested branch is not a valid git branch name')
  }
  return value
}

function safeCommit(value: string): string {
  if (!SAFE_COMMIT.test(value) || value.includes('..') || value.startsWith('-')) {
    throw new Error('requested commit is not a valid git revision')
  }
  return value
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export interface GitWorkspaceOptions {
  /** Git executable name or path; defaults to `git`. */
  readonly gitPath?: string
  readonly timeoutMs?: number
}

/** Git-backed checkout provider accepted by `WorkerSupervisor`. */
export class GitWorkspaceCheckout implements WorkerWorkspaceGit {
  private readonly gitPath: string
  private readonly timeoutMs: number
  private readonly prepared = new Map<string, string>()

  constructor(options: GitWorkspaceOptions = {}) {
    this.gitPath = options.gitPath ?? 'git'
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private async git(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync(this.gitPath, [...args], {
      cwd,
      timeout: this.timeoutMs,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
    return stdout.trim()
  }

  private async excludeWorktreeDir(toplevel: string): Promise<void> {
    let excludeRelative: string
    try {
      excludeRelative = await this.git(toplevel, ['rev-parse', '--git-path', 'info/exclude'])
    } catch {
      excludeRelative = '.git/info/exclude'
    }
    const excludePath = isAbsolute(excludeRelative)
      ? excludeRelative
      : resolve(toplevel, excludeRelative)
    mkdirSync(dirname(excludePath), { recursive: true })
    const current = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
    if (current.split(/\r?\n/).includes(`${WORKTREE_DIR}/`)) return
    const separator = current === '' || current.endsWith('\n') ? '' : '\n'
    appendFileSync(excludePath, `${separator}${WORKTREE_DIR}/\n`, 'utf8')
  }

  private async refExists(toplevel: string, ref: string): Promise<boolean> {
    try {
      await this.git(toplevel, ['rev-parse', '--verify', '--quiet', ref])
      return true
    } catch {
      return false
    }
  }

  async prepare(request: WorkspaceCheckoutRequest): Promise<WorkspaceCheckout> {
    if (!isAbsolute(request.workspacePath) || !directoryExists(request.workspacePath)) {
      throw new Error('workspace directory does not exist')
    }
    const commit = safeCommit(request.commit)
    const workspacePath = resolve(request.workspacePath)
    const gitToplevel = resolve(
      workspacePath,
      await this.git(workspacePath, ['rev-parse', '--show-toplevel']),
    )
    const canonicalWorkspace = canonicalPath(workspacePath)
    const canonicalToplevel = canonicalPath(gitToplevel)
    if (!isWithin(canonicalToplevel, canonicalWorkspace)) {
      throw new Error('workspace is outside its git repository')
    }
    // Keep the caller's path representation (Windows 8.3 short names, case,
    // or mount spelling) when mapping the git-reported root back to disk.
    const upward = relative(canonicalToplevel, canonicalWorkspace)
      .split(sep)
      .filter((segment) => segment !== '' && segment !== '.')
    const toplevel =
      upward.length === 0 ? workspacePath : resolve(workspacePath, ...upward.map(() => '..'))
    const resolvedCommit = await this.git(toplevel, ['rev-parse', '--verify', `${commit}^{commit}`])
    const worktreeRoot = join(toplevel, WORKTREE_DIR)
    await this.excludeWorktreeDir(toplevel)
    mkdirSync(worktreeRoot, { recursive: true })
    const attemptName = `${safeSegment(request.taskId)}-${safeSegment(request.attemptId)}`
    const cwd = join(worktreeRoot, attemptName)
    if (!isWithin(worktreeRoot, cwd)) throw new Error('worktree path is outside the worktree root')
    if (existsSync(cwd)) {
      // A crash before the attempt was durably recorded may leave the path;
      // preparing the same attempt again replaces only its own checkout.
      try {
        await this.git(toplevel, ['worktree', 'remove', '--force', cwd])
      } catch {
        if (!isWithin(worktreeRoot, cwd) || dirname(cwd) !== worktreeRoot) {
          throw new Error('existing worktree path is not an attempt checkout')
        }
        rmSync(cwd, { recursive: true, force: true })
      }
    }
    const branch =
      request.branch === undefined
        ? undefined
        : `${safeBranch(request.branch)}-${safeSegment(request.attemptId)}`
    if (branch !== undefined && (await this.refExists(toplevel, `refs/heads/${branch}`))) {
      const existing = await this.git(toplevel, ['rev-parse', '--verify', `refs/heads/${branch}`])
      if (existing !== resolvedCommit) {
        throw new Error('requested branch already exists at another commit')
      }
      await this.git(toplevel, ['worktree', 'add', cwd, branch])
    } else if (branch === undefined) {
      await this.git(toplevel, ['worktree', 'add', '--detach', cwd, resolvedCommit])
    } else {
      await this.git(toplevel, ['worktree', 'add', '-b', branch, cwd, resolvedCommit])
    }
    this.prepared.set(cwd, toplevel)
    return {
      cwd,
      commit: resolvedCommit,
      ...(branch === undefined ? {} : { branch }),
    }
  }

  async collect(request: WorkspaceResultRequest): Promise<readonly WorkerResultReference[]> {
    if (!directoryExists(request.checkout.cwd)) {
      throw new Error('checkout directory is missing')
    }
    const commit = await this.git(request.checkout.cwd, ['rev-parse', 'HEAD'])
    const references: WorkerResultReference[] = [{ kind: 'commit', value: commit }]
    if (request.checkout.branch !== undefined) {
      references.push({ kind: 'branch', value: request.checkout.branch })
    }
    return references
  }

  async cleanup(request: {
    readonly taskId: string
    readonly attemptId: string
    readonly cwd: string
  }): Promise<void> {
    const cwd = resolve(request.cwd)
    const toplevel = this.prepared.get(cwd)
    if (toplevel === undefined) {
      throw new Error('checkout was not prepared by this provider')
    }
    if (
      dirname(cwd) !== join(toplevel, WORKTREE_DIR) ||
      !cwd.endsWith(`${sep}${safeSegment(request.taskId)}-${safeSegment(request.attemptId)}`) ||
      !isWithin(toplevel, cwd)
    ) {
      throw new Error('checkout path does not match the requested attempt')
    }
    try {
      await this.git(toplevel, ['worktree', 'remove', '--force', cwd])
    } catch (error) {
      throw new Error(`worktree cleanup failed: ${messageOf(error)}`)
    }
    this.prepared.delete(cwd)
  }
}
