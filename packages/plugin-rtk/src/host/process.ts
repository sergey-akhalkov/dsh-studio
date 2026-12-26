import { spawn } from 'node:child_process'

/** Result of one bounded, non-interactive child-process run. */
export interface ProcessResult {
  exitCode: number | null
  stdout: Buffer
  stderr: Buffer
  timedOut: boolean
  overflowed: boolean
  error?: Error
}

export interface ProcessOptions {
  input?: string
  timeoutMs: number
  maxOutputBytes?: number
  signal?: AbortSignal
  env?: Readonly<Record<string, string>>
  /** Grace after the normal kill request before the forced kill and settlement deadline. */
  killGraceMs?: number
}

const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const DEFAULT_KILL_GRACE_MS = 500

/**
 * Run an executable directly, without a shell. Output and lifetime are bounded;
 * a failed launch, timeout, overflow, or abort settles as data even when the
 * child ignores the normal termination signal.
 */
export function runProcess(
  executable: string,
  args: readonly string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        exitCode: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        timedOut: false,
        overflowed: false,
        error: new Error('process run aborted'),
      })
      return
    }

    const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let outputBytes = 0
    let timedOut = false
    let overflowed = false
    let aborted = false
    let terminating = false
    let settled = false
    let timer: NodeJS.Timeout | undefined
    let forceTimer: NodeJS.Timeout | undefined
    let child: ReturnType<typeof spawn>

    const finish = (result: ProcessResult): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (forceTimer !== undefined) clearTimeout(forceTimer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const killChild = (signal?: NodeJS.Signals): void => {
      try {
        child.kill(signal)
      } catch {
        // The process may already have settled; the close event or deadline finishes the run.
      }
    }

    const failure = (): Error | undefined => {
      if (timedOut) return new Error('process timed out')
      if (overflowed) return new Error('process output limit exceeded')
      if (aborted) return new Error('process run aborted')
      return undefined
    }

    const terminate = (): void => {
      if (terminating || settled) return
      terminating = true
      killChild()
      forceTimer = setTimeout(() => {
        killChild('SIGKILL')
        child.unref()
        const error = failure()
        finish({
          exitCode: null,
          stdout: Buffer.concat(stdout),
          stderr: Buffer.concat(stderr),
          timedOut,
          overflowed,
          ...(error === undefined ? {} : { error }),
        })
      }, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS)
      forceTimer.unref()
    }

    const onAbort = (): void => {
      aborted = true
      terminate()
    }

    try {
      child = spawn(executable, [...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: options.env === undefined ? process.env : { ...process.env, ...options.env },
      })
    } catch (error: unknown) {
      resolve({
        exitCode: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        timedOut: false,
        overflowed: false,
        error: error instanceof Error ? error : new Error(String(error)),
      })
      return
    }

    const collect = (chunks: Buffer[], chunk: Buffer): void => {
      outputBytes += chunk.length
      if (outputBytes > maxOutputBytes) {
        overflowed = true
        terminate()
        return
      }
      chunks.push(chunk)
    }

    child.stdout?.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr?.on('data', (chunk: Buffer) => collect(stderr, chunk))
    child.stdin?.on('error', () => {
      // EPIPE after an early exit is reported by the close event, not here.
    })
    child.on('error', (error) => {
      finish({
        exitCode: null,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        timedOut,
        overflowed,
        error,
      })
    })
    child.on('close', (exitCode) => {
      const error = failure()
      finish({
        exitCode,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        timedOut,
        overflowed,
        ...(error === undefined ? {} : { error }),
      })
    })

    options.signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, options.timeoutMs)
    timer.unref()
    child.stdin?.end(options.input ?? '')
  })
}
