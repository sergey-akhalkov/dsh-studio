import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { createRun, runsDirectory } from '../../src/host/runs.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-turn-close-budget-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: unknown[] = []
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {}
  }
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => steers.push(message),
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
      if (name === 'tools') return { get: () => undefined, register: () => () => {} }
      return undefined
    },
    provide: () => {},
    on: add,
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    listeners,
    steers,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

function steerTexts(steers: readonly unknown[]): string[] {
  return steers.map((message) =>
    ((message as { content?: Array<{ text?: string }> }).content ?? [])
      .map((block) => block.text ?? '')
      .join(''),
  )
}

async function writeLargeRunStore(workspace: string): Promise<number> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const base = createRun({
    id: 'run-0-00000000',
    definition: { id: 'retro', name: 'Retro', version: 1 },
    trigger: 'turn.stopping',
    session: 'other-session',
    workspace,
    context: { name: 'demo' },
    steps: ['review'],
    now: 1_000,
  })
  const directory = runsDirectory(workspace)
  await mkdir(directory, { recursive: true })
  const total = 2_149
  for (let start = 0; start < total; start += 128) {
    const batch: Array<Promise<void>> = []
    for (let i = start; i < Math.min(total, start + 128); i += 1) {
      const id = `run-${i.toString(36)}-${i.toString(16).padStart(8, '0')}`
      const run = {
        ...base,
        id,
        status: 'completed' as const,
        createdAt: 1_000 + i,
        updatedAt: 1_000 + i,
        context: { name: 'demo', seq: i },
        steps: base.steps.map((step) => ({ ...step, state: 'done' as const })),
      }
      const stored = { ...run, signature: auth.sign('workflows/run/v1', run) }
      batch.push(writeFile(join(directory, `${id}.json`), `${JSON.stringify(stored)}\n`, 'utf8'))
    }
    await Promise.all(batch)
  }
  return total
}

describe('turn close synchronous budget', () => {
  it('returns synchronously under a held admission lock with 2,149 runs of metadata', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const runCount = await writeLargeRunStore(workspace)
    expect(runCount).toBeGreaterThanOrEqual(2_149)
    const spans: HandlerSpan[] = []
    const observers: WorkflowsObservers = { handlerSpan: (span) => spans.push(span) }
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observers)
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
    try {
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      const startedAt = performance.now()
      const returned = turnStopping?.({
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      const elapsed = performance.now() - startedAt
      expect(returned).toBeUndefined()
      expect(steerTexts(host.steers)).toContain('workflows state is being prepared; retry close')
      expect(elapsed).toBeLessThan(500)
      const span = spans.filter((entry) => entry.handler === 'agent/turn-stopping').at(-1)
      expect(span?.budgetMs).toBe(15)
      expect(span?.exceeded).toBe(false)
      expect(span?.ownWorkMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(15)
    } finally {
      await release().catch(() => undefined)
      host.dispose()
    }
  })
})
