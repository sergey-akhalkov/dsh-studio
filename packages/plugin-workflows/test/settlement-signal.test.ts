import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validateDefinition } from '../src/host/definitions.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../src/host/index.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { createRun, readAuthenticatedRun, type WorkflowRun, writeRun } from '../src/host/runs.ts'
import { taskIdOf } from '../src/host/tasks.ts'
import { CountSignal, deferred, SettlementSignals, SignalLog } from './settlement-signal.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-signal-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function container(definition: ReturnType<typeof validateDefinition>) {
  return { source: 'workflows-signal-test', definitions: [definition] }
}

function watchDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'signal-watch',
    name: 'Signal watch',
    version: 1,
    trigger: {
      kind: 'tool.pre-execute',
      match: { tool: 'read' },
      mode: 'active',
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

function reviewDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'signal-review',
    name: 'Signal review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'signal-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'signal-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: '.dsh/workflows/records/signal-review/{name}/tasks/{taskId}.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

function fakeHost(workspace: string, options: { readonly subagents?: unknown } = {}) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const tools = {
    get: () => undefined,
    register: () => () => {},
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') return tools
      if (name === 'subagents') return options.subagents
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
      const disposer = callback()
      disposers.push(disposer)
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    async emit(name: string, ...args: unknown[]): Promise<unknown> {
      if (name === 'tools/pre-execute') {
        const [payload, finalNext] = args
        let outcome: unknown
        for (let attempt = 0; attempt < 1000; attempt += 1) {
          let next: () => unknown = finalNext as () => unknown
          for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
            const following = next
            next = () => listener(payload, following)
          }
          outcome = await next()
          const reason =
            typeof outcome === 'object' && outcome !== null && 'reason' in outcome
              ? String((outcome as { reason?: unknown }).reason ?? '')
              : ''
          if (
            !reason.includes('workflows state is being prepared') &&
            !reason.includes('run history could not be read completely')
          ) {
            return outcome
          }
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        return outcome
      }
      let result: unknown
      for (const listener of listeners.get(name) ?? []) result = await listener(...args)
      return result
    },
    dispose(): void {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      listeners.clear()
    },
  }
}

async function emitRead(host: ReturnType<typeof fakeHost>): Promise<unknown> {
  return host.emit(
    'tools/pre-execute',
    { agent: host.agent, callId: 'signal-call', name: 'read', arguments: {} },
    async () => ({ kind: 'continue' }),
  )
}

async function durableSummary(workspace: string): Promise<unknown> {
  const runsDir = join(workspace, '.dsh', 'workflows', 'runs')
  const runs = await Promise.all(
    (await readdir(runsDir).catch(() => [] as string[]))
      .filter((name) => name.endsWith('.json'))
      .map(async (name) => {
        const run = JSON.parse(await readFile(join(runsDir, name), 'utf8')) as WorkflowRun
        return {
          definition: run.definition.id,
          trigger: run.trigger,
          status: run.status,
          steps: run.steps.map((step) => ({
            id: step.id,
            state: step.state,
            reason: step.reason,
          })),
        }
      }),
  )
  const journalFile = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
  const journal = (await readFile(journalFile, 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const record = JSON.parse(line) as {
        kind: string
        subject: string
        triggers?: Array<{
          id: string
          matched: boolean
          reason: string
          detail?: string
        }>
      }
      return {
        kind: record.kind,
        subject: record.subject,
        triggers: (record.triggers ?? []).map((row) => ({
          id: row.id,
          matched: row.matched,
          reason: row.reason,
          ...(row.detail === undefined ? {} : { detail: row.detail }),
        })),
      }
    })
  return { runs, journal }
}

