import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import type { Readable } from 'node:stream'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  HARD_CAPTURE_BYTES,
  MAX_TIMEOUT_MS,
  type ResolvedTodConfig,
  type TodCredentialsProvider,
} from './config.js'
import { redactSecrets } from './redact.js'
import type { ExecutableInfo, TodRunOutput, TodRunSandbox } from './types.js'
import { TodError } from './types.js'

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

export interface TodExecutorOptions {
  config: ResolvedTodConfig
  lifecycleSignal: AbortSignal
  subprocess: () => SubprocessServiceLike | undefined
  /** Read the current owner-saved OneDev connection overrides at each call. */
  credentials?: TodCredentialsProvider
  sandboxPolicy?: () => SandboxPolicyServiceLike | undefined
  sandbox?: () => SandboxServiceLike | undefined
  workingDirectory?: () => WorkingDirectoryServiceLike | undefined
  now?: () => number
}

export interface TodExecuteOptions {
  cwd?: string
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
    throw new TodError(
      `${name} must be a positive integer no greater than ${maximum}`,
      'TOD_INVALID_ARGUMENT',
    )
  return selected
}

function cancellationError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * Runs fixed tod argv through DSH's managed subprocess and file-effect policy.
 * It keeps a head prefix within one combined capture cap, drains excess output,
 * enforces its own deadline, and never retries an uncertain mutation.
 */
export class TodExecutor {
  readonly #options: TodExecutorOptions
  readonly #now: () => number

  constructor(options: TodExecutorOptions) {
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
      throw new TodError(
        'this OneDev CLI call requires an invoking Agent session with an absolute workspace directory',
        'TOD_INVALID_ARGUMENT',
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
      throw new TodError(
        `working directory is not an accessible directory: ${requested ?? base}`,
        'TOD_INVALID_ARGUMENT',
      )
    }
  }

  async #environment(): Promise<NodeJS.ProcessEnv> {
    const env: NodeJS.ProcessEnv = {
      PAGER: 'cat',
      GIT_PAGER: 'cat',
      GIT_TERMINAL_PROMPT: '0',
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
      NO_COLOR: '1',
      CLICOLOR: '0',
      XDG_CONFIG_HOME: resolvePath(homedir(), '.config'),
    }
    // tod checks variable presence, so inherited OneDev overrides must be
    // removed rather than assigned an empty string.
    for (const key of Object.keys(process.env)) if (/^ONEDEV_/iu.test(key)) env[key] = undefined
    const credentials = (await this.#options.credentials?.()) ?? {}
    if (credentials.serverUrl !== undefined) env.ONEDEV_SERVER_URL = credentials.serverUrl
    if (credentials.accessToken !== undefined) env.ONEDEV_ACCESS_TOKEN = credentials.accessToken
    if (credentials.trustCertsFile !== undefined)
      env.ONEDEV_TRUST_CERTS_FILE = credentials.trustCertsFile
    return env
  }

  async execute(
    exec: ToolExecution,
    executable: ExecutableInfo,
    args: readonly string[],
    options: TodExecuteOptions = {},
  ): Promise<TodRunOutput> {
    if (this.#options.lifecycleSignal.aborted)
      throw new TodError('onedev-cli plugin is disposed', 'TOD_RUNTIME')
    if (args.length === 0 || args.some((arg) => arg.includes('\0')))
      throw new TodError(
        'tod command requires a non-empty argv without NUL bytes',
        'TOD_INVALID_ARGUMENT',
      )
    if (args[0]?.length === 0)
      throw new TodError('tod command name must not be empty', 'TOD_INVALID_ARGUMENT')
    if (exec.signal.aborted) throw cancellationError('OneDev CLI call cancelled')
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
      throw new TodError('onedev-cli plugin is disposed', 'TOD_RUNTIME')
    if (exec.signal.aborted) throw cancellationError('OneDev CLI call cancelled')
    const subprocess = this.#options.subprocess()
    if (subprocess === undefined)
      throw new TodError(
        'DSH subprocess service is unavailable; refusing to run OneDev CLI',
        'TOD_RUNTIME',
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
      abortFrom('cancel', new Error('OneDev CLI plugin disposed'))
    exec.signal.addEventListener('abort', onExecAbort, { once: true })
    this.#options.lifecycleSignal.addEventListener('abort', onLifecycleAbort, { once: true })
    const timer = setTimeout(
      () => abortFrom('timeout', new Error(`tod timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    timer.unref()

    const started = this.#now()
    let handle: SubprocessHandleLike | undefined
    let spawnError: unknown
    let secrets: readonly string[] = []
    try {
      const childEnv = await this.#environment()
      const launchToken = childEnv.ONEDEV_ACCESS_TOKEN
      secrets = launchToken === undefined ? [] : [launchToken]
      let argv: string[] = [executable.path, ...args]
      let sandbox: TodRunSandbox = { mode: 'unconfined', applied: false }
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
            throw new TodError(
              `DSH file policy requires "${policy.mode}" confinement, but no sandbox provider is available; refusing to run unconfined`,
              'TOD_CONFINEMENT_UNAVAILABLE',
            )
          let confined: { argv: string[]; enforcement: string }
          try {
            confined = await sandboxService.confine(argv, policy, controller.signal)
          } catch (error: unknown) {
            if (controller.signal.aborted)
              throw cancellationError('OneDev CLI confinement cancelled')
            throw new TodError(
              `cannot enforce DSH "${policy.mode}" file policy for OneDev CLI: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`,
              'TOD_CONFINEMENT_UNAVAILABLE',
            )
          }
          argv = confined.argv
          sandbox = { mode: policy.mode, enforcement: confined.enforcement, applied: true }
        }
      }
      if (controller.signal.aborted) throw cancellationError('OneDev CLI call cancelled')
      handle = subprocess.spawn({
        argv,
        cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2000,
        signal: controller.signal,
        env: childEnv,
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
      const stdout = redactSecrets(returnedStdout.toString('utf8'), secrets)
      const stderr = redactSecrets(returnedStderr.toString('utf8'), secrets)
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
      if (error instanceof TodError) throw error
      if (controller.signal.aborted && !timedOut)
        throw cancellationError('OneDev CLI call cancelled')
      throw new TodError(
        `failed to run OneDev CLI: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`,
        'TOD_RUNTIME',
      )
    } finally {
      clearTimeout(timer)
      exec.signal.removeEventListener('abort', onExecAbort)
      this.#options.lifecycleSignal.removeEventListener('abort', onLifecycleAbort)
    }
  }
}
