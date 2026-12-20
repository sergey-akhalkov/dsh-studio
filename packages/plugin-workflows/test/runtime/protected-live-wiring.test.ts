import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply } from '../../src/host/index.ts'
import { workspaceStoreKey } from '../../src/host/runs.ts'
import {
  OwnerIntakeIncomingJournal,
  ownerIntakeIncomingFile,
} from '../../src/host/runtime/owner-intake-incoming.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const directories: string[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const dispose of disposers.splice(0).reverse()) dispose()
  await Promise.all(
    directories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
          () => undefined,
        ),
      ),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-protected-live-wiring-'))
  directories.push(directory)
  return directory
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const disposersLocal: Array<() => void> = []
  const tools = new Map<string, Record<string, unknown>>()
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
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: Record<string, unknown>) => {
            const toolName = String(definition.name ?? '')
            tools.set(toolName, definition)
            return () => tools.delete(toolName)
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
      if (typeof cleanup === 'function') disposersLocal.push(cleanup)
      return () => {}
    },
  }
  const host = {
    ctx,
    agent,
    provided,
    async emit(name: string, ...args: unknown[]): Promise<unknown> {
      const registered = [...(listeners.get(name) ?? [])]
      if (name === 'tools/pre-execute' || name === 'tools/execute' || name === 'agent/pre-step') {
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
    },
    dispose(): void {
      for (const cleanup of disposersLocal.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
  disposers.push(() => host.dispose())
  return host
}

describe('live protected action wiring', () => {
  async function allowPreExecute(
    host: ReturnType<typeof fakeHost>,
    callId: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<void> {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      let nextCalled = false
      const result = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId, name, arguments: args, signal },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )
      if (nextCalled || (isRecord(result) && result.kind === 'continue')) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('pre-execute did not allow the protected call in time')
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  async function changeMergeFixture(): Promise<{
    readonly target: string
    readonly source: string
    readonly initial: string
    readonly sourceHead: string
    readonly git: (cwd: string, ...args: string[]) => string
  }> {
    const baseDir = await tempWorkspace()
    const target = join(baseDir, 'target')
    const source = join(baseDir, 'source')
    await mkdir(target, { recursive: true })
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git(target, 'init', '-b', 'main')
    git(target, 'config', 'user.email', 'test@example.com')
    git(target, 'config', 'user.name', 'Test')
    await writeFile(join(target, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(target, 'README.md'), 'target\n', 'utf8')
    git(target, 'add', '-A')
    git(target, 'commit', '-m', 'init')
    const initial = git(target, 'rev-parse', 'HEAD')
    git(target, 'worktree', 'add', '-b', 'lane/auth', source, 'main')
    await mkdir(join(source, 'openspec', 'changes', 'auth'), { recursive: true })
    await mkdir(join(source, 'src'), { recursive: true })
    await writeFile(
      join(source, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n- [ ] 1.1 Task\n',
      'utf8',
    )
    await writeFile(join(source, 'src', 'app.ts'), 'export const app = 1\n', 'utf8')
    git(source, 'add', '-A')
    git(source, 'commit', '-m', 'change')
    const sourceHead = git(source, 'rev-parse', 'HEAD')
    return { target, source, initial, sourceHead, git }
  }

  it('fails closed at tools/execute when update_goal or archive has no prepared one-time authorization', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { isError: false }
    }
    const goal = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'goal-without-prepare',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(goal).toMatchObject({ isError: true })
    expect(JSON.stringify(goal)).toContain('PENDING defer-unavailable')
    expect(nextCalls).toBe(0)

    const archive = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'archive-without-prepare',
        name: 'pwsh',
        arguments: { command: 'openspec archive demo' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(archive).toMatchObject({ isError: true })
    expect(JSON.stringify(archive)).toContain('PENDING defer-unavailable')
    expect(nextCalls).toBe(0)
  })

  it('runs the archive click service through the live protected coordinator and releases its lease', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsArchiveGate') as {
      authorizeAndCheck(
        workspace: string,
        change: string,
      ): Promise<{ readonly ok: boolean; readonly reason?: string }>
    }
    const first = await gate.authorizeAndCheck(workspace, 'missing-change')
    expect(first.ok).toBe(false)
    expect(first.reason ?? '').toMatch(/missing-change|not found|unavailable|missing/iu)
    const second = await gate.authorizeAndCheck(workspace, 'missing-change')
    expect(second.ok).toBe(false)
    expect(second.reason ?? '').not.toContain('authorization-invalid')
    const leaseDirectory = join(workspace, '.dsh', 'workflows', 'runtime', 'lease')
    expect(existsSync(join(leaseDirectory, 'epoch.json'))).toBe(true)
    expect(existsSync(join(leaseDirectory, 'lease.json'))).toBe(false)
    expect(readdirSync(leaseDirectory).some((name) => name.endsWith('.lock'))).toBe(false)
  })

  it('executes a retried call with a new callId using the authorization prepared for the operation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    await allowPreExecute(host, 'call-original', 'update_goal', { action: 'complete' })
    let nextCalls = 0
    const result = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-retried',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      async () => {
        nextCalls += 1
        return { isError: false }
      },
    )
    expect(nextCalls).toBe(1)
    expect(result).toMatchObject({ isError: false })
    const replay = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-retried',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      async () => {
        nextCalls += 1
        return { isError: false }
      },
    )
    expect(nextCalls).toBe(1)
    expect(replay).toMatchObject({ isError: true })
  })

  it('does not run a deferred next after Stop, turn stop or agent disposal and revokes prepared authority', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { isError: false }
    }

    await allowPreExecute(host, 'call-abort', 'update_goal', { action: 'complete' })
    const controller = new AbortController()
    const aborted = host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-abort',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: controller.signal,
      },
      next,
    )
    controller.abort()
    const abortedResult = await aborted
    expect(abortedResult).toMatchObject({ isError: true })
    expect(JSON.stringify(abortedResult)).toContain('stopped before execution')
    expect(nextCalls).toBe(0)

    await allowPreExecute(host, 'call-turn-stop', 'update_goal', { action: 'complete' })
    await host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 1,
      signal: AbortSignal.abort(),
    })
    const turnStopped = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-turn-stop',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(turnStopped).toMatchObject({ isError: true })
    expect(nextCalls).toBe(0)
  })

  it('revokes prepared protected authority when the agent is disposed', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { isError: false }
    }
    await allowPreExecute(host, 'call-agent-dispose', 'update_goal', {
      action: 'complete',
    })
    await host.emit('agent/disposed', { agent: host.agent })
    const disposedResult = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-agent-dispose',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(disposedResult).toMatchObject({ isError: true })
    expect(nextCalls).toBe(0)
  })

  it('rejects a checkout branch switch with the same SHA and finds a managed merge prepared under another callId', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [ ] 1.1 Task\n',
      'utf8',
    )
    git('add', '-A')
    git('commit', '-m', 'init')
    const initial = git('rev-parse', 'HEAD')
    git('branch', 'lane/auth')
    git('branch', 'other')
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsMergeGate') as {
      authorize(input: unknown): Promise<{ ok: boolean; reason?: string }>
    }
    const original = gate.authorize
    let authorizeCalls = 0
    gate.authorize = async () => {
      authorizeCalls += 1
      if (authorizeCalls === 2) {
        execFileSync('git', ['checkout', 'other'], { cwd: workspace, stdio: 'ignore' })
      }
      return { ok: true }
    }
    try {
      const command = 'git merge lane/auth'
      await allowPreExecute(host, 'call-merge-prepare', 'pwsh', { command })
      let ordinary = false
      const result = await host.emit(
        'tools/execute',
        {
          agent: host.agent,
          callId: 'call-merge-execute',
          name: 'pwsh',
          arguments: { command },
          signal: new AbortController().signal,
        },
        async () => {
          ordinary = true
          return { isError: false }
        },
      )
      expect(authorizeCalls).toBe(2)
      expect(ordinary).toBe(false)
      expect(result).toMatchObject({ isError: true })
      expect(JSON.stringify(result)).toContain('managed merge is refused')
      expect(git('symbolic-ref', '--short', 'HEAD')).toBe('other')
      expect(git('rev-parse', 'refs/heads/main')).toBe(initial)
      expect(git('rev-parse', 'refs/heads/other')).toBe(initial)
      expect(git('rev-parse', 'refs/heads/lane/auth')).toBe(initial)
    } finally {
      gate.authorize = original
    }
  })

  it('rejects a source edit with the same HEAD between confirmation and execution, including new callId retries', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    await mkdir(join(workspace, 'src'), { recursive: true })
    await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(workspace, 'src', 'app.ts'), 'export const app = 1\n', 'utf8')
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'reviews', 'task.json'),
      JSON.stringify({ verdict: 'PASS' }),
      'utf8',
    )
    git('add', '-A')
    git('commit', '-m', 'init')
    const head = git('rev-parse', 'HEAD')
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    let nextCalls = 0
    const next = async (): Promise<unknown> => {
      nextCalls += 1
      return { isError: false }
    }

    await allowPreExecute(host, 'call-edit-same', 'update_goal', { action: 'complete' })
    await writeFile(join(workspace, 'src', 'app.ts'), 'export const app = 2\n', 'utf8')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    const sameCall = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-edit-same',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(nextCalls).toBe(0)
    expect(sameCall).toMatchObject({ isError: true })
    expect(JSON.stringify(sameCall)).toMatch(/input-changed|revision-changed/u)

    await allowPreExecute(host, 'call-edit-original', 'update_goal', { action: 'complete' })
    await rm(join(workspace, 'openspec', 'changes', 'auth', 'reviews', 'task.json'))
    expect(git('rev-parse', 'HEAD')).toBe(head)
    const newCall = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-edit-retried',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      next,
    )
    expect(nextCalls).toBe(0)
    expect(newCall).toMatchObject({ isError: true })
    expect(JSON.stringify(newCall)).toContain('input-changed')
  })

  it('keeps prepared confirmation stable across own PENDING refusals and retried steps', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const args = { action: 'complete' }
    const signal = new AbortController().signal
    let allowed = false
    for (let attempt = 0; attempt < 500 && !allowed; attempt += 1) {
      let nextCalled = false
      const result = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: 'call-pending-cycle',
          name: 'update_goal',
          arguments: args,
          signal,
        },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )
      if (nextCalled) {
        allowed = true
        break
      }
      const reason =
        isRecord(result) && typeof result.reason === 'string'
          ? result.reason
          : 'workflows state is being prepared; retry the call'
      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'call-pending-cycle',
          name: 'update_goal',
          arguments: args,
        },
        {
          isError: true,
          error: { message: reason },
          content: [{ type: 'text', text: reason }],
        },
      )
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: attempt + 2,
          messages: [],
          signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(allowed).toBe(true)
  })

  it('still records operations for a successful result whose text mentions prepared state', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const execution = host.provided.get('workflowsExecution') as {
      recordHostObservation: (...args: unknown[]) => Promise<unknown>
    }
    const spy = vi.spyOn(execution, 'recordHostObservation').mockResolvedValue(undefined)
    await host.emit(
      'tools/result',
      {
        agent: host.agent,
        callId: 'call-success-with-pending-text',
        name: 'subagent_fork',
        arguments: {},
      },
      {
        isError: false,
        content: [{ type: 'text', text: 'workflows state is being prepared; retry the call' }],
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(spy.mock.calls.some((args) => args[2] === 'call-success-with-pending-text')).toBe(true)
  })

  it('binds a managed merge to both target and change-worktree input digests', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const baseDir = await tempWorkspace()
    const target = join(baseDir, 'target')
    const source = join(baseDir, 'source')
    await mkdir(target, { recursive: true })
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git(target, 'init', '-b', 'main')
    git(target, 'config', 'user.email', 'test@example.com')
    git(target, 'config', 'user.name', 'Test')
    await writeFile(join(target, '.gitignore'), '.dsh/\n', 'utf8')
    await writeFile(join(target, 'README.md'), 'target\n', 'utf8')
    git(target, 'add', '-A')
    git(target, 'commit', '-m', 'init')
    const initial = git(target, 'rev-parse', 'HEAD')
    git(target, 'worktree', 'add', '-b', 'lane/auth', source, 'main')
    await mkdir(join(source, 'openspec', 'changes', 'auth'), { recursive: true })
    await mkdir(join(source, 'src'), { recursive: true })
    await writeFile(
      join(source, 'openspec', 'changes', 'auth', 'tasks.md'),
      '# Tasks\n\n- [ ] 1.1 Task\n',
      'utf8',
    )
    await writeFile(join(source, 'src', 'app.ts'), 'export const app = 1\n', 'utf8')
    git(source, 'add', '-A')
    git(source, 'commit', '-m', 'change')
    const host = fakeHost(target)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsMergeGate') as {
      authorize(input: unknown): Promise<{ ok: boolean; reason?: string }>
    }
    const original = gate.authorize
    let authorizeCalls = 0
    gate.authorize = async () => {
      authorizeCalls += 1
      if (authorizeCalls === 2) {
        await writeFile(
          join(source, 'openspec', 'changes', 'auth', 'tasks.md'),
          '# Tasks\n\n- [ ] 1.1 Changed evidence\n',
          'utf8',
        )
      }
      return { ok: true }
    }
    try {
      const command = 'git merge lane/auth'
      await allowPreExecute(host, 'call-dual-prepare', 'pwsh', { command })
      let ordinary = false
      const result = await host.emit(
        'tools/execute',
        {
          agent: host.agent,
          callId: 'call-dual-execute',
          name: 'pwsh',
          arguments: { command },
          signal: new AbortController().signal,
        },
        async () => {
          ordinary = true
          return { isError: false }
        },
      )
      expect(authorizeCalls).toBe(2)
      expect(ordinary).toBe(false)
      expect(result).toMatchObject({ isError: true })
      expect(JSON.stringify(result)).toMatch(
        /input-changed|revision-changed|managed merge is refused/u,
      )
      expect(git(target, 'rev-parse', 'refs/heads/main')).toBe(initial)
    } finally {
      gate.authorize = original
    }
  })

  it('rechecks owner intake immediately before next after a late owner event', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    await allowPreExecute(host, 'call-late-owner', 'update_goal', { action: 'complete' })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const journal = new OwnerIntakeIncomingJournal({
      workspaceId: workspaceStoreKey(workspace),
      file: ownerIntakeIncomingFile(workspace),
      key: () => auth.runtimeJournalKey(),
    })
    await journal.enqueue(
      { eventId: 'evt-late-owner', scopeId: 'session-1' },
      { eventId: 'evt-late-owner', scopeId: 'session-1' },
    )
    let nextCalls = 0
    const result = await host.emit(
      'tools/execute',
      {
        agent: host.agent,
        callId: 'call-late-owner',
        name: 'update_goal',
        arguments: { action: 'complete' },
        signal: new AbortController().signal,
      },
      async () => {
        nextCalls += 1
        return { isError: false }
      },
    )
    expect(nextCalls).toBe(0)
    expect(result).toMatchObject({ isError: true })
    expect(JSON.stringify(result)).toMatch(/still pending|evt-late-owner|owner observation/u)
  })

  it('accepts a successful protected managed merge with the pinned base as first parent', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { target, initial, sourceHead, git } = await changeMergeFixture()
    const host = fakeHost(target)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsMergeGate') as {
      authorize(input: unknown): Promise<{ ok: boolean; reason?: string }>
    }
    const original = gate.authorize
    gate.authorize = async () => ({ ok: true })
    try {
      const command = 'git merge lane/auth'
      await allowPreExecute(host, 'call-merge-ok-prepare', 'pwsh', { command })
      let ordinary = false
      const result = await host.emit(
        'tools/execute',
        {
          agent: host.agent,
          callId: 'call-merge-ok-execute',
          name: 'pwsh',
          arguments: { command },
          signal: new AbortController().signal,
        },
        async () => {
          ordinary = true
          return { isError: false }
        },
      )
      expect(ordinary).toBe(false)
      expect(result).toMatchObject({ isError: false })
      const merged = git(target, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')
      expect(merged[1]).toBe(initial)
      expect(merged[2]).toBe(sourceHead)
      expect(git(target, 'rev-parse', 'refs/heads/main')).toBe(merged[0])
    } finally {
      gate.authorize = original
    }
  })

  it('refuses a managed merge with a foreign MERGE_HEAD and leaves that merge state untouched', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { target, initial, git } = await changeMergeFixture()
    const host = fakeHost(target)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsMergeGate') as {
      authorize(input: unknown): Promise<{ ok: boolean; reason?: string }>
    }
    const original = gate.authorize
    gate.authorize = async () => ({ ok: true })
    try {
      const command = 'git merge lane/auth'
      await allowPreExecute(host, 'call-foreign-prepare', 'pwsh', { command })
      const mergeHead = join(target, '.git', 'MERGE_HEAD')
      await writeFile(mergeHead, `${initial}\n`, 'utf8')
      let ordinary = false
      const result = await host.emit(
        'tools/execute',
        {
          agent: host.agent,
          callId: 'call-foreign-execute',
          name: 'pwsh',
          arguments: { command },
          signal: new AbortController().signal,
        },
        async () => {
          ordinary = true
          return { isError: false }
        },
      )
      expect(ordinary).toBe(false)
      expect(result).toMatchObject({ isError: true })
      expect(await readFile(mergeHead, 'utf8')).toBe(`${initial}\n`)
      expect(git(target, 'rev-parse', 'refs/heads/main')).toBe(initial)
    } finally {
      gate.authorize = original
    }
  })

  it('rechecks owner intake after a new owner event arrives during managed merge preparation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const { target, initial, git } = await changeMergeFixture()
    const host = fakeHost(target)
    apply(host.ctx as never)
    const gate = host.provided.get('workflowsMergeGate') as {
      authorize(input: unknown): Promise<{ ok: boolean; reason?: string }>
    }
    const original = gate.authorize
    gate.authorize = async () => ({ ok: true })
    try {
      const command = 'git merge lane/auth'
      await allowPreExecute(host, 'call-merge-late-owner-prepare', 'pwsh', { command })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const journal = new OwnerIntakeIncomingJournal({
        workspaceId: workspaceStoreKey(target),
        file: ownerIntakeIncomingFile(target),
        key: () => auth.runtimeJournalKey(),
      })
      await journal.enqueue(
        { eventId: 'evt-merge-late-owner', scopeId: 'session-1' },
        { eventId: 'evt-merge-late-owner', scopeId: 'session-1' },
      )
      let ordinary = false
      const result = await host.emit(
        'tools/execute',
        {
          agent: host.agent,
          callId: 'call-merge-late-owner-execute',
          name: 'pwsh',
          arguments: { command },
          signal: new AbortController().signal,
        },
        async () => {
          ordinary = true
          return { isError: false }
        },
      )
      expect(ordinary).toBe(false)
      expect(result).toMatchObject({ isError: true })
      expect(JSON.stringify(result)).toMatch(
        /still pending|evt-merge-late-owner|owner observation/u,
      )
      expect(git(target, 'rev-parse', 'refs/heads/main')).toBe(initial)
    } finally {
      gate.authorize = original
    }
  })
})
