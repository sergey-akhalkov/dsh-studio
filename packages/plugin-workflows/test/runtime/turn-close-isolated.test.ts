import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import {
  capRecord,
  eventsDirectory,
  type JournalRecord,
  MAX_RECORD_BYTES,
} from '../../src/host/journal.ts'
import { createRun, listAuthenticatedRunsReporting, runsDirectory } from '../../src/host/runs.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'

/**
 * Isolated Host lifecycle for task 3.1: real `apply`, handlers, HMAC run store,
 * journal and admission locks against throwaway workspace/DSH_HOME fixtures.
 *
 * Delayed Git/digest/review-settlement and held review preparation are covered
 * in live-isolated-matrix.test.ts and handler-cutover-latency.test.ts;
 * shared/protected refusal accounting and full turn-bound timeout recovery are
 * covered in host-wiring.test.ts and handler-cutover.test.ts (task 3.11).
 */

type Listener = (...args: unknown[]) => unknown
type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'
type SteerMessage = {
  readonly id?: string
  readonly role?: string
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
  readonly source?: unknown
}
type Steer = {
  readonly session: string
  readonly id: string
  readonly text: string
  readonly message: SteerMessage
}

const KEY = 'a'.repeat(64)
const realSetTimeout = globalThis.setTimeout
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const ORDINARY_HANDLERS = ['agent/pre-step', 'tools/pre-execute', 'tools/execute', 'tools/result']
const DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []
let workspace = ''
let previousHome: string | undefined
let previousKey: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  const root = await mkdtemp(join(tmpdir(), 'workflows-turn-close-isolated-'))
  DIRECTORIES.push(root)
  const home = join(root, 'dsh-home')
  workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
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

function fakeHost(ws: string, sessionIds: readonly string[]) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, unknown>()
  const steers: Steer[] = []
  const removed: string[] = []
  const ordinaryReturns: number[] = []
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
      steer: (message: SteerMessage) => {
        steers.push({
          session: id,
          id: String(message.id ?? ''),
          text: (message.content ?? []).map((block) => block.text ?? '').join(''),
          message,
        })
      },
      inject: () => {},
      inbox: {
        remove: (messageId: string) => {
          removed.push(messageId)
          return true
        },
      },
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
    const startedAt = performance.now()
    const registered = [...(listeners.get(name) ?? [])]
    if (WATERFALL_EVENTS.has(name)) {
      const payload = args[0]
      let next = args[1] as () => unknown
      for (const listener of [...registered].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      const result = await next()
      if (ORDINARY_HANDLERS.includes(name)) ordinaryReturns.push(performance.now() - startedAt)
      return result
    }
    let result: unknown
    for (const listener of registered) result = await listener(...args)
    if (ORDINARY_HANDLERS.includes(name)) ordinaryReturns.push(performance.now() - startedAt)
    return result
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) cleanup()
    listeners.clear()
  }
  const host = { ctx, agents, listeners, steers, removed, ordinaryReturns, emit, dispose }
  HOSTS.push(host)
  return host
}

function agentOf(host: ReturnType<typeof fakeHost>, id: string): Record<string, unknown> {
  const agent = host.agents.get(id)
  if (agent === undefined) throw new Error(`missing agent ${id}`)
  return agent
}

function gateMessage(steer: Steer): Record<string, unknown> {
  return {
    id: steer.id,
    role: 'user',
    content: steer.message.content ?? [{ type: 'text', text: steer.text }],
    source: { kind: 'workflows-gate' },
  }
}

function takePendingCloseSteer(
  host: ReturnType<typeof fakeHost>,
  session: string,
  consumed: Set<string>,
): Steer | undefined {
  const entry = host.steers.find(
    (steer) =>
      steer.session === session &&
      !consumed.has(steer.id) &&
      steer.text.includes('close preparation is automatic'),
  )
  if (entry !== undefined) consumed.add(entry.id)
  return entry
}

