import { type ChildProcess, spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

export type ChildMessage = Readonly<Record<string, unknown>>

export interface ChildHandle {
  readonly child: ChildProcess
  readonly messages: ChildMessage[]
  send(message: ChildMessage): void
  waitFor(predicate: (message: ChildMessage) => boolean, timeoutMs?: number): Promise<ChildMessage>
  waitExit(): Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  kill(): void
  stderr(): string
  stdout(): string
}

interface Waiter {
  readonly predicate: (message: ChildMessage) => boolean
  readonly resolve: (message: ChildMessage) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const childEntry = fileURLToPath(new URL('./multiprocess-child.ts', import.meta.url))
const handles = new Set<ChildHandle>()

/** Bundles the real runtime TypeScript sources into one temporary child-process entry. */
export async function bundleRuntimeChild(directory: string): Promise<string> {
  const outfile = join(directory, 'runtime-child.mjs')
  buildSync({
    entryPoints: [childEntry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    logLevel: 'silent',
  })
  return outfile
}

export function spawnRuntimeChild(
  bundlePath: string,
  role: string,
  args: Record<string, unknown> = {},
  env: Record<string, string> = {},
): ChildHandle {
  const child = spawn(process.execPath, [bundlePath, role, JSON.stringify(args)], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: { ...process.env, ...env },
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  const messages: ChildMessage[] = []
  const waiters: Waiter[] = []
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined
  const exitWaiters: (() => void)[] = []

  const failAll = (reason: string): void => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(reason))
    }
  }

  child.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as ChildMessage
    messages.push(message)
    if (message.type === 'child-error') {
      failAll(`child reported an error: ${String(message.message)}`)
      return
    }
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]
      if (waiter === undefined || !waiter.predicate(message)) continue
      waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
  })
  child.on('error', (error) => {
    failAll(`child process error: ${error.message}`)
  })
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal }
    failAll(
      `child exited before the expected message (code=${String(code)}, signal=${String(signal)}): ${stderr}`,
    )
    for (const resolve of exitWaiters.splice(0)) resolve()
  })

  const handle: ChildHandle = {
    child,
    messages,
    send(message) {
      if (!child.connected) throw new Error(`child is not connected: ${stderr}`)
      child.send(message)
    },
    waitFor(predicate, timeoutMs = 20_000) {
      const existing = messages.find(predicate)
      if (existing !== undefined) return Promise.resolve(existing)
      const failed = messages.find((message) => message.type === 'child-error')
      if (failed !== undefined) {
        return Promise.reject(new Error(`child reported an error: ${String(failed.message)}`))
      }
      if (exitInfo !== undefined) {
        return Promise.reject(
          new Error(`child already exited: code=${String(exitInfo.code)} stderr=${stderr}`),
        )
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((entry) => entry.timer === timer)
          if (index >= 0) waiters.splice(index, 1)
          reject(
            new Error(`timed out waiting for child message; stdout=${stdout} stderr=${stderr}`),
          )
        }, timeoutMs)
        waiters.push({ predicate, resolve, reject, timer })
      })
    },
    waitExit() {
      if (exitInfo !== undefined) return Promise.resolve(exitInfo)
      return new Promise((resolve) => {
        exitWaiters.push(() => {
          resolve(exitInfo ?? { code: null, signal: null })
        })
      })
    },
    kill() {
      if (exitInfo === undefined) child.kill()
    },
    stderr: () => stderr,
    stdout: () => stdout,
  }
  handles.add(handle)
  return handle
}

export async function stopRuntimeChildren(): Promise<void> {
  const all = [...handles]
  handles.clear()
  for (const handle of all) handle.kill()
  await Promise.race([
    Promise.all(all.map((handle) => handle.waitExit().catch(() => undefined))),
    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
  ])
}
