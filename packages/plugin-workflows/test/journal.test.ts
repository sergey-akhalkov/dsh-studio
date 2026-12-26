import { readFileSync } from 'node:fs'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../src/host/admission-lock.ts'
import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import {
  capRecord,
  eventsDirectory,
  Journal,
  type JournalRecord,
  MAX_RECORD_BYTES,
  type TriggerEvaluationRecord,
} from '../src/host/journal.ts'
import { PhaseTrace } from '../src/host/phases.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { openspecWorkflowAssets } from './intake-definition.ts'
import {
  notifySettlement,
  SettlementSignals,
  waitForSignal as waitFor,
  waitForFileContent,
} from './settlement-signal.ts'

const HOST_SIGNALS = new SettlementSignals()

function apply(
  ctx: never,
  config: Parameters<typeof applyHost>[1] = {},
  observers?: WorkflowsObservers,
): void {
  applyHost(ctx, config, observers ?? HOST_SIGNALS.observers)
}

// The real profile installs the OpenSpec plugin's shadow triggers beside the
// engine; these tests register that read-only contribution the same way.
definitionsRegistry.register({
  source: '@dsh-studio/plugin-openspec',
  definitions: [],
  triggers: (
    JSON.parse(readFileSync(join(openspecWorkflowAssets(), 'triggers.json'), 'utf8')) as {
      triggers: unknown[]
    }
  ).triggers,
})

type Listener = (...args: unknown[]) => unknown

function linkPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EACCES' || code === 'UNKNOWN'
}

interface FakeAgent {
  id: string
  session: { id: string; header: { origin?: 'subagent'; parentSession?: string } }
  ctx: { on(name: string, listener: Listener): () => void }
  steer(message: unknown): void
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly workspace: string
  readonly listeners: Map<string, Listener[]>
  readonly steers: unknown[]
  readonly fsWatchers: Array<(error?: Error) => void>
  readonly fsClosed: number[]
  resolveFsWatch(): void
  readonly agent: FakeAgent
  addAgent(id: string, origin?: 'subagent', parentSession?: string, failScoped?: boolean): FakeAgent
  emit(name: string, ...args: unknown[]): unknown
  fireFs(error?: Error): void
  dispose(): void
  calls(): { steers: number; injects: number; preExecute: number }
}

