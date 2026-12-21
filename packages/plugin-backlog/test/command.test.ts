import { describe, expect, it } from 'vitest'
import { defaultCommandRunner } from '../src/host/command.ts'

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
})
