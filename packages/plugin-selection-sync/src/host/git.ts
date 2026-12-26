import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** A Git invocation whose stdout exceeded the bounded buffer. */
export class GitOutputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitOutputError'
  }
}

/** A Git invocation exited non-zero, timed out, or could not start. */
export class GitCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(message)
    this.name = 'GitCommandError'
  }
}

interface GitOptions {
  readonly input?: string
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

const REPOSITORY_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
])
const MAX_OUTPUT_BYTES = 128 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

function environment(extra: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
  }
  for (const key of Object.keys(env)) {
    if (REPOSITORY_ENV.has(key.toUpperCase())) delete env[key]
  }
  return { ...env, ...extra }
}

/**
 * Run one Git command without a shell. Stdout and stderr are each capped;
 * credentials or a stalled remote cannot make the Desktop Host wait forever.
 */
export function runGit(
  args: readonly string[],
  cwd: string,
  options: GitOptions = {},
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('git', ['--no-optional-locks', ...args], {
      cwd,
      env: environment(options.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    let timedOut = false
    const finish = (error: Error | undefined, value?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error !== undefined) reject(error)
      else resolve(value ?? '')
    }
    const kill = (): void => {
      if (!child.killed) child.kill()
    }
    const onAbort = (): void => {
      kill()
      finish(new GitCommandError('git aborted', null, '', ''))
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted === true) {
      onAbort()
      return
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        kill()
        finish(
          new GitOutputError(
            `git ${args[0] ?? 'command'} produced more than ${MAX_OUTPUT_BYTES} bytes`,
          ),
        )
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_OUTPUT_BYTES) return
      const room = MAX_OUTPUT_BYTES - stderrBytes
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk
      stderr.push(kept)
      stderrBytes += kept.length
    })
    child.on('error', (error) => {
      finish(
        new GitCommandError(
          `git ${args[0] ?? 'command'} could not start: ${error.message}`,
          null,
          '',
          '',
        ),
      )
    })
    child.on('close', (code) => {
      const out = Buffer.concat(stdout).toString('utf8')
      const err = Buffer.concat(stderr).toString('utf8')
      if (code === 0 && !timedOut) {
        finish(undefined, out)
        return
      }
      const detail = (err.trim() || out.trim()).replace(/\s+/gu, ' ').slice(0, 500)
      const reason = timedOut ? 'timed out' : `exited ${String(code ?? 'without a status')}`
      finish(
        new GitCommandError(
          `git ${args[0] ?? 'command'} ${reason}${detail === '' ? '' : `: ${detail}`}`,
          code,
          out,
          err,
        ),
      )
    })
    if (options.input !== undefined) child.stdin.end(options.input)
    else child.stdin.end()
  })
}

/** Validate and normalize the repository-relative path of the tracked snapshot. */
export function normalizeStateFile(input: string | undefined, profileName: string): string {
  const value = (input ?? `profiles/${profileName}.plugins.json`).replaceAll('\\', '/')
  if (value === '' || value.startsWith('/') || /^[A-Za-z]:/u.test(value)) {
    throw new Error('stateFile must be a relative repository path')
  }
  const parts = value.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('stateFile must not contain empty, "." or ".." path segments')
  }
  if (parts[0] === '.git') throw new Error('stateFile must not point inside .git')
  return parts.join('/')
}

/** Target and content of one selection publication. */
export interface PublishOptions {
  readonly repository: string
  readonly remote: string
  readonly branch: string
  readonly stateFile: string
  readonly profile: string
  readonly content: string
  readonly signal?: AbortSignal
  readonly attempts?: number
  readonly timeoutMs?: number
}

/** Outcome of one publication attempt series. */
export interface PublishResult {
  readonly status: 'unchanged' | 'pushed'
  readonly commit: string
}

function trimmed(result: string): string {
  return result.trim()
}

function isPushRejection(error: unknown): boolean {
  if (!(error instanceof GitCommandError)) return false
  return /non-fast-forward|fetch first|rejected|failed to push some refs|stale info/iu.test(
    `${error.stdout}\n${error.stderr}\n${error.message}`,
  )
}

/**
 * Commit the snapshot on the latest remote branch tip through Git plumbing
 * and push it without touching any working tree or local branch. A rejected
 * push is retried from the newly fetched tip, so concurrent pushes to main
 * are preserved rather than overwritten.
 * @param options - repository, remote target, snapshot content, and cancellation.
 * @returns whether the remote already held the snapshot or a new commit was pushed.
 */
export async function publishSelection(options: PublishOptions): Promise<PublishResult> {
  const attempts = Math.max(1, options.attempts ?? 3)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const runOptions: GitOptions = {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    timeoutMs,
  }
  let lastRejection: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await runGit(
      ['fetch', '--no-tags', '--quiet', options.remote, `refs/heads/${options.branch}`],
      options.repository,
      runOptions,
    )
    const base = trimmed(
      await runGit(['rev-parse', 'FETCH_HEAD^{commit}'], options.repository, runOptions),
    )
    let existing: string | undefined
    try {
      existing = await runGit(
        ['show', `${base}:${options.stateFile}`],
        options.repository,
        runOptions,
      )
    } catch (error) {
      if (!(error instanceof GitCommandError) || error.exitCode !== 128) throw error
    }
    if (existing === options.content) return { status: 'unchanged', commit: base }

    const blob = trimmed(
      await runGit(['hash-object', '-w', '--stdin'], options.repository, {
        ...runOptions,
        input: options.content,
      }),
    )
    const indexFile = join(tmpdir(), `dsh-studio-selection-sync-${randomUUID()}.index`)
    let tree: string
    try {
      const indexOptions: GitOptions = { ...runOptions, env: { GIT_INDEX_FILE: indexFile } }
      await runGit(['read-tree', base], options.repository, indexOptions)
      await runGit(
        ['update-index', '--add', '--cacheinfo', `100644,${blob},${options.stateFile}`],
        options.repository,
        indexOptions,
      )
      tree = trimmed(await runGit(['write-tree'], options.repository, indexOptions))
    } finally {
      await rm(indexFile, { force: true })
    }
    const message = `chore(profile): sync ${options.profile} plugin selection`
    const commit = trimmed(
      await runGit(
        ['commit-tree', tree, '-p', base, '-m', message],
        options.repository,
        runOptions,
      ),
    )
    try {
      await runGit(
        ['push', '--porcelain', options.remote, `${commit}:refs/heads/${options.branch}`],
        options.repository,
        runOptions,
      )
      return { status: 'pushed', commit }
    } catch (error) {
      if (!isPushRejection(error)) throw error
      lastRejection = error
    }
  }
  throw lastRejection instanceof Error ? lastRejection : new Error('selection push was rejected')
}
