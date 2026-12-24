import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mutation = vi.hoisted(() => ({ paths: [] as string[] }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const record = (path: unknown): void => {
    mutation.paths.push(String(path))
  }
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      record(args[0])
      return actual.writeFile(...args)
    },
    appendFile: async (...args: Parameters<typeof actual.appendFile>) => {
      record(args[0])
      return actual.appendFile(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      record(args[0])
      record(args[1])
      return actual.rename(...args)
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      record(args[0])
      return actual.unlink(...args)
    },
    truncate: async (...args: Parameters<typeof actual.truncate>) => {
      record(args[0])
      return actual.truncate(...args)
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      record(args[0])
      return actual.mkdir(...args)
    },
  }
})

import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import {
  notifySettlement,
  SettlementSignals,
  waitForSignal as waitFor,
} from './settlement-signal.ts'

const HOST_SIGNALS = new SettlementSignals()

function apply(
  ctx: never,
  config: Parameters<typeof applyHost>[1] = {},
  observers?: WorkflowsObservers,
): void {
  applyHost(ctx, config, observers ?? HOST_SIGNALS.observers)
}

type Listener = (...args: unknown[]) => unknown

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly workspace: string
  readonly agent: {
    id: string
    session: { id: string; header: { origin?: 'root' | 'subagent' } }
    ctx: { on(name: string, listener: Listener): () => void }
    steer(message: unknown): void
    inject(message: unknown): void
  }
  readonly steers: unknown[]
  readonly injects: unknown[]
  readonly registered: string[]
  emit(name: string, ...args: unknown[]): Promise<unknown>
  dispose(): void
}

function createHost(workspace: string): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const steers: unknown[] = []
  const injects: unknown[] = []
  const registered: string[] = []
  const effects: Array<() => void> = []
  const add = (name: string, listener: Listener): void => {
    registered.push(name)
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
  }
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const } },
    ctx: {
      on(name: string, listener: Listener): () => void {
        add(name, listener)
        return () => {}
      },
    },
    steer(message: unknown): void {
      steers.push(message)
    },
    inject(message: unknown): void {
      injects.push(message)
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: { path: string }) => {
              registered.push(`route:${route.path}`)
              return () => {}
            },
          },
        }
      }
      return undefined
    },
    on(name: string, listener: Listener): () => void {
      add(name, listener)
      return () => {}
    },
    effect: (callback: () => () => void) => {
      const cleanup = callback()
      if (typeof cleanup === 'function') effects.push(cleanup as () => void)
      return () => {}
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    notifySettlement()
    return result
  }
  const host: FakeHost = {
    ctx,
    workspace,
    agent,
    steers,
    injects,
    registered,
    emit,
    dispose: () => {
      for (const cleanup of effects.splice(0)) {
        try {
          cleanup()
        } catch {
          // A cleanup failure must not mask the assertion.
        }
      }
    },
  }
  HOSTS.push(host)
  return host
}

const TEMP_DIRECTORIES: string[] = []
/** Every fake host, so a failed assertion still disposes its timers and queues. */
const HOSTS: FakeHost[] = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-side-effects-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function walk(directory: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })
  const paths: string[] = []
  for (const entry of entries) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      try {
        paths.push(...(await walk(join(directory, entry.name), relative)))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    } else paths.push(relative)
  }
  return paths
}

/** Canonicalise the longest existing ancestor, so 8.3 and long temp paths compare equal. */
function canonicalPath(target: string): string {
  const absolute = resolve(target)
  let current = absolute
  const suffix: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(current), ...suffix.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return absolute
      suffix.push(basename(current))
      current = parent
    }
  }
}