async function driveSession(
  host: ReturnType<typeof fakeHost>,
  session: string,
  callId: string,
  options: { readonly writePath?: string; readonly turn?: number } = {},
): Promise<void> {
  const agent = agentOf(host, session)
  const turn = options.turn ?? 1
  const signal = new AbortController().signal
  await host.emit('agent/created', { agent, source: 'fresh' })
  await host.emit(
    'agent/pre-step',
    {
      agent,
      turn,
      step: 1,
      messages: [
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Implement the hotfix' }],
        },
      ],
      signal,
    },
    async () => ({ kind: 'continue' }),
  )
  const toolName = options.writePath === undefined ? 'read' : 'write'
  const args =
    options.writePath === undefined
      ? { file_path: 'notes.md' }
      : { file_path: options.writePath, content: 'export const fixed = true\n' }
  await runToolCall(host, agent, callId, toolName, args)
  await host.emit(
    'agent/pre-step',
    {
      agent,
      turn,
      step: 2,
      messages: [],
      signal,
    },
    async () => ({ kind: 'continue' }),
  )
}

async function runToolCall(
  host: ReturnType<typeof fakeHost>,
  agent: Record<string, unknown>,
  callId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  let decision: unknown
  for (let attempt = 0; attempt < 500; attempt += 1) {
    decision = await host.emit(
      'tools/pre-execute',
      { agent, callId, name, arguments: args },
      async () => ({ kind: 'continue' }),
    )
    if ((decision as { kind?: string }).kind === 'continue') break
    await sleep(5)
  }
  expect(decision).toEqual({ kind: 'continue' })
  expect(
    await host.emit('tools/execute', { agent, callId, name, arguments: args }, async () => ({
      kind: 'continue',
    })),
  ).toEqual({ kind: 'continue' })
  await host.emit(
    'tools/result',
    { agent, callId, name, arguments: args },
    { isError: false, content: [{ type: 'text', text: 'ok' }] },
  )
}

async function writeSignedRunStore(ws: string, total = 2_149): Promise<void> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const base = createRun({
    id: 'run-0-00000000',
    definition: { id: 'retro', name: 'Retro', version: 1 },
    trigger: 'turn.stopping',
    session: 'other-session',
    workspace: ws,
    context: { name: 'demo' },
    steps: ['review'],
    now: 1_000,
  })
  const directory = runsDirectory(ws)
  await mkdir(directory, { recursive: true })
  for (let start = 0; start < total; start += 128) {
    const batch: Array<Promise<void>> = []
    for (let index = start; index < Math.min(total, start + 128); index += 1) {
      const id = `run-${index.toString(36)}-${index.toString(16).padStart(8, '0')}`
      const run = {
        ...base,
        id,
        status: 'completed' as const,
        createdAt: 1_000 + index,
        updatedAt: 1_000 + index,
        context: { name: 'demo', seq: index },
        steps: base.steps.map((step) => ({ ...step, state: 'done' as const })),
      }
      const stored = { ...run, signature: auth.sign('workflows/run/v1', run) }
      batch.push(writeFile(join(directory, `${id}.json`), `${JSON.stringify(stored)}\n`, 'utf8'))
    }
    await Promise.all(batch)
  }
}

async function seedLargeJournal(ws: string, session: string, count = 10_000): Promise<number> {
  const directory = eventsDirectory(ws)
  await mkdir(directory, { recursive: true })
  const line = `${JSON.stringify({
    v: 1,
    at: 900,
    session,
    kind: 'agent/pre-step',
    subject: 'pre-step',
    summary: 'seeded large-journal record '.repeat(7).trimEnd(),
    bytes: 210,
    truncated: false,
  })}\n`
  const file = join(directory, `${session}.jsonl`)
  await writeFile(file, line.repeat(count), 'utf8')
  return (await stat(file)).size
}

