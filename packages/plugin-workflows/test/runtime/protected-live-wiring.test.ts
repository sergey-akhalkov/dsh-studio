import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/host/index.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const directories: string[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const dispose of disposers.splice(0).reverse()) dispose()
  await Promise.all(
    directories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
          () => undefined,
        ),
      ),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-protected-live-wiring-'))
  directories.push(directory)
  return directory
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const disposersLocal: Array<() => void> = []
  const tools = new Map<string, Record<string, unknown>>()
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === agent.id ? agent : undefined), list: () => [agent] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: Record<string, unknown>) => {
            const toolName = String(definition.name ?? '')
            tools.set(toolName, definition)
            return () => tools.delete(toolName)
          },
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposersLocal.push(cleanup)
      return () => {}
    },
  }
  const host = {
    ctx,
    agent,
    provided,
    async emit(name: string, ...args: unknown[]): Promise<unknown> {
      const registered = [...(listeners.get(name) ?? [])]
      if (name === 'tools/pre-execute' || name === 'tools/execute') {
        const payload = args[0]
        let next = args[1] as () => unknown
        for (const listener of [...registered].reverse()) {
          const following = next
          next = () => listener(payload, following)
        }
        return await next()
      }
      let result: unknown
      for (const listener of registered) result = await listener(...args)
      return result
    },
    dispose(): void {
      for (const cleanup of disposersLocal.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
  disposers.push(() => host.dispose())
  return host
}

describe('live protected action wiring', () => {
  it('fails closed at tools/execute when update_goal or archive has no prepared one-time authorization', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { isError: false }
    }
    const goal = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'goal-without-prepare',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(goal).toMatchObject({ isError: true })
    expect(JSON.stringify(goal)).toContain('PENDING defer-unavailable')
    expect(nextCalls).toBe(0)

    const archive = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'archive-without-prepare',
        name: 'pwsh',
        arguments: { command: 'openspec archive demo' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(archive).toMatchObject({ isError: true })
    expect(JSON.stringify(archive)).toContain('PENDING defer-unavailable')
    expect(nextCalls).toBe(0)
  })

  it('runs the archive click service through the live protected coordinator and releases its lease', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsArchiveGate') as {
      authorizeAndCheck(
        workspace: string,
        change: string,
      ): Promise<{ readonly ok: boolean; readonly reason?: string }>
    }
    const first = await gate.authorizeAndCheck(workspace, 'missing-change')
    expect(first.ok).toBe(false)
    expect(first.reason ?? '').toMatch(/missing-change|not found|unavailable|missing/iu)
    const second = await gate.authorizeAndCheck(workspace, 'missing-change')
    expect(second.ok).toBe(false)
    expect(second.reason ?? '').not.toContain('authorization-invalid')
    const leaseDirectory = join(workspace, '.dsh', 'workflows', 'runtime', 'lease')
    expect(existsSync(join(leaseDirectory, 'epoch.json'))).toBe(true)
    expect(existsSync(join(leaseDirectory, 'lease.json'))).toBe(false)
    expect(readdirSync(leaseDirectory).some((name) => name.endsWith('.lock'))).toBe(false)
  })
})
