import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { listAuthenticatedRunsReporting } from '../../src/host/runs.ts'

const KEY = 'a'.repeat(64)
const realSetTimeout = globalThis.setTimeout
const DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []

const settlementFaults = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  onPaused: undefined as (() => void) | undefined,
  paused: false,
}))

vi.mock('../../src/host/review-restart.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/review-restart.ts')>()
  return {
    ...actual,
    readUnitReviewRecord: async (
      ...args: Parameters<typeof actual.readUnitReviewRecord>
    ): Promise<Awaited<ReturnType<typeof actual.readUnitReviewRecord>>> => {
      if (settlementFaults.gate !== undefined) {
        const wait = settlementFaults.gate
        settlementFaults.gate = undefined
        settlementFaults.paused = true
        settlementFaults.onPaused?.()
        await wait
      }
      return await actual.readUnitReviewRecord(...args)
    },
  }
})

type Listener = (...args: unknown[]) => unknown

let workspace = ''
let previousHome: string | undefined
let previousKey: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  const root = await mkdtemp(join(tmpdir(), 'workflows-repair-admission-'))
  DIRECTORIES.push(root)
  const home = join(root, 'dsh-home')
  workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  settlementFaults.gate = undefined
  settlementFaults.onPaused = undefined
  settlementFaults.paused = false
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const host of HOSTS.splice(0)) host.dispose()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
  else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
  for (const directory of DIRECTORIES.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms))
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await sleep(10)
  }
}

async function seedTaskChange(session: string): Promise<void> {
  const change = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(change, 'specs', 'auth'), { recursive: true })
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(join(change, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(change, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(change, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  await writeFile(join(change, 'tasks.md'), '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Task\n', 'utf8')
  await writeFile(
    join(workspace, 'openspec', 'review-approval.json'),
    JSON.stringify({ version: 1, archiveGate: true }),
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'repair')
  git('config', 'user.email', 'repair@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  const involvement = join(workspace, '.dsh', 'workflows', 'involvement')
  await mkdir(involvement, { recursive: true })
  await writeFile(
    join(involvement, `${session}.json`),
    `${JSON.stringify({ changes: ['auth'], at: 1 })}\n`,
    'utf8',
  )
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agents: Map<string, Record<string, unknown>>
  readonly listeners: Map<string, Listener[]>
  readonly steers: Array<{ session: string; id: string; text: string }>
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  dispose(): void
}

function fakeHost(ws: string, sessionIds: readonly string[]): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, unknown>()
  tools.set('work_checkpoint', { name: 'work_checkpoint' })
  const steers: Array<{ session: string; id: string; text: string }> = []
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {
      const current = listeners.get(name)
      const index = current?.indexOf(listener) ?? -1
      if (index >= 0) current?.splice(index, 1)
    }
  }
  const agents = new Map<string, Record<string, unknown>>()
  for (const id of sessionIds) {
    agents.set(id, {
      id,
      status: 'idle',
      session: {
        id,
        header: { origin: 'root' as const, cwd: ws },
        snapshotEvents: () => [],
      },
      ctx: { on: (name: string, listener: Listener) => add(name, listener) },
      steer: (message: { id?: string; content?: Array<{ text?: string }> }) => {
        steers.push({
          session: id,
          id: String(message.id ?? ''),
          text: (message.content ?? []).map((block) => block.text ?? '').join(''),
        })
      },
      inject: () => {},
      inbox: { remove: () => true },
    })
  }
  const ctx = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agents.get(id),
          list: () => [...agents.values()],
        }
      }
      if (name === 'workingDirectory') return { get: () => ws }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'systemPrompt') return { context: () => () => undefined }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      if (name === 'commands') return { register: () => () => undefined }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      return add(name, listener)
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    let result: unknown
    for (const listener of registered) result = await listener(...args)
    return result
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) cleanup()
    listeners.clear()
  }
  const host = { ctx, agents, listeners, steers, emit, dispose }
  HOSTS.push(host)
  return host
}

async function closeHost(
  host: FakeHost,
  session: string,
  observer: WorkflowsObservers,
): Promise<(payload: { agent: unknown; turn: number; signal: AbortSignal }) => unknown> {
  apply(host.ctx as never, {}, observer)
  await sleep(200)
  const agent = host.agents.get(session)
  if (agent === undefined) throw new Error(`missing agent ${session}`)
  const listener = host.listeners.get('agent/turn-stopping')?.at(-1)
  if (listener === undefined) throw new Error('missing turn-stopping listener')
  return (payload) => listener(payload)
}

async function taskReviewRuns(): Promise<number> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const listing = await listAuthenticatedRunsReporting(workspace, auth)
  return listing.runs.filter((run) => run.definition.id === 'task-review').length
}

