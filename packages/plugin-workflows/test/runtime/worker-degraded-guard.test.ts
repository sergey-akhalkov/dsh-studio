import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyHost } from '../../src/host/index.ts'

const KEY = 'a'.repeat(64)
const tempDirectories: string[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const dispose of disposers.splice(0).reverse()) dispose()
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

type Listener = (...args: unknown[]) => unknown

function fakeHost(workspace: string): {
  ctx: Record<string, unknown>
  agent: Record<string, unknown>
  tools: Map<string, Record<string, unknown>>
  provided: Map<string, unknown>
  emit(name: string, ...args: unknown[]): Promise<unknown>
} {
  const listeners = new Map<string, Listener[]>()
  const tools = new Map<string, Record<string, unknown>>()
  const provided = new Map<string, unknown>()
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
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: Record<string, unknown>) => {
            const name = String(definition.name ?? '')
            tools.set(name, definition)
            return () => tools.delete(name)
          },
        }
      }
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
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
      const [payload, finalNext] = args
      let next: () => unknown = finalNext as () => unknown
      for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  return { ctx, agent, tools, provided, emit }
}

async function gitWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-degraded-guard-'))
  tempDirectories.push(directory)
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: directory, stdio: 'ignore' })
  }
  git('init', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'degraded-guard-test')
  git('config', 'user.email', 'degraded-guard@example.test')
  await writeFile(join(directory, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(join(directory, 'tracked.txt'), 'base\n', 'utf8')
  await mkdir(join(directory, 'openspec', 'changes', 'demo'), { recursive: true })
  await writeFile(
    join(directory, 'openspec', 'changes', 'demo', 'tasks.md'),
    '# Tasks\n\n## 1. Task\n\n- [ ] 1.1 Do it\n',
    'utf8',
  )
  git('add', '-A')
  git('commit', '-m', 'init')
  return directory
}

function denialReason(result: unknown): string {
  return typeof result === 'object' && result !== null && 'reason' in result
    ? String((result as { readonly reason?: unknown }).reason ?? '')
    : ''
}

describe('degraded worker protected-action guard', () => {
  it('fails protected actions closed with WORKER_DEGRADED while ordinary commands continue', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const crashDirectory = await mkdtemp(join(tmpdir(), 'workflows-crash-worker-'))
    tempDirectories.push(crashDirectory)
    const crashWorker = join(crashDirectory, 'crash-worker.mjs')
    await writeFile(crashWorker, "throw new Error('intentional worker boot failure')\n", 'utf8')
    const host = fakeHost(workspace)
    applyHost(
      host.ctx as never,
      { continuousExecution: { enabled: false } },
      { workerEntry: pathToFileURL(crashWorker) },
    )
    // Warm definitions with an ordinary command before exercising the worker.
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const probe = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: `warmup-${String(attempt)}`, name: 'read', arguments: {} },
        async () => ({ kind: 'continue' }),
      )
      if ((probe as { kind?: string } | undefined)?.kind === 'continue') break
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    // The first protected call schedules background protected-input preparation,
    // which uses the configured heavy worker and marks it degraded on boot failure.
    const goalPayload = {
      agent: host.agent,
      callId: 'call-goal-degraded',
      name: 'update_goal',
      arguments: { action: 'complete' },
    }
    const first = await host.emit('tools/pre-execute', goalPayload, async () => ({
      kind: 'continue',
    }))
    expect(first).toMatchObject({ kind: 'deny' })
    expect(denialReason(first)).toContain('workflows state is being prepared')

    let goal: unknown
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      goal = await host.emit('tools/pre-execute', goalPayload, async () => ({
        kind: 'continue',
      }))
      if (denialReason(goal).includes('WORKER_DEGRADED')) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(goal).toMatchObject({ kind: 'deny' })
    expect(denialReason(goal)).toContain('WORKER_DEGRADED')
    expect(denialReason(goal)).toContain('goal completion')

    const goalGuard = host.provided.get('workflowsGoalGuard') as {
      check(input: { agent: unknown; goal: { id: string } }): Promise<string | undefined>
    }
    const guardRefusal = await goalGuard.check({ agent: host.agent, goal: { id: 'goal-1' } })
    expect(guardRefusal).toContain('WORKER_DEGRADED')
    expect(guardRefusal).toContain('goal completion')

    const archive = await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-archive-degraded',
        name: 'pwsh',
        arguments: { command: 'openspec archive demo' },
      },
      async () => ({ kind: 'continue' }),
    )
    expect(archive).toMatchObject({ kind: 'deny' })
    expect(denialReason(archive)).toContain('WORKER_DEGRADED')
    expect(denialReason(archive)).toContain('archive')

    const merge = await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'call-merge-degraded',
        name: 'pwsh',
        arguments: { command: 'git merge automation/impl/demo' },
      },
      async () => ({ kind: 'continue' }),
    )
    expect(merge).toMatchObject({ kind: 'deny' })
    expect(denialReason(merge)).toContain('WORKER_DEGRADED')
    expect(denialReason(merge)).toContain('merge')

    const ordinary = await host.emit(
      'tools/pre-execute',
      { agent: host.agent, callId: 'call-read-degraded', name: 'read', arguments: {} },
      async () => ({ kind: 'continue' }),
    )
    expect(ordinary).toEqual({ kind: 'continue' })

    const tool = host.tools.get('workflows')
    expect(tool).toBeDefined()
    const mutation = await (
      tool as unknown as {
        execute(
          args: Record<string, unknown>,
          context: { readonly agent: unknown },
        ): Promise<{ readonly text?: unknown }>
      }
    ).execute({ action: 'cancel', runId: 'missing' }, { agent: host.agent })
    expect(JSON.parse(String(mutation.text))).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'WORKER_DEGRADED',
      retryable: true,
    })
    const archiveGate = host.provided.get('workflowsArchiveGate') as {
      authorizeAndCheck(
        workspace: string,
        change: string,
      ): Promise<{ readonly ok: boolean; readonly reason?: string }>
    }
    const archiveServiceResult = await archiveGate.authorizeAndCheck(workspace, 'demo')
    expect(archiveServiceResult).toMatchObject({ ok: false })
    expect(archiveServiceResult.reason).toContain('WORKER_DEGRADED')
    expect(archiveServiceResult.reason).toContain('archive')
    const mergeGate = host.provided.get('workflowsMergeGate') as {
      authorize(input: Record<string, unknown>): Promise<{
        readonly ok: boolean
        readonly reason?: string
      }>
      baseUpdate(input: Record<string, unknown>): Promise<{
        readonly ok: boolean
        readonly reason?: string
      }>
    }
    const mergeAuthorize = await mergeGate.authorize({
      workspace,
      change: 'demo',
      branch: 'automation/impl/demo',
      base: 'main',
    })
    expect(mergeAuthorize).toMatchObject({ ok: false })
    expect(mergeAuthorize.reason).toContain('WORKER_DEGRADED')
    const baseUpdate = await mergeGate.baseUpdate({
      workspace,
      change: 'demo',
      branch: 'automation/impl/demo',
      base: 'main',
    })
    expect(baseUpdate).toMatchObject({ ok: false })
    expect(baseUpdate.reason).toContain('WORKER_DEGRADED')
  })
})
