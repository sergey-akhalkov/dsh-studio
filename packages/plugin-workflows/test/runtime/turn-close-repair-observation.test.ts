import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { listAuthenticatedRuns } from '../../src/host/runs.ts'

const KEY = 'a'.repeat(64)
const realSetTimeout = globalThis.setTimeout
const TEMP_DIRECTORIES: string[] = []
const DEFINITION_CLEANUPS: Array<() => void> = []
type Listener = (...args: unknown[]) => unknown
type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'

const fsFaults = vi.hoisted(() => ({ failAdmissionRename: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      const target = String(args[1]).replaceAll('\\', '/')
      if (target.endsWith('/locks/admission.lock') && fsFaults.failAdmissionRename > 0) {
        fsFaults.failAdmissionRename -= 1
        throw new Error('injected admission lock write failure')
      }
      return actual.rename(...args)
    }) as typeof actual.rename,
  }
})

beforeEach(() => {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  fsFaults.failAdmissionRename = 0
})

afterEach(async () => {
  fsFaults.failAdmissionRename = 0
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-repair-observation-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function auth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms))
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(10)
  }
}

function activeDefinition(id: string, trigger: Record<string, unknown>): Record<string, unknown> {
  return {
    v: 1,
    id,
    name: id,
    version: 1,
    trigger,
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
    },
    steps: [
      {
        id: 'confirm',
        title: 'Confirm the change',
        executor: 'main',
        prompt: 'Confirm the change artifacts.',
        evidence: { kind: 'declaration' },
        next: 'end',
        blockTurnClose: false,
        nonCritical: true,
      },
    ],
  }
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: Array<Record<string, unknown>> = []
  const fsWatchers: Array<(error?: Error) => void> = []
  const tools = new Map<string, unknown>()
  tools.set('work_checkpoint', { name: 'work_checkpoint' })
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
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      steers.push(message as Record<string, unknown>)
    },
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
          watch: async (
            _target: unknown,
            changed: (error?: Error) => void,
          ): Promise<() => Promise<void>> => {
            fsWatchers.push(changed)
            return async () => undefined
          },
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        }
      }
      return undefined
    },
    provide: () => {},
    on: add,
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (name === 'agent/pre-step' || name === 'tools/pre-execute' || name === 'tools/execute') {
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
  }
  return {
    ctx,
    agent,
    listeners,
    steers,
    fsWatchers,
    emit,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

function closeObserver(): {
  readonly observers: WorkflowsObservers
  readonly events: Array<{ session: string; turn: number; state: CloseState }>
  readonly count: (state: CloseState) => number
} {
  const events: Array<{ session: string; turn: number; state: CloseState }> = []
  return {
    events,
    observers: {
      turnClosePrepared: (_workspace, session, turn, state) => {
        events.push({ session, turn, state: state as CloseState })
      },
    },
    count: (state) => events.filter((event) => event.state === state).length,
  }
}

async function readJournal(workspace: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(
    join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
    'utf8',
  ).catch(() => '')
  return text
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>]
      } catch {
        return []
      }
    })
}

function steerTexts(host: ReturnType<typeof fakeHost>): string[] {
  return host.steers.map((message) =>
    ((message.content as Array<{ text?: string }> | undefined) ?? [])
      .map((block) => block.text ?? '')
      .join(''),
  )
}

async function emitPreStep(host: ReturnType<typeof fakeHost>): Promise<void> {
  await host.emit(
    'agent/pre-step',
    {
      agent: host.agent,
      turn: 1,
      step: 1,
      messages: [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'implement' }] },
      ],
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'continue' }),
  )
}

async function emitToolResult(host: ReturnType<typeof fakeHost>, callId: string): Promise<void> {
  await host.emit(
    'tools/result',
    { agent: host.agent, callId, name: 'read', arguments: { file_path: 'notes.md' } },
    { isError: false, content: [{ type: 'text', text: 'ok' }] },
  )
}

async function seedChangeFile(workspace: string): Promise<string> {
  const change = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(change, { recursive: true })
  const tasks = join(change, 'tasks.md')
  await writeFile(tasks, '- [ ] Pending\n', 'utf8')
  return tasks
}

async function triggerFsChange(
  host: ReturnType<typeof fakeHost>,
  tasksPath: string,
): Promise<void> {
  await waitUntil(() => host.fsWatchers.length > 0, 'fs watcher attach')
  await writeFile(tasksPath, '- [x] Changed\n', 'utf8')
  for (const changed of host.fsWatchers) changed()
  await sleep(500)
}

