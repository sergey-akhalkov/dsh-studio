import { describe, expect, it, vi } from 'vitest'
import {
  DEPENDENCY_TIMEOUT_MS,
  defaultCommandRunner,
  dependencyCommandRunner,
  RELEASE_TIMEOUT_MS,
  releaseCommandRunner,
  withTimeout,
} from '../src/host/command.ts'

describe('default command runner dispatch proof', () => {
  it('marks a pre-spawn ENOENT failure as notDispatched but never a spawned exit or abort', async () => {
    const missing = await defaultCommandRunner.run('dsh-studio-no-such-command-xyz', [])
    expect(missing.exitCode).toBe(1)
    expect(missing.notDispatched).toBe(true)

    const exited = await defaultCommandRunner.run(process.execPath, ['-e', 'process.exit(3)'])
    expect(exited.exitCode).toBe(3)
    expect(exited.notDispatched).toBeUndefined()

    const abort = new AbortController()
    abort.abort()
    const aborted = await defaultCommandRunner.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 5000)'],
      { signal: abort.signal },
    )
    expect(aborted.exitCode).toBe(1)
    expect(aborted.notDispatched).toBeUndefined()
  })

  it('gives dependency publication commands a long bound while preserving cancellation', async () => {
    const calls: Array<Parameters<typeof defaultCommandRunner.run>[2]> = []
    const wrapped = withTimeout(
      {
        run(_command, _args, options) {
          calls.push(options)
          return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        },
      },
      DEPENDENCY_TIMEOUT_MS,
    )
    const signal = new AbortController().signal
    await wrapped.run('pnpm', ['check'], { cwd: '.', signal })
    expect(DEPENDENCY_TIMEOUT_MS).toBeGreaterThan(600_000)
    expect(calls[0]?.timeoutMs).toBe(DEPENDENCY_TIMEOUT_MS)
    expect(calls[0]?.signal).toBe(signal)
    expect(dependencyCommandRunner).toBeDefined()

    await wrapped.run('pnpm', ['check'], { signal, timeoutMs: 1234 })
    expect(calls[1]?.timeoutMs).toBe(1234)

    const timedOut = await defaultCommandRunner.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 5000)'],
      { timeoutMs: 100 },
    )
    expect(timedOut.timedOut).toBe(true)
    const fast = await defaultCommandRunner.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 50)'],
      { timeoutMs: 2000 },
    )
    expect(fast.exitCode).toBe(0)
  })

  it('lets a successful publication check run longer than 120 seconds', async () => {
    vi.useFakeTimers()
    try {
      const slow = withTimeout(
        {
          run(_command, _args, options) {
            return new Promise((resolve) => {
              const finish = setTimeout(
                () => resolve({ exitCode: 0, stdout: 'ok', stderr: '' }),
                600_000,
              )
              if (options?.timeoutMs !== undefined) {
                setTimeout(() => {
                  clearTimeout(finish)
                  resolve({ exitCode: 1, stdout: '', stderr: 'timed out' })
                }, options.timeoutMs)
              }
            })
          },
        },
        DEPENDENCY_TIMEOUT_MS,
      )
      const pending = slow.run('pnpm', ['check'])
      await vi.advanceTimersByTimeAsync(600_000)
      await expect(pending).resolves.toMatchObject({ exitCode: 0, stdout: 'ok' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives release preparation and full validation a long bound while still failing a hung process', async () => {
    const calls: Array<Parameters<typeof defaultCommandRunner.run>[2]> = []
    const wrapped = withTimeout(
      {
        run(_command, _args, options) {
          calls.push(options)
          return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        },
      },
      RELEASE_TIMEOUT_MS,
    )
    const signal = new AbortController().signal
    await wrapped.run('pnpm', ['run', 'validate'], { cwd: '.', signal })
    expect(RELEASE_TIMEOUT_MS).toBeGreaterThan(800_000)
    expect(calls[0]?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
    expect(calls[0]?.signal).toBe(signal)
    expect(releaseCommandRunner).toBeDefined()
    const hung = await withTimeout(defaultCommandRunner, 100).run(process.execPath, [
      '-e',
      'setTimeout(() => {}, 5000)',
    ])
    expect(hung.timedOut).toBe(true)
    expect(hung.exitCode).not.toBe(0)
  })
})
