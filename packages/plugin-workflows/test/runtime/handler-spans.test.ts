import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { createRun, writeRunSync } from '../../src/host/runs.ts'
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
  const directory = await mkdtemp(join(tmpdir(), 'workflows-handler-spans-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

interface FakeAgent {
  id: string
  status: string
  session: { id: string; header: { origin: 'root'; cwd: string } }
  ctx: { on(name: string, listener: Listener): () => void }
  steer(message: unknown): void
  inject(message: unknown): void
  inbox: { remove(): boolean }
}

function fakeHost(workspace: string, hooks: { onWorkingDirectory?: () => void } = {}) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const tools = new Map<
    string,
    { execute: (args: unknown, exec: unknown) => Promise<{ text: string }> }
  >()
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {
      const current = listeners.get(name)
      if (current === undefined) return
      const index = current.indexOf(listener)
      if (index >= 0) current.splice(index, 1)
    }
  }
  const agent: FakeAgent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root', cwd: workspace } },
    ctx: { on: (name, listener) => add(name, listener) },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === agent.id ? agent : undefined), list: () => [agent] }
      }
      if (name === 'workingDirectory') {
        return {
          get: () => {
            hooks.onWorkingDirectory?.()
            return workspace
          },
        }
      }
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
          register: (definition: {
            name: string
            execute: (args: unknown, exec: unknown) => Promise<{ text: string }>
          }) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      return undefined
    },
    provide: () => {},
    on(name: string, listener: Listener): () => void {
      return add(name, listener)
    },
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
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // Disposal is best-effort in the fake host.
      }
    }
  }
  return { ctx, agent, listeners, tools, emit, dispose }
}

function observeHost(spans: HandlerSpan[], extra: Partial<WorkflowsObservers> = {}) {
  return {
    handlerSpan: (span: HandlerSpan) => spans.push(span),
    ...extra,
  }
}

