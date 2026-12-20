import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDefinition } from '../../src/host/approval-store.ts'
import { currentSpecDigest } from '../../src/host/evidence.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../../src/host/index.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'

const KEY = 'a'.repeat(64)
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const AUTH = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
const TEMP_DIRECTORIES: string[] = []
const DISPOSERS: Array<() => void> = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const dispose of DISPOSERS.splice(0).reverse()) dispose()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-cold-start-live-'))
  TEMP_DIRECTORIES.push(directory)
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

async function writeArtifact(workspace: string, path: string, content = '# artifact\n') {
  const file = join(workspace, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, content, 'utf8')
}

async function adoptable(workspace: string, change = 'auth'): Promise<string> {
  await writeArtifact(workspace, `openspec/changes/${change}/proposal.md`)
  await writeArtifact(workspace, `openspec/changes/${change}/design.md`)
  await writeArtifact(workspace, `openspec/changes/${change}/tasks.md`)
  await writeArtifact(workspace, `openspec/changes/${change}/specs/${change}/spec.md`)
  const digest = (await currentSpecDigest(workspace, change)) as string
  await writeArtifact(
    workspace,
    `.dsh/workflows/records/spec-review/${change}/spec.json`,
    `${JSON.stringify(
      {
        rule: 'spec-review',
        change,
        phase: 'spec',
        scope: 'whole',
        verdict: 'PASS',
        digest,
        findings: [],
        time: '2026-11-07T00:00:00.000Z',
        target: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
      },
      null,
      2,
    )}\n`,
  )
  return digest
}

function demoDefinition() {
  return {
    v: 1,
    id: 'demo',
    name: 'Demo',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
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
        prompt: 'Write out.md.',
        evidence: { kind: 'file', path: 'out.md' },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  }
}

function preExecuteDefinition() {
  return {
    v: 1,
    id: 'pre-write',
    name: 'Pre write',
    version: 1,
    trigger: {
      kind: 'tool.pre-execute',
      match: { tool: 'write_file' },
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
        prompt: 'Write out.md.',
        evidence: { kind: 'file', path: 'out.md' },
        next: 'end',
      },
    ],
  }
}