describe('settlement signals', () => {
  it('resolves a predicate waiter before or after the event exactly once', async () => {
    const logger = new SignalLog<{ id: string }>()
    const before = logger.wait((event) => event.id === 'a')
    logger.push({ id: 'a' })
    logger.push({ id: 'b' })
    const after = logger.wait((event) => event.id === 'a')
    expect(await before).toEqual({ id: 'a' })
    expect(await after).toEqual({ id: 'a' })
    expect(logger.count((event) => event.id === 'a')).toBe(1)
    const second = logger.wait((event) => event.id === 'b', 2)
    logger.push({ id: 'b' })
    expect(await second).toEqual({ id: 'b' })

    const signal = new CountSignal()
    const reached = signal.waitFor(2)
    signal.increment()
    signal.increment()
    await reached
    expect(signal.value).toBe(2)

    const gate = deferred<string>()
    gate.resolve('ready')
    expect(await gate.promise).toBe('ready')
  })

  it('notifies once after durable run and journal writes and preserves both records', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const definition = watchDefinition()
    const unregister = definitionsRegistry.register(container(definition))
    const host = fakeHost(workspace)
    const signals = new SettlementSignals()
    try {
      apply(host.ctx as never, {}, signals.observers)
      await emitRead(host)
      // The observed events are already present when the awaited action returns.
      expect(signals.runs.values()).toHaveLength(1)
      expect(signals.journals.values()).toHaveLength(1)
      expect(signals.runs.count((event) => event.workspace === workspace)).toBe(1)
      expect(signals.journals.count((event) => event.workspace === workspace)).toBe(1)
      const runEvent = signals.runs.values()[0]
      expect(runEvent?.workspace).toBe(workspace)
      expect(runEvent?.run.definition.id).toBe('signal-watch')
      expect(runEvent?.run.status).toBe('running')
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const stored = await readAuthenticatedRun(workspace, runEvent?.run.id ?? '', auth)
      expect(stored?.id).toBe(runEvent?.run.id)
      expect(stored?.status).toBe('running')

      const journalEvent = signals.journals.values()[0]
      expect(journalEvent?.workspace).toBe(workspace)
      expect(journalEvent?.record.kind).toBe('tools/pre-execute')
      expect(journalEvent?.record.triggers).toEqual(journalEvent?.evaluations)
      expect(
        journalEvent?.evaluations.some(
          (row) => row.id === 'definition:signal-watch' && row.reason === 'run-created',
        ),
      ).toBe(true)
      const journalFile = join(workspace, '.dsh', 'workflows', 'events', 'session-1.jsonl')
      const persisted = JSON.parse((await readFile(journalFile, 'utf8')).trim()) as {
        triggers?: Array<{ id: string; reason: string }>
      }
      expect(
        persisted.triggers?.some(
          (row) => row.id === 'definition:signal-watch' && row.reason === 'run-created',
        ),
      ).toBe(true)
    } finally {
      host.dispose()
      unregister()
    }
  })

  it('notifies reviewSettled once after the record and run are durable', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
    await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'signal-test')
    git('config', 'user.email', 'signal-test@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const definition = reviewDefinition()
    const unregister = definitionsRegistry.register(container(definition))
    const host = fakeHost(workspace, {
      subagents: {
        getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
        startActivation: async (spec: { prompt: Array<{ text: string }> }) => {
          const instruction = spec.prompt.map((block) => block.text).join('\n')
          const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
          return {
            childId: 'child-signal',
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
      },
    })
    const signals = new SettlementSignals()
    try {
      apply(
        host.ctx as never,
        { reviewers: { codex: { provider: 'codex-subagent' } } },
        signals.observers,
      )
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', taskId: taskIdOf('Task') },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const status = await signals.waitForReview(
        (settled) => settled.workspace === workspace && settled.run.id === run.id,
      )
      expect(status.verdict).toBe('PASS')
      expect(status.recordPath).toBeDefined()
      const record = JSON.parse(
        await readFile(join(workspace, status.recordPath ?? ''), 'utf8'),
      ) as { verdict: string; digest: string }
      expect(record.verdict).toBe('PASS')
      expect(record.digest).toBe(status.digest)
      expect(
        signals.reviews.count(
          (settled) => settled.workspace === workspace && settled.run.id === run.id,
        ),
      ).toBe(1)
      const settledRun = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settledRun?.steps[0]?.state).toBe('done')
    } finally {
      host.dispose()
      unregister()
    }
  })

  it('stays silent when a journal or run write fails', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const definition = watchDefinition()
    const unregister = definitionsRegistry.register(container(definition))
    try {
      // A regular file where the journal directory belongs makes every append fail.
      const journalWorkspace = await tempWorkspace()
      await mkdir(join(journalWorkspace, '.dsh', 'workflows'), { recursive: true })
      await writeFile(join(journalWorkspace, '.dsh', 'workflows', 'events'), 'blocked', 'utf8')
      const journalHost = fakeHost(journalWorkspace)
      const journalSignals = new SettlementSignals()
      try {
        apply(journalHost.ctx as never, {}, journalSignals.observers)
        await emitRead(journalHost)
        expect(journalSignals.runs.count((event) => event.workspace === journalWorkspace)).toBe(1)
        expect(journalSignals.journals.values()).toHaveLength(0)
        expect(await readdir(join(journalWorkspace, '.dsh', 'workflows', 'runs'))).toHaveLength(1)
      } finally {
        journalHost.dispose()
      }

      // A regular file where the runs directory belongs makes every run write fail.
      const runWorkspace = await tempWorkspace()
      await mkdir(join(runWorkspace, '.dsh', 'workflows'), { recursive: true })
      await writeFile(join(runWorkspace, '.dsh', 'workflows', 'runs'), 'blocked', 'utf8')
      const runHost = fakeHost(runWorkspace)
      const runSignals = new SettlementSignals()
      try {
        apply(runHost.ctx as never, {}, runSignals.observers)
        await emitRead(runHost)
        expect(runSignals.runs.values()).toHaveLength(0)
        const events = runSignals.journals.values()
        // An unreadable run store fails closed before trigger evaluation, so
        // no journal event is emitted; if an event does reach the journal, the
        // trigger must be recorded as suppressed rather than created.
        expect(events.length).toBeLessThanOrEqual(1)
        if (events[0] !== undefined) {
          expect(
            events[0].evaluations.some(
              (row) => row.id === 'definition:signal-watch' && row.reason === 'run-suppressed',
            ),
          ).toBe(true)
        }
      } finally {
        runHost.dispose()
      }
    } finally {
      unregister()
    }
  })

  it('contains a throwing observer and leaves durable runs and records unchanged', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const definition = watchDefinition()
    const unregister = definitionsRegistry.register(container(definition))
    try {
      const withObservers = await tempWorkspace()
      const host = fakeHost(withObservers)
      const throwing: WorkflowsObservers = {
        runPersisted: () => {
          throw new Error('observer exploded')
        },
        journalAppended: () => {
          throw new Error('observer exploded')
        },
        reviewSettled: () => {
          throw new Error('observer exploded')
        },
      }
      try {
        apply(host.ctx as never, {}, throwing)
        const result = await emitRead(host)
        expect(result).toEqual({ kind: 'continue' })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const runFiles = (await readdir(join(withObservers, '.dsh', 'workflows', 'runs'))).filter(
          (name) => name.endsWith('.json'),
        )
        expect(runFiles).toHaveLength(1)
        const stored = await readAuthenticatedRun(
          withObservers,
          runFiles[0]?.replace(/\.json$/u, '') ?? '',
          auth,
        )
        expect(stored?.status).toBe('running')
      } finally {
        host.dispose()
      }

      const withoutObservers = await tempWorkspace()
      const baseline = fakeHost(withoutObservers)
      try {
        apply(baseline.ctx as never)
        await emitRead(baseline)
      } finally {
        baseline.dispose()
      }
      expect(await durableSummary(withObservers)).toEqual(await durableSummary(withoutObservers))
    } finally {
      unregister()
    }
  })
})