async function seedInvolvement(
  ws: string,
  session: string,
  count: number,
): Promise<readonly string[]> {
  const changes = Array.from(
    { length: count },
    (_unused, index) => `change-${String(index + 1).padStart(2, '0')}`,
  )
  await Promise.all(
    changes.map(async (change) => {
      const directory = join(ws, 'openspec', 'changes', change)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'tasks.md'), '- [ ] Pending task\n', 'utf8')
    }),
  )
  const directory = join(ws, '.dsh', 'workflows', 'involvement')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${session}.json`),
    `${JSON.stringify({ changes, at: 1 })}\n`,
    'utf8',
  )
  return changes
}

function percentile(values: readonly number[], fraction: number): number {
  // Nearest-rank: the smallest observed value with at least fraction of samples at or below it.
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(sorted.length * fraction) - 1)
  return sorted[index] ?? 0
}

function closeStatesObserved(
  events: ReadonlyArray<{
    readonly session: string
    readonly turn: number
    readonly state: CloseState
  }>,
  session: string,
  turn: number,
): CloseState[] {
  return events
    .filter((entry) => entry.session === session && entry.turn === turn)
    .map((entry) => entry.state)
}

async function waitForState(
  events: ReadonlyArray<{
    readonly session: string
    readonly turn: number
    readonly state: CloseState
  }>,
  session: string,
  turn: number,
  state: CloseState,
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!closeStatesObserved(events, session, turn).includes(state)) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${session}/${turn} ${state}; saw ${closeStatesObserved(events, session, turn).join(',')}`,
      )
    }
    await sleep(10)
  }
}

async function callTurnStoppingSequentially(
  host: ReturnType<typeof fakeHost>,
  payload: unknown,
): Promise<{ readonly elapsed: number; readonly result: unknown }> {
  const startedAt = performance.now()
  let result: unknown
  for (const listener of [...(host.listeners.get('agent/turn-stopping') ?? [])]) {
    result = await listener(payload)
  }
  return { elapsed: performance.now() - startedAt, result }
}

