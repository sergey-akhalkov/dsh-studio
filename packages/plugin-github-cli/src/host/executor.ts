import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import type { Readable } from 'node:stream'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  HARD_CAPTURE_BYTES,
  MAX_TIMEOUT_MS,
  type ResolvedGhConfig,
} from './config.js'
import { redactSecrets } from './redact.js'
import type { ExecutableInfo, GhRunOutput, GhRunSandbox } from './types.js'
import { GhError } from './types.js'

interface SubprocessOutcome {
  exitCode: number | null
  signal: string | null
}

interface SubprocessHandleLike {
  readonly stdout?: Readable | null
  readonly stderr?: Readable | null
  readonly done: Promise<SubprocessOutcome>
  terminate(): void
  waitForExit?(signal?: AbortSignal): Promise<boolean>
}

export interface SubprocessServiceLike {
  spawn(spec: {
    argv: readonly string[]
    cwd: string
    stdio: { stdin: 'ignore'; stdout: 'pipe'; stderr: 'pipe' }
    graceMs: number
    signal?: AbortSignal
    env?: NodeJS.ProcessEnv
  }): SubprocessHandleLike
}

interface ConfinementPolicy {
  mode: string
  workspaceRoot: string
  additionalWritableRoots?: readonly string[]
  sessionId?: unknown
}

export interface SandboxPolicyServiceLike {
  resolve(request: { session?: unknown; parent?: symbol }): ConfinementPolicy
}

export interface SandboxServiceLike {
  confine(
    argv: readonly string[],
    policy: ConfinementPolicy,
    signal?: AbortSignal,
  ): Promise<{ argv: string[]; enforcement: string }>
}

export interface WorkingDirectoryServiceLike {
  get(session: unknown): string
}

export interface GhExecutorOptions {
  config: ResolvedGhConfig
  lifecycleSignal: AbortSignal
  subprocess: () => SubprocessServiceLike | undefined
  sandboxPolicy?: () => SandboxPolicyServiceLike | undefined
  sandbox?: () => SandboxServiceLike | undefined
  workingDirectory?: () => WorkingDirectoryServiceLike | undefined
  now?: () => number
}

export interface GhExecuteOptions {
  cwd?: string
  hostname?: string
  repo?: string
  timeoutMs?: number
  maxOutputBytes?: number
  allowProcessFallbackCwd?: boolean
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const selected = value ?? fallback
  if (!Number.isInteger(selected) || selected <= 0 || selected > maximum)
    throw new GhError(
      `${name} must be a positive integer no greater than ${maximum}`,
      'GH_INVALID_ARGUMENT',
    )
  return selected
}

function cancellationError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * Runs fixed gh argv through DSH's managed subprocess and file-effect policy.
 * It keeps a head prefix within one combined capture cap, drains excess output,
 * enforces its own deadline, and never retries an uncertain mutation.
 */
export class GhExecutor {
  readonly #options: GhExecutorOptions
  readonly #now: () => number

  constructor(options: GhExecutorOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  /** Resolve the invoking session workspace and optional relative cwd. */
  async resolveCwd(
    exec: ToolExecution,
    requested?: string,
    allowProcessFallback = false,
  ): Promise<string> {
    const session = exec.agent?.session
    let base: string | undefined
    if (session !== undefined) {
      base = this.#options.workingDirectory?.()?.get(session) ?? session.header.cwd
    }
    if (base === undefined && allowProcessFallback) base = process.cwd()
    if (base === undefined || !isAbsolute(base))
      throw new GhError(
        'this GitHub CLI call requires an invoking Agent session with an absolute workspace directory',
        'GH_INVALID_ARGUMENT',
      )
    const candidate =
      requested === undefined
        ? base
        : isAbsolute(requested)
          ? requested
          : resolvePath(base, requested)
    try {
      const canonical = await realpath(candidate)
      const info = await stat(canonical)
      if (!info.isDirectory()) throw new Error('not a directory')
      return canonical
    } catch {
      throw new GhError(
        `working directory is not an accessible directory: ${requested ?? base}`,
        'GH_INVALID_ARGUMENT',
      )
    }
  }

  #environment(hostname?: string, repo?: string): NodeJS.ProcessEnv {
    return {
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      GH_ENTERPRISE_TOKEN: undefined,
      GITHUB_ENTERPRISE_TOKEN: undefined,
      GH_DEBUG: undefined,
      GH_HOST: hostname,
      GH_REPO: repo,
      GH_PROMPT_DISABLED: '1',
      GH_PAGER: 'cat',
      PAGER: 'cat',
      NO_COLOR: '1',
      CLICOLOR: '0',
      GH_FORCE_TTY: '0',
      GH_NO_UPDATE_NOTIFIER: '1',
    }
  }

