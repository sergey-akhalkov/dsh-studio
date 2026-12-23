import { type ChildProcess, execFile, spawn } from 'node:child_process'

/**
 * The bounded command seam for `git`, `gh`, and `openspec`. Arguments are
 * fixed and no shell is used, so a request-derived value can never become shell
 * syntax. Tests replace this seam instead of spawning.
 */

/** One completed command. A spawn failure is a non-zero exit, never a throw. */
export interface CommandResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  /** The runner killed the process at its time bound, so its outcome is unknown. */
  readonly timedOut?: boolean
  /**
   * The runner proved that no process was started, so the request never left
   * this host. Uncertain failures (timeouts, lost responses, non-zero exits)
   * must not set this.
   */
  readonly notDispatched?: boolean
}

/** Run one program with fixed arguments and no shell. */
export interface CommandRunner {
  run(
    command: string,
    args: readonly string[],
    options?: {
      readonly cwd?: string
      readonly env?: NodeJS.ProcessEnv
      readonly signal?: AbortSignal
      /** Override the runner's wall-clock bound for one call. */
      readonly timeoutMs?: number
    },
  ): Promise<CommandResult>
}

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 120_000
/** Publication gates such as `pnpm check` legitimately run longer than two minutes. */
export const DEPENDENCY_TIMEOUT_MS = 30 * 60_000
/**
 * Release preparation and the complete validation gate exceed the two-minute
 * default: full validation measured a 794 s test phase (1026.5 s for the whole
 * pass) at the configured pool. Thirty minutes covers the whole gate on a
 * loaded host while a genuinely hung command still fails.
 */
export const RELEASE_TIMEOUT_MS = 30 * 60_000

/**
 * Quote one argument for a Windows `cmd.exe /c` line. cmd re-parses the line,
 * so a name containing `&`, `|`, `<`, `>` or `^` would otherwise run as a
 * separate command; double quotes make every metacharacter literal.
 */
function windowsArgument(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

/**
 * Resolve one external CLI for `execFile`. A Windows CLI installed as a
 * `.cmd`/`.ps1` shim (`openspec`) cannot be spawned directly, so it runs
 * through `cmd.exe /c`; elsewhere the command is spawned as-is.
 */
export function commandInvocation(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  comspec: string | undefined = process.env.ComSpec,
): { readonly command: string; readonly args: string[] } {
  if (platform !== 'win32') return { command, args: [...args] }
  return {
    command: comspec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `${command} ${args.map(windowsArgument).join(' ')}`],
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function taskkill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    try {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () =>
        resolve(),
      )
    } catch {
      resolve()
    }
  })
}

async function killTree(pid: number, child: ChildProcess): Promise<void> {
  if (process.platform === 'win32') {
    // A stale Windows PID may be reused; never taskkill one after its root exited.
    if (child.exitCode !== null || child.signalCode !== null) return
    // shortcut: taskkill /T reaches descendants only while the root lives; move to
    // a Job Object if a command can detach or exit before its children.
    while (processExists(pid)) {
      await taskkill(pid)
      if (!processExists(pid)) return
      try {
        child.kill('SIGKILL')
      } catch {}
      await sleep(25)
    }
    return
  }
  const killGroup = (): void => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  }
  killGroup()
  while (processExists(-pid)) {
    killGroup()
    await sleep(25)
  }
}

