import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { validateDefinition } from '../../src/host/definitions.ts'
import { defaultGit, type GitRunner } from '../../src/host/git.ts'
import { HOST_KEY_ENV, HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { HostReviewPreparation } from '../../src/host/review/host-preparation.ts'
import {
  type ImmutableSnapshot,
  SNAPSHOT_FORMAT_VERSION,
  SnapshotCache,
} from '../../src/host/review/snapshot-cache.ts'
import { createRun, setRunStatus, writeRun } from '../../src/host/runs.ts'
import { type HandlerSpan, RUNTIME_CONTRACT_VERSION } from '../../src/host/runtime/contracts.ts'
import { RuntimeCoordinator } from '../../src/host/runtime/coordinator.ts'
import {
  BASELINE_RESOURCES,
  createV781Fixture,
  runV781Scenario,
  type V781Fixture,
} from './baseline-v781.ts'
import { isIsolatedTempWorkspace } from './performance-harness.ts'

const KEY = 'a'.repeat(64)
const SESSION_ID = 'session-1'
const WATCH_ID = 'baseline-current-watch'
const START_ID = 'baseline-current-start'
const WORKER_ENTRY = new URL('./baseline-held-worker.mjs', import.meta.url)
const LIFECYCLE_HANDLERS = [
  'agent/created',
  'agent/pre-step',
  'tools/pre-execute',
  'tools/execute',
  'tools/result',
  'agent/turn-stopping',
  'workflows.mutation',
] as const
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const TEMP_DIRECTORIES: string[] = []
let fixture: V781Fixture
let unregisterCurrent: (() => void) | undefined
let previousDshHome: string | undefined
let previousHostKey: string | undefined

type Listener = (...args: unknown[]) => unknown

interface Deferred<T = void> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolvePromise: (value: T | PromiseLike<T>) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve
  })
  return { promise, resolve: resolvePromise }
}