describe('Workflows handler spans', () => {
  it('emits spans for every DSH handler and excludes next() time', async () => {
    const workspace = await tempWorkspace()
    const spans: HandlerSpan[] = []
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observeHost(spans))
    try {
      // Definition loading is prepared asynchronously; warm the catalog before
      // asserting exact per-emit span counts.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const probe = await host.emit(
          'tools/pre-execute',
          { agent: host.agent, callId: 'span-probe', name: 'read', arguments: {} },
          async () => ({ kind: 'continue' }),
        )
        if ((probe as { kind?: string }).kind === 'continue') break
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      spans.length = 0
      const next = async (): Promise<unknown> => {
        now += 50
        return { kind: 'continue' }
      }
      const preStep = await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        next,
      )
      expect(preStep).toEqual({ kind: 'continue' })
      const preExecute = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: 'call-pre', name: 'read', arguments: {} },
        next,
      )
      expect(preExecute).toEqual({ kind: 'continue' })
      const execute = await host.emit(
        'tools/execute',
        { agent: host.agent, callId: 'call-exec', name: 'read', arguments: {} },
        next,
      )
      expect(execute).toEqual({ kind: 'continue' })
      await host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-result', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      const forHandler = (handler: string): HandlerSpan[] =>
        spans.filter((span) => span.handler === handler)
      for (const handler of ['agent/pre-step', 'tools/result']) {
        const found = forHandler(handler)
        expect(found, handler).toHaveLength(1)
        expect(found[0]).toMatchObject({
          handler,
          ownWorkMs: 0,
          excludedNextMs: handler === 'tools/result' ? 0 : 50,
          exceeded: false,
        })
      }
      for (const handler of ['tools/pre-execute', 'tools/execute']) {
        const found = forHandler(handler)
        expect(found, handler).toHaveLength(2)
        for (const span of found) {
          expect(span).toMatchObject({
            handler,
            ownWorkMs: 0,
            excludedNextMs: 50,
            budgetMs: 10,
            exceeded: false,
          })
        }
      }
      const stopping = forHandler('agent/turn-stopping')
      expect(stopping).toHaveLength(2)
      for (const span of stopping) {
        expect(span).toMatchObject({
          handler: 'agent/turn-stopping',
          ownWorkMs: 0,
          excludedNextMs: 0,
          budgetMs: 15,
          exceeded: false,
        })
      }
    } finally {
      host.dispose()
    }
  })

  it('flags budget breaches from own work only', async () => {
    const workspace = await tempWorkspace()
    const spans: HandlerSpan[] = []
    const hooks: { onWorkingDirectory?: () => void } = {}
    const host = fakeHost(workspace, hooks)
    apply(host.ctx as never, {}, observeHost(spans))
    try {
      let advanced = false
      hooks.onWorkingDirectory = () => {
        if (advanced) return
        advanced = true
        now += 2
      }
      const preStep = await host.emit(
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
          now += 50
          return { kind: 'continue' }
        },
      )
      expect(preStep).toEqual({ kind: 'continue' })
      expect(spans.filter((span) => span.handler === 'agent/pre-step')).toEqual([
        expect.objectContaining({
          ownWorkMs: 2,
          excludedNextMs: 50,
          budgetMs: 10,
          exceeded: false,
        }),
      ])

      const breachSpans: HandlerSpan[] = []
      const breachHost = fakeHost(workspace, {
        onWorkingDirectory: () => {
          now += 11
        },
      })
      apply(breachHost.ctx as never, {}, observeHost(breachSpans))
      try {
        await breachHost.emit(
          'agent/pre-step',
          {
            agent: breachHost.agent,
            turn: 1,
            step: 1,
            messages: [],
            signal: new AbortController().signal,
            modelSelection: { provider: 'p', model: 'm' },
          },
          async () => ({ kind: 'continue' }),
        )
        const preStepBreach = breachSpans.find((span) => span.handler === 'agent/pre-step')
        expect(preStepBreach).toMatchObject({ budgetMs: 10, exceeded: true })
        expect((preStepBreach?.ownWorkMs ?? 0) > 10).toBe(true)
      } finally {
        breachHost.dispose()
      }

      now = 2_000
      hooks.onWorkingDirectory = () => {
        now += 12
      }
      await host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-over', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      const resultSpan = spans.find((span) => span.handler === 'tools/result')
      expect(resultSpan).toMatchObject({ budgetMs: 10, exceeded: true })
      expect((resultSpan?.ownWorkMs ?? 0) > 10).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('emits lifecycle spans and contains throwing observer callbacks', async () => {
    const workspace = await tempWorkspace()
    const spans: HandlerSpan[] = []
    const host = fakeHost(workspace)
    const throwing: WorkflowsObservers = {
      handlerSpan: (span) => {
        spans.push(span)
        throw new Error('metrics sink unavailable')
      },
    }
    apply(host.ctx as never, {}, throwing)
    try {
      await host.emit('agent/created', { agent: host.agent })
      await host.emit('subagent/start', {
        runId: 'run-child',
        provider: 'spawn',
        id: 'child-1',
      })
      await host.emit('subagent/end', {
        runId: 'run-child',
        provider: 'spawn',
        id: 'child-1',
        stopReason: 'done',
      })
      await host.emit('agent/disposed', { agent: host.agent })
      for (const handler of ['agent/created', 'subagent/start', 'subagent/end', 'agent/disposed']) {
        expect(
          spans.some((span) => span.handler === handler),
          handler,
        ).toBe(true)
      }
      await expect(
        host.emit(
          'tools/execute',
          { agent: host.agent, callId: 'call-fail', name: 'read', arguments: {} },
          async () => {
            throw new Error('tool failed')
          },
        ),
      ).rejects.toThrow('tool failed')
      expect(spans.some((span) => span.handler === 'tools/execute')).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('emits gate lookup, mutation receipt, and status read spans', async () => {
    const workspace = await tempWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    writeRunSync(
      workspace,
      createRun({
        definition: 'model-start',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['requirements'],
        now: 1_000,
        id: 'status-run',
      }),
      auth,
    )
    const spans: HandlerSpan[] = []
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observeHost(spans))
    try {
      const tool = host.tools.get('workflows')
      expect(tool).toBeDefined()
      const status = await tool?.execute(
        { action: 'status', runId: 'status-run' },
        {
          agent: host.agent,
        },
      )
      expect(status?.text).toContain('status-run')
      const cancelled = await tool?.execute(
        { action: 'cancel', runId: 'status-run' },
        {
          agent: host.agent,
        },
      )
      expect(JSON.parse(cancelled?.text ?? '{}')).toMatchObject({
        operation: 'cancel',
        status: 'submitted',
        durable: false,
      })
      const statusSpan = spans.find((span) => span.handler === 'workflows.status')
      const mutationSpan = spans.find((span) => span.handler === 'workflows.mutation')
      expect(statusSpan).toMatchObject({ budgetMs: 15, exceeded: false })
      expect(mutationSpan).toMatchObject({ budgetMs: 20, exceeded: false })

      const protectedResult = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: 'call-protected',
          name: 'update_goal',
          arguments: { action: 'complete' },
        },
        async () => ({ kind: 'continue' }),
      )
      expect(protectedResult).toMatchObject({ kind: 'deny' })
      const lookupSpan = spans.find((span) => span.handler === 'gate.lookup')
      expect(lookupSpan).toMatchObject({ budgetMs: 10, exceeded: false })
      expect(spans.filter((span) => span.handler === 'tools/pre-execute')).toHaveLength(1)
    } finally {
      host.dispose()
    }
  })
})
