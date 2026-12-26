import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../../src/host/definitions.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { readAuthenticatedRun } from '../../src/host/runs.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'
import { sectionRecordId, taskIdOf, taskSections } from '../../src/host/tasks.ts'

const KEY = 'a'.repeat(64)
const TASK_ID = taskIdOf('Task')
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const cleanups: Array<() => Promise<void> | void> = []
const tempDirectories: string[] = []

const reviewSnapshotFaults = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  onHeld: undefined as (() => void) | undefined,
  held: false,
  calls: 0,
  workspace: undefined as string | undefined,
}))

vi.mock('../../src/host/review-snapshot.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/review-snapshot.ts')>()
  return {
    ...actual,
    scopedReviewTree: (async (
      ...args: Parameters<typeof actual.scopedReviewTree>
    ): Promise<Awaited<ReturnType<typeof actual.scopedReviewTree>>> => {
      const relevant = reviewSnapshotFaults.workspace === args[0]
      if (relevant) reviewSnapshotFaults.calls += 1
      if (relevant && reviewSnapshotFaults.gate !== undefined && !reviewSnapshotFaults.held) {
        reviewSnapshotFaults.held = true
        const gate = reviewSnapshotFaults.gate
        reviewSnapshotFaults.onHeld?.()
        await gate
      }
      return actual.scopedReviewTree(...args)
    }) as typeof actual.scopedReviewTree,
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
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
  const dir = await tempDirectory('workflows-cutover-latency-')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  git('init')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'cutover-latency-test')
  git('config', 'user.email', 'cutover-latency@example.test')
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
    'src/one.ts': 'export const one = 1\n',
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

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

type Listener = (...args: unknown[]) => unknown