describe('isolated turn-close Host lifecycle', () => {
  it('stays responsive across two concurrent sessions with 2,149 signed runs, a large journal and a held admission lock', async () => {
    const workspaceBytes = await (async () => {
      await writeSignedRunStore(workspace)
      return seedLargeJournal(workspace, 'session-a')
    })()
    await seedInvolvement(workspace, 'session-a', 18)
    await seedInvolvement(workspace, 'session-b', 15)
    expect(workspaceBytes).toBeGreaterThan(2_000_000)
    const spans: HandlerSpan[] = []
    const closeEvents: Array<{ session: string; turn: number; state: CloseState }> = []
    const appended: JournalRecord[] = []
    const persisted: Array<{ id: string; definition: string; status: string; session: string }> = []
    const observers: WorkflowsObservers = {
      handlerSpan: (span) => spans.push({ ...span }),
      journalAppended: (_workspace, record) => appended.push(record),
      runPersisted: (_workspace, run) =>
        persisted.push({
          id: run.id,
          definition: run.definition.id,
          status: run.status,
          session: run.session,
        }),
      turnClosePrepared: (_workspace, session, turn, state) =>
        closeEvents.push({ session, turn, state: state as CloseState }),
    }
    const host = fakeHost(workspace, ['warmup', 'warmup2', 'session-a', 'session-b'])
    apply(host.ctx as never, {}, observers)
    const registeredCloseListeners = host.listeners.get('agent/turn-stopping')?.length ?? 0
    expect(registeredCloseListeners).toBeGreaterThan(0)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))

    for (let warmup = 0; warmup < 3; warmup += 1) {
      await Promise.all([
        driveSession(host, 'warmup', `call-warmup-write-${String(warmup)}`, {
          writePath: 'src/warmup.ts',
        }),
        driveSession(host, 'warmup2', `call-warmup-read-${String(warmup)}`),
      ])
    }
    for (let warmup = 0; warmup < 2; warmup += 1) {
      await callTurnStoppingSequentially(host, {
        agent: agentOf(host, 'warmup'),
        turn: 90 + warmup,
        signal: new AbortController().signal,
      })
    }
    await sleep(200)
    spans.length = 0
    appended.length = 0
    persisted.length = 0
    closeEvents.length = 0
    host.ordinaryReturns.length = 0
    await Promise.all([
      driveSession(host, 'session-a', 'call-write-a', { writePath: 'src/app.ts' }),
      driveSession(host, 'session-b', 'call-read-b'),
    ])
    for (let index = 0; index < 4; index += 1) {
      await runToolCall(host, agentOf(host, 'session-a'), `call-read-a-${String(index)}`, 'read', {
        file_path: `notes-${String(index)}.md`,
      })
      await runToolCall(host, agentOf(host, 'session-b'), `call-read-b-${String(index)}`, 'read', {
        file_path: `notes-${String(index)}.md`,
      })
    }
    await sleep(100)

    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    const closeReturns: number[] = []
    let closeAttempts = 0
    const signals = {
      'session-a': new AbortController(),
      'session-b': new AbortController(),
    }
    const consumedGateIds = new Set<string>()
    const nextSteps = { 'session-a': 3, 'session-b': 3 }
    const emitGateContinuation = async (
      session: keyof typeof nextSteps,
      gate: Steer,
    ): Promise<void> => {
      const step = nextSteps[session]
      nextSteps[session] = step + 1
      await host.emit(
        'agent/pre-step',
        {
          agent: agentOf(host, session),
          turn: 1,
          step,
          messages: [gateMessage(gate)],
          signal: signals[session].signal,
        },
        async () => ({ kind: 'continue' }),
      )
    }
    const attemptClose = async (session: keyof typeof nextSteps): Promise<void> => {
      const payload = {
        agent: agentOf(host, session),
        turn: 1,
        signal: signals[session].signal,
      }
      const attempt = await callTurnStoppingSequentially(host, payload)
      expect(attempt.result).toBeUndefined()
      closeReturns.push(attempt.elapsed)
      closeAttempts += 1
    }
    try {
      for (const session of ['session-a', 'session-b'] as const) {
        const steersBefore = host.steers.length
        await attemptClose(session)
        expect(
          host.steers
            .slice(steersBefore)
            .filter((entry) => entry.session === session)
            .map((entry) => entry.text)
            .join('\n'),
        ).toContain('close preparation is automatic')
        // Unchanged retries join the one in-flight attempt without starting another.
        for (let retry = 0; retry < 3; retry += 1) {
          const gate = takePendingCloseSteer(host, session, consumedGateIds)
          if (gate === undefined) {
            throw new Error(`${session}: expected a pending close gate message for retry`)
          }
          await emitGateContinuation(session, gate)
          await attemptClose(session)
        }
      }
      expect(
        closeStatesObserved(closeEvents, 'session-a', 1).filter((state) => state === 'started'),
      ).toHaveLength(1)
      expect(
        closeStatesObserved(closeEvents, 'session-b', 1).filter((state) => state === 'started'),
      ).toHaveLength(1)

      // Abort cancels one pending preparation and revokes its queued message.
      const pendingB = host.steers.filter((entry) => entry.session === 'session-b').at(-1)
      expect(pendingB?.id).toBeTypeOf('string')
      signals['session-b'].abort()
      expect(host.removed).toContain(pendingB?.id)
      expect(closeStatesObserved(closeEvents, 'session-b', 1)).toContain('cancelled')
    } finally {
      await release().catch(() => undefined)
    }

    await waitForState(closeEvents, 'session-a', 1, 'ready')
    const finalGate = takePendingCloseSteer(host, 'session-a', consumedGateIds)
    if (finalGate !== undefined) await emitGateContinuation('session-a', finalGate)
    await attemptClose('session-a')
    await waitForState(closeEvents, 'session-a', 1, 'consumed')
    await sleep(150)

    const statesA = closeStatesObserved(closeEvents, 'session-a', 1)
    expect(statesA.filter((state) => state === 'started')).toHaveLength(1)
    expect(statesA.filter((state) => state === 'ready')).toHaveLength(1)
    expect(statesA.filter((state) => state === 'consumed')).toHaveLength(1)
    expect(statesA).not.toContain('failed')
    expect(host.steers.some((entry) => entry.text.includes('close preparation timeout'))).toBe(
      false,
    )
    expect(host.steers.some((entry) => entry.text.includes('close preparation timeout'))).toBe(
      false,
    )

    // Signed seed accepted by the real host store listing, and no duplicate active retro run.
    const listing = await listAuthenticatedRunsReporting(workspace, auth)
    expect(listing.complete).toBe(true)
    expect(listing.runs.length).toBeGreaterThanOrEqual(2_149)
    expect(listing.runs.filter((run) => run.status === 'completed').length).toBeGreaterThanOrEqual(
      2_149,
    )
    const active = persisted.filter((run) => run.status === 'running' || run.status === 'blocked')
    expect(new Set(active.map((run) => `${run.session}:${run.definition}`)).size).toBe(
      active.length,
    )
    const retroRuns = persisted.filter(
      (run) => run.session === 'session-a' && run.definition === 'retro',
    )
    expect(new Set(retroRuns.map((run) => run.id)).size).toBe(retroRuns.length)
    expect(retroRuns.length).toBeLessThanOrEqual(1)

    // Tool results keep their call IDs and every appended journal record stays bounded.
    const resultCallIds = appended
      .filter((record) => record.kind === 'tools/result')
      .map((record) => record.callId)
    expect(resultCallIds).toEqual(expect.arrayContaining(['call-write-a', 'call-read-b']))
    expect(appended.length).toBeGreaterThan(0)
    for (const record of appended) {
      expect(Buffer.byteLength(JSON.stringify(record), 'utf8')).toBeLessThanOrEqual(
        MAX_RECORD_BYTES,
      )
    }

    // Handler own-work budgets: ordinary p95 <= 2 ms / max <= 10 ms; close p95 <= 5 ms / max <= 15 ms.
    const ordinary = spans
      .filter((span) => ORDINARY_HANDLERS.includes(span.handler))
      .map((span) => span.ownWorkMs)
    const closeOwn = spans
      .filter((span) => span.handler === 'agent/turn-stopping')
      .map((span) => span.ownWorkMs)
    expect(ordinary.length).toBeGreaterThan(0)
    expect(closeOwn.length).toBeGreaterThan(0)
    const detail = ORDINARY_HANDLERS.map((handler) => {
      const values = spans.filter((span) => span.handler === handler).map((span) => span.ownWorkMs)
      return {
        handler,
        count: values.length,
        p95: percentile(values, 0.95),
        max: Math.max(...values),
        values: values.map((value) => Math.round(value * 100) / 100),
      }
    })
    const closeValues = {
      attempts: closeAttempts,
      listeners: registeredCloseListeners,
      own: closeOwn.map((value) => Math.round(value * 100) / 100),
      returns: closeReturns.map((value) => Math.round(value * 100) / 100),
    }
    // One full sequential return sample per fresh attempt; every registered listener records one span per attempt.
    expect(closeReturns).toHaveLength(closeAttempts)
    expect(closeOwn).toHaveLength(closeAttempts * registeredCloseListeners)
    expect(percentile(ordinary, 0.95), JSON.stringify(detail)).toBeLessThanOrEqual(2)
    expect(Math.max(...ordinary), JSON.stringify(detail)).toBeLessThanOrEqual(10)
    expect(percentile(closeOwn, 0.95), JSON.stringify(closeValues)).toBeLessThanOrEqual(5)
    expect(Math.max(...closeOwn), JSON.stringify(closeValues)).toBeLessThanOrEqual(15)
    expect(percentile(closeReturns, 0.95), JSON.stringify(closeValues)).toBeLessThanOrEqual(5)
    expect(Math.max(...closeReturns), JSON.stringify(closeValues)).toBeLessThanOrEqual(15)
    // Actual sequential ordinary listener returns across pre-step and the full
    // pre-execute -> execute -> result lifecycle under the same combined load.
    const ordinaryReturns = host.ordinaryReturns
    expect(ordinaryReturns.length).toBeGreaterThan(0)
    expect(percentile(ordinaryReturns, 0.95)).toBeLessThanOrEqual(2)
    expect(Math.max(...ordinaryReturns)).toBeLessThanOrEqual(10)
  })

  it('measures every sequential turn-stopping listener including two awaited async delays', async () => {
    const host = fakeHost(workspace, [])
    const order: string[] = []
    const subLimitDelayMs = 9
    host.ctx.on('agent/turn-stopping', () => {
      order.push('first')
    })
    host.ctx.on('agent/turn-stopping', async () => {
      order.push('delayed1-start')
      await sleep(subLimitDelayMs)
      order.push('delayed1-end')
    })
    host.ctx.on('agent/turn-stopping', async () => {
      order.push('delayed2-start')
      await sleep(subLimitDelayMs)
      order.push('delayed2-end')
    })
    host.ctx.on('agent/turn-stopping', () => {
      order.push('last')
      return 'last-result'
    })

    const { elapsed, result } = await callTurnStoppingSequentially(host, {})

    expect(order).toEqual([
      'first',
      'delayed1-start',
      'delayed1-end',
      'delayed2-start',
      'delayed2-end',
      'last',
    ])
    expect(result).toBe('last-result')
    // Each 9 ms delay is below the 15 ms close maximum on its own; their awaited sum exceeds it.
    expect(elapsed).toBeGreaterThan(15)
  })

  it("keeps another session's genuine user message from extending this close deadline", async () => {
    const host = fakeHost(workspace, ['session-a', 'session-b'])
    const closeEvents: Array<{ session: string; turn: number; state: CloseState }> = []
    apply(
      host.ctx as never,
      {},
      {
        turnClosePrepared: (_workspace, observedSession, turn, state) =>
          closeEvents.push({ session: observedSession, turn, state: state as CloseState }),
      },
    )
    const a = agentOf(host, 'session-a')
    const b = agentOf(host, 'session-b')
    const stopA = new AbortController()
    const userMessage = (text: string): Record<string, unknown> => ({
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    })
    await host.emit('agent/created', { agent: a, source: 'fresh' })
    await host.emit('agent/created', { agent: b, source: 'fresh' })
    await host.emit(
      'agent/pre-step',
      { agent: a, turn: 1, step: 1, messages: [userMessage('work A')], signal: stopA.signal },
      async () => ({ kind: 'continue' }),
    )
    await host.emit(
      'agent/pre-step',
      {
        agent: b,
        turn: 1,
        step: 1,
        messages: [userMessage('work B')],
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'continue' }),
    )
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    try {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        await host.emit('agent/turn-stopping', { agent: a, turn: 1, signal: stopA.signal })
        expect(
          closeStatesObserved(closeEvents, 'session-a', 1).filter((s) => s === 'started'),
        ).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(29_000)
        // Session B receives a real user message at 29s without a workspace or
        // run change; session A's preparation must keep its original deadline.
        await host.emit(
          'agent/pre-step',
          {
            agent: b,
            turn: 1,
            step: 2,
            messages: [userMessage('independent message')],
            signal: new AbortController().signal,
          },
          async () => ({ kind: 'continue' }),
        )
        await vi.advanceTimersByTimeAsync(2_000)
        await sleep(50)
        const statesA = closeStatesObserved(closeEvents, 'session-a', 1)
        expect(statesA.filter((state) => state === 'started')).toHaveLength(1)
        expect(statesA.filter((state) => state === 'failed')).toHaveLength(1)
        expect(statesA).not.toContain('superseded')
      } finally {
        await release().catch(() => undefined)
        vi.useRealTimers()
      }
    } finally {
      host.dispose()
    }
  }, 20_000)

  it('times out an 18-involved-change close under held admission with one warning and releases without reload', async () => {
    const session = 'session-1'
    await seedInvolvement(workspace, session, 18)
    const closeEvents: Array<{ session: string; turn: number; state: CloseState }> = []
    const spans: HandlerSpan[] = []
    const appended: JournalRecord[] = []
    const host = fakeHost(workspace, [session])
    apply(
      host.ctx as never,
      {},
      {
        handlerSpan: (span) => spans.push({ ...span }),
        journalAppended: (_workspace, record) => appended.push(record),
        turnClosePrepared: (_workspace, observedSession, turn, state) =>
          closeEvents.push({ session: observedSession, turn, state: state as CloseState }),
      },
    )
    const agent = agentOf(host, session)
    const stop = new AbortController()
    await host.emit('agent/created', { agent, source: 'fresh' })
    await host.emit(
      'agent/pre-step',
      {
        agent,
        turn: 1,
        step: 1,
        messages: [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ],
        signal: stop.signal,
      },
      async () => ({ kind: 'continue' }),
    )
    await host.emit(
      'tools/result',
      {
        agent,
        callId: 'call-change-write',
        name: 'write',
        arguments: {
          file_path: 'openspec/changes/change-01/tasks.md',
          content: '- [x] Task\n',
        },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    await host.emit(
      'tools/result',
      {
        agent,
        callId: 'call-code-write',
        name: 'write',
        arguments: { file_path: 'src/app.ts', content: 'export const x = 1\n' },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    // Warm the observation listener's JIT on a disjoint session so the cold
    // timeout sample measures the close handler rather than first-call compile.
    const warmupAgent = {
      ...agent,
      id: 'warmup',
      session: { ...(agent.session as Record<string, unknown>), id: 'warmup' },
    }
    for (let warmupTurn = 0; warmupTurn < 5; warmupTurn += 1) {
      await callTurnStoppingSequentially(host, {
        agent: warmupAgent,
        turn: warmupTurn,
        signal: new AbortController().signal,
      })
    }
    const seedDeadline = Date.now() + 5_000
    while (!appended.some((record) => record.callId === 'call-code-write')) {
      if (Date.now() > seedDeadline) throw new Error('seeded tool-result records did not append')
      await sleep(10)
    }
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    try {
      const steersBefore = host.steers.length
      const initial = await callTurnStoppingSequentially(host, {
        agent,
        turn: 1,
        signal: stop.signal,
      })
      expect(initial.result).toBeUndefined()
      expect(initial.elapsed).toBeLessThanOrEqual(15)
      expect(
        host.steers
          .slice(steersBefore)
          .some((entry) => entry.text.includes('close preparation is automatic')),
      ).toBe(true)
      const consumedGateIds = new Set<string>()
      const gate = takePendingCloseSteer(host, session, consumedGateIds)
      if (gate === undefined) throw new Error('expected a pending close gate message')
      await host.emit(
        'agent/pre-step',
        {
          agent,
          turn: 1,
          step: 2,
          messages: [gateMessage(gate)],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      const retry = await callTurnStoppingSequentially(host, {
        agent,
        turn: 1,
        signal: stop.signal,
      })
      expect(retry.result).toBeUndefined()
      expect(retry.elapsed).toBeLessThanOrEqual(15)
      await vi.advanceTimersByTimeAsync(30_500)
      await sleep(150)
      const warnings = host.steers.filter((entry) =>
        entry.text.includes('close preparation timeout'),
      )
      expect(warnings).toHaveLength(1)
      expect(warnings[0]?.text).toContain('turn 1')
      expect(warnings[0]?.text).toContain('/18 involved changes')
      const lines = (await readFile(join(eventsDirectory(workspace), `${session}.jsonl`), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { kind?: string; summary?: string })
      const timeoutLines = lines.filter((line) => line.kind === 'agent/turn-close-timeout')
      expect(timeoutLines).toHaveLength(1)
      expect(timeoutLines[0]?.summary).toContain('turn 1')
      expect(timeoutLines[0]?.summary).toContain('/18 involved changes')
      const health = JSON.parse(
        await readFile(join(workspace, '.dsh', 'workflows', 'health.json'), 'utf8'),
      ) as { closeWarning?: { session?: string; turn?: number; totalChanges?: number } }
      expect(health.closeWarning).toMatchObject({ session, turn: 1, totalChanges: 18 })
      const timeoutStates = closeStatesObserved(closeEvents, session, 1)
      expect(timeoutStates.filter((state) => state === 'started')).toHaveLength(1)
      expect(timeoutStates.filter((state) => state === 'failed')).toHaveLength(1)
      expect(timeoutStates).not.toContain('ready')
      expect(timeoutStates).not.toContain('consumed')
      expect(timeoutStates).not.toContain('cancelled')
      expect(timeoutStates).not.toContain('superseded')
      expect(spans.filter((span) => span.handler === 'agent/turn-stopping').length).toBeGreaterThan(
        0,
      )
    } finally {
      await release().catch(() => undefined)
      vi.useRealTimers()
    }
    const runs = await listAuthenticatedRunsReporting(
      workspace,
      HostAuth.fromKey(Buffer.from(KEY, 'hex')),
    )
    expect(runs.complete).toBe(true)
  }, 30_000)

  it('completes a 15-involved-change close after a held admission lock releases before the deadline', async () => {
    const session = 'session-1'
    await seedInvolvement(workspace, session, 15)
    const closeEvents: Array<{ session: string; turn: number; state: CloseState }> = []
    const host = fakeHost(workspace, [session])
    apply(
      host.ctx as never,
      {},
      {
        turnClosePrepared: (_workspace, observedSession, turn, state) =>
          closeEvents.push({ session: observedSession, turn, state: state as CloseState }),
      },
    )
    const agent = agentOf(host, session)
    const stop = new AbortController()
    await host.emit('agent/created', { agent, source: 'fresh' })
    await host.emit(
      'agent/pre-step',
      {
        agent,
        turn: 1,
        step: 1,
        messages: [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ],
        signal: stop.signal,
      },
      async () => ({ kind: 'continue' }),
    )
    await host.emit(
      'tools/result',
      {
        agent,
        callId: 'call-change-write',
        name: 'write',
        arguments: {
          file_path: 'openspec/changes/change-01/tasks.md',
          content: '- [x] Task\n',
        },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    await sleep(120)
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    const consumedGateIds = new Set<string>()
    try {
      await host.emit('agent/turn-stopping', { agent, turn: 1, signal: stop.signal })
      await sleep(60)
      const gate = takePendingCloseSteer(host, session, consumedGateIds)
      if (gate === undefined) throw new Error('expected a pending close gate message')
      await host.emit(
        'agent/pre-step',
        {
          agent,
          turn: 1,
          step: 2,
          messages: [gateMessage(gate)],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      await host.emit('agent/turn-stopping', { agent, turn: 1, signal: stop.signal })
      expect(
        closeStatesObserved(closeEvents, session, 1).filter((state) => state === 'started'),
      ).toHaveLength(1)
    } finally {
      await release().catch(() => undefined)
    }
    await waitForState(closeEvents, session, 1, 'ready', 15_000)
    const finalPending = takePendingCloseSteer(host, session, consumedGateIds)
    if (finalPending !== undefined) {
      await host.emit(
        'agent/pre-step',
        {
          agent,
          turn: 1,
          step: 3,
          messages: [gateMessage(finalPending)],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
    }
    await host.emit('agent/turn-stopping', { agent, turn: 1, signal: stop.signal })
    await waitForState(closeEvents, session, 1, 'consumed', 5_000)
    await sleep(100)
    const states = closeStatesObserved(closeEvents, session, 1)
    expect(states.filter((state) => state === 'started')).toHaveLength(1)
    expect(states.filter((state) => state === 'ready')).toHaveLength(1)
    expect(states.filter((state) => state === 'consumed')).toHaveLength(1)
    expect(states).not.toContain('failed')
    expect(states).not.toContain('cancelled')
    expect(states).not.toContain('superseded')
    expect(host.steers.some((entry) => entry.text.includes('close preparation timeout'))).toBe(
      false,
    )
    const journalText = await readFile(
      join(eventsDirectory(workspace), `${session}.jsonl`),
      'utf8',
    ).catch(() => '')
    expect(journalText).not.toContain('agent/turn-close-timeout')
  }, 30_000)

  it('bounds 42- and 76-evaluation journal records while preserving call IDs and run links', () => {
    for (const total of [42, 76] as const) {
      const triggers = Array.from({ length: total }, (_unused, index) => ({
        id: `definition:workflow-${String(index)}-${'x'.repeat(60)}`,
        matched: index === 0 || index % 5 === 0,
        reason:
          index === 0
            ? 'run-created'
            : `${index % 7 === 0 ? 'error' : 'not-matched'}-${'y'.repeat(40)}`,
        detail: `evaluation detail ${String(index)} `.repeat(6).trim(),
        ...(index === 0 ? { runId: 'run-abc-00000000' } : {}),
      }))
      const record: JournalRecord = {
        v: 1,
        at: 1_000,
        session: 'session-1',
        turn: 1,
        kind: 'tools/pre-execute',
        subject: 'read',
        callId: `call-${String(total)}`,
        ok: true,
        summary: 'summary '.repeat(80).trim(),
        bytes: 1_000,
        truncated: false,
        triggers,
      }
      expect(Buffer.byteLength(JSON.stringify(record), 'utf8')).toBeGreaterThan(MAX_RECORD_BYTES)
      const { record: bounded, truncated } = capRecord(record)
      expect(truncated).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(
        MAX_RECORD_BYTES,
      )
      expect(bounded.truncated).toBe(true)
      expect(bounded.callId).toBe(`call-${String(total)}`)
      const kept = (bounded.triggers ?? []).reduce((sum, row) => sum + (row.count ?? 1), 0)
      const omitted = bounded.omittedCount ?? 0
      expect(kept + omitted).toBe(total)
      expect(bounded.triggers?.some((row) => row.runId === 'run-abc-00000000')).toBe(true)
      expect(omitted).toBeGreaterThan(0)
    }
  })
})
