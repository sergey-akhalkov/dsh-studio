import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { listAuthenticatedRuns } from '../../src/host/runs.ts'

const fsReadHook = vi.hoisted(() => ({ onSyncRead: null as null | (() => void) }))
const fsPromiseReadHook = vi.hoisted(() => ({
  onRead: null as null | ((path: string) => Promise<void> | void),
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      fsReadHook.onSyncRead?.()
      return actual.readFileSync(...args)
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      await fsPromiseReadHook.onRead?.(String(args[0]))
      return actual.readFile(...args)
    },
  }
})

type Listener = (...args: unknown[]) => unknown
type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'

const KEY = 'a'.repeat(64)
const TIMEOUT_REASON = 'unfulfilled (close preparation timeout)'
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const TEMP_DIRECTORIES: string[] = []
const DEFINITION_CLEANUPS: Array<() => void> = []
const realSetTimeout = globalThis.setTimeout
let now = 1_000

beforeEach(() => {
  now = 1_000
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-prep-repairs-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function seedInvolvedChange(workspace: string): Promise<void> {
  await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
  await writeFile(
    join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
    '# Tasks\n\n- [x] 1.1 Done task\n',
    'utf8',
  )
  await mkdir(join(workspace, '.dsh', 'workflows', 'involvement'), { recursive: true })
  await writeFile(
    join(workspace, '.dsh', 'workflows', 'involvement', 'session-1.json'),
    JSON.stringify({ changes: ['auth'], at: 1 }),
    'utf8',
  )
}

function pauseOnTasksRead(
  path: string,
  onPause: () => void,
  gate: Promise<void>,
): Promise<void> | void {
  if (path.replaceAll('\\', '/').endsWith('/openspec/changes/auth/tasks.md')) {
    onPause()
    return gate
  }
}

function auth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: Array<Record<string, unknown>> = []
  const tools = new Map<string, unknown>()
  tools.set('work_checkpoint', { name: 'work_checkpoint' })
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
    emit,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

function steerTexts(steers: readonly Record<string, unknown>[]): string[] {
  return steers.map((message) =>
    ((message.content ?? []) as Array<{ text?: string }>).map((block) => block.text ?? '').join(''),
  )
}

function pendingSteers(texts: readonly string[]): string[] {
  return texts.filter((text) => text.includes('close preparation is automatic'))
}

function warningsOf(texts: readonly string[]): string[] {
  return texts.filter((text) => text.includes('workflows close preparation timeout'))
}

function closeObserver(): {
  readonly observers: WorkflowsObservers
  readonly count: (session: string, turn: number, state: CloseState) => number
} {
  const events: Array<{ session: string; turn: number; state: CloseState }> = []
  return {
    observers: {
      turnClosePrepared: (_workspace, session, turn, state) => {
        events.push({ session, turn, state: state as CloseState })
      },
    },
    count: (session, turn, state) =>
      events.filter(
        (event) => event.session === session && event.turn === turn && event.state === state,
      ).length,
  }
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
    await new Promise((resolve) => realSetTimeout(resolve, 10))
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

function userMessage(text: string): Record<string, unknown> {
  return { role: 'user', content: [{ type: 'text', text }] }
}

async function emitPreStep(
  host: ReturnType<typeof fakeHost>,
  turn: number,
  step: number,
  messages: readonly unknown[] = [],
  signal: AbortSignal = new AbortController().signal,
): Promise<void> {
  await host.emit(
    'agent/pre-step',
    { agent: host.agent, turn, step, messages, signal },
    async () => ({ kind: 'continue' }),
  )
}

async function emitToolResult(
  host: ReturnType<typeof fakeHost>,
  name: string,
  callId: string,
  args: Record<string, unknown>,
  result: Record<string, unknown> = { isError: false, content: [{ type: 'text', text: 'ok' }] },
): Promise<void> {
  await host.emit('tools/result', { agent: host.agent, callId, name, arguments: args }, result)
}

function shellValue(workspace: string, exitCode = 0): Record<string, unknown> {
  return {
    kind: 'foreground',
    cwd: workspace,
    exitCode,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 120_000,
    stdout: { text: '', truncated: false },
    stderr: { text: '', truncated: false },
  }
}

function activeDefinition(
  id: string,
  trigger: Record<string, unknown> = {
    kind: 'turn.stopping',
    match: {},
    mode: 'active',
    dedupe: 'none',
  },
): Record<string, unknown> {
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

function gateMessage(message: Record<string, unknown>): Record<string, unknown> {
  return {
    id: message.id,
    role: 'user',
    content: message.content,
    source: { kind: 'workflows-gate' },
  }
}

describe('turn-close preparation repairs', () => {
  it('keeps the original deadline when a fourth read makes checkpoint applicable', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(
      host.ctx as never,
      { verify: { commands: ['pnpm check'] }, reviewAutostart: false },
      observer.observers,
    )
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      await emitToolResult(host, 'read', 'seed-read-1', { file_path: 'notes.md' })
      await emitToolResult(host, 'read', 'seed-read-2', { file_path: 'notes.md' })
      await waitUntil(
        async () =>
          (await readJournal(workspace)).filter((record) => record.kind === 'tools/result')
            .length >= 3,
        'three tool observations',
      )
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(20_000)
      await emitToolResult(host, 'read', 'threshold-read', { file_path: 'notes.md' })
      await vi.advanceTimersByTimeAsync(9_500)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1_000)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
      expect(observer.count('session-1', 1, 'failed')).toBe(1)
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
      expect(warningsOf(steerTexts(host.steers))[0]).toContain('after 30s')
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'failed')).toBe(1)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
      vi.useRealTimers()
      await release()
      release = undefined
      await host.emit('agent/status', { agent: host.agent, status: 'idle' })
      await waitUntil(
        async () =>
          (await listAuthenticatedRuns(workspace, auth())).some(
            (run) => run.definition.id === 'retro' && run.reason === TIMEOUT_REASON,
          ),
        'retro timeout obligation from the fourth read',
      )
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('reaches ready when a fourth read moves applicability before evaluation completes', async () => {
    const workspace = await tempWorkspace()
    await seedInvolvedChange(workspace)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const stop = new AbortController()
    let resumeRead: (() => void) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      await emitToolResult(host, 'read', 'seed-read-1', { file_path: 'notes.md' })
      await emitToolResult(host, 'read', 'seed-read-2', { file_path: 'notes.md' })
      await waitUntil(
        async () =>
          (await readJournal(workspace)).filter((record) => record.kind === 'tools/result')
            .length >= 3,
        'three tool observations',
      )
      let paused!: () => void
      const pausedPromise = new Promise<void>((resolve) => {
        paused = resolve
      })
      let resume!: () => void
      const gate = new Promise<void>((resolve) => {
        resume = resolve
      })
      resumeRead = resume
      let pausedOnce = false
      fsPromiseReadHook.onRead = (path) =>
        pauseOnTasksRead(
          path,
          () => {
            if (pausedOnce) return
            pausedOnce = true
            paused()
          },
          gate,
        )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await pausedPromise
      await emitToolResult(host, 'read', 'threshold-read', { file_path: 'notes.md' })
      resume()
      await waitUntil(
        () => observer.count('session-1', 1, 'ready') === 1,
        'ready close after applicability moved',
      )
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(0)
    } finally {
      resumeRead?.()
      fsPromiseReadHook.onRead = null
      host.dispose()
    }
  }, 20_000)

  it('supersedes pending close only for confirmed foreground shell writes and actual edits', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)

      await emitToolResult(
        host,
        'pwsh',
        'read-shell',
        { command: 'Get-Content src/app.ts' },
        {
          isError: false,
          content: [],
          value: shellValue(workspace),
        },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)

      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'failed-edit',
          name: 'edit',
          arguments: { file_path: 'src/app.ts', old_string: 'missing', new_string: 'next' },
        },
        {
          isError: true,
          content: [{ type: 'text', text: 'old_string not found; nothing changed' }],
        },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(3)

      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'partial-edit',
          name: 'edit',
          arguments: { file_path: 'src/app.ts' },
        },
        {
          isError: true,
          content: [{ type: 'text', text: 'applied one hunk before failing' }],
          value: { before: 'export const app = 1\n', after: 'export const app = 2\n' },
        },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(observer.count('session-1', 1, 'superseded')).toBeGreaterThanOrEqual(1)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(4)

      await emitToolResult(
        host,
        'pwsh',
        'whatif-shell',
        { command: 'Set-Content -Path src/engine.ts -Value 1 -WhatIf' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(5)
      await emitToolResult(
        host,
        'bash',
        'comparison-shell',
        { command: '[[ foo > bar ]]' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(6)

      await emitToolResult(
        host,
        'bash',
        'compound-comparison-shell',
        { command: '[[ -n foo && foo > bar ]]' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(7)

      await emitToolResult(
        host,
        'bash',
        'character-class-comparison-shell',
        { command: '[[ foo == [[:alpha:]]* && foo > bar ]]' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(8)

      await emitToolResult(
        host,
        'bash',
        'literal-bracket-redirect-shell',
        { command: 'echo [[ > tokens.txt' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(3)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(9)

      await emitToolResult(
        host,
        'pwsh',
        'tee-variable-shell',
        { command: 'git status --short | Tee-Object -Variable changes' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(3)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(10)

      await emitToolResult(
        host,
        'pwsh',
        'whatif-literal-shell',
        { command: "Set-Content -Path src/literal.ts -Value '// -WhatIf example'" },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(4)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(11)

      await emitToolResult(
        host,
        'pwsh',
        'shell-write',
        { command: 'Set-Content -Path src/engine.ts -Value 1' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(5)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(12)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('starts fresh preparation for a confirmed pwsh write after a timeout', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      await vi.advanceTimersByTimeAsync(31_000)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      expect(observer.count('session-1', 1, 'failed')).toBe(1)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
      await emitToolResult(
        host,
        'pwsh',
        'post-timeout-shell-write',
        { command: 'Set-Content -Path src/engine.ts -Value 1' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('updates one timeout warning per open turn and warns again in the next turn', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(30_500)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
      expect(observer.count('session-1', 1, 'failed')).toBe(1)

      await emitToolResult(
        host,
        'pwsh',
        'second-write',
        { command: 'Set-Content -Path src/engine.ts -Value 1' },
        { isError: false, content: [], value: shellValue(workspace) },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      expect(observer.count('session-1', 1, 'started')).toBe(2)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(30_500)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      expect(warningsOf(steerTexts(host.steers))).toHaveLength(1)
      expect(observer.count('session-1', 1, 'failed')).toBe(2)
      await waitUntil(
        async () =>
          (await readJournal(workspace)).filter(
            (record) => record.kind === 'agent/turn-close-timeout',
          ).length === 2,
        'two timeout journal records',
      )

      const nextStop = new AbortController()
      await emitPreStep(host, 2, 1, [userMessage('next turn')], nextStop.signal)
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 2,
        signal: nextStop.signal,
      })
      await vi.advanceTimersByTimeAsync(30_500)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const warnings = warningsOf(steerTexts(host.steers))
      expect(warnings).toHaveLength(2)
      expect(warnings[1]).toContain('turn 2')
      expect(observer.count('session-1', 2, 'failed')).toBe(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('records automatic close admission spans without waiting for another pre-step', async () => {
    const workspace = await tempWorkspace()
    await seedInvolvedChange(workspace)
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      await new Promise((resolve) => realSetTimeout(resolve, 500))
      await release()
      release = undefined
      let spans: Array<{ phase?: string; start?: number; end?: number }> = []
      await waitUntil(async () => {
        const records = (await readJournal(workspace)).filter(
          (entry) => entry.kind === 'agent/turn-close-phases',
        )
        spans = records.flatMap(
          (record) =>
            (record.phases as Array<{ phase?: string; start?: number; end?: number }>) ?? [],
        )
        return (
          spans.some((span) => span.phase === 'shared-wait') &&
          spans.some((span) => span.phase === 'shared-hold')
        )
      }, 'close admission phase record')
      for (const span of spans) {
        expect(typeof span.start).toBe('number')
        expect(typeof span.end).toBe('number')
        expect(span.end).toBeGreaterThanOrEqual(span.start ?? 0)
      }
      const waits = spans.filter((span) => span.phase === 'shared-wait')
      expect(waits.length).toBeGreaterThanOrEqual(1)
      expect(spans.filter((span) => span.phase === 'shared-hold').length).toBeGreaterThanOrEqual(1)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('preserves synthetic continuation identity across a read-only step', async () => {
    const workspace = await tempWorkspace()
    const definitionId = 'active-close-read-step'
    const unregister = definitionsRegistry.register({
      source: 'prep-repairs',
      definitions: [activeDefinition(definitionId) as never],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [userMessage('implement')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      const pending = host.steers.find((message) =>
        JSON.stringify(message).includes('close preparation is automatic'),
      )
      if (pending === undefined) throw new Error('pending steer is missing')
      await emitPreStep(host, 1, 2, [gateMessage(pending)], stop.signal)
      await emitToolResult(host, 'read', 'read-after-pending', { file_path: 'notes.md' })
      await emitPreStep(host, 1, 3, [], stop.signal)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal: stop.signal })
      await waitUntil(
        async () =>
          (await readJournal(workspace)).some(
            (record) =>
              record.kind === 'agent/turn-stopping' &&
              Array.isArray(record.triggers) &&
              (record.triggers as Array<Record<string, unknown>>).some(
                (row) => row.id === `definition:${definitionId}` && row.reason === 'dedupe',
              ),
          ),
        'synthetic stop dedupe after a read-only step',
      )
      expect(await listAuthenticatedRuns(workspace, auth())).toHaveLength(0)
      expect(observer.count('session-1', 1, 'started')).toBe(1)
      expect(observer.count('session-1', 1, 'superseded')).toBe(0)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('measures shared-wait and shared-hold separately for one admission acquisition', async () => {
    const workspace = await tempWorkspace()
    const unregister = definitionsRegistry.register({
      source: 'prep-repairs-admission',
      definitions: [
        activeDefinition('admission-measure', {
          kind: 'tool.result',
          match: { tool: 'no-such-tool' },
          mode: 'active',
          dedupe: 'none',
        }) as never,
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false })
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [])
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await emitToolResult(host, 'read', 'admission-read', { file_path: 'notes.md' })
      await new Promise((resolve) => realSetTimeout(resolve, 800))
      await release()
      release = undefined
      await waitUntil(
        async () =>
          (await readJournal(workspace)).some((record) => record.callId === 'admission-read'),
        'admission-held tool result',
      )
      await emitPreStep(host, 1, 2, [])
      let phases: Array<{ phase?: string; start?: number; end?: number }> | undefined
      await waitUntil(async () => {
        const records = (await readJournal(workspace)).filter(
          (entry) => entry.kind === 'agent/step-phases',
        )
        const spans = records.flatMap(
          (record) =>
            (record.phases as Array<{ phase?: string; start?: number; end?: number }>) ?? [],
        )
        phases = spans
        return (
          spans.some((span) => span.phase === 'shared-wait') &&
          spans.some((span) => span.phase === 'shared-hold')
        )
      }, 'step phase record')
      const spans = phases ?? []
      const waits = spans.filter((span) => span.phase === 'shared-wait')
      const holds = spans.filter((span) => span.phase === 'shared-hold')
      expect(waits.length).toBeGreaterThanOrEqual(1)
      expect(holds.length).toBeGreaterThanOrEqual(1)
      for (const span of [...waits, ...holds]) {
        expect(typeof span.start).toBe('number')
        expect(typeof span.end).toBe('number')
        expect(span.end).toBeGreaterThanOrEqual(span.start ?? 0)
      }
      const waitMs = (waits[0]?.end ?? 0) - (waits[0]?.start ?? 0)
      const holdMs = (holds[0]?.end ?? 0) - (holds[0]?.start ?? 0)
      expect(waitMs).toBeGreaterThanOrEqual(60)
      expect(holdMs).toBeLessThan(waitMs)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('keeps a first valid close after a session generation change', async () => {
    const workspace = await tempWorkspace()
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false }, observer.observers)
    const firstStop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [userMessage('work')], firstStop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: firstStop.signal,
      })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await host.emit('agent/disposed', { agent: host.agent })
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      const steersBefore = host.steers.length
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      expect(host.steers.length).toBeGreaterThan(steersBefore)
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(2)
      expect(observer.count('session-1', 1, 'started')).toBe(2)
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)

  it('reports no blocking ticket after record-wait when a late pre-step arrives', async () => {
    const workspace = await tempWorkspace()
    await seedInvolvedChange(workspace)
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
      expect(pendingSteers(steerTexts(host.steers))).toHaveLength(1)
      await new Promise((resolve) => realSetTimeout(resolve, 150))
      await vi.advanceTimersByTimeAsync(29_900)
      await emitPreStep(host, 1, 2, [], stop.signal)
      await vi.advanceTimersByTimeAsync(200)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const warning = warningsOf(steerTexts(host.steers))[0]
      expect(warning).toBeDefined()
      const health = JSON.parse(
        await readFile(join(workspace, '.dsh', 'workflows', 'health.json'), 'utf8'),
      ) as {
        closeWarning?: {
          phase?: string
          blockingTicket?: { ticket?: number; kind?: string } | null
        }
      }
      expect(health.closeWarning?.phase).not.toBe('record-wait')
      expect(['preparation', 'dispatch-preparation', 'dispatch']).toContain(
        health.closeWarning?.phase,
      )
      expect(health.closeWarning?.blockingTicket).toBeNull()
      expect(warning).toContain('no incomplete significant record ticket is attributable')
      expect(warning).toContain('after 30s')
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      vi.useRealTimers()
      host.dispose()
    }
  }, 30_000)

  it('does not read the checkpoint synchronously in the close handler', async () => {
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { reviewAutostart: false })
    const stop = new AbortController()
    let release: (() => Promise<void>) | undefined
    try {
      await emitPreStep(host, 1, 1, [userMessage('work')], stop.signal)
      const sessionKey = (await import('node:crypto'))
        .createHash('sha256')
        .update('session-1')
        .digest('hex')
        .slice(0, 16)
      const checkpoint = join(workspace, '.dsh', 'work-checkpoints', sessionKey, '1.json')
      await mkdir(join(workspace, '.dsh', 'work-checkpoints', sessionKey), { recursive: true })
      await writeFile(
        checkpoint,
        '{"outcome":"continue","bottleneck":{"id":"q","action":"user_decision"}}',
        'utf8',
      )
      await emitToolResult(host, 'write', 'seed-write', {
        file_path: 'src/app.ts',
        content: 'export const app = 1\n',
      })
      for (let index = 0; index < 3; index += 1) {
        await emitToolResult(host, 'read', `seed-read-${String(index)}`, { file_path: 'notes.md' })
      }
      await emitToolResult(host, 'work_checkpoint', 'checkpoint-call', {})
      release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
      let syncReads = 0
      fsReadHook.onSyncRead = () => {
        syncReads += 1
      }
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      turnStopping?.({ agent: host.agent, turn: 1, signal: stop.signal })
      expect(syncReads).toBe(0)
      fsReadHook.onSyncRead = null
    } finally {
      if (release !== undefined) await release().catch(() => undefined)
      host.dispose()
    }
  }, 20_000)
})