function createHost(
  workspace: string,
  options: {
    readonly failOn?: string
    readonly failScopedOn?: string
    readonly failFsWatch?: boolean
    readonly deferFsWatch?: boolean
  } = {},
): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const steers: unknown[] = []
  const agents = new Map<string, FakeAgent>()
  const fsWatchers: Array<(error?: Error) => void> = []
  const fsClosed: number[] = []
  const pendingWatches: Array<(close: () => Promise<void>) => void> = []
  const effects: Array<() => void> = []
  const mainDisposers: Array<() => void> = []
  const remove = (name: string, listener: Listener): void => {
    const list = listeners.get(name)
    if (list === undefined) return
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }
  const add = (name: string, listener: Listener): void => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
  }
  const addAgent = (
    id: string,
    origin?: 'subagent',
    parentSession?: string,
    failScoped?: boolean,
  ): FakeAgent => {
    const agent: FakeAgent = {
      id,
      session: {
        id,
        header: {
          ...(origin === undefined ? {} : { origin }),
          ...(parentSession === undefined ? {} : { parentSession }),
        },
      },
      ctx: {
        on(name: string, listener: Listener): () => void {
          if (failScoped === true || name === options.failScopedOn) {
            throw new Error('scoped registration failed')
          }
          add(name, listener)
          return () => {
            remove(name, listener)
          }
        },
      },
      steer(message: unknown): void {
        steers.push(message)
        notifySettlement()
      },
    }
    agents.set(id, agent)
    return agent
  }
  const agent = addAgent('session-1')
  const calls = { steers: 0, injects: 0, preExecute: 0 }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path, displayPath: path }),
          watch: async (_target: unknown, changed: (error?: Error) => void) => {
            if (options.failFsWatch === true) throw new Error('watch failed')
            fsWatchers.push(changed)
            notifySettlement()
            const close = async (): Promise<void> => {
              fsClosed.push(1)
              notifySettlement()
            }
            if (options.deferFsWatch === true) {
              return new Promise<() => Promise<void>>((resolve) => {
                pendingWatches.push((deferredClose) => resolve(deferredClose))
              })
            }
            return close
          },
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      return undefined
    },
    on(name: string, listener: Listener): () => void {
      if (name === 'tools/pre-execute') calls.preExecute += 1
      if (name === options.failOn) throw new Error('registration failed')
      add(name, listener)
      const dispose = (): void => {
        remove(name, listener)
      }
      mainDisposers.push(dispose)
      return dispose
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') effects.push(cleanup as () => void)
      return () => {}
    },
  }
  const dispatch = (name: string, ...args: unknown[]): unknown => {
    let result: unknown
    for (const listener of [...(listeners.get(name) ?? [])]) result = listener(...args)
    notifySettlement()
    return result
  }
  const isPendingCloseSteer = (message: unknown): boolean =>
    JSON.stringify(message).includes('close preparation is automatic')
  const transientDecision = (outcome: unknown): boolean => {
    const text =
      typeof outcome === 'string'
        ? outcome
        : typeof outcome === 'object' && outcome !== null && 'reason' in outcome
          ? String((outcome as { reason?: unknown }).reason ?? '')
          : ''
    return (
      text.includes('workflows state is being prepared') ||
      text.includes('close preparation is automatic') ||
      text.includes('run history could not be read completely')
    )
  }
  const emit = (name: string, ...args: unknown[]): unknown => {
    if (name !== 'agent/turn-stopping') return dispatch(name, ...args)
    return (async () => {
      let outcome: unknown
      for (let attempt = 0; attempt < 6000; attempt += 1) {
        const steerStart = steers.length
        outcome = await dispatch(name, ...args)
        const addedPending = steers.slice(steerStart).some(isPendingCloseSteer)
        if (!addedPending && !transientDecision(outcome)) return outcome
        for (let index = steers.length - 1; index >= steerStart; index -= 1) {
          if (isPendingCloseSteer(steers[index])) steers.splice(index, 1)
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return outcome
    })()
  }
  const dispose = (): void => {
    for (const cleanup of effects.splice(0)) cleanup()
    for (const cleanup of mainDisposers.splice(0)) cleanup()
  }
  const fireFs = (error?: Error): void => {
    for (const changed of fsWatchers) changed(error)
    notifySettlement()
  }
  const resolveFsWatch = (): void => {
    const resolve = pendingWatches.shift()
    resolve?.(async () => {
      fsClosed.push(1)
      notifySettlement()
    })
  }
  HOSTS.push({ dispose })
  return {
    ctx,
    workspace,
    listeners,
    steers,
    fsWatchers,
    fsClosed,
    resolveFsWatch,
    agent,
    addAgent,
    emit,
    fireFs,
    dispose,
    calls: () => calls,
  }
}

const step = async (
  host: FakeHost,
  agent: FakeAgent,
  turn: number,
  number: number,
): Promise<unknown> =>
  host.emit(
    'agent/pre-step',
    {
      agent,
      turn,
      step: number,
      messages: [],
      signal: new AbortController().signal,
      modelSelection: { provider: 'p', model: 'm' },
    },
    async () => ({ kind: 'continue' }),
  )

const TEMP_DIRECTORIES: string[] = []
/** Every fake host keeps real plugin effects alive; dispose them per test. */
const HOSTS: Array<{ dispose(): void }> = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-journal-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

afterEach(async () => {
  vi.restoreAllMocks()
  const disposed = HOSTS.splice(0)
  for (const host of disposed) host.dispose()
  if (disposed.length > 0) await new Promise((resolve) => setTimeout(resolve, 50))
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

describe('workflow event recorder', { timeout: 300_000 }, () => {
  it('records each observed event in order with its bounded fields', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    host.addAgent('child-9', 'subagent', 'session-1')
    apply(host.ctx as never)
    host.emit('agent/created', { agent: host.agent, source: 'fresh' })
    const journal = new Journal()

    await step(host, host.agent, 2, 3)
    host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-1', name: 'read', arguments: { path: 'notes.md' } },
      { isError: false, content: [{ type: 'text', text: 'contents' }] },
    )
    await host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 2,
      signal: new AbortController().signal,
    })
    // The real DSH emitter calls a single-argument listener; the parent comes
    // from the child session's recorded direct parent, not a callback argument.
    host.emit('subagent/start', {
      runId: 'run-1',
      provider: 'spawn',
      id: 'child-9',
      local: true,
    })
    host.emit('subagent/end', {
      runId: 'run-1',
      provider: 'spawn',
      id: 'child-9',
      local: true,
      stopReason: 'completed',
    })

    await waitFor(async () => {
      const kinds = (await journal.read(workspace, 'session-1', 0, 50)).records.map(
        (record) => record.kind,
      )
      return (
        kinds.includes('subagent/end') &&
        kinds.includes('agent/step-phases') &&
        kinds.includes('agent/turn-stopping')
      )
    })
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    const visible = records.filter(
      (record) =>
        record.kind !== 'agent/turn-close-phases' && record.kind !== 'agent/admission-phases',
    )
    expect(visible.map((record) => record.kind)).toEqual([
      'agent/pre-step',
      'tools/result',
      'agent/step-phases',
      'agent/turn-stopping',
      'subagent/start',
      'subagent/end',
    ])
    for (const record of records) {
      expect(record.v).toBe(1)
      expect(record.session).toBe('session-1')
      expect(typeof record.at).toBe('number')
      expect(typeof record.summary).toBe('string')
      expect(typeof record.bytes).toBe('number')
      expect(record.truncated).toBe(false)
    }
    expect(visible[0]?.turn).toBe(2)
    expect(visible[0]?.subject).toBe('root')
    expect(visible[0]?.summary).toBe('step 3')
    expect(visible[1]?.subject).toBe('read')
    expect(visible[1]?.callId).toBe('call-1')
    expect(visible[1]?.ok).toBe(true)
    expect(visible[1]?.turn).toBe(2)
    expect(visible[1]?.triggers).toHaveLength(13)
    expect(visible[2]?.step).toBe(3)
    expect(visible[3]?.summary).toContain('stop attempt')
    expect(visible[4]?.subject).toBe('child-9')
    expect(visible[4]?.turn).toBe(2)
    expect(visible[5]?.subject).toBe('child-9')
    expect(visible[5]?.turn).toBe(2)
    // Two pre-execute listeners: the engine gate and the lane root guard.
    expect(host.calls()).toEqual({ steers: 0, injects: 0, preExecute: 2 })
    expect(host.steers).toEqual([])
  })

  it('records a gate-refused stop attempt while the same turn continues', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    const gateRefusals: number[] = []

    await step(host, host.agent, 1, 1)
    // A fake gate refuses closure by steering the turn; the refusal is the
    // fact that leaves the same turn open, not a second pre-step alone.
    host.listeners.get('agent/turn-stopping')?.push((payload) => {
      const candidate = payload as { turn: number; agent: { steer(message: unknown): void } }
      if (gateRefusals.includes(candidate.turn)) return
      gateRefusals.push(candidate.turn)
      candidate.agent.steer({ text: 'gate refused the close' })
    })
    await host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 1,
      signal: new AbortController().signal,
    })
    expect(gateRefusals).toEqual([1])
    expect(host.steers).toHaveLength(1)
    // The refused turn is still open, so the loop runs another step.
    await step(host, host.agent, 1, 2)

    await waitFor(async () => {
      const kinds = (await journal.read(workspace, 'session-1', 0, 50)).records.map(
        (record) => record.kind,
      )
      return (
        kinds.filter((kind) => kind === 'agent/pre-step').length === 2 &&
        kinds.includes('agent/turn-stopping')
      )
    })
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    const visible = records.filter(
      (record) =>
        record.kind !== 'agent/turn-close-phases' && record.kind !== 'agent/admission-phases',
    )
    expect(visible.map((record) => record.kind)).toEqual([
      'agent/pre-step',
      'agent/step-phases',
      'agent/turn-stopping',
      'agent/pre-step',
    ])
    expect(visible[0]?.turn).toBe(1)
    expect(visible[1]?.step).toBe(1)
    expect(visible[2]?.summary).toContain('stop attempt')
    expect(visible[3]?.turn).toBe(1)
    expect(records.some((record) => record.kind.includes('turn/end'))).toBe(false)
    // The recorder never steered; only the fake gate did.
    expect(host.steers).toHaveLength(1)
  })

  it('attributes a nested delegation to the immediate parent without duplicating it', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    const child = host.addAgent('child-b', 'subagent', 'session-1')
    const grandchild = host.addAgent('child-c', 'subagent', 'child-b')
    apply(host.ctx as never)
    host.emit('agent/created', { agent: host.agent, source: 'fresh' })
    host.emit('agent/created', { agent: child, source: 'fresh' })
    const journal = new Journal()

    await step(host, child, 1, 1)
    host.emit('subagent/start', { runId: 'run-b', provider: 'spawn', id: 'child-b', local: true })
    host.emit('subagent/start', { runId: 'run-c', provider: 'spawn', id: 'child-c', local: true })
    host.emit('subagent/end', {
      runId: 'run-c',
      provider: 'spawn',
      id: 'child-c',
      local: true,
      stopReason: 'completed',
    })

    await waitFor(async () => {
      const child = await journal.read(workspace, 'child-b', 0, 50)
      const parent = await journal.read(workspace, 'session-1', 0, 50)
      return (
        child.records.length === 3 && parent.records.some((record) => record.subject === 'child-b')
      )
    })
    const parent = await journal.read(workspace, 'session-1', 0, 50)
    const nested = await journal.read(workspace, 'child-b', 0, 50)
    // Only the immediate parent records the grandchild, once.
    expect(parent.records.map((record) => record.subject)).toEqual(['child-b'])
    expect(nested.records.map((record) => record.kind)).toEqual([
      'agent/pre-step',
      'subagent/start',
      'subagent/end',
    ])
    expect(nested.records[1]?.subject).toBe('child-c')
    expect(nested.records[1]?.turn).toBe(1)
    expect(nested.records[2]?.subject).toBe('child-c')
    expect(nested.records[2]?.turn).toBe(1)
    expect(grandchild.session.header.parentSession).toBe('child-b')
  })

  it('binds a parent that was already live when the recorder mounted', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    host.addAgent('child-9', 'subagent', 'session-1')
    apply(host.ctx as never)
    const journal = new Journal()
    host.emit('subagent/start', {
      runId: 'run-existing',
      provider: 'spawn',
      id: 'child-9',
      local: true,
    })
    await waitFor(
      async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
    )
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    expect(records[0]?.kind).toBe('subagent/start')
    expect(records[0]?.subject).toBe('child-9')
  })

  it('stops observing once the recorder is disposed', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    host.addAgent('child-9', 'subagent', 'session-1')
    apply(host.ctx as never)
    const journal = new Journal()
    host.emit('subagent/start', {
      runId: 'run-unload',
      provider: 'spawn',
      id: 'child-9',
      local: true,
    })
    await waitFor(
      async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
    )
    host.dispose()
    host.emit('subagent/end', {
      runId: 'run-unload',
      provider: 'spawn',
      id: 'child-9',
      local: true,
      stopReason: 'completed',
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    expect(records.map((record) => record.kind)).toEqual(['subagent/start'])
  })

  it('releases per-agent lifecycle listeners on disposal and rebinds on creation', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const starts = (): number => host.listeners.get('subagent/start')?.length ?? 0
    const ends = (): number => host.listeners.get('subagent/end')?.length ?? 0
    expect([starts(), ends()]).toEqual([1, 1])

    host.emit('agent/disposed', { agent: host.agent })
    expect([starts(), ends()]).toEqual([0, 0])

    host.emit('agent/created', { agent: host.agent, source: 'fresh' })
    expect([starts(), ends()]).toEqual([1, 1])

    host.dispose()
    expect([starts(), ends()]).toEqual([0, 0])
  })

  it('contains a listener that throws and keeps later events observable', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    const failure = vi.spyOn(Journal.prototype, 'record').mockImplementation(() => {
      throw new Error('boom')
    })
    let continued = 0
    const result = host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => {
        continued += 1
        return { kind: 'continue' }
      },
    )
    await Promise.resolve(result)
    expect(continued).toBe(1)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(join(workspace, '.dsh', 'workflows', 'health.json'), (text) =>
      text === undefined ? false : text.includes('boom'),
    )
    expect(typeof (await readHealth())?.lastErrorAt).toBe('number')
    failure.mockRestore()
    host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-3', name: 'read', arguments: {} },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    await waitFor(
      async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
    )
    expect((await journal.read(workspace, 'session-1', 0, 50)).records[0]?.kind).toBe(
      'tools/result',
    )
  })

  it('never stores tool output content, only a fixed identity summary', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-secret', name: 'read', arguments: {} },
      {
        isError: false,
        content: [{ type: 'text', text: 'authorization: Bearer SECRET-TOKEN-123' }],
      },
    )
    await waitFor(
      async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
    )
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    expect(records[0]?.summary).toBe('read ok; output omitted')
    expect(records[0]?.bytes).toBeGreaterThan(0)
    expect(JSON.stringify(records)).not.toContain('SECRET-TOKEN-123')
  })

  it('marks an oversized tool result as truncated', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-big', name: 'read', arguments: {} },
      {
        isError: false,
        content: [{ type: 'text', text: 'x'.repeat(5000) }],
      },
    )
    await waitFor(
      async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
    )
    const { records } = await journal.read(workspace, 'session-1', 0, 50)
    expect(records[0]?.truncated).toBe(true)
    expect(records[0]?.bytes).toBe(5000)
    expect(records[0]?.summary).toBe('read ok; output omitted')
  })

  it('removes expired and over-limit session files on write', async () => {
    const workspace = await tempWorkspace()
    const now = 1_700_000_000_000
    const day = 24 * 60 * 60 * 1000
    let files = [
      { name: 'old.jsonl', size: 100, mtimeMs: now - 31 * day },
      { name: 'middle.jsonl', size: 100, mtimeMs: now - 1000 },
      { name: 'newest.jsonl', size: 100, mtimeMs: now - 10 },
    ]
    const removed: string[] = []
    const journal = new Journal({
      now: () => now,
      retentionMs: 30 * day,
      maxWorkspaceBytes: 150,
      statFile: async () => ({ size: 0, mtimeMs: now }),
      writeLine: async () => {},
      listFiles: async () => files,
      removeFile: async (file) => {
        removed.push(file)
        files = files.filter((entry) => !file.endsWith(entry.name))
      },
    })
    const { record } = journal.record({
      at: now,
      session: 'session-1',
      kind: 'tools/result',
      subject: 'read',
      summary: 'ok',
      bytes: 2,
      truncated: false,
    })
    expect((await journal.append(workspace, record)).ok).toBe(true)
    expect(removed.some((file) => file.endsWith('old.jsonl'))).toBe(true)
    expect(removed.some((file) => file.endsWith('middle.jsonl'))).toBe(true)
    expect(removed.some((file) => file.endsWith('newest.jsonl'))).toBe(false)
  })

  it('does not list and stat every retained event file on every append', async () => {
    const workspace = await tempWorkspace()
    const directory = eventsDirectory(workspace)
    await mkdir(directory, { recursive: true })
    for (let index = 0; index < 20; index += 1) {
      await writeFile(join(directory, `retained-${String(index)}.jsonl`), '{"v":1}\n', 'utf8')
    }
    let listCalls = 0
    const journal = new Journal({
      maxWorkspaceBytes: 10 * 1024 * 1024,
      listFiles: async (path) => {
        listCalls += 1
        const names = await readdir(path)
        return Promise.all(
          names.map(async (name) => {
            const info = await stat(join(path, name))
            return { name, size: info.size, mtimeMs: info.mtimeMs }
          }),
        )
      },
    })
    for (let index = 0; index < 5; index += 1) {
      const { record } = journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/pre-execute',
        subject: 'read',
        summary: 'unmatched',
        bytes: 9,
        truncated: false,
      })
      expect((await journal.append(workspace, record)).ok).toBe(true)
    }
    expect(listCalls).toBeLessThanOrEqual(1)
  })

  it('does not rotate on a stale size estimate after another instance rotated the file', async () => {
    const workspace = await tempWorkspace()
    const proto = new Journal()
    const { record } = proto.record({
      at: 1,
      session: 'session-1',
      kind: 'tools/pre-execute',
      subject: 'read',
      summary: 'entry',
      bytes: 5,
      truncated: false,
    })
    const lineBytes = Buffer.byteLength(`${JSON.stringify(record)}\n`, 'utf8')
    const maxSessionBytes = lineBytes * 3
    const first = new Journal({ maxSessionBytes })
    for (let index = 0; index < 3; index += 1) {
      expect((await first.append(workspace, record)).ok).toBe(true)
    }
    const second = new Journal({ maxSessionBytes })
    expect((await second.append(workspace, record)).ok).toBe(true)
    expect((await first.append(workspace, record)).ok).toBe(true)
    const { records } = await first.read(workspace, 'session-1', 0, 10)
    expect(records).toHaveLength(5)
    const files = await readdir(eventsDirectory(workspace))
    expect(files.filter((name) => name.startsWith('session-1.jsonl'))).toHaveLength(2)
  })

  it('rotates a full session file and keeps its newest records readable', async () => {
    const workspace = await tempWorkspace()
    const journal = new Journal({ maxSessionBytes: 260 })
    for (let index = 0; index < 3; index += 1) {
      const { record } = journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary: `entry-${String(index)} ${'x'.repeat(120)}`,
        bytes: 130,
        truncated: false,
      })
      expect((await journal.append(workspace, record)).ok).toBe(true)
    }
    const files = await readdir(eventsDirectory(workspace))
    expect(files.some((name) => name.endsWith('.jsonl.1'))).toBe(true)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records.length).toBeGreaterThanOrEqual(2)
    expect(records.at(-1)?.summary).toContain('entry-2')
  })

  it('drops a settled per-workspace journal write queue', async () => {
    const workspace = await tempWorkspace()
    const journal = new Journal({
      writeLine: async () => {},
      statFile: async () => ({ size: 0, mtimeMs: 0 }),
      listFiles: async () => [],
    })
    const { record } = journal.record({
      at: 1,
      session: 'session-queue',
      kind: 'tools/result',
      subject: 'read',
      summary: 'ok',
      bytes: 2,
      truncated: false,
    })
    expect((await journal.append(workspace, record)).ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((journal as unknown as { queues: Map<string, unknown> }).queues.size).toBe(0)
  })

  it('leaves previous records intact when a write fails', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const journal = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) throw new Error('disk full')
        await appendFile(file, line, 'utf8')
      },
    })
    const first = journal.record({
      at: 1,
      session: 'session-1',
      kind: 'tools/result',
      subject: 'read',
      summary: 'first',
      bytes: 5,
      truncated: false,
    })
    expect((await journal.append(workspace, first.record)).ok).toBe(true)
    const second = journal.record({
      at: 2,
      session: 'session-1',
      kind: 'tools/result',
      subject: 'read',
      summary: 'second',
      bytes: 6,
      truncated: false,
    })
    const failed = await journal.append(workspace, second.record)
    expect(failed.ok).toBe(false)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records).toHaveLength(1)
    expect(records[0]?.summary).toBe('first')
  })

  it('preserves readable records when an append after rotation fails', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const journal = new Journal({
      maxSessionBytes: 260,
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 3) throw new Error('disk full')
        await appendFile(file, line, 'utf8')
      },
    })
    const entry = (index: number): ReturnType<Journal['record']> =>
      journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary: `entry-${String(index)} ${'x'.repeat(120)}`,
        bytes: 130,
        truncated: false,
      })
    expect((await journal.append(workspace, entry(1).record)).ok).toBe(true)
    expect((await journal.append(workspace, entry(2).record)).ok).toBe(true)
    expect((await journal.read(workspace, 'session-1', 0, 10)).records).toHaveLength(2)
    expect((await journal.append(workspace, entry(3).record)).ok).toBe(false)
    expect((await journal.read(workspace, 'session-1', 0, 10)).records).toHaveLength(2)
  })

  it('repairs a torn line so the next successful record is readable', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const journal = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) {
          await appendFile(file, '{"torn":', 'utf8')
          throw new Error('partial write')
        }
        await appendFile(file, line, 'utf8')
      },
    })
    const entry = (index: number, summary: string): ReturnType<Journal['record']> =>
      journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary,
        bytes: summary.length,
        truncated: false,
      })
    expect((await journal.append(workspace, entry(1, 'first').record)).ok).toBe(true)
    expect((await journal.append(workspace, entry(2, 'second').record)).ok).toBe(false)
    expect((await journal.append(workspace, entry(3, 'third').record)).ok).toBe(true)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records.map((record) => record.summary)).toEqual(['first', 'third'])
  })

  it('keeps the workspace under its cap for concurrent appends', async () => {
    const workspace = await tempWorkspace()
    const journal = new Journal({ maxWorkspaceBytes: 400 })
    await Promise.all(
      ['a', 'b', 'c', 'd'].map(async (session) => {
        const { record } = journal.record({
          at: 1,
          session,
          kind: 'tools/result',
          subject: 'read',
          summary: 'x'.repeat(150),
          bytes: 150,
          truncated: false,
        })
        expect((await journal.append(workspace, record)).ok).toBe(true)
      }),
    )
    const files = await readdir(eventsDirectory(workspace))
    let total = 0
    for (const name of files) {
      total += (await stat(join(eventsDirectory(workspace), name))).size
    }
    expect(total).toBeLessThanOrEqual(400)
  })

  it('publishes workspace health on boot and on every event', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    host.emit(
      'tools/result',
      { agent: host.agent, callId: 'call-health', name: 'read', arguments: {} },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(healthFile, (text) => {
      if (text === undefined) return false
      const current = JSON.parse(text) as Record<string, unknown>
      return typeof current.lastEventAt === 'number' && typeof current.lastCheckAt === 'number'
    })
    const health = (await readHealth()) ?? {}
    expect(health.listenerCount).toBeGreaterThanOrEqual(4)
    expect(typeof health.triggerCount).toBe('number')
    expect(health.journalWritable).toBe(true)
    expect(typeof health.lastCheckAt).toBe('number')
  })

  it('leaves committed records readable when the repair truncation fails', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const journal = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) {
          await appendFile(file, '{"torn":', 'utf8')
          throw new Error('partial write')
        }
        await appendFile(file, line, 'utf8')
      },
      truncateFile: async () => {
        throw new Error('truncate failed')
      },
    })
    const entry = (index: number): ReturnType<Journal['record']> =>
      journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary: `entry-${String(index)}`,
        bytes: 5,
        truncated: false,
      })
    expect((await journal.append(workspace, entry(1).record)).ok).toBe(true)
    expect((await journal.append(workspace, entry(2).record)).ok).toBe(false)
    expect((await journal.append(workspace, entry(3).record)).ok).toBe(false)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records.map((record) => record.summary)).toEqual(['entry-1'])
  })

  it('repairs one session file even when another session appends in between', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const journal = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) {
          await appendFile(file, '{"torn":', 'utf8')
          throw new Error('partial write')
        }
        await appendFile(file, line, 'utf8')
      },
    })
    const entry = (session: string, index: number): ReturnType<Journal['record']> =>
      journal.record({
        at: index,
        session,
        kind: 'tools/result',
        subject: 'read',
        summary: `${session}-${String(index)}`,
        bytes: 5,
        truncated: false,
      })
    expect((await journal.append(workspace, entry('a', 1).record)).ok).toBe(true)
    expect((await journal.append(workspace, entry('a', 2).record)).ok).toBe(false)
    expect((await journal.append(workspace, entry('b', 1).record)).ok).toBe(true)
    expect((await journal.append(workspace, entry('a', 3).record)).ok).toBe(true)
    const { records } = await journal.read(workspace, 'a', 0, 10)
    expect(records.map((record) => record.summary)).toEqual(['a-1', 'a-3'])
  })

  it('repairs a torn file when a new Journal instance takes over', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    const first = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) {
          await appendFile(file, '{"torn":', 'utf8')
          throw new Error('partial write')
        }
        await appendFile(file, line, 'utf8')
      },
    })
    const entry = (index: number): ReturnType<Journal['record']> =>
      first.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary: `entry-${String(index)}`,
        bytes: 5,
        truncated: false,
      })
    expect((await first.append(workspace, entry(1).record)).ok).toBe(true)
    expect((await first.append(workspace, entry(2).record)).ok).toBe(false)
    const second = new Journal()
    expect((await second.append(workspace, entry(3).record)).ok).toBe(true)
    const { records } = await second.read(workspace, 'session-1', 0, 10)
    expect(records.map((record) => record.summary)).toEqual(['entry-1', 'entry-3'])
  })

  it('records a workspace change under the session active there', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    await step(host, host.agent, 1, 1)
    await waitFor(() => host.fsWatchers.length > 0)
    await mkdir(join(workspace, 'openspec', 'changes', 'add-x'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'add-x', 'tasks.md'),
      '- [ ] 1.1\n',
      'utf8',
    )
    host.fireFs()
    await waitFor(async () =>
      (await journal.read(workspace, 'session-1', 0, 50)).records.some(
        (record) => record.kind === 'fs.change',
      ),
    )
    const record = (await journal.read(workspace, 'session-1', 0, 50)).records.find(
      (entry) => entry.kind === 'fs.change',
    )
    expect(record?.session).toBe('session-1')
    expect(record?.subject).toContain('openspec/changes/add-x/tasks.md')
    expect(record?.summary).toContain('created')
    expect(record?.turn).toBe(1)
    expect(
      record?.triggers?.some(
        (evaluation) =>
          evaluation.id === 'openspec-tasks-checked' &&
          evaluation.matched &&
          evaluation.reason === 'would-fire',
      ),
    ).toBe(true)
  })

  it('does not watch a disposable review snapshot workspace', async () => {
    const base = await tempWorkspace()
    const workspace = join(base, '.dsh', 'workflows', 'snapshots', 'review-unit')
    await mkdir(join(workspace, 'openspec', 'changes', 'add-x'), { recursive: true })
    const host = createHost(workspace)
    apply(host.ctx as never)
    await step(host, host.agent, 1, 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(host.fsWatchers).toHaveLength(0)
    const journal = new Journal()
    await waitFor(async () =>
      (await journal.read(workspace, 'session-1', 0, 50)).records.some(
        (record) => record.kind === 'agent/pre-step',
      ),
    )
    host.dispose()
  })

  it('fails the append when the repair read fails and preserves both records on retry', async () => {
    const workspace = await tempWorkspace()
    let calls = 0
    let failRead = false
    const journal = new Journal({
      writeLine: async (file, line) => {
        calls += 1
        if (calls === 2) {
          await appendFile(file, '{"torn":', 'utf8')
          throw new Error('partial write')
        }
        await appendFile(file, line, 'utf8')
      },
      readText: async (file) => {
        if (failRead) {
          const error = new Error('EIO') as NodeJS.ErrnoException
          error.code = 'EIO'
          throw error
        }
        return readFile(file, 'utf8')
      },
    })
    const entry = (index: number): ReturnType<Journal['record']> =>
      journal.record({
        at: index,
        session: 'session-1',
        kind: 'tools/result',
        subject: 'read',
        summary: `entry-${String(index)}`,
        bytes: 5,
        truncated: false,
      })
    expect((await journal.append(workspace, entry(1).record)).ok).toBe(true)
    expect((await journal.append(workspace, entry(2).record)).ok).toBe(false)
    failRead = true
    expect((await journal.append(workspace, entry(3).record)).ok).toBe(false)
    failRead = false
    expect((await journal.append(workspace, entry(3).record)).ok).toBe(true)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records.map((record) => record.summary)).toEqual(['entry-1', 'entry-3'])
  })

  it('publishes health for a live session without waiting for an event', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(healthFile, (text) => {
      if (text === undefined) return false
      const current = JSON.parse(text) as Record<string, unknown>
      return current.listenerCount === 6 && typeof current.lastCheckAt === 'number'
    })
    const health = (await readHealth()) ?? {}
    expect(health.listenerCount).toBe(6)
    expect(health.triggerCount).toBe(8)
    expect(health.journalWritable).toBe(true)
    expect(health.lastEventAt).toBeUndefined()
    expect(typeof health.lastCheckAt).toBe('number')
    host.dispose()
  })

  it('reports a failed listener registration as listener-down', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace, { failOn: 'agent/turn-stopping' })
    apply(host.ctx as never)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(
      healthFile,
      (text) => text !== undefined && text.includes('registration failed'),
    )
    const health = (await readHealth()) ?? {}
    expect(health.listenerCount).toBeLessThan(6)
    expect(String(health.lastError)).toContain('registration failed')
    host.dispose()
  })

  it('records a scoped listener registration failure in health', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace, { failScopedOn: 'subagent/start' })
    apply(host.ctx as never)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(
      healthFile,
      (text) => text !== undefined && text.includes('scoped registration failed'),
    )
    expect(Number((await readHealth())?.listenerCount)).toBeLessThan(6)
    host.dispose()
  })

  it('reports a failed change-watcher registration as listener-down', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace, { failFsWatch: true })
    apply(host.ctx as never)
    await step(host, host.agent, 1, 1)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(healthFile, (text) => {
      if (text === undefined) return false
      const current = JSON.parse(text) as Record<string, unknown>
      return (
        Number(current.listenerCount) < 6 &&
        String(current.lastError ?? '').includes('watch failed')
      )
    })
    expect(String((await readHealth())?.lastError)).toContain('watch failed')
    expect(Number((await readHealth())?.listenerCount)).toBeLessThan(6)
    host.dispose()
  })

  it('keeps a post-boot scoped registration failure visible after the watcher starts', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const late = host.addAgent('late', undefined, undefined, true)
    host.emit('agent/created', { agent: late, source: 'fresh' })
    await step(host, host.agent, 1, 1)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(
      healthFile,
      (text) => text !== undefined && text.includes('scoped registration failed'),
    )
    expect(Number((await readHealth())?.listenerCount)).toBeLessThan(6)
    host.dispose()
  })

  it('attributes a file change made right after session boot without an agent event', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    await waitFor(() => host.fsWatchers.length > 0)
    await mkdir(join(workspace, 'openspec', 'changes', 'add-boot'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'add-boot', 'tasks.md'),
      '- [ ] 1.1\n',
      'utf8',
    )
    host.fireFs()
    const journal = new Journal()
    await waitFor(async () =>
      (await journal.read(workspace, 'session-1', 0, 50)).records.some(
        (record) => record.kind === 'fs.change',
      ),
    )
    const record = (await journal.read(workspace, 'session-1', 0, 50)).records.find(
      (entry) => entry.kind === 'fs.change',
    )
    expect(record?.session).toBe('session-1')
    expect(record?.subject).toContain('add-boot/tasks.md')
    host.dispose()
  })

  it('disposes a watcher that finishes initializing after plugin unload', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace, { deferFsWatch: true })
    apply(host.ctx as never)
    await waitFor(() => host.fsWatchers.length > 0)
    host.dispose()
    host.resolveFsWatch()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(host.fsClosed.length).toBeGreaterThan(0)
  })

  it('keeps every trigger evaluation when oversized metadata must be truncated', async () => {
    const workspace = await tempWorkspace()
    const journal = new Journal()
    const long = `${'变更'.repeat(120)}2.5.json`
    const triggers = Array.from({ length: 9 }, (_, index) => ({
      id: `trigger-${String(index)}`,
      matched: index < 2,
      reason: index < 2 ? 'would-fire' : 'event-mismatch',
      path: long,
      filter: `path: ${long}`,
    }))
    const { record, truncated } = journal.record({
      at: 1,
      session: 'session-1',
      kind: 'fs.change',
      subject: `openspec/changes/${long}`,
      summary: long,
      bytes: long.length,
      truncated: false,
      triggers,
    })
    expect(truncated).toBe(true)
    expect(record.triggers).toHaveLength(9)
    expect(record.triggers?.filter((evaluation) => evaluation.matched)).toHaveLength(2)
    expect(Buffer.byteLength(JSON.stringify(record), 'utf8')).toBeLessThanOrEqual(4096)
    expect((await journal.append(workspace, record)).ok).toBe(true)
    const { records } = await journal.read(workspace, 'session-1', 0, 10)
    expect(records[0]?.triggers).toHaveLength(9)
    expect(records[0]?.triggers?.map((evaluation) => evaluation.id)).toEqual(
      triggers.map((trigger) => trigger.id),
    )
  })

  it('does not read a session journal through a link that escapes the workspace', async () => {
    const workspace = await tempWorkspace()
    const external = await tempWorkspace()
    const { record } = new Journal().record({
      at: 1,
      session: 'session-1',
      kind: 'tools/result',
      subject: 'read',
      summary: 'read ok',
      bytes: 3,
      truncated: false,
    })
    await writeFile(join(external, 'session-1.jsonl'), `${JSON.stringify(record)}\n`, 'utf8')
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    try {
      await symlink(external, join(workspace, '.dsh', 'workflows', 'events'), 'junction')
    } catch (error) {
      if (linkPermissionError(error)) return
      throw error
    }
    const { records } = await new Journal().read(workspace, 'session-1', 0, 10)
    expect(records).toEqual([])
  })

  it('does not read a single linked .jsonl file or its rotation', async () => {
    const workspace = await tempWorkspace()
    const external = await tempWorkspace()
    const { record } = new Journal().record({
      at: 1,
      session: 'session-1',
      kind: 'tools/result',
      subject: 'delegate',
      summary: 'delegate review started; run: run-mw6abcde-1234abcd',
      bytes: 3,
      truncated: false,
    })
    await writeFile(join(external, 'session-1.jsonl'), `${JSON.stringify(record)}\n`, 'utf8')
    await writeFile(join(external, 'session-1.jsonl.1'), `${JSON.stringify(record)}\n`, 'utf8')
    const events = join(workspace, '.dsh', 'workflows', 'events')
    await mkdir(events, { recursive: true })
    try {
      await symlink(join(external, 'session-1.jsonl'), join(events, 'session-1.jsonl'), 'file')
      await symlink(join(external, 'session-1.jsonl.1'), join(events, 'session-1.jsonl.1'), 'file')
    } catch (error) {
      if (linkPermissionError(error)) return
      throw error
    }
    expect(await new Journal().read(workspace, 'session-1', 0, 10)).toEqual({ records: [] })
  })

  it('contains a listener whose journal write fails', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(workspace, '.dsh', 'workflows', 'events'), 'not a directory', 'utf8')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const host = createHost(workspace)
    apply(host.ctx as never)
    expect(() => {
      host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-2', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
    }).not.toThrow()
    await waitFor(() =>
      errors.mock.calls.some((call) =>
        String(call[0]).includes('workflows: the session journal could not be written'),
      ),
    )
    expect(errors.mock.calls.map((call) => String(call[0])).join('\n')).toContain(
      'workflows: the session journal could not be written',
    )
    const journalError = errors.mock.calls
      .map((call) => String(call[0]))
      .find((text) => text.includes('the session journal could not be written'))
    expect((journalError ?? '').length).toBeLessThan(300)
    const healthFile = join(workspace, '.dsh', 'workflows', 'health.json')
    const readHealth = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        return JSON.parse(await readFile(healthFile, 'utf8')) as Record<string, unknown>
      } catch {
        return undefined
      }
    }
    await waitForFileContent(healthFile, (text) => {
      if (text === undefined) return false
      const current = JSON.parse(text) as Record<string, unknown>
      return (
        current.journalWritable === false &&
        typeof current.lastError === 'string' &&
        typeof current.lastEventAt === 'number' &&
        typeof current.lastCheckAt === 'number'
      )
    })
    expect((await readHealth())?.journalWritable).toBe(false)
    const lastError = (await readHealth())?.lastError
    expect(typeof lastError).toBe('string')
    expect(String(lastError).length).toBeLessThanOrEqual(300)
  })
})