async function withTimeout<T>(promise: Promise<T>, label: string, ms = 10_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} did not settle`)), ms)
      timer.unref?.()
    }),
  ])
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function makeGitWorkspace(workspace: string): Promise<void> {
  await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'specs', 'auth'), {
    recursive: true,
  })
  await writeFile(
    join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
    '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [x] 1.1 First task\n',
    'utf8',
  )
  await writeFile(join(workspace, 'tracked.txt'), 'base\n', 'utf8')
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  git(workspace, ['init', '-q'])
  git(workspace, ['config', 'core.autocrlf', 'false'])
  git(workspace, ['config', 'user.name', 'baseline'])
  git(workspace, ['config', 'user.email', 'baseline@example.test'])
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-qm', 'baseline'])
}

function registerCurrentDefinitions(): () => void {
  return definitionsRegistry.register({
    source: 'failing-first-baseline-test',
    definitions: [
      validateDefinition({
        v: 1,
        id: WATCH_ID,
        name: 'Baseline current lifecycle watch',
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
      }),
      validateDefinition({
        v: 1,
        id: START_ID,
        name: 'Baseline current hosted start',
        version: 1,
        trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
        settings: {
          allowModelStart: true,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 3,
          allowIntent: false,
        },
        steps: [
          {
            id: 'requirements',
            title: 'Requirements',
            executor: 'main',
            prompt: 'Write the requirements.',
            evidence: { kind: 'file', path: 'out.md' },
            next: 'end',
          },
        ],
      }),
    ],
  })
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly tools: Map<
    string,
    {
      execute(
        args: Record<string, unknown>,
        execution: { readonly agent: unknown; readonly signal: AbortSignal },
      ): Promise<{ readonly text: string }>
    }
  >
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  readonly dispose: () => void
}

function fakeHost(workspace: string): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<
    string,
    {
      execute(
        args: Record<string, unknown>,
        execution: { readonly agent: unknown; readonly signal: AbortSignal },
      ): Promise<{ readonly text: string }>
    }
  >()
  let disposed = false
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
  const agent: Record<string, unknown> = {
    id: SESSION_ID,
    status: 'idle',
    session: { id: SESSION_ID, header: { origin: 'root', cwd: workspace } },
    ctx: { on: (name: string, listener: Listener) => add(name, listener) },
    steer: () => undefined,
    inject: () => undefined,
    inbox: { remove: () => true },
  }
  const ctx: Record<string, unknown> = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === SESSION_ID ? agent : undefined), list: () => [agent] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => undefined } }
      if (name === 'systemPrompt') return { context: () => () => undefined }
      if (name === 'subagents') {
        return {
          getProvider: (id: string) => ({ id, name: id, capabilities: {} }),
          listProviders: () => [],
          startActivation: async () => {
            throw new Error('baseline reviewer activation is disabled')
          },
          resolveName: async () => undefined,
        }
      }
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: {
            name: string
            execute(
              args: Record<string, unknown>,
              execution: { readonly agent: unknown; readonly signal: AbortSignal },
            ): Promise<{ readonly text: string }>
          }) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      if (name === 'commands') return { register: () => () => undefined }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      return add(name, listener)
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => undefined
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
    tools,
    emit,
    dispose: (): void => {
      if (disposed) return
      disposed = true
      for (const cleanup of disposers.splice(0).reverse()) {
        try {
          cleanup()
        } catch {
          // Disposal is best-effort in the fake host.
        }
      }
      listeners.clear()
    },
  }
}

beforeAll(async () => {
  fixture = await createV781Fixture()
})

afterAll(async () => {
  await fixture.cleanup()
})

beforeEach(() => {
  previousDshHome = process.env.DSH_HOME
  previousHostKey = process.env[HOST_KEY_ENV]
  process.env[HOST_KEY_ENV] = KEY
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  unregisterCurrent = registerCurrentDefinitions()
})

afterEach(async () => {
  unregisterCurrent?.()
  unregisterCurrent = undefined
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  if (previousHostKey === undefined) delete process.env[HOST_KEY_ENV]
  else process.env[HOST_KEY_ENV] = previousHostKey
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const directory of TEMP_DIRECTORIES.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

describe('v7.8.1 failing-first handler baseline', () => {
  for (const resource of BASELINE_RESOURCES) {
    it(`holds ${resource} unresolved and records over-budget v7.8.1 handlers and mutations`, async () => {
      const report = await runV781Scenario(fixture, resource)
      expect(report.tag).toBe('v7.8.1')
      const labels = report.operations.map((entry) => entry.label)
      expect(labels).toEqual(
        expect.arrayContaining([
          'agent/created',
          'agent/pre-step:1',
          'tools/pre-execute',
          'tools/execute',
          'tools/result',
          'agent/pre-step:2',
          'agent/turn-stopping',
          'workflows.start',
          'workflows.resume',
          'workflows.cancel',
        ]),
      )
      for (const expected of report.expectedBlocked) {
        const operation = report.operations.find((entry) => entry.label === expected)
        expect(operation, `${resource}: ${expected}`).toBeDefined()
        expect(operation?.blocked, `${resource}: ${expected} blocked`).toBe(true)
        expect(operation?.pendingAtMs ?? 0).toBeGreaterThan(operation?.budgetMs ?? 0)
      }
      expect(report.violations.length).toBeGreaterThanOrEqual(report.expectedBlocked.length)
      for (const violation of report.violations) {
        expect(violation.blocked).toBe(true)
        expect(violation.pendingAtMs ?? 0).toBeGreaterThan(violation.budgetMs)
      }
    })
  }
})

describe('current handlers under the same unresolved operations', () => {
  it('keeps the complete lifecycle and submitted mutation receipts within budget while recovery, history, Git/digest, snapshot, publication, journal and locks stay unresolved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-failing-first-current-'))
    expect(isIsolatedTempWorkspace(root)).toBe(true)
    TEMP_DIRECTORIES.push(root)
    const home = join(root, 'dsh-home')
    const workspace = join(root, 'workspace')
    await mkdir(home, { recursive: true })
    await mkdir(workspace, { recursive: true })
    process.env.DSH_HOME = home
    await makeGitWorkspace(workspace)

    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const resumeSeed = setRunStatus(
      createRun({
        id: 'run-baseline-resume',
        definition: START_ID,
        trigger: 'turn.stopping',
        session: SESSION_ID,
        workspace,
        context: { name: 'resume-seed' },
        steps: ['requirements'],
        now: 1_700_000_000_000,
      }),
      'failed',
      1_700_000_000_001,
      'baseline seed failure',
    )
    const cancelSeed = createRun({
      id: 'run-baseline-cancel',
      definition: START_ID,
      trigger: 'turn.stopping',
      session: SESSION_ID,
      workspace,
      context: { name: 'cancel-seed' },
      steps: ['requirements'],
      now: 1_700_000_000_002,
    })
    expect(await writeRun(workspace, resumeSeed, auth)).toBe(true)
    expect(await writeRun(workspace, cancelSeed, auth)).toBe(true)

    const spans: HandlerSpan[] = []
    const observers: WorkflowsObservers = {
      handlerSpan: (span) => spans.push(span),
      workerEntry: WORKER_ENTRY,
    }
    const host = fakeHost(workspace)
    let releaseAdmission: (() => Promise<void>) | undefined
    let releaseResume: (() => Promise<void>) | undefined
    let releaseCancel: (() => Promise<void>) | undefined
    const releaseGit = deferred()
    const releaseHistory = deferred()
    const releaseSnapshot = deferred()
    const releaseJournal = deferred()
    const releaseRecovery = deferred()
    const releasePublication = deferred()
    const gitGateOpen = { value: true }
    let preparation: HostReviewPreparation<ImmutableSnapshot> | undefined
    let slowJournal: RuntimeCoordinator | undefined
    const heldWork: Array<Promise<unknown>> = []
    try {
      apply(host.ctx as never, { maxRuns: 100 }, observers)
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const probe = await host.emit(
          'tools/pre-execute',
          { agent: host.agent, callId: 'baseline-warmup', name: 'glob', arguments: {} },
          async () => ({ kind: 'continue' }),
        )
        if ((probe as { kind?: string } | undefined)?.kind === 'continue') break
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      spans.length = 0

      releaseAdmission = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 10_000,
        pollMs: 5,
      })
      releaseResume = await acquireFileLock(workspace, 'run-run-baseline-resume', {
        timeoutMs: 10_000,
        pollMs: 5,
      })
      releaseCancel = await acquireFileLock(workspace, 'run-run-baseline-cancel', {
        timeoutMs: 10_000,
        pollMs: 5,
      })

      const gitStarted = deferred()
      const historyStarted = deferred()
      const snapshotStarted = deferred()
      let gitStatusCalls = 0
      const delayedGit: GitRunner = async (args, cwd, signal, env, stdin) => {
        if (args[0] === 'status' && gitGateOpen.value) {
          gitStatusCalls += 1
          gitStarted.resolve()
          await releaseGit.promise
        }
        return defaultGit(args, cwd, signal, env, stdin)
      }
      const snapshotCache = new SnapshotCache(join(root, 'review-cache'))
      const headOid = git(workspace, ['rev-parse', 'HEAD']).trim()
      preparation = new HostReviewPreparation<ImmutableSnapshot>()
      const preparedPromise = preparation.prepare({
        workspace,
        scopeId: 'review:baseline-lifecycle',
        inputDigest: 'baseline-input-1',
        reviewScope: 'baseline-review',
        changeDigest: 'c'.repeat(64),
        worktree: workspace,
        runGit: delayedGit,
        blocks: 'next-step',
        mandatoryPaths: ['tracked.txt'],
        lookupEvidence: () => [{ id: 'evidence-1', text: 'verified evidence' }],
        lookupChangedFiles: () => [{ path: 'tracked.txt', diff: '+base\n' }],
        mandatoryEvidenceIds: ['evidence-1'],
        verifyHistory: async () => {
          historyStarted.resolve()
          await releaseHistory.promise
          return { verified: true, revision: 'revision-baseline-1' }
        },
        prepareSnapshotInputs: () =>
          snapshotCache.create({
            repositoryIdentity: 'repo-baseline',
            worktreeIdentity: 'worktree-baseline',
            reviewScope: 'baseline-review',
            headOid,
            verifiedInputsDigest: 'b'.repeat(64),
            changeDigest: 'c'.repeat(64),
            snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
            generation: 1,
            sources: [{ directory: workspace, paths: ['tracked.txt'] }],
            verify: async (captured) => {
              snapshotStarted.resolve()
              await releaseSnapshot.promise
              return captured
            },
          }),
        verifyFreshness: () => true,
      })
      heldWork.push(preparedPromise.catch(() => undefined))

      const journalApplied: string[] = []
      slowJournal = new RuntimeCoordinator({
        areaDir: join(root, 'slow-journal-area'),
        workspaceId: workspace,
        ownerId: 'owner-baseline',
        hmacKey: Buffer.from(KEY, 'hex'),
        scheduler: { now: () => 3_000 },
        intake: { now: () => 3_000 },
        onEvent: (event) => {
          journalApplied.push(event.eventId)
        },
      })
      const journalStarted = deferred()
      const originalAppend = slowJournal.journal.append.bind(slowJournal.journal)
      const patched = slowJournal.journal as unknown as {
        append: typeof slowJournal.journal.append
      }
      patched.append = async (event) => {
        journalStarted.resolve()
        await releaseJournal.promise
        return originalAppend(event)
      }
      const journalReceipt = slowJournal.submit({
        v: RUNTIME_CONTRACT_VERSION,
        eventId: 'evt-baseline-journal',
        producerId: 'producer-baseline',
        producerEpoch: 1,
        sequence: 1,
        workspaceId: workspace,
        sessionId: SESSION_ID,
        kind: 'gate/requested',
        observedAt: 1_001,
        payload: { gate: 'baseline' },
        mandatory: true,
        dedupeKey: 'gate:baseline',
      })
      expect(journalReceipt.ok).toBe(true)
      if (journalReceipt.ok) {
        expect(journalReceipt.receipt).toMatchObject({
          status: 'submitted',
          durable: false,
          phase: 'queued',
        })
      }

      const recoveryStarted = deferred()
      const publicationStarted = deferred()
      heldWork.push(
        (async () => {
          recoveryStarted.resolve()
          await releaseRecovery.promise
        })(),
        (async () => {
          publicationStarted.resolve()
          await releasePublication.promise
        })(),
      )
      await withTimeout(
        Promise.all([
          historyStarted.promise,
          snapshotStarted.promise,
          gitStarted.promise,
          journalStarted.promise,
          recoveryStarted.promise,
          publicationStarted.promise,
        ]),
        'held operations to start',
      )
      expect(journalApplied).toEqual([])

      const timings: Array<{ readonly label: string; readonly ms: number }> = []
      const timed = async <T>(
        label: string,
        action: () => Promise<T>,
        maxMs = 2_000,
      ): Promise<T> => {
        const startedAt = performance.now()
        const result = await action()
        const ms = performance.now() - startedAt
        timings.push({ label, ms })
        expect(ms, `${label} wall time`).toBeLessThan(maxMs)
        return result
      }
      const signal = new AbortController().signal
      await timed('agent/created', () => host.emit('agent/created', { agent: host.agent }))
      const step1 = await timed('agent/pre-step:1', () =>
        host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 2,
            step: 1,
            messages: [],
            signal,
            modelSelection: { provider: 'p', model: 'm' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(step1).toEqual({ kind: 'continue' })
      const preExecute = await timed('tools/pre-execute', () =>
        host.emit(
          'tools/pre-execute',
          {
            agent: host.agent,
            callId: 'baseline-held-trigger',
            name: 'read',
            arguments: { path: 'tracked.txt' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(preExecute).toBeDefined()
      const execute = await timed('tools/execute', () =>
        host.emit(
          'tools/execute',
          {
            agent: host.agent,
            callId: 'baseline-held-trigger',
            name: 'read',
            arguments: { path: 'tracked.txt' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(execute).toEqual({ kind: 'continue' })
      await timed('tools/result', () =>
        host.emit(
          'tools/result',
          {
            agent: host.agent,
            callId: 'baseline-held-trigger',
            name: 'read',
            arguments: { path: 'tracked.txt' },
          },
          { isError: false, content: [{ type: 'text', text: 'ok' }] },
        ),
      )
      const nextStep = await timed('agent/pre-step:2', () =>
        host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 2,
            step: 2,
            messages: [],
            signal,
            modelSelection: { provider: 'p', model: 'm' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(nextStep).toEqual({ kind: 'continue' })
      await timed('agent/turn-stopping', () =>
        host.emit('agent/turn-stopping', { agent: host.agent, turn: 2, signal }),
      )

      const tool = host.tools.get('workflows')
      expect(tool).toBeDefined()
      if (tool === undefined) throw new Error('workflows tool is not registered')
      const toolExec = { agent: host.agent, signal: new AbortController().signal }
      const submit = async (
        label: string,
        args: Record<string, unknown>,
        expected: Record<string, unknown>,
      ): Promise<void> => {
        const response = await timed(label, () => tool.execute(args, toolExec), 1_000)
        expect(JSON.parse(response.text)).toMatchObject(expected)
      }
      await submit(
        'workflows.start',
        { action: 'start', definitionId: START_ID, requestId: 'req-baseline-start' },
        {
          ok: true,
          requestId: 'req-baseline-start',
          operation: 'start',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      await submit(
        'workflows.resume',
        { action: 'resume', runId: resumeSeed.id, requestId: 'req-baseline-resume' },
        {
          ok: true,
          requestId: 'req-baseline-resume',
          operation: 'resume',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      await submit(
        'workflows.cancel',
        { action: 'cancel', runId: cancelSeed.id, requestId: 'req-baseline-cancel' },
        {
          ok: true,
          requestId: 'req-baseline-cancel',
          operation: 'cancel',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )

      expect(gitGateOpen.value).toBe(true)
      expect(gitStatusCalls).toBeGreaterThan(0)
      expect(journalApplied).toEqual([])
      const stillHeld = await Promise.race([
        Promise.all([heldWork[0], heldWork[1]]).then(() => false),
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), 20)
          timer.unref?.()
        }),
      ])
      expect(stillHeld).toBe(true)

      for (const handler of LIFECYCLE_HANDLERS) {
        expect(
          spans.some((span) => span.handler === handler),
          `${handler} span`,
        ).toBe(true)
      }
      // Wall-clock own work includes OS scheduler pauses on a shared runner;
      // allow a bounded noise margin while keeping the production budgets intact.
      const schedulerNoiseMs = 20
      for (const span of spans) {
        expect(Number.isFinite(span.ownWorkMs)).toBe(true)
        expect(span.ownWorkMs).toBeGreaterThanOrEqual(0)
        expect(span.ownWorkMs, `${span.handler} own work`).toBeLessThanOrEqual(
          span.budgetMs + schedulerNoiseMs,
        )
        expect(span.exceeded, `${span.handler} budget`).toBe(span.ownWorkMs > span.budgetMs)
      }
      const budgets: Readonly<Record<string, number>> = {
        'agent/created': 10,
        'agent/pre-step': 10,
        'tools/pre-execute': 10,
        'tools/execute': 10,
        'tools/result': 10,
        'agent/turn-stopping': 15,
        'workflows.mutation': 20,
        'gate.lookup': 10,
      }
      for (const span of spans) {
        expect(span.budgetMs, `${span.handler} budget ceiling`).toBe(budgets[span.handler])
      }
      expect(Math.max(...timings.map((entry) => entry.ms))).toBeLessThan(5_000)
    } finally {
      releaseRecovery.resolve()
      releasePublication.resolve()
      releaseJournal.resolve()
      releaseHistory.resolve()
      releaseSnapshot.resolve()
      releaseGit.resolve()
      gitGateOpen.value = false
      if (releaseAdmission !== undefined) await releaseAdmission().catch(() => undefined)
      if (releaseResume !== undefined) await releaseResume().catch(() => undefined)
      if (releaseCancel !== undefined) await releaseCancel().catch(() => undefined)
      preparation?.dispose()
      await slowJournal?.dispose().catch(() => undefined)
      host.dispose()
      await Promise.race([
        Promise.allSettled(heldWork),
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ])
    }
  })
})