  async execute(
    exec: ToolExecution,
    executable: ExecutableInfo,
    args: readonly string[],
    options: GhExecuteOptions = {},
  ): Promise<GhRunOutput> {
    if (this.#options.lifecycleSignal.aborted)
      throw new GhError('github-cli plugin is disposed', 'GH_RUNTIME')
    if (args.length === 0 || args.some((arg) => arg.includes('\0')))
      throw new GhError(
        'gh command requires a non-empty argv without NUL bytes',
        'GH_INVALID_ARGUMENT',
      )
    if (args.some((arg) => !arg.startsWith('-') && arg.length === 0 && arg === args[0]))
      throw new GhError('gh command name must not be empty', 'GH_INVALID_ARGUMENT')
    if (exec.signal.aborted) throw cancellationError('GitHub CLI call cancelled')
    const timeoutMs = boundedInteger(
      options.timeoutMs,
      this.#options.config.timeoutMs || DEFAULT_TIMEOUT_MS,
      MAX_TIMEOUT_MS,
      'timeoutMs',
    )
    const maxOutputBytes = boundedInteger(
      options.maxOutputBytes,
      this.#options.config.maxOutputBytes || DEFAULT_MAX_OUTPUT_BYTES,
      HARD_CAPTURE_BYTES,
      'maxOutputBytes',
    )
    const cwd = await this.resolveCwd(exec, options.cwd, options.allowProcessFallbackCwd === true)
    if (this.#options.lifecycleSignal.aborted)
      throw new GhError('github-cli plugin is disposed', 'GH_RUNTIME')
    if (exec.signal.aborted) throw cancellationError('GitHub CLI call cancelled')
    const subprocess = this.#options.subprocess()
    if (subprocess === undefined)
      throw new GhError(
        'DSH subprocess service is unavailable; refusing to run GitHub CLI',
        'GH_RUNTIME',
      )

    const controller = new AbortController()
    let timedOut = false
    let cancelled = false
    const abortFrom = (kind: 'timeout' | 'cancel', reason: unknown): void => {
      if (controller.signal.aborted) return
      if (kind === 'timeout') timedOut = true
      else cancelled = true
      controller.abort(reason)
    }
    const onExecAbort = (): void => abortFrom('cancel', exec.signal.reason)
    const onLifecycleAbort = (): void =>
      abortFrom('cancel', new Error('GitHub CLI plugin disposed'))
    exec.signal.addEventListener('abort', onExecAbort, { once: true })
    this.#options.lifecycleSignal.addEventListener('abort', onLifecycleAbort, { once: true })
    const timer = setTimeout(
      () => abortFrom('timeout', new Error(`gh timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    timer.unref()

    const started = this.#now()
    let handle: SubprocessHandleLike | undefined
    let spawnError: unknown
    try {
      let argv: string[] = [executable.path, ...args]
      let sandbox: GhRunSandbox = { mode: 'unconfined', applied: false }
      const policyService = this.#options.sandboxPolicy?.()
      if (policyService !== undefined) {
        const policy = policyService.resolve({
          ...(exec.agent?.session === undefined ? {} : { session: exec.agent.session }),
          ...(exec.parent === undefined ? {} : { parent: exec.parent.token }),
        })
        if (policy.mode === 'danger-full-access') {
          sandbox = { mode: policy.mode, applied: false }
        } else {
          const sandboxService = this.#options.sandbox?.()
          if (sandboxService === undefined)
            throw new GhError(
              `DSH file policy requires "${policy.mode}" confinement, but no sandbox provider is available; refusing to run unconfined`,
              'GH_CONFINEMENT_UNAVAILABLE',
            )
          let confined: { argv: string[]; enforcement: string }
          try {
            confined = await sandboxService.confine(argv, policy, controller.signal)
          } catch (error: unknown) {
            if (controller.signal.aborted)
              throw cancellationError('GitHub CLI confinement cancelled')
            throw new GhError(
              `cannot enforce DSH "${policy.mode}" file policy for GitHub CLI: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
              'GH_CONFINEMENT_UNAVAILABLE',
            )
          }
          argv = confined.argv
          sandbox = { mode: policy.mode, enforcement: confined.enforcement, applied: true }
        }
      }
      if (controller.signal.aborted) throw cancellationError('GitHub CLI call cancelled')
      handle = subprocess.spawn({
        argv,
        cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2000,
        signal: controller.signal,
        env: this.#environment(options.hostname, options.repo),
      })

      const observed = { stdout: 0, stderr: 0 }
      const captured = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] }
      let remaining = HARD_CAPTURE_BYTES
      const collect = (stream: 'stdout' | 'stderr', chunk: Uint8Array): void => {
        observed[stream] += chunk.byteLength
        if (remaining <= 0) return
        const bytes = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining)
        captured[stream].push(bytes)
        remaining -= bytes.byteLength
      }
      const drain = (
        stream: Readable | null | undefined,
        name: 'stdout' | 'stderr',
      ): Promise<void> =>
        new Promise((resolveDrain) => {
          if (stream === null || stream === undefined) {
            resolveDrain()
            return
          }
          let settled = false
          const done = (): void => {
            if (settled) return
            settled = true
            resolveDrain()
          }
          stream.on('data', (chunk: Buffer | string) => {
            collect(name, typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          })
          stream.once('end', done)
          stream.once('close', done)
          stream.once('error', done)
        })
      const streams = Promise.all([drain(handle.stdout, 'stdout'), drain(handle.stderr, 'stderr')])
      let outcome: SubprocessOutcome
      try {
        outcome = await handle.done
      } catch (error: unknown) {
        if (!controller.signal.aborted) spawnError = error
        outcome = { exitCode: null, signal: null }
      }
      await Promise.race([
        streams,
        new Promise<void>((resolveWait) => {
          const fallback = setTimeout(resolveWait, 1000)
          fallback.unref()
        }),
      ])
      if (timedOut || cancelled) {
        await Promise.race([
          handle.waitForExit?.(AbortSignal.timeout(2000)).catch(() => false) ??
            Promise.resolve(true),
          new Promise<void>((resolveWait) => {
            const fallback = setTimeout(resolveWait, 2000)
            fallback.unref()
          }),
        ])
      }
      if (spawnError !== undefined) throw spawnError

      const rawStdout = Buffer.concat(captured.stdout)
      const rawStderr = Buffer.concat(captured.stderr)
      const stdoutTake = Math.min(rawStdout.byteLength, maxOutputBytes)
      const stderrTake = Math.min(rawStderr.byteLength, maxOutputBytes - stdoutTake)
      const returnedStdout = rawStdout.subarray(0, stdoutTake)
      const returnedStderr = rawStderr.subarray(0, stderrTake)
      const stdout = redactSecrets(returnedStdout.toString('utf8'))
      const stderr = redactSecrets(returnedStderr.toString('utf8'))
      return {
        exitCode: outcome.exitCode,
        signal: outcome.signal ?? null,
        stdout,
        stderr,
        stdoutBytes: observed.stdout,
        stderrBytes: observed.stderr,
        stdoutReturnedBytes: Buffer.byteLength(stdout),
        stderrReturnedBytes: Buffer.byteLength(stderr),
        stdoutTruncated: stdoutTake < observed.stdout,
        stderrTruncated: stderrTake < observed.stderr,
        durationMs: Math.max(0, this.#now() - started),
        timedOut,
        cancelled,
        executable,
        cwd,
        sandbox,
      }
    } catch (error: unknown) {
      if (error instanceof GhError) throw error
      if (controller.signal.aborted && !timedOut)
        throw cancellationError('GitHub CLI call cancelled')
      throw new GhError(
        `failed to run GitHub CLI: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
        'GH_RUNTIME',
      )
    } finally {
      clearTimeout(timer)
      exec.signal.removeEventListener('abort', onExecAbort)
      this.#options.lifecycleSignal.removeEventListener('abort', onLifecycleAbort)
    }
  }
}