type Listener = (...args: unknown[]) => unknown

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const commands: Array<{ handler: (invocation: unknown) => Promise<unknown> }> = []
  const promptContributions: Array<{
    name: string
    text: (context?: { readonly scope?: unknown }) => string
  }> = []
  const steers: string[] = []
  const tools = new Map<string, unknown>()
  const disposers: Array<() => void> = []
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      const content = (message as { readonly content?: Array<{ readonly text?: string }> }).content
      steers.push(content?.map((block) => block.text ?? '').join('') ?? '')
    },
    inject: () => {},
    inbox: { remove: () => true },
  }
  const promptService = {
    context: (contribution: {
      name: string
      text: (context?: { readonly scope?: unknown }) => string
    }) => {
      promptContributions.push(contribution)
      return () => {}
    },
  }
  const ctx = {
    systemPrompt: promptService,
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => (id === 'session-1' ? agent : undefined),
          list: () => [agent],
        }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'systemPrompt') return promptService
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: { name: string }) => {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        }
      }
      if (name === 'userQuestions') {
        return {
          ask: async (request: { questions: Array<{ id: string }> }) => ({
            answers: request.questions.map((question) => ({
              id: question.id,
              selected: ['yes'],
            })),
          }),
        }
      }
      if (name === 'commands') {
        return {
          register: (definition: { handler: (invocation: unknown) => Promise<unknown> }) => {
            commands.push(definition)
            return () => {}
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
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    commands,
    promptContributions,
    steers,
    listeners,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

describe('cold-start and close live wiring', () => {
  it('verifies adoption through the heavy worker and blocks a blocked worker from stalling commands', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error('cold-start wiring tests need lib/runtime/worker-entry.js; run `pnpm build`')
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await adoptable(workspace)
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, { workerEntry: WORKER_ENTRY })
    DISPOSERS.push(() => host.dispose())
    const command = host.commands.find((entry) => (entry as { name?: string }).name === 'workflows')
    expect(command).toBeDefined()
    const outcome = (await command?.handler({
      agent: host.agent,
      commandId: 'cmd-adopt',
      rawInput: 'adopt auth',
      attachments: [],
      signal: new AbortController().signal,
    })) as { kind?: string; text?: string }
    expect(outcome).toMatchObject({ kind: 'success', text: 'change "auth" adopted' })
    const call = runSpy.mock.calls.find((entry) => entry[0] === 'adoption/verify')
    expect(call?.[1]).toEqual({ workspace, change: 'auth' })
    expect(call?.[2]).toMatchObject({ workspace })
  })

  it('refreshes the active-runs prompt through the worker history index and renders there', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error('cold-start wiring tests need lib/runtime/worker-entry.js; run `pnpm build`')
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await writeFile(join(workspace, 'demo.json'), `${JSON.stringify(demoDefinition())}\n`, 'utf8')
    await installDefinition(workspace, join(workspace, 'demo.json'), AUTH)
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, { workerEntry: WORKER_ENTRY })
    DISPOSERS.push(() => host.dispose())
    await new Promise((done) => setTimeout(done, 100))
    const contribution = host.promptContributions.find(
      (entry) => entry.name === 'workflows-active-runs',
    )
    expect(contribution).toBeDefined()
    const command = host.commands.find((entry) => (entry as { name?: string }).name === 'workflows')
    expect(command).toBeDefined()
    const result = (await command?.handler({
      agent: host.agent,
      commandId: 'cmd-run',
      rawInput: 'run demo',
      attachments: [],
      signal: new AbortController().signal,
    })) as { kind?: string; text?: string }
    expect(result.kind).toBe('success')
    await waitUntil(() => contribution?.text().includes('demo') === true)
    const tasks = runSpy.mock.calls.map((entry) => entry[0] as string)
    expect(tasks).toContain('verified-history/load')
    expect(tasks).toContain('prompt/active-runs')
    const rendered = contribution?.text() ?? ''
    expect(rendered).toContain('demo: step observe (running) run')
    expect(contribution?.text({ scope: { sessionId: 'session-1' } })).toBe(rendered)
    expect(contribution?.text({ scope: { sessionId: 'other-session' } })).toBe('')
  })

  it('keeps handlers responsive while the worker holds trigger preparation unresolved', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error('cold-start wiring tests need lib/runtime/worker-entry.js; run `pnpm build`')
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await writeFile(join(workspace, 'demo.json'), `${JSON.stringify(demoDefinition())}\n`, 'utf8')
    await installDefinition(workspace, join(workspace, 'demo.json'), AUTH)
    type HeavyRun = (
      this: HostHeavyTasks,
      task: string,
      payload: unknown,
      options?: unknown,
    ) => Promise<unknown>
    const originalRun = HostHeavyTasks.prototype.run as unknown as HeavyRun
    vi.spyOn(HostHeavyTasks.prototype, 'run').mockImplementation(function (
      this: HostHeavyTasks,
      task: string,
      payload: unknown,
      options?: unknown,
    ): Promise<unknown> {
      if (task === 'trigger/evaluate') return new Promise<unknown>(() => undefined)
      return originalRun.call(this, task, payload, options)
    } as never)
    const spans: HandlerSpan[] = []
    const observers: WorkflowsObservers = {
      handlerSpan: (span) => spans.push(span),
      workerEntry: WORKER_ENTRY,
    }
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, observers)
    DISPOSERS.push(() => host.dispose())
    await new Promise((done) => setTimeout(done, 100))
    const startedAt = performance.now()
    const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
    expect(turnStopping).toBeDefined()
    const returned = turnStopping?.({
      agent: host.agent,
      turn: 1,
      signal: new AbortController().signal,
    })
    expect(returned).toBeUndefined()
    expect(host.steers).toContain('workflows state is being prepared; retry close')
    expect(performance.now() - startedAt).toBeLessThan(500)
    const span = spans.filter((entry) => entry.handler === 'agent/turn-stopping').at(-1)
    expect(span).toMatchObject({ budgetMs: 15, exceeded: false })
    expect(span?.ownWorkMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(15)
  })

  it('seeds trigger identities through the worker history index after a handler request', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error('cold-start wiring tests need lib/runtime/worker-entry.js; run `pnpm build`')
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await writeFile(
      join(workspace, 'pre-write.json'),
      `${JSON.stringify(preExecuteDefinition())}\n`,
      'utf8',
    )
    await installDefinition(workspace, join(workspace, 'pre-write.json'), AUTH)
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, { workerEntry: WORKER_ENTRY })
    DISPOSERS.push(() => host.dispose())
    await new Promise((done) => setTimeout(done, 200))
    const historyCallsBefore = runSpy.mock.calls.filter(
      (entry) => entry[0] === 'verified-history/load',
    ).length
    const preExecute = host.listeners.get('tools/pre-execute')?.at(0)
    expect(preExecute).toBeDefined()
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { kind: 'continue' }
    }
    const exec = {
      agent: host.agent,
      callId: 'call-seed',
      name: 'write_file',
      arguments: { path: 'a.txt', content: 'x' },
    }
    const first = await preExecute?.(exec, next)
    expect(first).toMatchObject({ kind: 'deny' })
    await waitUntil(
      () =>
        runSpy.mock.calls.filter((entry) => entry[0] === 'verified-history/load').length >
        historyCallsBefore,
    )
    await waitUntil(async () => {
      const retry = await preExecute?.(exec, next)
      return (retry as { kind?: string } | undefined)?.kind === 'continue'
    })
    expect(nextCalls).toBe(1)
  })

  it('never stalls a handler while the worker holds trigger-seeding history unresolved', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error('cold-start wiring tests need lib/runtime/worker-entry.js; run `pnpm build`')
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await writeFile(
      join(workspace, 'pre-write.json'),
      `${JSON.stringify(preExecuteDefinition())}\n`,
      'utf8',
    )
    await installDefinition(workspace, join(workspace, 'pre-write.json'), AUTH)
    type HeavyRun = (
      this: HostHeavyTasks,
      task: string,
      payload: unknown,
      options?: unknown,
    ) => Promise<unknown>
    const originalRun = HostHeavyTasks.prototype.run as unknown as HeavyRun
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run').mockImplementation(function (
      this: HostHeavyTasks,
      task: string,
      payload: unknown,
      options?: unknown,
    ): Promise<unknown> {
      if (task === 'verified-history/load')
        return gate.then(() => originalRun.call(this, task, payload, options))
      return originalRun.call(this, task, payload, options)
    } as never)
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, { workerEntry: WORKER_ENTRY })
    DISPOSERS.push(() => host.dispose())
    await new Promise((done) => setTimeout(done, 150))
    const preExecute = host.listeners.get('tools/pre-execute')?.at(0)
    expect(preExecute).toBeDefined()
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { kind: 'continue' }
    }
    const exec = {
      agent: host.agent,
      callId: 'call-held',
      name: 'write_file',
      arguments: { path: 'a.txt', content: 'x' },
    }
    const startedAt = performance.now()
    const first = await preExecute?.(exec, next)
    expect(first).toMatchObject({ kind: 'deny' })
    expect(performance.now() - startedAt).toBeLessThan(500)
    await waitUntil(
      () => runSpy.mock.calls.filter((entry) => entry[0] === 'verified-history/load').length >= 1,
    )
    releaseGate()
    await waitUntil(async () => {
      const retry = await preExecute?.(exec, next)
      return (retry as { kind?: string } | undefined)?.kind === 'continue'
    }, 20_000)
    expect(nextCalls).toBe(1)
  })
})