describe('turn-close repair observation pipeline', () => {
  it('journals a tool result callId while a significant fs.change waits for admission', async () => {
    const workspace = await tempWorkspace()
    const tasksPath = await seedChangeFile(workspace)
    const definitionId = 'observation-tool-result'
    const unregister = definitionsRegistry.register({
      source: 'repair-observation',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'turn',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const host = fakeHost(workspace)
    apply(host.ctx as never, {})
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await triggerFsChange(host, tasksPath)
      await emitToolResult(host, 'tool-after-fs-change')
      await waitUntil(
        async () =>
          (await readJournal(workspace)).some((entry) => entry.callId === 'tool-after-fs-change'),
        'tool result journaled while fs.change awaits admission',
        3_000,
      )
      expect((await readJournal(workspace)).some((entry) => entry.kind === 'fs.change')).toBe(false)
      await release()
      release = undefined
      await waitUntil(
        async () => (await readJournal(workspace)).some((entry) => entry.kind === 'fs.change'),
        'fs.change applied after admission release',
      )
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('finishes a failed significant observation with a terminal ticket and recovers it on the next close', async () => {
    const workspace = await tempWorkspace()
    const tasksPath = await seedChangeFile(workspace)
    const definitionId = 'observation-failed-ticket'
    const unregister = definitionsRegistry.register({
      source: 'repair-observation',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'turn',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host)
      await waitUntil(() => host.fsWatchers.length > 0, 'fs watcher attach')
      // Three admission attempts fail for the fs.change and three for the stop
      // observation; the ordinary tool result still journals independently.
      fsFaults.failAdmissionRename = 6
      await writeFile(tasksPath, '- [x] Changed\n', 'utf8')
      for (const changed of host.fsWatchers) changed()
      await sleep(500)
      await emitToolResult(host, 'tool-during-failed-observations')
      await waitUntil(
        async () =>
          (await readJournal(workspace)).some(
            (entry) => entry.callId === 'tool-during-failed-observations',
          ),
        'tool result journaled during failed significant observations',
      )
      // Retry timing decides how many admission failures land before the tool
      // result journals; only require that the fault window is still active.
      expect(fsFaults.failAdmissionRename).toBeGreaterThan(0)
      expect(fsFaults.failAdmissionRename).toBeLessThanOrEqual(6)
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(() => fsFaults.failAdmissionRename === 0, 'injected admission failures used')
      await waitUntil(() => observer.count('started') === 1, 'close preparation started')
      await waitUntil(
        () => observer.count('ready') === 1,
        'close preparation recovered failed observations',
        8_000,
      )
      expect(observer.count('failed')).toBe(0)
      const runs = await listAuthenticatedRuns(workspace, auth())
      expect(runs.filter((run) => run.definition.id === definitionId)).toHaveLength(1)
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(() => observer.count('consumed') === 1, 'prepared close consumed', 5_000)
      const journal = await readJournal(workspace)
      expect(journal.some((entry) => entry.kind === 'fs.change')).toBe(true)
      expect(journal.some((entry) => entry.kind === 'agent/turn-stopping')).toBe(true)
      expect(steerTexts(host).some((text) => text.includes('close preparation timeout'))).toBe(
        false,
      )
    } finally {
      fsFaults.failAdmissionRename = 0
      host.dispose()
    }
  }, 25_000)

  it('cancels the deferred stop observation automatic start when close preparation expires', async () => {
    const workspace = await tempWorkspace()
    const definitionId = 'observation-expired-start'
    const unregister = definitionsRegistry.register({
      source: 'repair-observation',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'turn',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const stop = new AbortController()
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
        expect(
          steerTexts(host).some((text) => text.includes('close preparation is automatic')),
        ).toBe(true)
        await vi.advanceTimersByTimeAsync(120_500)
        await sleep(100)
        expect(observer.count('failed')).toBe(1)
        expect(
          steerTexts(host).filter((text) => text.includes('close preparation timeout')),
        ).toHaveLength(1)
        await release()
        release = undefined
        await vi.advanceTimersByTimeAsync(1_000)
        await sleep(120)
      } finally {
        vi.useRealTimers()
      }
      expect(observer.count('ready')).toBe(0)
      expect(
        (await listAuthenticatedRuns(workspace, auth())).filter(
          (run) => run.definition.id === definitionId,
        ),
      ).toHaveLength(0)
      const journal = await readJournal(workspace)
      expect(
        journal.some(
          (entry) =>
            entry.kind === 'agent/turn-stopping' &&
            Array.isArray(entry.triggers) &&
            (entry.triggers as Array<Record<string, unknown>>).some(
              (row) => row.id === `definition:${definitionId}` && row.reason === 'run-created',
            ),
        ),
      ).toBe(false)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 20_000)
})
