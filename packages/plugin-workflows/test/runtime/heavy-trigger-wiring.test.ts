import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../../src/host/definitions.ts'
import { apply as applyHost } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'

const KEY = 'a'.repeat(64)
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const cleanups: Array<() => Promise<void>> = []
const tempDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

async function waitUntil(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 15))
  }
  throw new Error('condition did not settle in time')
}

type Listener = (...args: unknown[]) => unknown

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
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
      if (name === 'tools') return { get: () => undefined, register: () => () => {} }
      return undefined
    },
    provide: () => {},
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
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
    dispose(): void {
      for (const dispose of disposers.splice(0).reverse()) void dispose()
      listeners.clear()
    },
  }
}

function intentDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'intent-heavy',
    name: 'Intent heavy',
    version: 1,
    trigger: {
      kind: 'intent',
      match: { intent: 'new-change', classifier: 'heuristic-v1' },
      mode: 'shadow',
      dedupe: 'turn',
    },
    settings: {
      allowModelStart: true,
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
  })
}

function preExecuteDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'pre-execute-heavy',
    name: 'Pre-execute heavy',
    version: 1,
    trigger: {
      kind: 'tool.pre-execute',
      match: { tool: 'read' },
      mode: 'shadow',
      dedupe: 'callId',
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
  })
}

describe('heavy trigger wiring', () => {
  it('classifies and evaluates intents through the live heavy worker pool', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'heavy trigger wiring tests need lib/runtime/worker-entry.js; run `pnpm build`',
      )
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempDirectory('workflows-heavy-triggers-')
    const definition = intentDefinition()
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    cleanups.push(async () => unregister())
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { allowIntent: true }, { workerEntry: WORKER_ENTRY })
    try {
      await new Promise((done) => setTimeout(done, 50))
      const payload = {
        agent: host.agent,
        turn: 2,
        step: 1,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: 'Please start a new change for auth' }],
          },
        ],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      }
      for (const listener of [...(host.listeners.get('agent/pre-step') ?? [])].reverse()) {
        await listener(payload, async () => ({ kind: 'continue' }))
      }
      await waitUntil(() => runSpy.mock.calls.some((call) => call[0] === 'trigger/evaluate-intent'))
      const tasks = runSpy.mock.calls.map((call) => call[0] as string)
      expect(tasks).toContain('trigger/classify-intent')
      expect(tasks).toContain('trigger/evaluate-intent')
      const classifyCall = runSpy.mock.calls.find((call) => call[0] === 'trigger/classify-intent')
      expect(classifyCall?.[1]).toEqual({ text: 'Please start a new change for auth' })
      const evaluateCall = runSpy.mock.calls.find((call) => call[0] === 'trigger/evaluate-intent')
      expect(evaluateCall?.[1]).toMatchObject({
        definition: { id: 'intent-heavy' },
        classification: { intent: 'new-change', classifier: 'heuristic-v1' },
        dedupeKeys: [],
      })
      const instance = runSpy.mock.instances[0] as unknown as HostHeavyTasks
      expect(instance.health()).toBe('ready')
    } finally {
      host.dispose()
    }
  })

  it('evaluates a tool.pre-execute trigger through the heavy worker in background preparation', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'heavy trigger wiring tests need lib/runtime/worker-entry.js; run `pnpm build`',
      )
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempDirectory('workflows-heavy-pre-execute-')
    const definition = preExecuteDefinition()
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    cleanups.push(async () => unregister())
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, { workerEntry: WORKER_ENTRY })
    try {
      await new Promise((done) => setTimeout(done, 50))
      const exec = {
        agent: host.agent,
        callId: 'call-heavy-trigger',
        name: 'read',
        arguments: {},
      }
      for (let attempt = 0; attempt < 600; attempt += 1) {
        for (const listener of host.listeners.get('tools/pre-execute') ?? []) {
          await listener(exec, async () => ({ kind: 'continue' }))
        }
        if (runSpy.mock.calls.some((call) => call[0] === 'trigger/evaluate')) break
        await new Promise((done) => setTimeout(done, 15))
      }
      const evaluateCall = runSpy.mock.calls.find((call) => {
        if (call[0] !== 'trigger/evaluate') return false
        const payload = call[1] as { readonly definition?: { readonly id?: unknown } } | undefined
        return payload?.definition?.id === 'pre-execute-heavy'
      })
      expect(evaluateCall).toBeDefined()
      expect(evaluateCall?.[1]).toMatchObject({
        definition: { id: 'pre-execute-heavy' },
        event: { kind: 'tool.pre-execute', tool: 'read' },
      })
    } finally {
      host.dispose()
    }
  })
})
