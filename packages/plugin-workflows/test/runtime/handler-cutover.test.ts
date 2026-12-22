import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import {
  preparedCloseSteers,
  type TurnCloseBoundaries,
  turnCloseRevision,
} from '../../src/host/handlers/close-state.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const TEMP_DIRECTORIES: string[] = []

let now = 1_000

beforeEach(() => {
  now = 1_000
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})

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
  const directory = await mkdtemp(join(tmpdir(), 'workflows-handler-cutover-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: unknown[] = []
  const removedMessages: unknown[] = []
  const tools = new Map<string, unknown>()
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
    steer: (message: unknown) => {
      steers.push(message)
    },
    inject: () => {},
    inbox: {
      remove: (id: unknown) => {
        removedMessages.push(id)
        return true
      },
    },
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
      return () => {}
    },
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (WATERFALL_EVENTS.has(name)) {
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
    removedMessages,
    emit,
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

function closeBoundaries(): TurnCloseBoundaries {
  return {
    sessionGeneration: 1,
    externalActivityEpoch: 2,
    workspaceActivityEpoch: 3,
    turn: 6,
    currentTurn: 6,
    definitionsRevision: 'defs-1',
    definitionsFailed: false,
  }
}

describe('turn close prepared decision boundaries', () => {
  it('binds the revision to store, mutation, observation and baseline changes', () => {
    const base = closeBoundaries()
    const revision = turnCloseRevision(base)
    expect(turnCloseRevision({ ...base })).toBe(revision)
    const changes: Array<Partial<TurnCloseBoundaries>> = [
      { sessionGeneration: 9 },
      { externalActivityEpoch: 9 },
      { workspaceActivityEpoch: 9 },
      { turn: 9 },
      { currentTurn: 9 },
      { definitionsRevision: 'defs-2' },
      { definitionsFailed: true },
    ]
    for (const change of changes) {
      expect(turnCloseRevision({ ...base, ...change }), JSON.stringify(change)).not.toBe(revision)
    }
  })

  it('delivers prepared steers only for the exact current live generation', () => {
    const prepared = { externalRevision: 'rev-1', steers: ['gate steer'] }
    const gate = {
      externalRevision: 'rev-1',
      cancelled: false,
      currentGeneration: true,
      disposed: false,
    }
    expect(preparedCloseSteers(prepared, gate)).toEqual(['gate steer'])
    expect(preparedCloseSteers(undefined, gate)).toBeUndefined()
    expect(preparedCloseSteers(prepared, { ...gate, externalRevision: 'rev-2' })).toBeUndefined()
    expect(preparedCloseSteers(prepared, { ...gate, cancelled: true })).toBeUndefined()
    expect(preparedCloseSteers(prepared, { ...gate, currentGeneration: false })).toBeUndefined()
    expect(preparedCloseSteers(prepared, { ...gate, disposed: true })).toBeUndefined()
  })
})

describe('handler zero-latency cutover', () => {
  it('returns the bounded pending diagnostic immediately without waiting', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    try {
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      const returned = turnStopping?.({
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      expect(returned).toBeUndefined()
      expect(steerTexts(host.steers)).toContain('workflows state is being prepared; retry close')
    } finally {
      host.dispose()
    }
  })

  it('does not steer a stopped turn when an earlier pre-step owns the stop signal', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    try {
      const stop = new AbortController()
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      stop.abort()
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      const returned = turnStopping?.({
        agent: host.agent,
        turn: 1,
        signal: undefined,
      })
      expect(returned).toBeUndefined()
      expect(steerTexts(host.steers)).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps own-work synchronous and falls back to a retry steer under a held admission lock', async () => {
    const workspace = await tempWorkspace()
    const spans: HandlerSpan[] = []
    const observers: WorkflowsObservers = {
      handlerSpan: (span) => spans.push(span),
    }
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observers)
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
    try {
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      const payload = {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      }
      const returned = turnStopping?.(payload)
      expect(returned).toBeUndefined()
      const span = spans.filter((entry) => entry.handler === 'agent/turn-stopping').at(-1)
      expect(span).toMatchObject({ ownWorkMs: 0, budgetMs: 15, exceeded: false })
    } finally {
      await release().catch(() => undefined)
      host.dispose()
    }
  })

  it('consumes a promptly prepared send_message lane guard in the original invocation', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    try {
      const preExecute = host.listeners.get('tools/pre-execute')?.at(-1)
      expect(preExecute).toBeDefined()
      let nextCalls = 0
      const next = async (): Promise<unknown> => {
        nextCalls += 1
        return { kind: 'continue' }
      }
      const exec = {
        agent: host.agent,
        callId: 'call-message',
        name: 'send_message',
        arguments: { agent: 'someone', message: 'hello' },
      }
      const first = await preExecute?.(exec, next)
      expect(first).toEqual({ kind: 'continue' })
      expect(nextCalls).toBe(1)
      const second = await preExecute?.(
        { ...exec, callId: 'call-message-2', arguments: { agent: 'someone', message: 'again' } },
        next,
      )
      expect(second).toEqual({ kind: 'continue' })
      expect(nextCalls).toBe(2)
    } finally {
      host.dispose()
    }
  })

  it('does not dispatch a stopped send_message while its lane guard is preparing', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    try {
      const preExecute = host.listeners.get('tools/pre-execute')?.at(-1)
      expect(preExecute).toBeDefined()
      const controller = new AbortController()
      let nextCalls = 0
      const pending = preExecute?.(
        {
          agent: host.agent,
          callId: 'call-message-stop',
          name: 'send_message',
          arguments: { agent: 'someone', message: 'hello' },
          signal: controller.signal,
        },
        async () => {
          nextCalls += 1
          return { kind: 'continue' }
        },
      ) as Promise<unknown>
      controller.abort()
      const result = await pending
      expect(result).toMatchObject({ kind: 'deny' })
      expect(nextCalls).toBe(0)
    } finally {
      host.dispose()
    }
  })

  it('delivers one timeout warning and persists unfulfilled retro and verify after admission release', async () => {
    const realSetTimeout = globalThis.setTimeout
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const stop = new AbortController()
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'do work' }] }],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      for (let index = 0; index < 4; index += 1) {
        await host.emit(
          'tools/result',
          {
            agent: host.agent,
            callId: `call-${String(index)}`,
            name: index === 0 ? 'write' : 'read',
            arguments:
              index === 0 ? { file_path: 'src/app.ts', content: 'x' } : { file_path: 'notes.md' },
          },
          { isError: false, content: [{ type: 'text', text: 'ok' }] },
        )
      }
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        await vi.advanceTimersByTimeAsync(30_500)
        await new Promise((resolve) => realSetTimeout(resolve, 100))
        expect(
          steerTexts(host.steers).some((text) => text.includes('close preparation timeout')),
        ).toBe(true)
        const lines = (
          await readFile(join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'), 'utf8')
        )
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { kind?: string; summary?: string })
        const warning = lines.find((line) => line.kind === 'agent/turn-close-timeout')
        expect(warning?.summary).toContain('turn 1')
        expect(lines.filter((line) => line.kind === 'agent/turn-close-timeout')).toHaveLength(1)
        // The next turn ends the timed-out turn while admission is still held.
        await host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 2,
            step: 1,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'next' }] }],
            signal: new AbortController().signal,
          },
          async () => ({ kind: 'continue' }),
        )
        await vi.advanceTimersByTimeAsync(100)
      } finally {
        await release().catch(() => undefined)
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 800))
      const runsDirectory = join(workspace, '.dsh', 'workflows', 'runs')
      const files = await readdir(runsDirectory).catch(() => [] as string[])
      const runs = await Promise.all(
        files
          .filter((file) => file.endsWith('.json'))
          .map(
            async (file) =>
              JSON.parse(await readFile(join(runsDirectory, file), 'utf8')) as {
                definition: { id: string }
                status: string
                reason?: string
                session: string
                dedupeKey?: string
                steps: Array<{ state: string; reason?: string }>
              },
          ),
      )
      const failed = runs.filter(
        (run) =>
          run.status === 'failed' && run.reason === 'unfulfilled (close preparation timeout)',
      )
      expect(failed.map((run) => run.definition.id).sort()).toEqual(['retro', 'verify'])
      for (const run of failed) {
        expect(run.session).toBe('session-1')
        expect(run.dedupeKey).toContain(`\u0000turn\u0000session-1\u00001`)
        expect(
          run.steps.every((step) => step.state === 'failed' && step.reason === run.reason),
        ).toBe(true)
      }
    } finally {
      vi.useRealTimers()
      host.dispose()
    }
  })

  it('freezes first-close-attempt obligations when the turn ends by pending cap before timeout', async () => {
    const realSetTimeout = globalThis.setTimeout
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const stop = new AbortController()
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'do work' }] }],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      for (let index = 0; index < 4; index += 1) {
        await host.emit(
          'tools/result',
          {
            agent: host.agent,
            callId: `call-${String(index)}`,
            name: index === 0 ? 'write' : 'read',
            arguments:
              index === 0 ? { file_path: 'src/app.ts', content: 'x' } : { file_path: 'notes.md' },
          },
          { isError: false, content: [{ type: 'text', text: 'ok' }] },
        )
      }
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        for (let attempt = 0; attempt < 4; attempt += 1) {
          turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        }
        // The next empty turn ends turn 1 before the 30-second preparation deadline.
        await host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 2,
            step: 1,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'next' }] }],
            signal: new AbortController().signal,
          },
          async () => ({ kind: 'continue' }),
        )
      } finally {
        await release().catch(() => undefined)
      }
      const runsDirectory = join(workspace, '.dsh', 'workflows', 'runs')
      let failed: Array<{
        definition: { id: string }
        status: string
        reason?: string
        session: string
        dedupeKey?: string
        steps: Array<{ state: string; reason?: string }>
      }> = []
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const files = await readdir(runsDirectory).catch(() => [] as string[])
        const runs = await Promise.all(
          files
            .filter((file) => file.endsWith('.json'))
            .map(
              async (file) =>
                JSON.parse(await readFile(join(runsDirectory, file), 'utf8')) as {
                  definition: { id: string }
                  status: string
                  reason?: string
                  session: string
                  dedupeKey?: string
                  steps: Array<{ state: string; reason?: string }>
                },
            ),
        )
        failed = runs.filter(
          (run) =>
            run.status === 'failed' && run.reason === 'unfulfilled (close preparation timeout)',
        )
        if (failed.length >= 2) break
        await new Promise((resolve) => realSetTimeout(resolve, 25))
      }
      expect(failed.map((run) => run.definition.id).sort()).toEqual(['retro', 'verify'])
      for (const run of failed) {
        expect(run.session).toBe('session-1')
        expect(run.dedupeKey).toContain('\u0000turn\u0000session-1\u00001')
        expect(
          run.steps.every((step) => step.state === 'failed' && step.reason === run.reason),
        ).toBe(true)
      }
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      ).catch(() => '')
      expect(journalText).not.toContain('agent/turn-close-timeout')
    } finally {
      host.dispose()
    }
  })

  it('revokes a pending close steer and its watchdog when the turn stops', async () => {
    const realSetTimeout = globalThis.setTimeout
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const stop = new AbortController()
    try {
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'work' }] }],
          signal: stop.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
        const pending = host.steers.at(-1) as { id?: string; content?: Array<{ text?: string }> }
        expect(pending.content?.[0]?.text).toContain('being prepared')
        expect(pending.id).toBeTypeOf('string')
        stop.abort()
        expect(host.removedMessages).toContain(pending.id)
        await vi.advanceTimersByTimeAsync(31_000)
      } finally {
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 50))
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      ).catch(() => '')
      expect(journalText).not.toContain('agent/turn-close-timeout')
    } finally {
      host.dispose()
    }
  })

  it('revokes pending close messages and cancels timeout on disposal', async () => {
    const realSetTimeout = globalThis.setTimeout
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    try {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      try {
        const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
        turnStopping?.({
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        const pending = host.steers.at(-1) as { id?: string }
        expect(pending.id).toBeTypeOf('string')
        host.dispose()
        expect(host.removedMessages).toContain(pending.id)
        await vi.advanceTimersByTimeAsync(31_000)
      } finally {
        vi.useRealTimers()
      }
      await new Promise((resolve) => realSetTimeout(resolve, 50))
      const journalText = await readFile(
        join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl'),
        'utf8',
      ).catch(() => '')
      expect(journalText).not.toContain('agent/turn-close-timeout')
    } finally {
      host.dispose()
    }
  })

  it('replaces a stale preparation on genuine activity without waiting for the old attempt', async () => {
    const realSetTimeout = globalThis.setTimeout
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
    try {
      const stop = new AbortController()
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
      expect(steerTexts(host.steers)).toEqual(['workflows state is being prepared; retry close'])
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'genuine-read',
          name: 'read',
          arguments: { file_path: 'notes.md' },
        },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
      expect(steerTexts(host.steers)).toHaveLength(2)
    } finally {
      await release().catch(() => undefined)
    }
    try {
      await new Promise((resolve) => realSetTimeout(resolve, 1200))
      const steersBefore = host.steers.length
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      turnStopping?.({
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      // The replacement attempt, not the superseded one, became the ready decision.
      expect(host.steers.length).toBe(steersBefore)
    } finally {
      host.dispose()
    }
  })
})