/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export const defaultCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    if (options.signal?.aborted === true) {
      return Promise.resolve({ exitCode: 1, stdout: '', stderr: '' })
    }
    // A `cmd.exe /c` shim carries one pre-quoted command line; Node must pass
    // it verbatim or cmd receives the quotes as literal characters. Every other
    // program keeps Node's normal argument quoting.
    const windowsShim = process.platform === 'win32' && /(?:^|[\\/])cmd(?:\.exe)?$/iu.test(command)
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    return new Promise((resolve) => {
      const child = spawn(command, [...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(windowsShim ? { windowsVerbatimArguments: true } : {}),
        ...(process.platform === 'win32' ? {} : { detached: true }),
        windowsHide: true,
      })
      let stdout = ''
      let stderr = ''
      let stdoutBytes = 0
      let stderrBytes = 0
      let settled = false
      let terminating: 'timeout' | 'abort' | 'overflow' | undefined
      let timedOut = false
      let timer: NodeJS.Timeout | undefined

      const finish = (
        exitCode: number,
        extra: { readonly timedOut?: boolean; readonly notDispatched?: boolean } = {},
      ): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolve({
          exitCode,
          stdout,
          stderr,
          ...(extra.timedOut === true ? { timedOut: true } : {}),
          ...(extra.notDispatched === true ? { notDispatched: true } : {}),
        })
      }

      const terminate = (reason: 'timeout' | 'abort' | 'overflow'): void => {
        if (settled || terminating !== undefined) return
        terminating = reason
        if (reason === 'timeout') timedOut = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        options.signal?.removeEventListener('abort', onAbort)
        const pid = child.pid
        if (pid === undefined) {
          finish(1, { timedOut })
          return
        }
        // The root must stay alive until the tree kill starts, or its Windows children escape it.
        void killTree(pid, child).then(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          finish(1, { timedOut })
        })
      }

      const onAbort = (): void => {
        terminate('abort')
      }

      const appendOutput = (stream: 'stdout' | 'stderr', chunk: string): void => {
        if (terminating !== undefined || settled) return
        const length = Buffer.byteLength(chunk, 'utf8')
        const used = stream === 'stdout' ? stdoutBytes : stderrBytes
        if (used + length > MAX_OUTPUT_BYTES) {
          const remaining = Math.max(0, MAX_OUTPUT_BYTES - used)
          const truncated = Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8')
          if (stream === 'stdout') {
            stdout += truncated
            stdoutBytes += remaining
          } else {
            stderr += truncated
            stderrBytes += remaining
          }
          terminate('overflow')
          return
        }
        if (stream === 'stdout') {
          stdout += chunk
          stdoutBytes += length
        } else {
          stderr += chunk
          stderrBytes += length
        }
      }

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => appendOutput('stdout', chunk))
      child.stderr?.on('data', (chunk: string) => appendOutput('stderr', chunk))

      child.on('error', (error: NodeJS.ErrnoException & { readonly killed?: boolean }) => {
        if (terminating !== undefined || settled) return
        const syscall = (error as { readonly syscall?: unknown }).syscall
        // A spawn-syscall failure happens before the child exists; a numeric
        // exit, timeout, abort, or lost response never proves non-dispatch.
        const notDispatched =
          error.killed !== true &&
          typeof error.code === 'string' &&
          typeof syscall === 'string' &&
          /^spawn\b/u.test(syscall)
        finish(1, { notDispatched })
      })

      child.on('close', (code: number | null) => {
        if (terminating !== undefined) return
        finish(code ?? 1)
      })

      if (timeoutMs > 0) {
        timer = setTimeout(() => terminate('timeout'), timeoutMs)
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
    })
  },
}

/** Wrap a runner with a default wall-clock bound for long dependency work. */
export function withTimeout(runner: CommandRunner, timeoutMs: number): CommandRunner {
  return {
    run(command, args, options = {}) {
      return runner.run(command, args, { ...options, timeoutMs: options.timeoutMs ?? timeoutMs })
    },
  }
}

/** The dependency job's runner: long gates while preserving cancellation and ownership. */
export const dependencyCommandRunner: CommandRunner = withTimeout(
  defaultCommandRunner,
  DEPENDENCY_TIMEOUT_MS,
)

/** The release tool's runner: long preparation and full validation with abort and lock control. */
export const releaseCommandRunner: CommandRunner = withTimeout(
  defaultCommandRunner,
  RELEASE_TIMEOUT_MS,
)