describe('bounded diagnostic records', () => {
  const recordBytes = (record: JournalRecord): number =>
    Buffer.byteLength(JSON.stringify(record), 'utf8')
  const weightedTotal = (record: JournalRecord): number =>
    (record.triggers ?? []).reduce((sum, evaluation) => sum + (evaluation.count ?? 1), 0)
  const weightedMatched = (record: JournalRecord): number =>
    (record.triggers ?? []).reduce(
      (sum, evaluation) => sum + (evaluation.matched ? (evaluation.count ?? 1) : 0),
      0,
    )
  const recordInput = (
    triggers: readonly TriggerEvaluationRecord[],
    overrides: Partial<Parameters<Journal['record']>[0]> = {},
  ): Parameters<Journal['record']>[0] => ({
    at: 1_762_500_000_000,
    session: 'session-1',
    kind: 'fs.change',
    subject: 'openspec/changes/add-x/tasks.md',
    summary: 'x',
    bytes: 1,
    truncated: false,
    triggers,
    ...overrides,
  })

  it('leaves a fitting version-one record byte-identical without additive fields', () => {
    const fixture: JournalRecord = {
      v: 1,
      at: 1_762_500_000_000,
      session: 'session-1',
      turn: 2,
      step: 1,
      kind: 'tools/result',
      subject: 'read',
      callId: 'call-1',
      ok: true,
      summary: 'read ok',
      bytes: 7,
      truncated: false,
      triggers: [
        { id: 'agent-turn-start', matched: true, reason: 'would-fire', path: 'openspec/x' },
      ],
      phases: [{ phase: 'queue-wait', start: 1, end: 2 }],
    }
    const original = JSON.stringify(fixture)
    const capped = capRecord(fixture)
    expect(capped.truncated).toBe(false)
    expect(capped.record).toEqual(fixture)
    expect(JSON.stringify(capped.record)).toBe(original)
    expect(capped.record.triggers?.[0]).not.toHaveProperty('count')
    expect(capped.record).not.toHaveProperty('omittedCount')
    expect(capped.record).not.toHaveProperty('omittedMatched')
  })

  it('aggregates 42 equivalent evaluations with a positive count instead of dropping them', () => {
    const long = 'x'.repeat(200)
    const triggers = Array.from(
      { length: 42 },
      (): TriggerEvaluationRecord => ({
        id: 'definition:retro',
        matched: true,
        reason: 'run-created',
        path: long,
        filter: long,
        detail: long,
      }),
    )
    const journal = new Journal()
    const { record, truncated } = journal.record(recordInput(triggers))
    expect(truncated).toBe(true)
    expect(record.truncated).toBe(true)
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.triggers).toHaveLength(1)
    expect(record.triggers?.[0]).toMatchObject({
      id: 'definition:retro',
      matched: true,
      reason: 'run-created',
      count: 42,
    })
    expect(weightedTotal(record)).toBe(42)
    expect(record.omittedCount).toBeUndefined()
    expect(record.omittedMatched).toBeUndefined()
  })

  it('aggregates repeated evaluations before summary and subject shrinking alone can fit the record', () => {
    const triggers = Array.from({ length: 42 }, () => ({
      id: 'definition:retro',
      matched: true,
      reason: 'run-created',
      detail: 'x'.repeat(100),
    }))
    const { record } = new Journal().record(
      recordInput(triggers, {
        summary: '长'.repeat(2_000),
        subject: '主题'.repeat(500),
      }),
    )
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.triggers).toEqual([
      { id: 'definition:retro', matched: true, reason: 'run-created', count: 42 },
    ])
    expect(record.summary.length).toBeLessThan(2_000)
    expect(record.truncated).toBe(true)
  })

  it('prioritizes run links and errors when 42 evaluations exceed the cap', () => {
    const runRows = Array.from({ length: 3 }, (_, index) => ({
      id: `definition:spec-review-${'r'.repeat(30)}-${String(index)}`,
      matched: true,
      reason: 'run-created',
      runId: `run-spec-${'x'.repeat(22)}-${String(index)}`,
    }))
    const errorRows = Array.from({ length: 5 }, (_, index) => ({
      id: `definition:task-review-${'e'.repeat(30)}-${String(index)}`,
      matched: false,
      reason: 'error',
    }))
    const ordinaryRows = Array.from({ length: 34 }, (_, index) => ({
      id: `definition:ordinary-${'o'.repeat(30)}-${String(index)}`,
      matched: false,
      reason: 'event-mismatch',
    }))
    const triggers = [
      ...ordinaryRows.slice(0, 17),
      ...runRows,
      ...errorRows,
      ...ordinaryRows.slice(17),
    ]
    const journal = new Journal()
    const { record } = journal.record(recordInput(triggers))
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.triggers?.filter((row) => row.runId !== undefined)).toHaveLength(3)
    expect(
      record.triggers?.filter((row) => row.runId !== undefined).map((row) => row.runId),
    ).toEqual(runRows.map((row) => row.runId))
    expect(
      new Set(record.triggers?.filter((row) => row.reason === 'error').map((row) => row.id)),
    ).toEqual(new Set(errorRows.map((row) => row.id)))
    expect(record.omittedCount).toBe(42 - weightedTotal(record))
    expect(record.omittedCount).toBeGreaterThan(0)
    expect(record.omittedMatched).toBe(3 - weightedMatched(record))
    expect(journal.record(recordInput(triggers)).record).toEqual(record)
  })

  it('compacts 76 mixed evaluations deterministically with exact omitted counts', () => {
    const runRows = Array.from({ length: 12 }, (_, index) => ({
      id: `definition:spec-review-${'r'.repeat(24)}-${String(index)}`,
      matched: true,
      reason: 'run-created',
      runId: `run-spec-${'x'.repeat(20)}-${String(index)}`,
    }))
    const errorRows = Array.from({ length: 8 }, (_, index) => ({
      id: `definition:task-review-${'e'.repeat(24)}-${String(index)}`,
      matched: false,
      reason: 'error',
    }))
    const ordinaryRows = Array.from({ length: 26 }, (_, index) => ({
      id: `definition:ordinary-${'o'.repeat(24)}-${String(index)}`,
      matched: false,
      reason: 'event-mismatch',
    }))
    const matchedOrdinaryRows = Array.from({ length: 30 }, () => ({
      id: `definition:retro-ordinary-${'m'.repeat(80)}`,
      matched: true,
      reason: 'would-fire',
      detail: 'would '.repeat(50),
    }))
    const triggers: TriggerEvaluationRecord[] = [
      ...runRows,
      ...errorRows,
      ...ordinaryRows,
      ...matchedOrdinaryRows,
    ]
    expect(triggers).toHaveLength(76)
    const journal = new Journal()
    const first = journal.record(recordInput(triggers)).record
    const second = journal.record(recordInput(triggers)).record
    expect(second).toEqual(first)
    expect(first.truncated).toBe(true)
    expect(recordBytes(first)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(first.triggers?.filter((row) => row.runId !== undefined)).toHaveLength(12)
    expect(first.triggers?.filter((row) => row.reason === 'error')).toHaveLength(8)
    const retainedRunIds = first.triggers
      ?.filter((row) => row.runId !== undefined)
      .map((row) => row.runId)
    expect(retainedRunIds).toEqual(runRows.map((row) => row.runId))
    expect(first.omittedCount).toBe(76 - weightedTotal(first))
    expect(first.omittedCount).toBeGreaterThan(0)
    expect(first.omittedMatched).toBe(12 + 30 - weightedMatched(first))
    expect(first.omittedMatched).toBeGreaterThan(0)
    expect(weightedTotal(first) + (first.omittedCount ?? 0)).toBe(76)
    expect(weightedMatched(first) + (first.omittedMatched ?? 0)).toBe(42)
  })

  it('restores the subject and summary when omitting evaluations frees space at 42 and 76 rows', () => {
    const runRows = (count: number): TriggerEvaluationRecord[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `definition:spec-review-${'r'.repeat(24)}-${String(index)}`,
        matched: true,
        reason: 'run-created',
        runId: `run-spec-${'x'.repeat(20)}-${String(index)}`,
      }))
    const errorRows = (count: number): TriggerEvaluationRecord[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `definition:task-review-${'e'.repeat(24)}-${String(index)}`,
        matched: false,
        reason: 'error',
      }))
    const ordinaryRows = (count: number): TriggerEvaluationRecord[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `definition:ordinary-${'o'.repeat(24)}-${String(index)}`,
        matched: false,
        reason: 'event-mismatch',
      }))
    const matchedOrdinaryRows = Array.from({ length: 30 }, () => ({
      id: `definition:retro-ordinary-${'m'.repeat(80)}`,
      matched: true,
      reason: 'would-fire',
      detail: 'would '.repeat(50),
    }))
    const cases: Array<[number, TriggerEvaluationRecord[]]> = [
      [42, [...runRows(3), ...errorRows(5), ...ordinaryRows(34)]],
      [76, [...runRows(12), ...errorRows(8), ...ordinaryRows(26), ...matchedOrdinaryRows]],
    ]
    const journal = new Journal()
    for (const [count, triggers] of cases) {
      expect(triggers).toHaveLength(count)
      const { record } = journal.record(
        recordInput(triggers, {
          kind: 'tools/result',
          subject: 'read',
          callId: 'call-1',
          ok: true,
          summary: 'read ok; output omitted',
        }),
      )
      expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
      expect(record.subject).toBe('read')
      if (record.summary !== 'read ok; output omitted') {
        expect(recordBytes({ ...record, summary: 'read ok; output omitted' })).toBeGreaterThan(
          MAX_RECORD_BYTES,
        )
      }
      expect(record.callId).toBe('call-1')
      expect(record.ok).toBe(true)
      expect(record.omittedCount ?? 0).toBeGreaterThan(0)
      expect(record.truncated).toBe(true)
    }
  })

  it('keeps all run links at the 4096-byte boundary before dropping the summary', () => {
    const runRows: TriggerEvaluationRecord[] = Array.from({ length: 32 }, (_, index) => ({
      id: 'definition:task-check',
      matched: true,
      reason: 'run-created',
      runId: `run-${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`,
    }))
    const errorRows: TriggerEvaluationRecord[] = Array.from({ length: 10 }, (_, index) => ({
      id: `definition:flow-${String(index)}`,
      matched: false,
      reason: 'error',
    }))
    const journal = new Journal()
    const { record } = journal.record(
      recordInput([...runRows, ...errorRows], {
        at: 1_762_500_000_000,
        session: '[secret]',
        turn: 2,
        kind: 'tools/result',
        subject: 'mcp__workflows__review__check_session_state',
        callId: 'call-1234567890123456',
        ok: true,
        bytes: 12,
        summary: 'tool ok; output omitted',
      }),
    )
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(
      record.triggers?.filter((row) => row.runId !== undefined).map((row) => row.runId),
    ).toEqual(runRows.map((row) => row.runId))
    expect(record.omittedCount).toBe(10)
    expect(record.omittedMatched).toBe(0)
  })

  it('keeps distinct run links separate when the evaluation identity matches', () => {
    const sharedId = `definition:task-review-${'s'.repeat(30)}`
    const runRows: TriggerEvaluationRecord[] = Array.from({ length: 2 }, (_, index) => ({
      id: sharedId,
      matched: true,
      reason: 'run-created',
      runId: `run-${'i'.repeat(34)}-${String(index)}`,
    }))
    const filler: TriggerEvaluationRecord[] = Array.from({ length: 48 }, (_, index) => ({
      id: `definition:ordinary-${'o'.repeat(36)}-${String(index)}`,
      matched: false,
      reason: 'event-mismatch',
    }))
    const journal = new Journal()
    const { record } = journal.record(recordInput([...runRows, ...filler]))
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.omittedCount).toBeGreaterThan(0)
    expect(record.triggers?.filter((row) => row.runId !== undefined)).toEqual(
      runRows.map((row) => ({
        id: row.id,
        matched: row.matched,
        reason: row.reason,
        runId: row.runId,
      })),
    )
  })

  it('orders aggregated evaluations by their latest occurrence', () => {
    const id = `definition:task-review-${'l'.repeat(40)}`
    const firstRun = `run-${'a'.repeat(38)}`
    const secondRun = `run-${'b'.repeat(38)}`
    const special: TriggerEvaluationRecord[] = [
      { id, matched: true, reason: 'run-created', runId: firstRun },
      { id, matched: true, reason: 'run-created', runId: secondRun },
      { id, matched: false, reason: 'error' },
      { id, matched: true, reason: 'run-created', runId: firstRun },
    ]
    const filler: TriggerEvaluationRecord[] = Array.from({ length: 48 }, (_, index) => ({
      id: `definition:ordinary-${'o'.repeat(50)}-${String(index)}`,
      matched: false,
      reason: 'event-mismatch',
    }))
    const journal = new Journal()
    const { record } = journal.record(recordInput([...special, ...filler]))
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.omittedCount).toBeGreaterThan(0)
    expect(record.triggers?.slice(0, 3)).toEqual([
      { id, matched: true, reason: 'run-created', runId: secondRun },
      { id, matched: false, reason: 'error' },
      { id, matched: true, reason: 'run-created', runId: firstRun, count: 2 },
    ])
  })

  it('keeps distinct run links exact and omits whole rows for 76 run-linked evaluations', () => {
    const triggers: TriggerEvaluationRecord[] = Array.from({ length: 76 }, (_, index) => ({
      id: `definition:run-${'r'.repeat(22)}-${String(index)}`,
      matched: true,
      reason: 'run-created',
      runId: `run-${'x'.repeat(24)}-${String(index)}`,
    }))
    const journal = new Journal()
    const { record } = journal.record(recordInput(triggers))
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    const retained = record.triggers ?? []
    expect(retained.length).toBeGreaterThan(0)
    const runIds = retained.map((row) => row.runId)
    expect(new Set(runIds).size).toBe(retained.length)
    for (const row of retained) {
      const original = triggers.find((entry) => entry.runId === row.runId)
      expect(original?.id).toBe(row.id)
      expect(row.count).toBeUndefined()
      expect(row.id.endsWith('…')).toBe(false)
    }
    expect(record.omittedCount).toBe(76 - retained.length)
    expect(record.omittedMatched).toBe(76 - retained.length)
    expect(journal.record(recordInput(triggers)).record).toEqual(record)
  })

  it('bounds oversized multibyte metadata, redacts secrets, and preserves callId/ok where they fit', () => {
    const callId = `call-"\n\t\r${'🔐'.repeat(900)}`
    const journal = new Journal()
    const { record, truncated } = journal.record(
      recordInput(
        Array.from({ length: 42 }, (_, index) => ({
          id: `definition:heavy-${'x'.repeat(100)}-${String(index)}`,
          matched: index % 7 === 0,
          reason: index % 7 === 0 ? 'would-fire' : 'event-mismatch',
          path: `openspec/changes/${'变更'.repeat(100)}-${String(index)}`,
        })),
        {
          session: `session-${'セッション🔐'.repeat(600)}`,
          kind: `fs.change-${'k'.repeat(5000)}`,
          subject: `subject-"\u005c-\n-${'主题'.repeat(400)}`,
          summary: `Authorization: Bearer synthetic-close-secret ${'summary'.repeat(800)}`,
          callId,
          ok: false,
          bytes: Number.MAX_SAFE_INTEGER,
        },
      ),
    )
    expect(truncated).toBe(true)
    expect(record.truncated).toBe(true)
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.v).toBe(1)
    expect(record.at).toBe(1_762_500_000_000)
    expect(record.session.startsWith('session-')).toBe(true)
    expect(record.kind.startsWith('fs.change-')).toBe(true)
    expect(record.callId?.startsWith('call-')).toBe(true)
    expect(record.ok).toBe(false)
    expect(record.bytes).toBe(Number.MAX_SAFE_INTEGER)
    expect(JSON.stringify(record)).not.toContain('synthetic-close-secret')
    expect(JSON.stringify(record)).not.toContain('\uFFFD')
    expect(JSON.parse(JSON.stringify(record))).toEqual(record)
  })

  it('trims valid phases before omitting evaluations and keeps the line valid', () => {
    const phases = Array.from({ length: 32 }, (_, index) => ({
      phase: `listener:turn-${String(index)}:${'l'.repeat(48)}:before`,
      start: index,
      end: index + 1,
    }))
    const triggers: TriggerEvaluationRecord[] = Array.from({ length: 9 }, (_, index) => ({
      id: `definition:phase-${String(index)}-${'t'.repeat(40)}`,
      matched: index === 0,
      reason: index === 0 ? 'run-created' : 'event-mismatch',
    }))
    const journal = new Journal()
    const { record } = journal.record(recordInput(triggers, { phases }))
    expect(recordBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES)
    expect(record.truncated).toBe(true)
    expect(record.phases?.length ?? 0).toBeGreaterThan(0)
    expect(record.phases?.length ?? 0).toBeLessThan(phases.length)
    expect(phases.slice(0, record.phases?.length).map((entry) => entry.phase)).toEqual(
      record.phases?.map((entry) => entry.phase),
    )
    expect(record.triggers?.map((entry) => entry.id)).toEqual(triggers.map((entry) => entry.id))
    expect(record.omittedCount).toBeUndefined()
    expect(weightedTotal(record)).toBe(9)
  })
})