describe('turn-close review admission repair', () => {
  it('cancels an unfinished automatic start when close preparation expires', async () => {
    const session = 'session-1'
    await seedTaskChange(session)
    const closeStates: string[] = []
    const persisted: string[] = []
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    settlementFaults.onPaused = () => pausedResolve?.()
    let releaseGate: (() => void) | undefined
    settlementFaults.gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const host = fakeHost(workspace, [session])
    const close = await closeHost(host, session, {
      turnClosePrepared: (_ws, _session, _turn, state) => closeStates.push(state),
      runPersisted: (_ws, run) => persisted.push(run.definition.id),
    })
    const stop = new AbortController()
    const agent = host.agents.get(session)
    if (agent === undefined) throw new Error('missing agent')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    try {
      const returned = close({ agent, turn: 1, signal: stop.signal })
      expect(returned).toBeUndefined()
      let waited = 0
      while (!settlementFaults.paused) {
        if (waited >= 5_000) {
          throw new Error(
            `settlement was not reached: states=${closeStates.join(',')} steers=${host.steers.map((entry) => entry.text).join(' || ')} persisted=${persisted.join(',')}`,
          )
        }
        await vi.advanceTimersByTimeAsync(1)
        await sleep(5)
        waited += 5
      }
      await paused
      expect(settlementFaults.paused).toBe(true)
      await vi.advanceTimersByTimeAsync(120_500)
      releaseGate?.()
      await waitFor(() => closeStates.includes('failed'), 10_000)
      expect(persisted).not.toContain('task-review')
      expect(await taskReviewRuns()).toBe(0)
      expect(host.steers.some((entry) => entry.text.includes('close preparation timeout'))).toBe(
        true,
      )
    } finally {
      releaseGate?.()
      vi.useRealTimers()
    }
  }, 30_000)

  it('releases admission while settlement is delayed and still starts once', async () => {
    const session = 'session-1'
    await seedTaskChange(session)
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    settlementFaults.onPaused = () => pausedResolve?.()
    let releaseGate: (() => void) | undefined
    settlementFaults.gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const host = fakeHost(workspace, [session])
    let createdResolve: (() => void) | undefined
    const created = new Promise<void>((resolve) => {
      createdResolve = resolve
    })
    const close = await closeHost(host, session, {
      runPersisted: (_ws, run) => {
        if (run.definition.id === 'task-review') createdResolve?.()
      },
    })
    const stop = new AbortController()
    const agent = host.agents.get(session)
    if (agent === undefined) throw new Error('missing agent')
    try {
      let waited = 0
      while (!settlementFaults.paused) {
        if (waited >= 5_000) {
          throw new Error(
            `settlement was not reached: steers=${host.steers.map((entry) => entry.text).join(' || ')}`,
          )
        }
        close({ agent, turn: 1, signal: stop.signal })
        await Promise.race([paused, sleep(100)])
        waited += 100
      }
      await paused
      const release = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 1_000,
        pollMs: 5,
      })
      await release()
      releaseGate?.()
      await created
      expect(await taskReviewRuns()).toBe(1)
    } finally {
      releaseGate?.()
    }
  }, 30_000)

  it('does not commit a stale checked selection unchecked between release and reacquire', async () => {
    const session = 'session-1'
    await seedTaskChange(session)
    let pausedResolve: (() => void) | undefined
    const paused = new Promise<void>((resolve) => {
      pausedResolve = resolve
    })
    settlementFaults.onPaused = () => pausedResolve?.()
    let releaseGate: (() => void) | undefined
    settlementFaults.gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const closeStates: string[] = []
    const persisted: string[] = []
    const host = fakeHost(workspace, [session])
    const close = await closeHost(host, session, {
      turnClosePrepared: (_ws, _session, _turn, state) => closeStates.push(state),
      runPersisted: (_ws, run) => persisted.push(run.definition.id),
    })
    const stop = new AbortController()
    const agent = host.agents.get(session)
    if (agent === undefined) throw new Error('missing agent')
    try {
      let waited = 0
      while (!settlementFaults.paused) {
        if (waited >= 5_000) throw new Error('settlement was not reached')
        close({ agent, turn: 1, signal: stop.signal })
        await Promise.race([paused, sleep(100)])
        waited += 100
      }
      await paused
      const planPath = join(workspace, 'openspec', 'changes', 'auth', 'tasks.md')
      const current = await readFile(planPath, 'utf8')
      await writeFile(planPath, current.replace('- [x] 1.1 Task', '- [ ] 1.1 Task'), 'utf8')
      releaseGate?.()
      await waitFor(() => closeStates.includes('ready'), 15_000)
      expect(persisted).not.toContain('task-review')
      expect(await taskReviewRuns()).toBe(0)
    } finally {
      releaseGate?.()
    }
  }, 30_000)
})