beforeEach(() => {
  // HostAuth must not create the owner home key file: that directory is outside
  // the workspace and would be recorded as a forbidden side effect.
  vi.stubEnv('DSH_WORKFLOWS_HOST_KEY', 'a'.repeat(64))
  mutation.paths.length = 0
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const host of HOSTS.splice(0)) host.dispose()
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

describe('read-only safety', () => {
  it('dispatches a full turn without steering, injecting, or writing outside .dsh/workflows', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    await host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => ({ kind: 'continue' }),
    )
    await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
    await host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-1', name: 'read', arguments: {} },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    await host.emit('subagent/start', {
      runId: 'run-1',
      provider: 'spawn',
      id: 'child-1',
      local: true,
    })
    await host.emit('subagent/end', {
      runId: 'run-1',
      provider: 'spawn',
      id: 'child-1',
      local: true,
      stopReason: 'completed',
    })
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const before = host.steers.length
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      const preparing = host.steers
        .slice(before)
        .some((message) => JSON.stringify(message).includes('workflows state is being prepared'))
      if (!preparing) break
      host.steers.splice(before)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    await waitFor(async () => (await walk(workspace)).some((path) => path.endsWith('.jsonl')))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(host.steers).toEqual([])
    expect(host.injects).toEqual([])
    // The engine gate is registered by design; it must stay inert without runs.\n    expect(host.registered).toContain('tools/pre-execute')
    expect(host.registered).not.toContain('tools/post-execute')
    // The managed merge wrapper is registered for the final authorization
    // execution path and stays inert for every non-merge tool call.
    expect(host.registered).toContain('tools/execute')
    const paths = await walk(workspace)
    expect(paths.length).toBeGreaterThan(0)
    // CI's temp path can use an 8.3 short name while the plugin resolves the
    // long path (or the reverse), so both forms are the same workspace.
    const fold = (value: string): string =>
      process.platform === 'win32' ? value.toLowerCase() : value
    const bases = [resolve(workspace), realpathSync.native(workspace)].map((base) =>
      fold(canonicalPath(base)),
    )
    const resolvedTarget = (target: string): string =>
      fold(
        canonicalPath(
          isAbsolute(target) || /^[A-Za-z]:[\\/]/u.test(target)
            ? target
            : resolve(workspace, target),
        ),
      )
    const inside = (target: string): boolean =>
      bases.some((base) => {
        const rel = relative(join(base, '.dsh', 'workflows'), resolvedTarget(target))
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
      })
    // The lane guard keeps its shared reservation store under the workspace .dsh;
    // it is the one documented write outside the plugin's own journal.
    const laneRootStore = (target: string): boolean =>
      bases.some((base) => {
        const rel = relative(base, resolvedTarget(target))
        return rel === '.dsh' || /^\.dsh[\\/]lane-roots\.(?:json|lock)(?:[.\\/].*)?$/u.test(rel)
      })
    // A failed attempt leaves queued journal/health writes behind; Vitest retries
    // in the same module, so such a write can land after this attempt started.
    // It names another test workspace, never the plugin's host home.
    const tempPrefixes = [fold(canonicalPath(join(tmpdir(), 'workflows-side-effects-')))]
    const foreignAttempt = (target: string): boolean => {
      const resolved = resolvedTarget(target)
      if (!tempPrefixes.some((prefix) => resolved.startsWith(prefix))) return false
      return !bases.some((base) => resolved === base || resolved.startsWith(`${base}${sep}`))
    }
    const permitted = (target: string): boolean =>
      inside(target) || laneRootStore(target) || foreignAttempt(target)
    expect(paths.every(permitted)).toBe(true)
    expect(mutation.paths.length).toBeGreaterThan(0)
    // Name the offending path in the failure: CI's fresh home can expose a
    // write this machine already has, and the bare boolean hides it.
    expect(mutation.paths.filter((target) => !permitted(target)).join('\n')).toBe('')
    expect(inside(join(workspace, '.dsh', 'workflows-escaped-probe'))).toBe(false)
    expect(inside(join(workspace, '.dsh', 'workflows', '..', '.escaped-probe'))).toBe(false)
    host.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  it('contains every event listener failure and keeps the agent loop unaffected', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    await expect(
      (async () => {
        for (const name of ['agent/turn-stopping', 'tools/result']) {
          await host.emit(
            name,
            {
              agent: host.agent,
              turn: 1,
              signal: new AbortController().signal,
              callId: 'c',
              name: 'read',
              arguments: {},
            },
            { isError: true, error: { message: 'x' }, content: [] },
          )
        }
      })(),
    ).resolves.toBeUndefined()
    host.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
})
