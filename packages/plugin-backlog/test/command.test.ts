import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  commandInvocation,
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

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function recordedPids(files: readonly string[]): Promise<number[]> {
  const pids: number[] = []
  for (const file of files) {
    try {
      const pid = Number(await readFile(file, 'utf8'))
      if (Number.isInteger(pid) && pid > 0) pids.push(pid)
    } catch {}
  }
  return pids
}

async function waitForPids(files: readonly string[], timeoutMs: number): Promise<number[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const pids = await recordedPids(files)
    if (pids.length === files.length) return pids
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${files.join(', ')}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function killLeftovers(pids: readonly number[]): void {
  for (const pid of new Set(pids)) {
    if (!pidAlive(pid)) continue
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      continue
    }
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

const treeScript = [
  "const { spawn } = require('node:child_process')",
  "const fs = require('node:fs')",
  'const [childScript, parentFile, childFile] = process.argv.slice(2)',
  'fs.writeFileSync(parentFile, String(process.pid))',
  "spawn(process.execPath, [childScript, childFile], { stdio: 'ignore', windowsHide: true })",
  'setInterval(() => {}, 1000)',
].join('\n')

const grandchildScript = [
  "const fs = require('node:fs')",
  'fs.writeFileSync(process.argv[2], String(process.pid))',
  'setInterval(() => {}, 1000)',
].join('\n')

describe('default command runner process trees', () => {
  it('preserves stdout, stderr and a non-zero exit code', async () => {
    const result = await defaultCommandRunner.run(process.execPath, [
      '-e',
      "process.stdout.write('out'); process.stderr.write('err'); process.exit(7)",
    ])
    expect(result).toEqual({ exitCode: 7, stdout: 'out', stderr: 'err' })
  })

  it('kills a real long-lived process tree before returning timedOut', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-command-tree-'))
    const tree = join(root, 'tree.cjs')
    const grandchild = join(root, 'grandchild.cjs')
    const parentFile = join(root, 'timeout-parent.pid')
    const childFile = join(root, 'timeout-child.pid')
    await writeFile(tree, treeScript)
    await writeFile(grandchild, grandchildScript)
    let pending: Promise<unknown> | undefined
    let pids: number[] = []
    try {
      const invocation = commandInvocation(process.execPath, [
        tree,
        grandchild,
        parentFile,
        childFile,
      ])
      pending = defaultCommandRunner.run(invocation.command, invocation.args, { timeoutMs: 2500 })
      pids = await waitForPids([parentFile, childFile], 10_000)
      expect(pidAlive(pids[0] as number)).toBe(true)
      expect(pidAlive(pids[1] as number)).toBe(true)
      const result = (await pending) as Awaited<ReturnType<typeof defaultCommandRunner.run>>
      expect(result.timedOut).toBe(true)
      expect(result.exitCode).not.toBe(0)
      expect(result.notDispatched).toBeUndefined()
      expect(pidAlive(pids[0] as number)).toBe(false)
      expect(pidAlive(pids[1] as number)).toBe(false)
    } finally {
      pids = [...pids, ...(await recordedPids([parentFile, childFile]))]
      killLeftovers(pids)
      if (pending !== undefined) await pending
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('kills a real long-lived process tree before returning cancel', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-command-tree-'))
    const tree = join(root, 'tree.cjs')
    const grandchild = join(root, 'grandchild.cjs')
    const parentFile = join(root, 'cancel-parent.pid')
    const childFile = join(root, 'cancel-child.pid')
    await writeFile(tree, treeScript)
    await writeFile(grandchild, grandchildScript)
    const abort = new AbortController()
    let pending: Promise<unknown> | undefined
    let pids: number[] = []
    try {
      const invocation = commandInvocation(process.execPath, [
        tree,
        grandchild,
        parentFile,
        childFile,
      ])
      pending = defaultCommandRunner.run(invocation.command, invocation.args, {
        signal: abort.signal,
        timeoutMs: 30_000,
      })
      pids = await waitForPids([parentFile, childFile], 10_000)
      expect(pidAlive(pids[0] as number)).toBe(true)
      expect(pidAlive(pids[1] as number)).toBe(true)
      abort.abort()
      const result = (await pending) as Awaited<ReturnType<typeof defaultCommandRunner.run>>
      expect(result.exitCode).toBe(1)
      expect(result.timedOut).toBeUndefined()
      expect(result.notDispatched).toBeUndefined()
      expect(pidAlive(pids[0] as number)).toBe(false)
      expect(pidAlive(pids[1] as number)).toBe(false)
    } finally {
      abort.abort()
      pids = [...pids, ...(await recordedPids([parentFile, childFile]))]
      killLeftovers(pids)
      if (pending !== undefined) await pending
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
