import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../../src/host/definitions.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { createRun, readAuthenticatedRun, writeRun } from '../../src/host/runs.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'
import { taskIdOf } from '../../src/host/tasks.ts'
import { createCloseTracker, emitWithCloseRetry, withCloseTracker } from '../close-state-signal.ts'

const KEY = 'a'.repeat(64)
const TASK_ID = taskIdOf('Task')
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const cleanups: Array<() => Promise<void>> = []
const tempDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined)
  }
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

async function repository(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await tempDirectory('workflows-heavy-wiring-')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  git('init')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'integration-worker-test')
  git('config', 'user.email', 'integration-worker@example.test')
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(dir, path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, content, 'utf8')
  }
  git('add', '-A')
  git('commit', '-m', 'init')
  return dir
}

function changeFiles(): Record<string, string> {
  return {
    '.gitignore': '.dsh/\n',
    'openspec/changes/auth/proposal.md': '# Proposal\n',
    'openspec/changes/auth/tasks.md': '- [x] 1.1 Task\n',
    'openspec/changes/auth/specs/auth/spec.md': '# Spec\n',
  }
}

async function waitUntil(check: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 20))
  }
  throw new Error('condition did not settle in time')
}

type Listener = (...args: unknown[]) => unknown

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly listeners: Map<string, Listener[]>
  readonly activations: string[]
  readonly observers: WorkflowsObservers
  emit(name: string, ...args: unknown[]): Promise<unknown>
  dispose(): void
}

function fakeHost(workspace: string, options: { readonly autoPass?: boolean } = {}): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const activations: string[] = []
  const steers: string[] = []
  const closeTracker = createCloseTracker()
  const disposers: Array<() => Promise<void> | void> = []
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
  const ctx = {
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
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { readonly prompt: Array<{ readonly text: string }> }) => {
            const instruction = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
            activations.push(instruction)
            if (options.autoPass !== true) {
              throw new Error('unexpected reviewer activation')
            }
            return {
              childId: `child-${String(activations.length)}`,
              result: Promise.resolve({
                output: [
                  {
                    type: 'text',
                    text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``,
                  },
                ],
                stopReason: 'completed',
              }),
              dispose: async () => undefined,
            }
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return { get: () => undefined, register: () => () => {} }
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
    listeners,
    activations,
    observers: withCloseTracker({}, closeTracker),
    emit: async (name: string, ...args: unknown[]): Promise<unknown> => {
      return await emitWithCloseRetry({
        name,
        args,
        dispatch: async () => {
          let result: unknown
          for (const listener of listeners.get(name) ?? []) result = await listener(...args)
          return result
        },
        steers,
        tracker: closeTracker,
        transient: (outcome) => {
          const reason =
            typeof outcome === 'string'
              ? outcome
              : typeof outcome === 'object' && outcome !== null && 'reason' in outcome
                ? String((outcome as { reason?: unknown }).reason ?? '')
                : ''
          return (
            reason.includes('workflows state is being prepared') ||
            reason.includes('run history could not be read completely')
          )
        },
        isPending: (text) => text.includes('workflows state is being prepared'),
      })
    },
    dispose(): void {
      for (const dispose of disposers.splice(0).reverse()) void dispose()
      listeners.clear()
    },
  }
}

function taskReviewDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'native-task-review',
    name: 'Native task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'native-task-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'native-task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: '.dsh/workflows/records/native-task-review/{name}/tasks/{taskId}.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

describe('host heavy worker wiring', () => {
  it('dispatches review digest, input signature and evidence preparation through the live worker pool', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'integration worker wiring tests need lib/runtime/worker-entry.js; run `pnpm build`',
      )
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await repository(changeFiles())
    const definition = taskReviewDefinition()
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    cleanups.push(async () => unregister())
    const runSpy = vi.spyOn(HostHeavyTasks.prototype, 'run')
    const host = fakeHost(workspace, { autoPass: true })
    try {
      applyHost(
        host.ctx as never,
        { reviewers: { codex: { provider: 'codex-subagent' } } },
        {
          ...host.observers,
          workerEntry: WORKER_ENTRY,
        },
      )
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', taskId: TASK_ID },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitUntil(() => host.activations.length > 0)
      await waitUntil(async () => {
        const stored = await readAuthenticatedRun(workspace, run.id, auth)
        return stored?.steps.find((step) => step.id === 'review')?.state === 'done'
      })
      const tasks = runSpy.mock.calls.map((call) => call[0] as string)
      expect(tasks).toContain('evidence/spec-digest')
      expect(tasks).toContain('review/input-signature')
      const specCallIndex = tasks.indexOf('evidence/spec-digest')
      const expectedChangeDir = await realpath(join(workspace, 'openspec', 'changes', 'auth'))
      expect(runSpy.mock.calls[specCallIndex]?.[1]).toEqual({
        changeDir: expectedChangeDir,
      })
      expect(runSpy.mock.calls[specCallIndex]?.[2]).toMatchObject({ workspace })
      const instance = runSpy.mock.instances[0] as unknown as HostHeavyTasks
      expect(instance.health()).toBe('ready')
    } finally {
      host.dispose()
    }
  })

  it('fences workspace heavy jobs on Stop and disposes the adapter with the plugin', async () => {
    const workspace = await tempDirectory('workflows-heavy-stop-')
    const fenceSpy = vi.spyOn(HostHeavyTasks.prototype, 'fence')
    const disposeSpy = vi.spyOn(HostHeavyTasks.prototype, 'dispose')
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, {}, host.observers)
    try {
      const turnStopping = host.listeners.get('agent/turn-stopping')?.at(-1)
      expect(turnStopping).toBeDefined()
      turnStopping?.({ agent: host.agent, turn: 1, signal: AbortSignal.abort() })
      expect(fenceSpy).toHaveBeenCalledWith(workspace)
    } finally {
      host.dispose()
    }
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })
})
