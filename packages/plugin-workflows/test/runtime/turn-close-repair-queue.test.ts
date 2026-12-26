import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { createRun, listAuthenticatedRuns, writeRun } from '../../src/host/runs.ts'

const KEY = 'a'.repeat(64)
type Listener = (...args: unknown[]) => unknown
type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'
const TEMP_DIRECTORIES: string[] = []
const DEFINITION_CLEANUPS: Array<() => void> = []

const fsFaults = vi.hoisted(() => ({ failAdmissionRename: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      const target = String(args[1]).replaceAll('\\', '/')
      if (target.endsWith('/locks/admission.lock') && fsFaults.failAdmissionRename > 0) {
        fsFaults.failAdmissionRename -= 1
        throw new Error('injected one-shot admission lock write failure')
      }
      return actual.rename(...args)
    }) as typeof actual.rename,
  }
})

beforeEach(() => {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  fsFaults.failAdmissionRename = 0
})

afterEach(async () => {
  fsFaults.failAdmissionRename = 0
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-repair-queue-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function auth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

function fakeHost(
  workspace: string,
  options: {
    readonly reviewers?: boolean
    readonly onReviewActivation?: (spec: {
      readonly prompt: ReadonlyArray<{ readonly text?: string }>
    }) => {
      readonly result: Promise<unknown>
      readonly dispose: () => Promise<void>
    }
  } = {},
) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const steers: Array<Record<string, unknown>> = []
  const removedMessages: unknown[] = []
  const tools = new Map<string, unknown>()
  tools.set('work_checkpoint', { name: 'work_checkpoint' })
  const reviewActivations: Array<() => void> = []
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
      if (name === 'subagents' && options.reviewers === true) {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: {
            readonly prompt: ReadonlyArray<{ readonly text?: string }>
          }) => {
            const pending = options.onReviewActivation?.(spec) ?? {
              result: new Promise(() => undefined),
              dispose: async () => undefined,
            }
            reviewActivations.push(() => undefined)
            return {
              childId: `child-${String(reviewActivations.length)}`,
              result: pending.result,
              dispose: pending.dispose,
            }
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
    listeners,
    steers,
    removedMessages,
    reviewActivations,
    emit,
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

function closeObserver(): {
  readonly observers: WorkflowsObservers
  readonly events: Array<{ session: string; turn: number; state: CloseState }>
  readonly count: (session: string, turn: number, state: CloseState) => number
} {
  const events: Array<{ session: string; turn: number; state: CloseState }> = []
  return {
    events,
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
    await new Promise((resolve) => setTimeout(resolve, 10))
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

function activeDefinition(
  id: string,
  trigger: Record<string, unknown>,
  maxBlocks = 3,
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
      maxBlocks,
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

async function emitPreStep(
  host: ReturnType<typeof fakeHost>,
  turn: number,
  step: number,
  messages: readonly unknown[],
): Promise<void> {
  await host.emit(
    'agent/pre-step',
    {
      agent: host.agent,
      turn,
      step,
      messages,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'continue' }),
  )
}

function pendingSteer(host: ReturnType<typeof fakeHost>): Record<string, unknown> {
  const message = [...host.steers]
    .reverse()
    .find((entry) => JSON.stringify(entry).includes('close preparation is automatic'))
  if (message === undefined) throw new Error('no pending close steer was delivered')
  return message
}

function gateMessage(message: Record<string, unknown>): Record<string, unknown> {
  return {
    id: message.id,
    role: 'user',
    content: message.content,
    source: { kind: 'workflows-gate' },
  }
}

async function emitToolResult(
  host: ReturnType<typeof fakeHost>,
  callId: string,
  name = 'read',
  args: Record<string, unknown> = { file_path: 'notes.md' },
): Promise<void> {
  await host.emit(
    'tools/result',
    { agent: host.agent, callId, name, arguments: args },
    { isError: false, content: [{ type: 'text', text: 'ok' }] },
  )
}

describe('turn-close repair queue', () => {
  it('journals tool results while a stop observation waits, and records a synthetic retry dedupe', async () => {
    for (const config of [
      { name: 'dedupe-none', trigger: { dedupe: 'none' } },
      { name: 'dedupe-turn-repeat', trigger: { dedupe: 'turn', repeat: true } },
    ] as const) {
      const workspace = await tempWorkspace()
      const definitionId = `active-close-${config.name}`
      const unregister = definitionsRegistry.register({
        source: 'repair-queue',
        definitions: [
          activeDefinition(definitionId, {
            kind: 'turn.stopping',
            match: {},
            mode: 'active',
            ...config.trigger,
          }),
        ],
      })
      DEFINITION_CLEANUPS.push(unregister)
      const observer = closeObserver()
      const host = fakeHost(workspace)
      apply(host.ctx as never, {}, observer.observers)
      let release: (() => Promise<void>) | undefined
      try {
        await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
        await emitPreStep(host, 1, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'implement' }],
          },
        ])
        release = await acquireFileLock(workspace, 'admission', {
          timeoutMs: 5_000,
          pollMs: 5,
        })
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        const message = pendingSteer(host)
        expect(host.steers.filter((entry) => entry.id === message.id)).toHaveLength(1)

        await emitToolResult(host, 'tool-during-blocked-stop')
        await waitUntil(
          async () =>
            (await readJournal(workspace)).some(
              (record) => record.callId === 'tool-during-blocked-stop',
            ),
          'tool result journaled while stop application is blocked',
        )

        await emitPreStep(host, 1, 2, [gateMessage(message)])
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 1,
          signal: new AbortController().signal,
        })
        await waitUntil(
          async () =>
            (await readJournal(workspace)).filter(
              (record) =>
                record.kind === 'agent/turn-stopping' &&
                Array.isArray(record.triggers) &&
                (record.triggers as Array<Record<string, unknown>>).some(
                  (row) => row.id === `definition:${definitionId}` && row.reason === 'dedupe',
                ),
            ).length >= 1,
          `${config.name} synthetic stop dedupe record`,
        )
        const dedupeRecords = (await readJournal(workspace)).filter(
          (record) =>
            record.kind === 'agent/turn-stopping' &&
            Array.isArray(record.triggers) &&
            (record.triggers as Array<Record<string, unknown>>).some(
              (row) => row.id === `definition:${definitionId}` && row.reason === 'dedupe',
            ),
        )
        expect(dedupeRecords.length).toBeGreaterThanOrEqual(1)
        expect(await listAuthenticatedRuns(workspace, auth())).toHaveLength(0)

        await emitToolResult(host, 'tool-after-synthetic-stop')
        await waitUntil(
          async () =>
            (await readJournal(workspace)).some(
              (record) => record.callId === 'tool-after-synthetic-stop',
            ),
          'tool result journaled after synthetic stop',
        )
        // A genuine close after real user activity still starts a fresh run
        // for both dedupe-none and repeat-true active definitions.
        await release()
        release = undefined
        await waitUntil(
          async () =>
            (await listAuthenticatedRuns(workspace, auth())).some(
              (run) => run.definition.id === definitionId,
            ),
          'first real stop run applied after admission release',
        )
        await emitPreStep(host, 2, 1, [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'new genuine work' }],
          },
        ])
        await host.emit('agent/turn-stopping', {
          agent: host.agent,
          turn: 2,
          signal: new AbortController().signal,
        })
        await waitUntil(
          async () =>
            (await listAuthenticatedRuns(workspace, auth())).filter(
              (run) => run.definition.id === definitionId,
            ).length >= 2,
          'real stop repeats the active definition',
        )
      } finally {
        if (release !== undefined) await release().catch(() => undefined)
        host.dispose()
      }
    }
  }, 30_000)

  it('recovers a single admission error on the first turn-stopping observation', async () => {
    const workspace = await tempWorkspace()
    const definitionId = 'admission-fault-close'
    const unregister = definitionsRegistry.register({
      source: 'repair-queue',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'turn',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'implement' }] },
      ])
      fsFaults.failAdmissionRename = 1
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(
        () => observer.count('session-1', 1, 'ready') > 0,
        'close preparation ready after transient admission failure',
      )
      expect(fsFaults.failAdmissionRename).toBe(0)
      const runs = await listAuthenticatedRuns(workspace, auth())
      expect(runs.filter((run) => run.definition.id === definitionId)).toHaveLength(1)
      const journal = await readJournal(workspace)
      const stop = journal.find((record) => record.kind === 'agent/turn-stopping')
      expect(stop).toBeDefined()
      expect(
        (stop?.triggers as Array<Record<string, unknown>> | undefined)?.some(
          (row) => row.id === `definition:${definitionId}` && row.reason === 'run-created',
        ) === true,
      ).toBe(true)
    } finally {
      fsFaults.failAdmissionRename = 0
      host.dispose()
    }
  }, 20_000)

  it('retries a transient failed observation replay until the boundary is confirmed', async () => {
    const workspace = await tempWorkspace()
    const definitionId = 'replay-retry-close'
    const unregister = definitionsRegistry.register({
      source: 'repair-queue',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'turn',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'implement' }] },
      ])
      // Three failed admission attempts fail the original significant
      // observation; the first replay also fails transiently, the next succeeds.
      fsFaults.failAdmissionRename = 7
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(
        () => observer.count('session-1', 1, 'ready') > 0,
        'close preparation ready after transient replay failure',
        8_000,
      )
      expect(fsFaults.failAdmissionRename).toBe(0)
      const runs = await listAuthenticatedRuns(workspace, auth())
      expect(runs.filter((run) => run.definition.id === definitionId)).toHaveLength(1)
    } finally {
      fsFaults.failAdmissionRename = 0
      host.dispose()
    }
  }, 20_000)

  it('keeps a genuine user message after a pending gate continuation out of the synthetic guard', async () => {
    const workspace = await tempWorkspace()
    const definitionId = 'genuine-after-pending'
    const unregister = definitionsRegistry.register({
      source: 'repair-queue',
      definitions: [
        activeDefinition(definitionId, {
          kind: 'turn.stopping',
          match: {},
          mode: 'active',
          dedupe: 'none',
        }),
      ],
    })
    DEFINITION_CLEANUPS.push(unregister)
    const observer = closeObserver()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observer.observers)
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      await emitPreStep(host, 1, 1, [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'implement' }] },
      ])
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      const message = pendingSteer(host)
      await waitUntil(
        async () =>
          (await readJournal(workspace)).some(
            (record) =>
              record.kind === 'agent/turn-stopping' &&
              Array.isArray(record.triggers) &&
              (record.triggers as Array<Record<string, unknown>>).some(
                (row) => row.id === `definition:${definitionId}` && row.reason === 'run-created',
              ),
          ),
        'first real stop run created',
      )
      await emitPreStep(host, 1, 2, [
        gateMessage(message),
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'a newer real user message' }],
        },
      ])
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(
        async () =>
          (await readJournal(workspace)).filter(
            (record) =>
              record.kind === 'agent/turn-stopping' &&
              Array.isArray(record.triggers) &&
              (record.triggers as Array<Record<string, unknown>>).some(
                (row) => row.id === `definition:${definitionId}` && row.reason === 'run-created',
              ),
          ).length >= 2,
        'genuine stop after newer real user message creates a fresh run',
      )
      const runs = await listAuthenticatedRuns(workspace, auth())
      expect(runs.filter((run) => run.definition.id === definitionId)).toHaveLength(2)
      const dedupe = (await readJournal(workspace)).some(
        (record) =>
          record.kind === 'agent/turn-stopping' &&
          Array.isArray(record.triggers) &&
          (record.triggers as Array<Record<string, unknown>>).some(
            (row) => row.id === `definition:${definitionId}` && row.reason === 'dedupe',
          ),
      )
      expect(dedupe).toBe(false)
    } finally {
      host.dispose()
    }
  }, 20_000)

  it('invalidates a waiting ready close when the review settles as ERROR before consumption', async () => {
    const workspace = await tempWorkspace()
    const change = join(workspace, 'openspec', 'changes', 'auth')
    await mkdir(join(change, 'specs', 'auth'), { recursive: true })
    for (const file of ['proposal.md', 'design.md', 'tasks.md']) {
      await writeFile(join(change, file), '# artifact\n', 'utf8')
    }
    await writeFile(join(change, 'specs', 'auth', 'spec.md'), '# spec\n', 'utf8')
    execFileSync('git', ['init'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'tests@example.com'], {
      cwd: workspace,
      stdio: 'ignore',
    })
    execFileSync('git', ['config', 'user.name', 'Tests'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: workspace, stdio: 'ignore' })
    const definition = {
      v: 1,
      id: 'repair-spec-review',
      name: 'Repair spec review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'repair-spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'repair-spec-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/repair-spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    }
    const unregister = definitionsRegistry.register({
      source: 'repair-queue',
      definitions: [definition],
    })
    DEFINITION_CLEANUPS.push(unregister)
    let rejectReviewer: ((error: Error) => void) | undefined
    const observer = closeObserver()
    const reviewSettled: Array<Record<string, unknown>> = []
    const host = fakeHost(workspace, {
      reviewers: true,
      onReviewActivation: () => ({
        result: new Promise((_resolve, reject) => {
          rejectReviewer = reject
        }),
        dispose: async () => undefined,
      }),
    })
    apply(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      {
        ...observer.observers,
        reviewSettled: (status) => {
          reviewSettled.push(status as unknown as Record<string, unknown>)
        },
      },
    )
    try {
      await host.emit('agent/created', { agent: host.agent, source: 'fresh' })
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
        id: 'run-waiting-error',
      })
      await writeRun(workspace, run, auth())
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      const message = pendingSteer(host)
      await waitUntil(() => rejectReviewer !== undefined, 'reviewer activation')
      await waitUntil(
        () => observer.count('session-1', 1, 'ready') > 0,
        'waiting close ready decision',
      )
      const readyBefore = observer.count('session-1', 1, 'ready')
      rejectReviewer?.(new Error('reviewer failed'))
      await waitUntil(
        () =>
          reviewSettled.some(
            (status) => (status.run as { id?: string }).id === 'run-waiting-error',
          ),
        'ERROR review settlement',
      )
      await emitPreStep(host, 1, 2, [gateMessage(message)])
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(
        () => observer.count('session-1', 1, 'superseded') > 0,
        'stale ready close superseded',
      )
      await waitUntil(
        () => observer.count('session-1', 1, 'ready') > readyBefore,
        'fresh close preparation ready',
      )
      await host.emit('agent/turn-stopping', {
        agent: host.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
      await waitUntil(
        () => observer.count('session-1', 1, 'consumed') >= 1,
        'fresh close decision consumed',
      )
      // The waiting close decision from before the ERROR settlement was
      // superseded, never consumed; the fresh preparation replaced it.
      const states = observer.events
        .filter((event) => event.session === 'session-1' && event.turn === 1)
        .map((event) => event.state)
      expect(states).toContain('superseded')
      expect(states.indexOf('superseded')).toBeLessThan(states.indexOf('consumed'))
      expect(states.filter((state) => state === 'started')).toHaveLength(2)
      expect(states.filter((state) => state === 'ready')).toHaveLength(2)
      expect(reviewSettled.some((status) => status.verdict === 'ERROR')).toBe(true)
    } finally {
      host.dispose()
    }
  }, 30_000)
})