describe('step phase timing', { timeout: 300_000 }, () => {
  it('journals paired marks that separate queue wait, recorder, and the delegation sides', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    const unregisterIntent = definitionsRegistry.register({
      source: '@test/journal-intent',
      definitions: [
        {
          v: 1,
          id: 'journal-intent-watch',
          name: 'Journal intent watch',
          version: 1,
          trigger: {
            kind: 'intent',
            match: { intent: 'new-change', classifier: 'heuristic-v1' },
            mode: 'shadow',
            dedupe: 'turn',
          },
          settings: {
            allowModelStart: false,
            risk: 'low',
            gateOwnership: 'own',
            maxBlocks: 3,
            allowIntent: false,
          },
          steps: [
            {
              id: 'observe',
              title: 'Observe',
              executor: 'main',
              prompt: 'Observe.',
              evidence: { kind: 'file', path: 'out.md' },
              next: 'end',
            },
          ],
        },
      ],
      triggers: [],
    })
    apply(host.ctx as never)
    const journal = new Journal()
    const messages = [
      {
        role: 'user',
        source: { kind: 'user' },
        content: 'please create a new change for the bench',
      },
    ]
    let secondListenerCalls = 0
    host.listeners.get('agent/pre-step')?.push((_payload, next) => {
      secondListenerCalls += 1
      return (next as () => unknown)()
    })

    const emitStep = async (number: number, text: readonly unknown[]): Promise<unknown> =>
      host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: number,
          messages: text,
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )

    try {
      await emitStep(1, messages)
      // Background intent work completes without holding the pre-step; its
      // recorded evaluation proves the span has closed before the next step.
      await waitFor(async () =>
        (await journal.read(workspace, 'session-1', 0, 50)).records.some(
          (record) => record.kind === 'intent',
        ),
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      // The next step closes the previous one's pairing and journals it.
      await emitStep(2, [])
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })

      const phaseRecords = async (): Promise<Array<Record<string, unknown>>> =>
        (await journal.read(workspace, 'session-1', 0, 50)).records.filter(
          (record) => record.kind === 'agent/step-phases',
        ) as unknown as Array<Record<string, unknown>>
      await waitFor(async () => (await phaseRecords()).length === 2)
      const [first, second] = await phaseRecords()
      expect(first?.step).toBe(1)
      expect(first?.turn).toBe(1)
      expect(first?.subject).toBe('complete')
      const spans = (first?.phases ?? []) as Array<{ phase: string; start: number; end?: number }>
      const names = spans.map((span) => span.phase)
      for (const phase of [
        'queue-wait',
        'recorder',
        'intent',
        'listener:agent/pre-step:workflows:before',
        'listener:agent/pre-step:workflows:after',
      ]) {
        expect(names).toContain(phase)
      }
      // Two registered listeners do not share a trace phase: Workflows records
      // only its own identity and leaves the other listener to DSH measurement.
      expect(secondListenerCalls).toBeGreaterThan(0)
      expect(names.filter((name) => name.startsWith('listener:')).sort()).toEqual([
        'listener:agent/pre-step:workflows:after',
        'listener:agent/pre-step:workflows:before',
      ])
      // Admission acquisitions now publish their own shared-wait/shared-hold
      // pairs; the retired history-seeding phase is not synthesized here.
      expect(names).not.toContain('history-seeding')
      const intentSpan = spans.find((span) => span.phase === 'intent')
      expect(intentSpan?.start).toEqual(expect.any(Number))
      expect(intentSpan?.end).toEqual(expect.any(Number))
      // Every pair is closed on the journal's clock and never runs backwards.
      for (const span of spans) {
        expect(typeof span.start).toBe('number')
        expect(typeof span.end).toBe('number')
        expect(span.end as number).toBeGreaterThanOrEqual(span.start)
      }
      // The first record of a session waits for nothing: a measured zero, not a miss.
      const queueWait = spans.find((span) => span.phase === 'queue-wait')
      expect(queueWait).toBeDefined()
      expect(second?.step).toBe(2)
      // No prompt text reaches a timing record.
      expect(JSON.stringify(first)).not.toContain('bench')
    } finally {
      unregisterIntent()
    }
  })

  it('keeps an unfinished pair visible as started when the turn stops mid-step', async () => {
    const trace = new PhaseTrace(() => 0)
    trace.begin('recorder')
    expect(trace.snapshot().spans).toEqual([{ phase: 'recorder', start: 0 }])
    expect(trace.unfinished()).toBe(true)
    trace.end('missing')
    expect(trace.unfinished()).toBe(true)
    trace.end('recorder')
    expect(trace.unfinished()).toBe(false)
    const zero = new PhaseTrace(() => 7)
    zero.begin('queue-wait')
    zero.end('queue-wait')
    expect(zero.snapshot().spans).toEqual([{ phase: 'queue-wait', start: 7, end: 7 }])
    expect(zero.unfinished()).toBe(false)
  })

  it('closes overlapping operations of the same phase by their own id', () => {
    let now = 10
    const trace = new PhaseTrace(() => now)
    now = 20
    const first = trace.begin('shared-wait')
    now = 30
    const second = trace.begin('shared-wait')
    now = 40
    trace.end(first)
    now = 50
    expect(trace.snapshot().spans).toEqual([
      { phase: 'shared-wait', start: 20, end: 40 },
      { phase: 'shared-wait', start: 30 },
    ])
    expect(trace.unfinished()).toBe(true)
    trace.end(second)
    expect(trace.snapshot().spans).toEqual([
      { phase: 'shared-wait', start: 20, end: 40 },
      { phase: 'shared-wait', start: 30, end: 50 },
    ])
    expect(trace.unfinished()).toBe(false)
  })

  it('starts listener after-work only after next() returns and keeps phase records off the next step path', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    apply(host.ctx as never)
    const journal = new Journal()
    const messages = [{ role: 'user', source: { kind: 'user' }, content: 'plain task' }]
    let nextStarted = 0
    let nextReturned = 0
    const first = host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages,
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => {
        nextStarted = Date.now()
        await new Promise((resolve) => setTimeout(resolve, 35))
        nextReturned = Date.now()
        return { kind: 'continue' }
      },
    )
    await first
    // Delay telemetry writes; the next step's next() must not wait for them.
    const original = Journal.prototype.append
    let releaseTelemetry: () => void = () => undefined
    const telemetryGate = new Promise<void>((resolve) => {
      releaseTelemetry = resolve
    })
    let blockedTelemetry = false
    const spy = vi.spyOn(Journal.prototype, 'append').mockImplementation(async function (
      this: Journal,
      target: string,
      record: Parameters<Journal['append']>[1],
    ) {
      if (record.kind === 'agent/step-phases') {
        blockedTelemetry = true
        await telemetryGate
      }
      return original.call(this, target, record)
    })
    try {
      const before = Date.now()
      const stepTwo = host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 2,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      ) as Promise<unknown>
      const outcome = await Promise.race([
        stepTwo.then(() => 'done'),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 150)),
      ])
      expect(outcome).toBe('done')
      await waitFor(() => blockedTelemetry)
      expect(blockedTelemetry).toBe(true)
      expect(Date.now() - before).toBeLessThan(1000)
      releaseTelemetry()
      await waitFor(async () => {
        const records = (await journal.read(workspace, 'session-1', 0, 50)).records
        return records.some((record) => record.kind === 'agent/step-phases' && record.step === 1)
      })
      const phases = (await journal.read(workspace, 'session-1', 0, 50)).records.find(
        (record) => record.kind === 'agent/step-phases' && record.step === 1,
      )
      const spans = (phases?.phases ?? []) as Array<{ phase: string; start: number; end?: number }>
      const beforeSpan = spans.find(
        (span) => span.phase === 'listener:agent/pre-step:workflows:before',
      )
      const afterSpan = spans.find(
        (span) => span.phase === 'listener:agent/pre-step:workflows:after',
      )
      expect(beforeSpan?.end).toBeDefined()
      expect(afterSpan?.start).toBeDefined()
      expect(beforeSpan?.end as number).toBeLessThanOrEqual(nextStarted)
      expect(afterSpan?.start as number).toBeGreaterThanOrEqual(nextReturned)
    } finally {
      releaseTelemetry()
      spy.mockRestore()
    }
  })

  it('lets a stopped queued turn leave while its predecessor is blocked and keeps surviving order', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    // Block the session record queue behind a serialized tool result so the
    // stopped pre-step is skipped while the surviving steps keep their order.
    const unregister = definitionsRegistry.register({
      source: '@test/journal',
      definitions: [
        {
          v: 1,
          id: 'journal-start-watch',
          name: 'Journal start watch',
          version: 1,
          trigger: { kind: 'tool.result', match: {}, mode: 'active', dedupe: 'callId' },
          settings: {
            allowModelStart: false,
            risk: 'low',
            gateOwnership: 'own',
            maxBlocks: 3,
            allowIntent: false,
          },
          steps: [
            {
              id: 'observe',
              title: 'Observe',
              executor: 'main',
              prompt: 'Observe.',
              evidence: { kind: 'file', path: 'out.md' },
              next: 'end',
            },
          ],
        },
      ],
      triggers: [],
    })
    apply(host.ctx as never)
    const journal = new Journal()
    // Hold the cross-process admission lock so the first recorded event waits.
    const held = await acquireFileLock(workspace, 'admission', { timeoutMs: 1_000 })
    const emitStep = (step: number, signal: AbortSignal): Promise<unknown> =>
      host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step,
          messages: [],
          signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      ) as Promise<unknown>
    try {
      host.emit(
        'tools/result',
        { agent: host.agent, callId: 'journal-blocker', name: 'read', arguments: {} },
        { isError: false, content: [] },
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      const first = emitStep(1, new AbortController().signal)
      await new Promise((resolve) => setTimeout(resolve, 120))
      const stopController = new AbortController()
      const stopped = emitStep(2, stopController.signal)
      await new Promise((resolve) => setTimeout(resolve, 80))
      const third = emitStep(3, new AbortController().signal)
      stopController.abort()
      const outcome = await Promise.race([
        stopped.then(() => 'done'),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 300)),
      ])
      expect(outcome).toBe('done')
      await held()
      await Promise.all([first, stopped, third])
      await waitFor(
        async () =>
          (await journal.read(workspace, 'session-1', 0, 100)).records.filter(
            (record) => record.kind === 'agent/pre-step',
          ).length === 2,
      )
      const records = (await journal.read(workspace, 'session-1', 0, 100)).records.filter(
        (record) => record.kind === 'agent/pre-step',
      )
      expect(records.map((record) => record.step)).toEqual([1, 3])
    } finally {
      await held().catch(() => undefined)
      unregister()
    }
  })

  it('keeps the session record queue free while shared admission is held and pairs its queue-wait span', async () => {
    const workspace = await tempWorkspace()
    const host = createHost(workspace)
    // An active tool-result definition makes the blocking event use shared
    // admission instead of the observational fast lane.
    const unregister = definitionsRegistry.register({
      source: '@test/journal',
      definitions: [
        {
          v: 1,
          id: 'phase-queue-watch',
          name: 'Phase queue watch',
          version: 1,
          trigger: { kind: 'tool.result', match: {}, mode: 'active', dedupe: 'callId' },
          settings: {
            allowModelStart: false,
            risk: 'low',
            gateOwnership: 'own',
            maxBlocks: 3,
            allowIntent: false,
          },
          steps: [
            {
              id: 'observe',
              title: 'Observe',
              executor: 'main',
              prompt: 'Observe.',
              evidence: { kind: 'file', path: 'out.md' },
              next: 'end',
            },
          ],
        },
      ],
      triggers: [],
    })
    apply(host.ctx as never)
    const journal = new Journal()
    const emitStep = (step: number): Promise<unknown> =>
      host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      ) as Promise<unknown>
    let held: () => Promise<void> = async () => undefined
    try {
      // Step 1 establishes the turn baseline so step 2 reaches the recorder
      // without first paying the root fingerprint.
      await emitStep(1)
      // Hold shared admission so the next recorded event blocks inside the
      // session queue; step 2 must wait behind it and pair that wait.
      held = await acquireFileLock(workspace, 'admission', { timeoutMs: 1_000 })
      const blocker = host.emit(
        'tools/result',
        { agent: host.agent, callId: 'phase-queue-blocker', name: 'read', arguments: {} },
        { isError: false, content: [] },
      )
      await new Promise((resolve) => setTimeout(resolve, 40))
      const stepTwo = emitStep(2)
      await new Promise((resolve) => setTimeout(resolve, 80))
      const other = host.addAgent('session-2', 'subagent')
      const otherOutcome = await Promise.race([
        Promise.resolve(
          host.emit(
            'agent/pre-step',
            {
              agent: other,
              turn: 1,
              step: 1,
              messages: [],
              signal: new AbortController().signal,
              modelSelection: { provider: 'p', model: 'm' },
            },
            async () => ({ kind: 'continue' }),
          ),
        ).then(() => 'done'),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 500)),
      ])
      expect(otherOutcome).toBe('done')
      await new Promise((resolve) => setTimeout(resolve, 40))
      await held()
      await Promise.all([blocker, stepTwo])
      await emitStep(3)
      host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitFor(async () => {
        const records = (await journal.read(workspace, 'session-1', 0, 100)).records
        return records.some((record) => record.kind === 'agent/step-phases' && record.step === 2)
      })
      const record = (await journal.read(workspace, 'session-1', 0, 100)).records.find(
        (entry) => entry.kind === 'agent/step-phases' && entry.step === 2,
      ) as { phases?: Array<{ phase: string; start: number; end?: number }> } | undefined
      const queueWait = record?.phases?.find((span) => span.phase === 'queue-wait')
      expect(queueWait?.start).toEqual(expect.any(Number))
      expect(queueWait?.end).toEqual(expect.any(Number))
      expect(queueWait?.end as number).toBeGreaterThanOrEqual(queueWait?.start as number)
      expect(record?.phases?.some((span) => span.phase === 'recorder')).toBe(true)
    } finally {
      await held().catch(() => undefined)
      unregister()
    }
  })
})
