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
    },
  ): Promise<CommandResult>
}

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 120_000

/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export const defaultCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    return new Promise((resolve) => {
      execFile(
        command,
        [...args],
        {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options.env === undefined ? {} : { env: options.env }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          windowsHide: true,
          maxBuffer: MAX_OUTPUT_BYTES,
          timeout: TIMEOUT_MS,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
          resolve({
            exitCode: code,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
          })
        },
      )
    })
  },
}
