import { execFile } from 'node:child_process'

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

/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export const defaultCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    // A `cmd.exe /c` shim carries one pre-quoted command line; Node must pass
    // it verbatim or cmd receives the quotes as literal characters. Every other
    // program keeps Node's normal argument quoting.
    const windowsShim = process.platform === 'win32' && /(?:^|[\\/])cmd(?:\.exe)?$/iu.test(command)
    return new Promise((resolve) => {
      execFile(
        command,
        [...args],
        {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options.env === undefined ? {} : { env: options.env }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(windowsShim ? { windowsVerbatimArguments: true } : {}),
          windowsHide: true,
          maxBuffer: MAX_OUTPUT_BYTES,
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
          const syscall =
            error === null ? undefined : (error as { readonly syscall?: unknown }).syscall
          // A spawn-syscall failure happens before the child exists; a numeric
          // exit, timeout, abort, or lost response never proves non-dispatch.
          const notDispatched =
            error !== null &&
            error.killed !== true &&
            typeof error.code === 'string' &&
            typeof syscall === 'string' &&
            /^spawn\b/u.test(syscall)
          resolve({
            exitCode: code,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
            ...(error !== null && error.killed === true ? { timedOut: true } : {}),
            ...(notDispatched ? { notDispatched: true } : {}),
          })
        },
      )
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
