import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/host/index.ts'

const gitCalls = vi.hoisted(() => ({
  listCheckouts: vi.fn(),
  resolveRepositoryIdentity: vi.fn(),
  readRepository: vi.fn(),
  pending: 0,
}))

vi.mock('../src/host/git.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/git.ts')>()
  return {
    ...actual,
    listCheckouts: (...args: Parameters<typeof actual.listCheckouts>) => {
      gitCalls.listCheckouts(...args)
      gitCalls.pending += 1
      return actual.listCheckouts(...args).finally(() => {
        gitCalls.pending -= 1
      })
    },
    resolveRepositoryIdentity: (...args: Parameters<typeof actual.resolveRepositoryIdentity>) => {
      gitCalls.resolveRepositoryIdentity(...args)
      gitCalls.pending += 1
      return actual.resolveRepositoryIdentity(...args).finally(() => {
        gitCalls.pending -= 1
      })
    },
    readRepository: (...args: Parameters<typeof actual.readRepository>) => {
      gitCalls.readRepository(...args)
      gitCalls.pending += 1
      return actual.readRepository(...args).finally(() => {
        gitCalls.pending -= 1
      })
    },
  }
})

interface HookRuntime {
  readonly ctx: unknown
  readonly listeners: Map<string, (payload: unknown, next?: () => unknown) => unknown>
  readonly dispose: () => void
}

/** The services `apply` probes; a directory, when given, is read as a real workspace. */
function hookRuntime(directory?: string): HookRuntime {
  const listeners = new Map<string, (payload: unknown, next?: () => unknown) => unknown>()
  const disposers: Array<() => void> = []
  const ctx = {
    get: (name: string) =>
      name === 'agents'
        ? { list: () => [], get: () => undefined }
        : name === 'workingDirectory'
          ? {
              get: () => {
                if (directory === undefined) throw new Error('no session directory')
                return directory
              },
            }
          : name === 'connection'
            ? { fetch: { register: () => () => undefined } }
            : undefined,
    inject: (_deps: readonly string[], callback: (target: unknown) => void) => {
      callback(ctx)
      return () => undefined
    },
    effect: (callback: () => () => void) => {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => undefined
    },
    on: (event: string, listener: (payload: unknown, next?: () => unknown) => unknown) => {
      listeners.set(event, listener)
    },
  }
  return {
    ctx,
    listeners,
    dispose: () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    },
  }
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not reached')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('plugin-worktrees serial hooks', () => {
  it('continues the agent/pre-step chain instead of dropping next()', () => {
    const runtime = hookRuntime()
    apply(runtime.ctx as never, { minIdleMinutes: 0 })
    const listener = runtime.listeners.get('agent/pre-step')
    expect(listener).toBeDefined()
    let nextCalled = false
    const result = listener?.({ agent: { session: { id: 'session-1' }, status: 'idle' } }, () => {
      nextCalled = true
      return { kind: 'continue' }
    })
    // A serial hook that returns undefined makes the agent loop read
    // `decision.kind` on undefined and fail the turn.
    expect(nextCalled).toBe(true)
    expect(result).toEqual({ kind: 'continue' })
  })

  it('registers the workspace identity on agent/pre-step without a full facts read', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'worktrees-pre-step-'))
    const runtime = hookRuntime(directory)
    try {
      execFileSync('git', ['init', '-q'], { cwd: directory, stdio: 'ignore' })
      apply(runtime.ctx as never, { minIdleMinutes: 0 })
      gitCalls.listCheckouts.mockClear()
      gitCalls.resolveRepositoryIdentity.mockClear()
      gitCalls.readRepository.mockClear()
      const listener = runtime.listeners.get('agent/pre-step')
      expect(listener).toBeDefined()
      let nextCalled = false
      const result = listener?.(
        { agent: { session: { id: 'session-1' }, status: 'running' } },
        () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )
      expect(nextCalled).toBe(true)
      expect(result).toEqual({ kind: 'continue' })
      await waitFor(
        () =>
          gitCalls.listCheckouts.mock.calls.length >= 2 &&
          gitCalls.resolveRepositoryIdentity.mock.calls.length >= 1 &&
          gitCalls.pending === 0,
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(gitCalls.listCheckouts).toHaveBeenCalled()
      expect(gitCalls.readRepository).not.toHaveBeenCalled()
    } finally {
      runtime.dispose()
      rmSync(directory, { recursive: true, force: true, maxRetries: 100, retryDelay: 100 })
    }
  })
})