function fakeHost(workspace: string, options: { readonly autoPass?: boolean } = {}) {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const tools = new Map<
    string,
    { execute: (args: unknown, exec: unknown) => Promise<{ text: string }> }
  >()
  const activations: string[] = []
  const steers: unknown[] = []
  const disposers: Array<() => void> = []
  const snapshotEvents: unknown[] = []
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: {
      id: 'session-1',
      header: { origin: 'root' as const, cwd: workspace },
      snapshotEvents: () => snapshotEvents,
    },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      steers.push(message)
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
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: {
            name: string
            execute: (args: unknown, exec: unknown) => Promise<{ text: string }>
          }) => {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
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
  cleanups.push(() => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
    listeners.clear()
  })
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (name === 'agent/pre-step' || name === 'tools/pre-execute' || name === 'tools/execute') {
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
    tools,
    activations,
    steers,
    snapshotEvents,
    emit,
    dispose(): void {
      for (const dispose of disposers.splice(0).reverse()) dispose()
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

describe('handler cutover latency', () => {
  it('returns the mutation receipt and keeps handlers responsive while a one-file review digest is held', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'handler cutover latency tests need lib/runtime/worker-entry.js; run `pnpm build`',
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
    const gate = deferred()
    const digestStarted = deferred()
    let heldDigest = false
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
      if (task === 'review/worktree-digest' && !heldDigest) {
        heldDigest = true
        digestStarted.resolve()
        return gate.promise.then(() => originalRun.call(this, task, payload, options))
      }
      return originalRun.call(this, task, payload, options)
    } as never)
    const spans: HandlerSpan[] = []
    const observers: WorkflowsObservers = { handlerSpan: (span) => spans.push(span) }
    const host = fakeHost(workspace, { autoPass: true })
    applyHost(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      { ...observers, workerEntry: WORKER_ENTRY },
    )
    const release = async (): Promise<void> => {
      gate.resolve()
      host.dispose()
    }
    cleanups.push(release)
    try {
      // Warm the catalog so the start path below is the prepared handler path.
      await waitUntil(async () => {
        const warm = await host.emit(
          'tools/pre-execute',
          { agent: host.agent, callId: 'warm-read', name: 'read', arguments: {} },
          async () => ({ kind: 'continue' }),
        )
        return (warm as { readonly kind?: string } | undefined)?.kind === 'continue'
      })
      const tool = host.tools.get('workflows')
      expect(tool).toBeDefined()
      const startedAt = performance.now()
      const receipt = await tool?.execute(
        { action: 'start', definitionId: definition.id, change: 'auth', task: TASK_ID },
        { agent: host.agent, signal: new AbortController().signal },
      )
      const receiptMs = performance.now() - startedAt
      expect(JSON.parse(receipt?.text ?? '{}')).toMatchObject({
        ok: true,
        status: 'submitted',
        durable: false,
        phase: 'queued',
      })
      expect(receiptMs).toBeLessThan(500)

      await digestStarted.promise
      // The background stage is held before creating the snapshot: no copy has started.
      expect(
        await readdir(join(workspace, '.dsh', 'workflows', 'snapshots')).catch(() => []),
      ).toEqual([])

      const probeStart = performance.now()
      const preExecute = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId: 'probe-glob', name: 'glob', arguments: { pattern: '**/*' } },
        async () => ({ kind: 'continue' }),
      )
      expect(preExecute).toEqual({ kind: 'continue' })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      expect(performance.now() - probeStart).toBeLessThan(500)
      // Wall-clock own work includes scheduler pauses on a shared runner.
      for (const span of spans.filter(
        (entry) => entry.handler === 'tools/pre-execute' || entry.handler === 'agent/pre-step',
      )) {
        expect(span.exceeded, JSON.stringify(span)).toBe(span.ownWorkMs > span.budgetMs)
        expect(span.ownWorkMs).toBeLessThanOrEqual(span.budgetMs + 60)
      }

      gate.resolve()
      await waitUntil(() => host.activations.length > 0)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      await waitUntil(async () => {
        const receiptList = (
          host.ctx.get('workflowsMutationReceipts') as
            | {
                list(scope: { workspace: string; session: string }): ReadonlyArray<{
                  readonly runId?: string
                }>
              }
            | undefined
        )?.list({ workspace, session: 'session-1' })
        const runId = receiptList?.find((entry) => entry.runId !== undefined)?.runId
        if (runId === undefined) return false
        const stored = await readAuthenticatedRun(workspace, runId, auth)
        return stored?.steps.find((step) => step.id === 'review')?.state === 'done'
      })
    } finally {
      gate.resolve()
      host.dispose()
    }
  })

  it('does not await execution recovery or milestone writes inside agent/pre-step', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempDirectory('workflows-prestep-budget-')
    const spans: HandlerSpan[] = []
    const host = fakeHost(workspace)
    applyHost(
      host.ctx as never,
      { continuousExecution: { enabled: true } },
      {
        handlerSpan: (span) => spans.push(span),
        executionQualification: {
          unattendedExecution: true,
          reasons: ['controlled pre-step Host fixture'],
        },
      },
    )
    cleanups.push(() => host.dispose())
    const execution = host.ctx.get('workflowsExecution') as {
      recordRecovery?: (...args: unknown[]) => Promise<void>
      recordSessionMilestone?: (...args: unknown[]) => Promise<void>
    }
    let recoveryCalled = false
    let milestoneCalled = false
    execution.recordRecovery = () => {
      recoveryCalled = true
      return new Promise<void>(() => undefined)
    }
    execution.recordSessionMilestone = () => {
      milestoneCalled = true
      return new Promise<void>(() => undefined)
    }
    host.snapshotEvents.push({ type: 'goal/change', seq: 1, data: { operation: 'create' } })
    const startedAt = performance.now()
    await host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => ({ kind: 'continue' }),
    )
    expect(performance.now() - startedAt).toBeLessThan(100)
    await waitUntil(() => recoveryCalled && milestoneCalled)
    const span = spans.filter((entry) => entry.handler === 'agent/pre-step').at(-1)
    expect(span?.budgetMs).toBe(10)
    expect(span?.exceeded).toBe((span?.ownWorkMs ?? 0) > 10)
    expect(span?.ownWorkMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(70)
  })

  it('keeps close preparation bounded and reuses completed digest work after a dispatch timeout', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'handler cutover latency tests need lib/runtime/worker-entry.js; run `pnpm build`',
      )
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const plan = '# Tasks\n\n## 1. Lane\n- [x] 1.1 Task\n- [ ] 1.2 Later\n'
    const workspace = await repository({
      ...changeFiles(),
      'openspec/changes/auth/tasks.md': plan,
    })
    await mkdir(join(workspace, '.dsh', 'workflows', 'involvement'), { recursive: true })
    await writeFile(
      join(workspace, '.dsh', 'workflows', 'involvement', 'session-1.json'),
      `${JSON.stringify({ changes: ['auth'], at: 1 })}\n`,
      'utf8',
    )
    const section = taskSections(plan).find((entry) => entry.title === '1. Lane')
    if (section === undefined) throw new Error('missing test section')
    const recordId = sectionRecordId(section.key)
    await mkdir(join(workspace, '.dsh', 'workflows', 'records', 'task-review', 'auth', 'tasks'), {
      recursive: true,
    })
    await writeFile(
      join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'task-review',
        'auth',
        'tasks',
        `${recordId}.json`,
      ),
      JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: recordId,
        taskIds: [TASK_ID],
        verdict: 'FINDINGS',
        digest: '0'.repeat(64),
        scopeDigest: 'f'.repeat(64),
        findings: [
          { severity: 'P1', class: 'missing-test', title: 'gap', evidence: 'e', fix: 'f' },
        ],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    const digestGate = deferred()
    const digestStarted = deferred()
    reviewSnapshotFaults.gate = digestGate.promise
    reviewSnapshotFaults.onHeld = () => digestStarted.resolve()
    reviewSnapshotFaults.held = false
    reviewSnapshotFaults.calls = 0
    reviewSnapshotFaults.workspace = workspace
    const closeEvents: Array<{ readonly turn: number; readonly state: string }> = []
    const host = fakeHost(workspace)
    applyHost(
      host.ctx as never,
      { reviewAutostart: false, timeouts: { review: 1_800_000 } },
      {
        workerEntry: WORKER_ENTRY,
        turnClosePrepared: (_workspace, _session, turn, state) => closeEvents.push({ turn, state }),
      },
    )
    cleanups.push(() => host.dispose())
    const realSetTimeout = globalThis.setTimeout
    const steerTexts = (): string[] =>
      host.steers.map((entry) =>
        ((entry as { content?: Array<{ text?: string }> }).content ?? [])
          .map((block) => block.text ?? '')
          .join(''),
      )
    try {
      await waitUntil(async () => {
        const warm = await host.emit(
          'tools/pre-execute',
          { agent: host.agent, callId: 'warm-close', name: 'read', arguments: {} },
          async () => ({ kind: 'continue' }),
        )
        return (warm as { readonly kind?: string } | undefined)?.kind === 'continue'
      })
      const stopOne = new AbortController()
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [
            { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] },
          ],
          signal: stopOne.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      const stop = { agent: host.agent, turn: 1, signal: stopOne.signal }
      await host.emit('agent/turn-stopping', stop)
      expect(steerTexts().filter((text) => text.includes('being prepared'))).toHaveLength(1)
      // Each unresolved close keeps the turn open while the same preparation
      // remains pending; the deadline later makes the terminal outcome stick.
      await host.emit('agent/turn-stopping', stop)
      await host.emit('agent/turn-stopping', stop)
      expect(host.steers).toHaveLength(3)
      for (let attempt = 0; attempt < 200 && !reviewSnapshotFaults.calls; attempt += 1) {
        await vi.advanceTimersByTimeAsync(10)
        await new Promise((resolve) => realSetTimeout(resolve, 10))
      }
      await digestStarted.promise
      expect(reviewSnapshotFaults.calls).toBeGreaterThanOrEqual(1)
      await vi.advanceTimersByTimeAsync(120_500)
      await new Promise((resolve) => realSetTimeout(resolve, 100))
      const timeoutSteers = () =>
        steerTexts().filter((text) => text.includes('close preparation timeout'))
      expect(timeoutSteers()).toHaveLength(1)
      expect(timeoutSteers()[0]).toContain('phase dispatch')
      expect(closeEvents.filter((entry) => entry.state === 'failed')).toHaveLength(1)
      // A synthetic retry after expiry consumes the terminal outcome without pending.
      await host.emit('agent/turn-stopping', stop)
      expect(host.steers).toHaveLength(4)
      vi.useRealTimers()
      const stopTwo = new AbortController()
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 2,
          step: 1,
          messages: [
            { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
          ],
          signal: stopTwo.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2, signal: stopTwo.signal })
      expect(reviewSnapshotFaults.calls).toBe(1)
      digestGate.resolve()
      await waitUntil(() =>
        closeEvents.some((entry) => entry.turn === 2 && entry.state === 'ready'),
      )
      // The next turn joined the one in-flight heavy computation instead of repeating it.
      expect(reviewSnapshotFaults.calls).toBe(1)
      expect(timeoutSteers()).toHaveLength(1)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2, signal: stopTwo.signal })
      await waitUntil(() =>
        closeEvents.some((entry) => entry.turn === 2 && entry.state === 'consumed'),
      )
      expect(timeoutSteers()).toHaveLength(1)
    } finally {
      reviewSnapshotFaults.workspace = undefined
      digestGate.resolve()
      vi.useRealTimers()
    }
  }, 30_000)

  it('converges update_goal pre-execute after a slow protected digest and a state change', async () => {
    if (!existsSync(WORKER_ENTRY)) {
      throw new Error(
        'handler cutover latency tests need lib/runtime/worker-entry.js; run `pnpm build`',
      )
    }
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await repository({ '.gitignore': '.dsh/\n' })
    let digestCalls = 0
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
      if (task === 'review/worktree-digest') {
        digestCalls += 1
        if (digestCalls === 1) {
          return new Promise<void>((resolve) => setTimeout(resolve, 120)).then(() =>
            originalRun.call(this, task, payload, options),
          )
        }
      }
      return originalRun.call(this, task, payload, options)
    } as never)
    const host = fakeHost(workspace)
    applyHost(host.ctx as never, { reviewAutostart: false }, { workerEntry: WORKER_ENTRY })
    cleanups.push(() => host.dispose())
    try {
      await waitUntil(async () => {
        const warm = await host.emit(
          'tools/pre-execute',
          { agent: host.agent, callId: 'warm-goal', name: 'read', arguments: {} },
          async () => ({ kind: 'continue' }),
        )
        return (warm as { readonly kind?: string } | undefined)?.kind === 'continue'
      })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [
            { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'finish' }] },
          ],
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'continue' }),
      )
      let allowed = false
      let attempts = 0
      for (; attempts < 300 && !allowed; attempts += 1) {
        const callId = `goal-retry-${String(attempts)}`
        let nextCalled = false
        const result = await host.emit(
          'tools/pre-execute',
          {
            agent: host.agent,
            callId,
            name: 'update_goal',
            arguments: { action: 'complete' },
            signal: new AbortController().signal,
          },
          async () => {
            nextCalled = true
            return { kind: 'continue' }
          },
        )
        if (
          nextCalled ||
          (typeof result === 'object' &&
            result !== null &&
            (result as { readonly kind?: unknown }).kind === 'continue')
        ) {
          allowed = true
          break
        }
        const reason =
          typeof result === 'object' &&
          result !== null &&
          typeof (result as { readonly reason?: unknown }).reason === 'string'
            ? (result as { readonly reason: string }).reason
            : 'workflows state is being prepared; retry the call'
        await host.emit(
          'tools/result',
          { agent: host.agent, callId, name: 'update_goal', arguments: { action: 'complete' } },
          { isError: true, error: { message: reason }, content: [{ type: 'text', text: reason }] },
        )
        if (attempts === 0) {
          await host.emit(
            'tools/result',
            { agent: host.agent, callId: 'other-read', name: 'read', arguments: {} },
            { isError: false, content: [{ type: 'text', text: 'ok' }] },
          )
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(allowed).toBe(true)
      expect(attempts).toBeLessThan(400)
      expect(digestCalls).toBeGreaterThanOrEqual(1)
    } finally {
      host.dispose()
    }
  }, 20_000)
})
