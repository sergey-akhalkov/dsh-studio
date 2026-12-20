import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AdmissionLockError, acquireFileLock } from '../../src/host/admission-lock.ts'
import { validateDefinition } from '../../src/host/definitions.ts'
import {
  clearWorktreeDigestCache,
  defaultGit,
  type GitRunner,
  resetWorktreeDigestMetrics,
  worktreeDigest,
  worktreeDigestMetrics,
} from '../../src/host/git.ts'
import { HOST_KEY_ENV, HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import type { JournalRecord, TriggerEvaluationRecord } from '../../src/host/journal.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import { HostReviewPreparation } from '../../src/host/review/host-preparation.ts'
import {
  type ImmutableSnapshot,
  SNAPSHOT_FORMAT_VERSION,
  SnapshotCache,
  SnapshotCancelledError,
  SnapshotIntegrityError,
  SnapshotStaleError,
  snapshotKey,
} from '../../src/host/review/snapshot-cache.ts'
import { WorktreeIndex } from '../../src/host/review/worktree-index.ts'
import {
  createRun,
  listAuthenticatedRunsReporting,
  readAuthenticatedRun,
  runPath,
  setRunStatus,
  settleStep,
  verifiedSnapshotPath,
  type WorkflowRun,
  writeRun,
} from '../../src/host/runs.ts'
import {
  type HandlerSpan,
  PRIORITY,
  RUNTIME_CONTRACT_VERSION,
} from '../../src/host/runtime/contracts.ts'
import { RuntimeCoordinator } from '../../src/host/runtime/coordinator.ts'
import type { EventInput } from '../../src/host/runtime/event-intake.ts'
import { HostWorkerAdapter } from '../../src/host/runtime/host-worker-adapter.ts'
import {
  JournalCorruptionError,
  type OutboxEntry,
  RuntimeJournal,
} from '../../src/host/runtime/journal.ts'
import { LeaseBusyError, LeaseFenceError, LeaseManager } from '../../src/host/runtime/leases.ts'
import { RuntimeScheduler } from '../../src/host/runtime/scheduler.ts'
import { SingleFlight } from '../../src/host/runtime/singleflight.ts'
import { type HostAction, WorkerRuntime } from '../../src/host/runtime/worker-runtime.ts'
import {
  createIncidentWorkload,
  isIsolatedTempWorkspace,
  LOAD_SESSIONS,
} from './performance-harness.ts'

/**
 * Isolated live-matrix acceptance for tasks 1.4/1.5/5.2. Workflows' live plugin
 * is off: fixtures use a throwaway DSH_HOME, workspace, host key, runtime area
 * and snapshot cache under the OS temp directory, and drive the real plugin
 * `apply` on a minimal fake host. Run stores, HostAuth HMAC signatures, the
 * admission lock, journal, snapshot cache, worktree index and worker thread are
 * real modules; only the incident large-tree/run-count shapes, injected gates
 * and the reviewer activation/publication side-effect ledger are synthetic.
 */

const KEY = '5a'.repeat(32)
const SESSION_ID = 'session-1'
const WATCH_ID = 'live-matrix-watch'
const START_ID = 'live-matrix-start'
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const BASE_TIME = 1_700_000_000_000

type Listener = (...args: unknown[]) => unknown

interface Deferred<T = void> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolvePromise: (value: T | PromiseLike<T>) => void = () => undefined
  let rejectPromise: (reason?: unknown) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function makeGitWorkspace(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true })
  git(directory, ['init', '-q'])
  git(directory, ['config', 'core.autocrlf', 'false'])
  git(directory, ['config', 'user.name', 'live-matrix'])
  git(directory, ['config', 'user.email', 'live-matrix@example.test'])
  await writeFile(join(directory, 'tracked.txt'), 'base\n', 'utf8')
  git(directory, ['add', '-A'])
  git(directory, ['commit', '-qm', 'base'])
  return git(directory, ['rev-parse', 'HEAD']).trim()
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 10))
  }
}

const DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []
const ADAPTERS: HostWorkerAdapter[] = []
const RUNTIMES: WorkerRuntime[] = []
const DEFINITION_CLEANUPS: Array<() => void> = []
let previousDshHome: string | undefined
let previousHostKey: string | undefined
let liveBefore: LiveFingerprint | undefined

function registerDefinition(definition: ReturnType<typeof validateDefinition>): void {
  const unregister = definitionsRegistry.register({
    source: 'live-isolated-matrix-test',
    definitions: [definition],
  })
  DEFINITION_CLEANUPS.push(unregister)
}

function registerMatrixDefinitions(): void {
  registerDefinition(
    validateDefinition({
      v: 1,
      id: WATCH_ID,
      name: 'Live matrix lifecycle watch',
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
  )
  registerDefinition(
    validateDefinition({
      v: 1,
      id: START_ID,
      name: 'Live matrix hosted start',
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
  )
}

beforeEach(async () => {
  previousDshHome = process.env.DSH_HOME
  previousHostKey = process.env[HOST_KEY_ENV]
  liveBefore = await liveWorkflowsFingerprint()
  registerMatrixDefinitions()
})

afterEach(async () => {
  for (const host of HOSTS.splice(0)) host.dispose()
  for (const adapter of ADAPTERS.splice(0)) await adapter.dispose().catch(() => undefined)
  for (const runtime of RUNTIMES.splice(0)) await runtime.dispose().catch(() => undefined)
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  clearWorktreeDigestCache()
  resetWorktreeDigestMetrics()
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  if (previousHostKey === undefined) delete process.env[HOST_KEY_ENV]
  else process.env[HOST_KEY_ENV] = previousHostKey
  for (const directory of DIRECTORIES.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
  expect(await liveWorkflowsFingerprint()).toEqual(liveBefore)
})

interface IsolatedFixture {
  readonly root: string
  readonly home: string
  readonly workspace: string
}

async function isolatedFixture(): Promise<IsolatedFixture> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-live-matrix-'))
  if (!isIsolatedTempWorkspace(root)) {
    await rm(root, { recursive: true, force: true })
    throw new Error('live matrix fixture escaped the isolated temp directory')
  }
  DIRECTORIES.push(root)
  const home = join(root, 'dsh-home')
  const workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  process.env.DSH_HOME = home
  process.env[HOST_KEY_ENV] = KEY
  return { root, home, workspace }
}

function isInsideRoot(root: string, target: string): boolean {
  const base = resolve(root)
  const candidate = resolve(target)
  return candidate === base || candidate.startsWith(`${base}${sep}`)
}

interface LiveFingerprint {
  readonly keyPath: string
  readonly keyExists: boolean
  readonly keyDigest?: string
  readonly workflowsDirectoryExists: boolean
}

async function liveWorkflowsFingerprint(): Promise<LiveFingerprint> {
  const keyPath = join(homedir(), '.dsh-setup', 'workflows-host.key')
  let keyExists = true
  let keyDigest: string | undefined
  try {
    keyDigest = sha256(await readFile(keyPath))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    keyExists = false
  }
  const workflowsDirectory = join(homedir(), '.dsh', 'workflows')
  let workflowsDirectoryExists = true
  try {
    await stat(workflowsDirectory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    workflowsDirectoryExists = false
  }
  return { keyPath, keyExists, keyDigest, workflowsDirectoryExists }
}

function isolatedAuth(): HostAuth {
  return HostAuth.fromKey(Buffer.from(KEY, 'hex'))
}

interface ObservedRun {
  readonly at: number
  readonly run: WorkflowRun
}

interface ObservedJournal {
  readonly at: number
  readonly record: JournalRecord
  readonly evaluations: readonly TriggerEvaluationRecord[]
}

interface Observations {
  readonly runs: ObservedRun[]
  readonly journals: ObservedJournal[]
  readonly spans: HandlerSpan[]
  readonly observers: WorkflowsObservers
}

function observeLifecycle(): Observations {
  const runs: ObservedRun[] = []
  const journals: ObservedJournal[] = []
  const spans: HandlerSpan[] = []
  const observers: WorkflowsObservers = {
    runPersisted: (_workspace, run) => {
      runs.push({ at: performance.now(), run: structuredClone(run) })
    },
    journalAppended: (_workspace, record, evaluations) => {
      journals.push({
        at: performance.now(),
        record: structuredClone(record),
        evaluations: structuredClone(evaluations),
      })
    },
    handlerSpan: (span) => {
      spans.push({ ...span })
    },
  }
  return { runs, journals, spans, observers }
}

function isWatchRun(entry: ObservedRun): boolean {
  return entry.run.definition.id === WATCH_ID
}

function isWatchCreated(entry: ObservedJournal): boolean {
  return entry.evaluations.some(
    (row) => row.id === `definition:${WATCH_ID}` && row.reason === 'run-created',
  )
}

function transientReason(value: unknown): boolean {
  const reason =
    typeof value === 'object' && value !== null && 'reason' in value
      ? String((value as { reason?: unknown }).reason ?? '')
      : ''
  return (
    reason.includes('workflows state is being prepared') ||
    reason.includes('workflows definitions are still loading') ||
    reason.includes('run history could not be read completely') ||
    reason.includes('run history changed while it was being verified')
  )
}

interface FakeTool {
  readonly name: string
  execute(
    args: Record<string, unknown>,
    execution: { readonly agent: unknown; readonly signal: AbortSignal },
  ): Promise<{ readonly text: string }>
}

interface MutationReceiptView {
  readonly status?: string
  readonly durable?: boolean
  readonly phase?: string
  readonly runId?: string
  readonly operation?: string
  readonly requestId?: string
  readonly ok?: boolean
}

interface FakeAgent {
  readonly id: string
  readonly status: string
  readonly session: {
    readonly id: string
    readonly header: { readonly origin: 'root'; readonly cwd: string }
  }
  readonly ctx: { on(name: string, listener: Listener): () => void }
  steer(message: unknown): void
  inject(): void
  readonly inbox: { remove(): boolean }
}

interface FakeHost {
  readonly ctx: {
    get(name: string): unknown
    provide(name: string, value: unknown): void
    on(name: string, listener: Listener): () => void
    effect(callback: () => () => void): () => void
    readonly systemPrompt: { context(): () => void }
  }
  readonly agent: FakeAgent
  readonly tools: Map<string, FakeTool>
  readonly steers: unknown[]
  readonly listeners: Map<string, Listener[]>
  emit(name: string, ...args: unknown[]): Promise<unknown>
  dispose(): void
}

function fakeHost(workspace: string, sessionId = SESSION_ID): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<string, FakeTool>()
  const steers: unknown[] = []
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
  const agent: FakeAgent = {
    id: sessionId,
    status: 'idle',
    session: { id: sessionId, header: { origin: 'root', cwd: workspace } },
    ctx: { on: (name, listener) => add(name, listener) },
    steer: (message) => {
      steers.push(message)
    },
    inject: () => undefined,
    inbox: { remove: () => true },
  }
  const ctx: FakeHost['ctx'] = {
    systemPrompt: { context: () => () => undefined },
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === agent.id ? agent : undefined), list: () => [agent] }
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
      if (name === 'tools') {
        return {
          get: (toolName: string) => tools.get(toolName),
          register: (definition: FakeTool) => {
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
  const host: FakeHost = {
    ctx,
    agent,
    tools,
    steers,
    listeners,
    emit,
    dispose(): void {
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
  HOSTS.push(host)
  return host
}

async function driveWatchTrigger(
  host: FakeHost,
  callId: string,
  path: string,
  timeoutMs = 20_000,
): Promise<{ attempts: number; decision: unknown; nextCalled: boolean }> {
  let attempts = 0
  let decision: unknown
  let nextCalled = false
  await waitFor(
    async () => {
      attempts += 1
      nextCalled = false
      decision = await host.emit(
        'tools/pre-execute',
        { agent: host.agent, callId, name: 'read', arguments: { path } },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )
      return !transientReason(decision)
    },
    `trigger ${callId} to leave transient state`,
    timeoutMs,
  )
  return { attempts, decision, nextCalled }
}

async function runWatchTrigger(
  host: FakeHost,
  observations: Observations,
  callId: string,
  path: string,
): Promise<void> {
  const runsBefore = observations.runs.filter(isWatchRun).length
  const journalsBefore = observations.journals.filter(isWatchCreated).length
  const result = await driveWatchTrigger(host, callId, path)
  expect(result.decision).toEqual({ kind: 'continue' })
  expect(result.nextCalled).toBe(true)
  await waitFor(
    () =>
      observations.runs.filter(isWatchRun).length === runsBefore + 1 &&
      observations.journals.filter(isWatchCreated).length === journalsBefore + 1,
    `lifecycle run and journal for ${callId}`,
  )
}

function mutationReceiptService(host: FakeHost): {
  receipt(
    scope: { readonly workspace: string; readonly session: string },
    requestId: string,
  ): MutationReceiptView | undefined
} {
  return host.ctx.get('workflowsMutationReceipts') as {
    receipt(
      scope: { readonly workspace: string; readonly session: string },
      requestId: string,
    ): MutationReceiptView | undefined
  }
}

async function submitMutation(
  host: FakeHost,
  label: string,
  args: Record<string, unknown>,
  expected: Record<string, unknown>,
): Promise<{ receipt: Record<string, unknown>; ms: number }> {
  const tool = host.tools.get('workflows')
  if (tool === undefined) throw new Error('workflows tool is not registered')
  const startedAt = performance.now()
  const response = await tool.execute(args, {
    agent: host.agent,
    signal: new AbortController().signal,
  })
  const ms = performance.now() - startedAt
  expect(ms, `${label} receipt wall time`).toBeLessThan(1_000)
  const receipt = JSON.parse(response.text) as Record<string, unknown>
  expect(receipt).toMatchObject(expected)
  return { receipt, ms }
}

async function waitForMutationReceipt(
  host: FakeHost,
  workspace: string,
  requestId: string,
  predicate: (receipt: MutationReceiptView) => boolean,
  timeoutMs = 20_000,
): Promise<MutationReceiptView> {
  const service = mutationReceiptService(host)
  let latest: MutationReceiptView | undefined
  await waitFor(
    () => {
      latest = service.receipt({ workspace, session: SESSION_ID }, requestId)
      return latest !== undefined && predicate(latest)
    },
    `mutation receipt ${requestId}`,
    timeoutMs,
  )
  if (latest === undefined) throw new Error(`mutation receipt ${requestId} is unavailable`)
  return latest
}

function eventInput(
  workspaceId: string,
  sequence: number,
  eventId: string,
  sessionId = 'session-matrix',
): EventInput {
  return {
    v: RUNTIME_CONTRACT_VERSION,
    eventId,
    producerId: 'producer-matrix',
    producerEpoch: 1,
    sequence,
    workspaceId,
    sessionId,
    kind: 'gate/requested',
    observedAt: 1_000 + sequence,
    payload: { gate: `gate-${String(sequence)}` },
    mandatory: true,
    dedupeKey: `gate:${eventId}`,
  }
}

function workerEntry(): URL {
  if (!existsSync(WORKER_ENTRY)) {
    throw new Error('live matrix worker checks need lib/runtime/worker-entry.js; run `pnpm build`')
  }
  return WORKER_ENTRY
}

function sharedGate(): {
  readonly shared: SharedArrayBuffer
  readonly started: SharedArrayBuffer
  readonly view: Int32Array
  readonly startedView: Int32Array
} {
  const shared = new SharedArrayBuffer(4)
  const started = new SharedArrayBuffer(4)
  return {
    shared,
    started,
    view: new Int32Array(shared),
    startedView: new Int32Array(started),
  }
}

function releaseSharedGate(gate: { readonly view: Int32Array }): void {
  Atomics.store(gate.view, 0, 1)
  Atomics.notify(gate.view, 0, 1)
}

describe('live isolated acceptance with Workflows plugin off', () => {
  it('proves the throwaway profile and live profile isolation before driving real host work', async () => {
    const { root, home, workspace } = await isolatedFixture()
    await mkdir(join(home, 'profiles', 'isolated'), { recursive: true })
    const profilePatch = join(home, 'profiles', 'isolated', 'cordis.patch.yml')
    await writeFile(profilePatch, '- id: dsh-studio-workflows\n  disabled: true\n', 'utf8')
    expect(await readFile(profilePatch, 'utf8')).toContain('disabled: true')
    expect(process.env.DSH_HOME).toBe(home)
    expect(isIsolatedTempWorkspace(home)).toBe(true)
    expect(isInsideRoot(root, home)).toBe(true)
    expect(isInsideRoot(root, workspace)).toBe(true)
    const before = await liveWorkflowsFingerprint()
    const loaded = await HostAuth.load({ env: process.env })
    expect(loaded.authority()).toBe(isolatedAuth().authority())

    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { maxRuns: 100 }, observations.observers)
    await runWatchTrigger(host, observations, 'isolation-watch', 'isolation.md')
    const auth = isolatedAuth()
    const runId = observations.runs.find(isWatchRun)?.run.id
    expect(runId).toBeDefined()
    expect(await readAuthenticatedRun(workspace, runId ?? '', auth)).toBeDefined()
    expect(isInsideRoot(root, join(workspace, '.dsh', 'workflows'))).toBe(true)
    host.dispose()

    expect(await liveWorkflowsFingerprint()).toEqual(before)
    expect(process.env.DSH_HOME).toBe(home)
  })

  it('covers 0/12/64 real signed runs, incident metadata for large counts, and single-flight verification across 1/4/8/16/32 sessions', async () => {
    const { root } = await isolatedFixture()
    const auth = await HostAuth.load({ env: process.env })
    const definitions = ['task-review', 'lane-review', 'spec-review', 'integration', 'verify']
    const createSignedRun = async (
      target: string,
      index: number,
      id = `run-signed-${String(index).padStart(3, '0')}`,
    ): Promise<WorkflowRun> => {
      const run = createRun({
        id,
        definition: definitions[index % definitions.length] ?? 'verify',
        trigger: index % 2 === 0 ? 'turn.stopping' : 'fs.change',
        session: `session-${String((index % 8) + 1)}`,
        workspace: target,
        context: {
          name: `signed-${String(index)}`,
          incident: { files: 5_901, logicalBytes: 62_800_000, materialized: false },
        },
        steps: ['requirements', 'review'],
        now: BASE_TIME + index,
      })
      expect(await writeRun(target, run, auth)).toBe(true)
      return run
    }

    for (const count of [0, 12, 64] as const) {
      const target = join(root, `signed-${String(count)}`)
      await mkdir(target, { recursive: true })
      const created: WorkflowRun[] = []
      for (let index = 0; index < count; index += 1) {
        created.push(await createSignedRun(target, index))
      }
      let verifications = 0
      const listing = await listAuthenticatedRunsReporting(target, auth, {
        onFullVerification: () => {
          verifications += 1
        },
      })
      expect(listing.complete).toBe(true)
      expect(listing.revision).toBeDefined()
      expect(listing.runs).toHaveLength(count)
      expect(listing.runs.map((run) => run.id)).toEqual(created.map((run) => run.id))
      expect(verifications).toBe(1)
      for (const run of created) {
        const raw = JSON.parse(await readFile(runPath(target, run.id), 'utf8')) as {
          readonly signature?: unknown
        }
        expect(raw.signature).toMatch(/^[a-f0-9]{64}$/u)
        expect(await readAuthenticatedRun(target, run.id, auth)).toEqual(run)
      }
      const warm = await listAuthenticatedRunsReporting(target, auth, {
        onFullVerification: () => {
          verifications += 1
        },
      })
      expect(warm.runs).toHaveLength(count)
      expect(verifications).toBe(1)
    }

    const incidentShapes = [
      [2_149, 8, 2],
      [10_000, 16, 3],
      [100_000, 32, 4],
    ] as const
    for (const [runs, sessions, processes] of incidentShapes) {
      const workload = await createIncidentWorkload({
        runs,
        sessions,
        processes,
        materializeRecords: false,
      })
      try {
        expect(isIsolatedTempWorkspace(workload.workspaceDir)).toBe(true)
        expect(workload.fixture).toMatchObject({
          schemaVersion: 1,
          synthetic: true,
          mode: 'synthetic-metadata-only',
          runs: { count: runs, materialized: 0 },
          events: { logicalBytes: 52_000_000, synthetic: true },
          sessions,
          processes,
          tree: {
            kind: 'incident-large-tree',
            files: 5_901,
            logicalBytes: 62_800_000,
            dirtyUntracked: true,
          },
        })
        expect(workload.records).toHaveLength(runs)
        expect(workload.materializedRecordPaths).toEqual([])
        expect(workload.records[0]?.signature.algorithm).toBe('synthetic-json-metadata')
        const runFiles = await readdir(join(workload.workspaceDir, '.dsh', 'workflows', 'runs'))
        expect(runFiles).toEqual(['synthetic-fixture.json'])
      } finally {
        await workload.cleanup()
      }
    }

    const sharedTarget = join(root, 'sessions-shared')
    await mkdir(sharedTarget, { recursive: true })
    for (let index = 0; index < 12; index += 1) await createSignedRun(sharedTarget, index)
    for (const [shapeIndex, sessions] of LOAD_SESSIONS.entries()) {
      const target = sharedTarget
      await rm(verifiedSnapshotPath(target), { force: true })
      const expectedCount = 12 + shapeIndex
      let verifications = 0
      const onFullVerification = (): void => {
        verifications += 1
      }
      const coldFlight = new SingleFlight()
      const cold = await Promise.all(
        Array.from({ length: sessions }, async (_unused, index) => ({
          session: `session-${String(index + 1)}`,
          listing: await coldFlight.run(target, () =>
            listAuthenticatedRunsReporting(target, auth, { onFullVerification }),
          ),
        })),
      )
      expect(verifications, `cold verifications for ${String(sessions)} sessions`).toBe(1)
      expect(coldFlight.joinCount()).toBe(sessions - 1)
      expect(coldFlight.completedCount()).toBe(1)
      expect(
        cold.every(
          (entry) => entry.listing.complete && entry.listing.runs.length === expectedCount,
        ),
      ).toBe(true)
      expect(new Set(cold.map((entry) => entry.listing.revision)).size).toBe(1)

      const warmFlight = new SingleFlight()
      const warm = await Promise.all(
        Array.from({ length: sessions }, () =>
          warmFlight.run(target, () =>
            listAuthenticatedRunsReporting(target, auth, { onFullVerification }),
          ),
        ),
      )
      expect(verifications).toBe(1)
      expect(
        warm.every((listing) => listing.complete && listing.runs.length === expectedCount),
      ).toBe(true)

      await createSignedRun(target, 12 + shapeIndex, `run-signed-external-${String(shapeIndex)}`)
      const staleFlight = new SingleFlight()
      const refreshed = await Promise.all(
        Array.from({ length: sessions }, () =>
          staleFlight.run(target, () =>
            listAuthenticatedRunsReporting(target, auth, { onFullVerification }),
          ),
        ),
      )
      expect(verifications).toBe(2)
      expect(staleFlight.joinCount()).toBe(sessions - 1)
      expect(refreshed.every((listing) => listing.runs.length === expectedCount + 1)).toBe(true)

      const snapshotFile = verifiedSnapshotPath(target)
      const snapshot = JSON.parse(await readFile(snapshotFile, 'utf8')) as {
        readonly signature: string
      }
      await writeFile(
        snapshotFile,
        `${JSON.stringify({ ...snapshot, signature: 'f'.repeat(64) })}\n`,
        'utf8',
      )
      const recovered = await listAuthenticatedRunsReporting(target, auth, {
        onFullVerification,
      })
      expect(verifications).toBe(3)
      expect(recovered.runs).toHaveLength(expectedCount + 1)
    }

    const wrongKeyWorkspace = join(root, 'wrong-key')
    await mkdir(wrongKeyWorkspace, { recursive: true })
    const signed = await createSignedRun(wrongKeyWorkspace, 0)
    const wrongAuth = HostAuth.fromKey(Buffer.alloc(32, 0x44))
    expect((await listAuthenticatedRunsReporting(wrongKeyWorkspace, wrongAuth)).runs).toEqual([])
    expect(await readAuthenticatedRun(wrongKeyWorkspace, signed.id, wrongAuth)).toBeUndefined()
    expect(isInsideRoot(root, wrongKeyWorkspace)).toBe(true)
  })

  it('serves cold/warm/stale/corrupt snapshots and a real Git index/digest under delayed Git and external writes', async () => {
    const { root } = await isolatedFixture()
    const source = join(root, 'source')
    await mkdir(join(source, 'nested'), { recursive: true })
    await writeFile(join(source, 'a.txt'), 'alpha\n', 'utf8')
    await writeFile(join(source, 'nested', 'b.txt'), 'beta\n', 'utf8')
    const baseKey = {
      repositoryIdentity: 'repo-matrix',
      worktreeIdentity: 'worktree-matrix',
      reviewScope: 'task:matrix',
      headOid: 'a'.repeat(40),
      verifiedInputsDigest: 'b'.repeat(64),
      changeDigest: 'c'.repeat(64),
      snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
    }
    const cacheDir = join(root, 'cache')
    const coldCache = new SnapshotCache(cacheDir)
    const cold = await coldCache.create({
      ...baseKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: (captured) => captured,
    })
    expect(cold.key).toBe(snapshotKey(baseKey))
    expect(cold.manifest.files.map((file) => file.path)).toEqual(['a.txt', 'nested/b.txt'])
    expect(coldCache.stats.builds).toBe(1)
    await expect(coldCache.verifyManifest(cold.directory, cold.manifest)).resolves.toEqual(
      cold.manifest,
    )

    const restarted = new SnapshotCache(cacheDir)
    const lease = await restarted.open('task:matrix', { ...baseKey, generation: 1 })
    const reused = await lease.ready
    await lease.release()
    expect(reused.key).toBe(cold.key)
    expect(restarted.stats).toMatchObject({ builds: 0, hits: 1 })
    const reviewerCopy = join(root, 'reviewer-copy')
    await restarted.materializeWritable(reused, reviewerCopy)
    await writeFile(join(reviewerCopy, 'a.txt'), 'reviewer edit\n', 'utf8')
    expect(await readFile(join(cold.directory, 'a.txt'), 'utf8')).toBe('alpha\n')

    const slowKey = { ...baseKey, reviewScope: 'task:slow' }
    const slowCache = new SnapshotCache(join(root, 'cache-slow'))
    const slowStarted = deferred<void>()
    const releaseSlow = deferred<void>()
    const slowVerify = async (captured: {
      readonly generation: number
      readonly headOid: string
      readonly verifiedInputsDigest: string
    }): Promise<{
      readonly generation: number
      readonly headOid: string
      readonly verifiedInputsDigest: string
    }> => {
      slowStarted.resolve()
      await releaseSlow.promise
      return captured
    }
    const slowLease1 = await slowCache.open('task:slow', {
      ...slowKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: slowVerify,
    })
    void slowLease1.ready.catch(() => undefined)
    await slowStarted.promise
    const slowLease2 = await slowCache.open('task:slow', {
      ...slowKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: slowVerify,
    })
    expect(slowCache.stats.joins).toBe(1)
    releaseSlow.resolve()
    const [slow1, slow2] = await Promise.all([slowLease1.ready, slowLease2.ready])
    expect(slow2.key).toBe(slow1.key)
    await slowLease1.release()
    await slowLease2.release()
    expect(slowCache.stats.builds).toBe(1)

    const cancelKey = { ...baseKey, reviewScope: 'task:cancel' }
    const cancelCache = new SnapshotCache(join(root, 'cache-cancel'))
    const cancelStarted = deferred<void>()
    const releaseCancel = deferred<void>()
    const cancelLease = await cancelCache.open('task:cancel', {
      ...cancelKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: async (captured) => {
        cancelStarted.resolve()
        await releaseCancel.promise
        return captured
      },
    })
    const cancelled = expect(cancelLease.ready).rejects.toBeInstanceOf(SnapshotCancelledError)
    await cancelStarted.promise
    await cancelLease.cancel()
    releaseCancel.resolve()
    await cancelled
    expect(cancelCache.stats.cancels).toBe(1)
    await waitFor(
      async () =>
        !(await readdir(cancelCache.snapshotsDir).catch((): string[] => [])).includes(
          snapshotKey(cancelKey),
        ),
      'cancelled snapshot cleanup',
    )

    const staleKey = { ...baseKey, reviewScope: 'task:stale' }
    const staleCache = new SnapshotCache(join(root, 'cache-stale'))
    const staleStarted = deferred<void>()
    const releaseStale = deferred<void>()
    const stalePending = staleCache.create({
      ...staleKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: async (captured) => {
        staleStarted.resolve()
        await releaseStale.promise
        return { ...captured, verifiedInputsDigest: 'd'.repeat(64) }
      },
    })
    const staleRejection = expect(stalePending).rejects.toBeInstanceOf(SnapshotStaleError)
    await staleStarted.promise
    await writeFile(join(source, 'a.txt'), 'external change during preparation\n', 'utf8')
    releaseStale.resolve()
    await staleRejection
    expect(staleCache.stats.stale).toBe(1)
    expect(await readdir(staleCache.snapshotsDir).catch(() => [])).not.toContain(
      snapshotKey(staleKey),
    )

    await writeFile(join(cold.directory, 'a.txt'), 'tampered snapshot\n', 'utf8')
    const corrupt = new SnapshotCache(cacheDir)
    await expect(corrupt.open('task:matrix', { ...baseKey, generation: 1 })).rejects.toBeInstanceOf(
      SnapshotIntegrityError,
    )
    await corrupt.evict(cold.key)
    const recovered = await corrupt.create({
      ...baseKey,
      generation: 1,
      sources: [{ directory: source }],
      verify: (captured) => captured,
    })
    expect(await readFile(join(recovered.directory, 'a.txt'), 'utf8')).toBe(
      'external change during preparation\n',
    )
    await expect(corrupt.verifyManifest(recovered.directory, recovered.manifest)).resolves.toEqual(
      recovered.manifest,
    )

    const repo = join(root, 'repo')
    const headOid = await makeGitWorkspace(repo)
    expect(headOid).toMatch(/^[a-f0-9]{40}$/u)
    const statusStarted = deferred<void>()
    const releaseStatus = deferred<void>()
    let statusCalls = 0
    let holdStatus = true
    const delayedGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status' && holdStatus) {
        statusCalls += 1
        statusStarted.resolve()
        await releaseStatus.promise
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const index = new WorktreeIndex(repo, delayedGit)
    const refreshing = index.refresh()
    await statusStarted.promise
    await writeFile(join(repo, 'external.txt'), 'first external content\n', 'utf8')
    releaseStatus.resolve()
    holdStatus = false
    await refreshing
    expect(index.completeness).toBe(true)
    expect(index.untrackedEntries.get('external.txt')).toMatchObject({
      type: 'file',
      sha256: sha256('first external content\n'),
    })
    const firstDigest = index.canonicalDigest()
    expect(firstDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(statusCalls).toBe(1)

    await writeFile(join(repo, 'external.txt'), 'second external content\n', 'utf8')
    index.invalidate(['external.txt'])
    await index.refresh()
    expect(index.completeness).toBe(true)
    expect(index.untrackedEntries.get('external.txt')?.sha256).toBe(
      sha256('second external content\n'),
    )
    expect(index.canonicalDigest()).not.toBe(firstDigest)

    const baselineDigest = await worktreeDigest(repo, defaultGit)
    expect(baselineDigest).toMatch(/^[a-f0-9]{64}$/u)
    clearWorktreeDigestCache(repo)
    resetWorktreeDigestMetrics()
    const digestStarted = deferred<void>()
    const releaseDigest = deferred<void>()
    let digestStatusCalls = 0
    const delayedDigestGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status') {
        digestStatusCalls += 1
        digestStarted.resolve()
        await releaseDigest.promise
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const firstDigestCall = worktreeDigest(repo, delayedDigestGit)
    await digestStarted.promise
    const secondDigestCall = worktreeDigest(repo, delayedDigestGit)
    await writeFile(join(repo, 'digest-external.txt'), 'written while digest waited\n', 'utf8')
    releaseDigest.resolve()
    const [digestA, digestB] = await Promise.all([firstDigestCall, secondDigestCall])
    expect(digestA).toBe(digestB)
    expect(digestA).toMatch(/^[a-f0-9]{64}$/u)
    expect(digestA).not.toBe(baselineDigest)
    expect(worktreeDigestMetrics().singleFlightJoins).toBeGreaterThanOrEqual(1)
    expect(digestStatusCalls).toBe(2)
    clearWorktreeDigestCache(repo)
  })
})

describe('runtime journal, worker and crash boundaries', () => {
  it('persists delayed journal once, replays after crash exactly once, fails closed on corrupt HMAC, fences Stop, and deduplicates activation/publication', async () => {
    const { root } = await isolatedFixture()
    const key = Buffer.from(KEY, 'hex')
    const workspaceId = 'workspace-matrix'
    const areaDir = join(root, 'area-delayed')
    const applied: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir,
      workspaceId,
      ownerId: 'owner-matrix',
      hmacKey: key,
      scheduler: { now: () => 1_000 },
      intake: { now: () => 1_000 },
      onEvent: (event) => {
        applied.push(event.eventId)
      },
    })
    const appendStarted = deferred<void>()
    const releaseAppend = deferred<void>()
    const originalAppend = coordinator.journal.append.bind(coordinator.journal)
    const patchedJournal = coordinator.journal as unknown as {
      append: typeof coordinator.journal.append
    }
    patchedJournal.append = async (event) => {
      appendStarted.resolve()
      await releaseAppend.promise
      return originalAppend(event)
    }
    try {
      const submittedAt = performance.now()
      const submitted = coordinator.submit(eventInput(workspaceId, 1, 'evt-delayed-1'))
      expect(performance.now() - submittedAt).toBeLessThan(1_000)
      expect(submitted.ok).toBe(true)
      if (!submitted.ok) throw new Error(submitted.message)
      expect(submitted.receipt).toMatchObject({
        status: 'submitted',
        durable: false,
        phase: 'queued',
        mandatory: true,
      })
      await appendStarted.promise
      expect(applied).toEqual([])
      expect(coordinator.intake.watermarks(`${workspaceId}::session-matrix`)).toMatchObject({
        observedSequence: 1,
        persistedSequence: 0,
        appliedSequence: 0,
      })
      releaseAppend.resolve()
      await coordinator.flush()
      expect(applied).toEqual(['evt-delayed-1'])
      expect((await coordinator.journal.records()).map((record) => record.event.eventId)).toEqual([
        'evt-delayed-1',
      ])
      expect(coordinator.journal.watermarks()[`${workspaceId}::session-matrix`]).toEqual({
        observedSequence: 1,
        persistedSequence: 1,
        appliedSequence: 1,
        settledSequence: 1,
      })
    } finally {
      releaseAppend.resolve()
      await coordinator.dispose()
    }

    const adapter = new HostWorkerAdapter({ workerEntry: workerEntry(), maxHeavyWorkers: 1 })
    ADAPTERS.push(adapter)
    const replayed = await adapter.runTask('runtime/cold-start-replay', {
      areaDir,
      hmacKeyHex: key.toString('hex'),
    })
    expect(replayed.records.map((record) => record.event.eventId)).toEqual(['evt-delayed-1'])
    expect(replayed.watermarks[`${workspaceId}::session-matrix`]).toMatchObject({
      appliedSequence: 1,
      settledSequence: 1,
    })

    const crashArea = join(root, 'area-crash')
    const failing = new RuntimeCoordinator({
      areaDir: crashArea,
      workspaceId,
      ownerId: 'owner-matrix',
      hmacKey: key,
      scheduler: { now: () => 2_000 },
      intake: { now: () => 2_000 },
      onEvent: () => {
        throw new Error('injected worker crash before apply completes')
      },
    })
    expect(failing.submit(eventInput(workspaceId, 1, 'evt-persisted-1')).ok).toBe(true)
    expect(failing.submit(eventInput(workspaceId, 2, 'evt-persisted-2')).ok).toBe(true)
    await failing.flush()
    expect(failing.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    await failing.dispose()
    const persisted = new RuntimeJournal(crashArea, key)
    await persisted.open()
    const records = await persisted.records()
    expect(records.map((record) => record.event.eventId)).toEqual([
      'evt-persisted-1',
      'evt-persisted-2',
    ])
    expect(records.every((record) => record.event.mandatory === true)).toBe(true)
    expect(records.every((record) => /^[a-f0-9]{64}$/u.test(record.checksum ?? ''))).toBe(true)
    const replayedApplied: string[] = []
    const restarted = new RuntimeCoordinator({
      areaDir: crashArea,
      workspaceId,
      ownerId: 'owner-matrix',
      hmacKey: key,
      scheduler: { now: () => 2_100 },
      intake: { now: () => 2_100 },
      onEvent: (event) => {
        replayedApplied.push(event.eventId)
      },
    })
    await restarted.start()
    await restarted.flush()
    expect(replayedApplied).toEqual(['evt-persisted-1', 'evt-persisted-2'])
    await restarted.dispose()
    const third = new RuntimeCoordinator({
      areaDir: crashArea,
      workspaceId,
      ownerId: 'owner-matrix',
      hmacKey: key,
      onEvent: (event) => {
        replayedApplied.push(event.eventId)
      },
    })
    await third.start()
    await third.flush()
    expect(replayedApplied).toHaveLength(2)
    await third.dispose()

    await expect(
      new RuntimeJournal(crashArea, Buffer.alloc(32, 0x6b)).open(),
    ).rejects.toBeInstanceOf(JournalCorruptionError)
    const segment = (await readdir(join(crashArea, 'journal')))[0]
    if (segment === undefined) throw new Error('expected a persisted journal segment')
    const segmentPath = join(crashArea, 'journal', segment)
    const original = await readFile(segmentPath, 'utf8')
    const tampered = original.replace(/"checksum":"[a-f0-9]/, (match) =>
      match.endsWith('0') ? '"checksum":"1' : '"checksum":"0',
    )
    expect(tampered).not.toBe(original)
    await writeFile(segmentPath, tampered, 'utf8')
    await expect(new RuntimeJournal(crashArea, key).open()).rejects.toBeInstanceOf(
      JournalCorruptionError,
    )
    let corruptApplied = 0
    const corruptCoordinator = new RuntimeCoordinator({
      areaDir: crashArea,
      workspaceId,
      ownerId: 'owner-matrix',
      hmacKey: key,
      onEvent: () => {
        corruptApplied += 1
      },
    })
    await expect(corruptCoordinator.start()).rejects.toBeInstanceOf(JournalCorruptionError)
    await corruptCoordinator.flush().catch(() => undefined)
    expect(corruptApplied).toBe(0)
    await corruptCoordinator.dispose().catch(() => undefined)

    const runtime = new WorkerRuntime({ workerEntry: workerEntry(), maxHeavyWorkers: 1 })
    RUNTIMES.push(runtime)
    const actor = runtime.actor('ws-worker-matrix')
    const delivered: HostAction[] = []
    runtime.setHostActionHandler((action) => {
      delivered.push(action)
    })
    const gate = sharedGate()
    const heavy = actor.runHeavy({
      task: 'wait',
      payload: { shared: gate.shared, started: gate.started, timeoutMs: 30_000 },
    })
    if (!heavy.ok) throw new Error(`heavy task rejected: ${heavy.reason}`)
    await waitFor(
      () => Atomics.load(gate.startedView, 0) === 1,
      'blocking heavy worker task in the runtime',
    )
    const startedAt = performance.now()
    let timerTicked = false
    const timer = new Promise<void>((resolveTimer) => {
      setTimeout(() => {
        timerTicked = true
        resolveTimer()
      }, 10)
    })
    expect(
      actor.submit({ eventId: 'evt-while-blocked', sequence: 0, kind: 'tool/requested' }),
    ).toEqual({ ok: true })
    const pong = await actor.ping()
    await timer
    expect(timerTicked).toBe(true)
    expect(performance.now() - startedAt).toBeLessThan(2_000)
    expect(pong.admittedEvents).toBe(1)
    releaseSharedGate(gate)
    await expect(heavy.promise).resolves.toMatchObject({ result: 'ok' })
    await runtime.flushHostActions()
    expect(delivered.map((action) => action.name)).toContain('heavy/completed')

    const staleCountBefore = runtime.stats().staleActionsRejected
    expect(actor.submit({ eventId: 'evt-stopped', sequence: 1, kind: 'tool/requested' })).toEqual({
      ok: true,
    })
    actor.stop()
    await actor.ping()
    await runtime.flushHostActions()
    expect(runtime.stats().staleActionsRejected).toBeGreaterThan(staleCountBefore)
    expect(
      delivered.some(
        (action) => (action.payload as { eventId?: string }).eventId === 'evt-stopped',
      ),
    ).toBe(false)
    expect(actor.stopped).toBe(true)
    expect(actor.beginGeneration()).toBe(2)
    expect(actor.submit({ eventId: 'evt-fresh', sequence: 0, kind: 'tool/requested' })).toEqual({
      ok: true,
    })
    await actor.ping()
    await runtime.flushHostActions()
    const fresh = delivered.find(
      (action) => (action.payload as { eventId?: string }).eventId === 'evt-fresh',
    )
    expect(fresh?.generation).toBe(2)

    const outboxArea = join(root, 'area-outbox')
    const journal = new RuntimeJournal(outboxArea, key)
    await journal.open()
    const activation = await journal.enqueueOutbox({
      id: 'activate:run-matrix-1',
      kind: 'reviewer/activate',
      payload: { runId: 'run-matrix-1', snapshotKey: 'a'.repeat(64) },
      createdAt: 1_000,
    })
    const publication = await journal.enqueueOutbox({
      id: 'publish:run-matrix-1',
      kind: 'evidence/publish',
      payload: { runId: 'run-matrix-1', path: '.dsh/workflows/records/review.json' },
      createdAt: 1_001,
    })
    const effects = new Map<string, number>()
    const deliver = (entry: OutboxEntry): boolean => {
      if (effects.has(entry.id)) return false
      effects.set(entry.id, (effects.get(entry.id) ?? 0) + 1)
      return true
    }
    expect(deliver(activation)).toBe(true)
    expect(deliver(publication)).toBe(true)
    expect(effects.size).toBe(2)
    const afterCrash = new RuntimeJournal(outboxArea, key)
    await afterCrash.open()
    const pending = await afterCrash.pendingOutbox()
    expect(pending.map((entry) => entry.id)).toEqual([
      'activate:run-matrix-1',
      'publish:run-matrix-1',
    ])
    for (const entry of pending) expect(deliver(entry)).toBe(false)
    expect([...effects.values()]).toEqual([1, 1])
    for (const entry of pending) expect(await afterCrash.ackOutbox(entry.id)).toBe(true)
    const afterAck = new RuntimeJournal(outboxArea, key)
    await afterAck.open()
    expect(await afterAck.pendingOutbox()).toEqual([])

    const workspace = join(root, 'workspace-signed')
    await mkdir(workspace, { recursive: true })
    const auth = isolatedAuth()
    const run = createRun({
      id: 'run-corrupt-pass',
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-corrupt',
      workspace,
      context: { name: 'corrupt' },
      steps: ['review'],
      now: 1_000,
    })
    const settled = settleStep(run, 'review', 'done', {
      at: 2_000,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/task-review/corrupt/review.json',
        digest: 'd'.repeat(64),
      },
    })
    expect(await writeRun(workspace, settled, auth)).toBe(true)
    expect(await readAuthenticatedRun(workspace, run.id, auth)).toEqual(settled)
    const raw = await readFile(runPath(workspace, run.id), 'utf8')
    const forged = raw.replace('"state": "done"', '"state": "failed"')
    expect(forged).not.toBe(raw)
    await writeFile(runPath(workspace, run.id), forged, 'utf8')
    expect(await readAuthenticatedRun(workspace, run.id, auth)).toBeUndefined()
    expect((await listAuthenticatedRunsReporting(workspace, auth)).runs).toEqual([])
  })
})

describe('full host lifecycle under faults', () => {
  it('keeps handlers and mutation receipts responsive while a real 5s admission lock, slow Git/digest/journal and held review preparation are unresolved', async () => {
    const { root, workspace } = await isolatedFixture()
    await makeGitWorkspace(workspace)
    const auth = isolatedAuth()
    const resumeSeed = setRunStatus(
      createRun({
        id: 'run-matrix-resume-seed',
        definition: START_ID,
        trigger: 'turn.stopping',
        session: SESSION_ID,
        workspace,
        context: { name: 'resume-seed' },
        steps: ['requirements'],
        now: BASE_TIME,
      }),
      'failed',
      BASE_TIME + 1,
      'seeded failure for resume receipt',
    )
    const cancelSeed = createRun({
      id: 'run-matrix-cancel-seed',
      definition: START_ID,
      trigger: 'turn.stopping',
      session: SESSION_ID,
      workspace,
      context: { name: 'cancel-seed' },
      steps: ['requirements'],
      now: BASE_TIME + 2,
    })
    expect(await writeRun(workspace, resumeSeed, auth)).toBe(true)
    expect(await writeRun(workspace, cancelSeed, auth)).toBe(true)

    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { maxRuns: 100 }, observations.observers)
    await runWatchTrigger(host, observations, 'matrix-warmup', 'warmup.md')
    const watchRunsBefore = observations.runs.filter(isWatchRun).length
    const watchJournalsBefore = observations.journals.filter(isWatchCreated).length
    const warmRunId = observations.runs.find(isWatchRun)?.run.id
    expect(warmRunId).toBeDefined()
    expect(watchRunsBefore).toBe(1)

    const gitGateOpen = { value: true }
    const gitStarted = deferred<void>()
    const releaseGit = deferred<void>()
    let gitStatusCalls = 0
    const delayedGit: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status' && gitGateOpen.value) {
        gitStatusCalls += 1
        gitStarted.resolve()
        await releaseGit.promise
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const historyStarted = deferred<void>()
    const releaseHistory = deferred<void>()
    const snapshotStarted = deferred<void>()
    const releaseSnapshot = deferred<void>()
    const snapshotCache = new SnapshotCache(join(root, 'review-cache'))
    const headOid = git(workspace, ['rev-parse', 'HEAD']).trim()
    const preparation = new HostReviewPreparation<ImmutableSnapshot>()
    const preparedPromise = preparation.prepare({
      workspace,
      scopeId: 'review:matrix-lifecycle',
      inputDigest: 'matrix-input-1',
      reviewScope: 'matrix-review',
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
        return { verified: true, revision: 'revision-matrix-1' }
      },
      prepareSnapshotInputs: () =>
        snapshotCache.create({
          repositoryIdentity: 'repo-matrix',
          worktreeIdentity: 'worktree-matrix',
          reviewScope: 'matrix-review',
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
    void preparedPromise.catch(() => undefined)

    const journalArea = join(root, 'slow-journal-area')
    const journalApplied: string[] = []
    const slowJournal = new RuntimeCoordinator({
      areaDir: journalArea,
      workspaceId: workspace,
      ownerId: 'owner-matrix',
      hmacKey: Buffer.from(KEY, 'hex'),
      scheduler: { now: () => 3_000 },
      intake: { now: () => 3_000 },
      onEvent: (event) => {
        journalApplied.push(event.eventId)
      },
    })
    const journalStarted = deferred<void>()
    const releaseJournal = deferred<void>()
    const originalAppend = slowJournal.journal.append.bind(slowJournal.journal)
    const patched = slowJournal.journal as unknown as {
      append: typeof slowJournal.journal.append
    }
    patched.append = async (event) => {
      journalStarted.resolve()
      await releaseJournal.promise
      return originalAppend(event)
    }

    let releaseLock: (() => Promise<void>) | undefined
    let holding = false
    let waiterOutcome:
      | Promise<
          | { readonly acquired: true }
          | { readonly acquired: false; readonly error: unknown; readonly elapsedMs: number }
        >
      | undefined
    try {
      await Promise.all([historyStarted.promise, snapshotStarted.promise, gitStarted.promise])
      const journalReceipt = slowJournal.submit(
        eventInput(workspace, 1, 'evt-slow-journal', SESSION_ID),
      )
      expect(journalReceipt.ok).toBe(true)
      if (journalReceipt.ok) {
        expect(journalReceipt.receipt).toMatchObject({
          status: 'submitted',
          durable: false,
          phase: 'queued',
          mandatory: true,
        })
      }
      await journalStarted.promise
      expect(journalApplied).toEqual([])

      releaseLock = await acquireFileLock(workspace, 'admission', {
        timeoutMs: 10_000,
        pollMs: 5,
      })
      holding = true
      const waiterStartedAt = performance.now()
      waiterOutcome = acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 }).then(
        (release) => release().then(() => ({ acquired: true as const })),
        (error: unknown) => ({
          acquired: false as const,
          error,
          elapsedMs: performance.now() - waiterStartedAt,
        }),
      )

      const timings: Array<{ readonly label: string; readonly ms: number }> = []
      const timed = async <T>(label: string, action: () => Promise<T>): Promise<T> => {
        const startedAt = performance.now()
        const result = await action()
        const ms = performance.now() - startedAt
        timings.push({ label, ms })
        expect(ms, `${label} handler wall time`).toBeLessThan(2_000)
        return result
      }
      const spanStart = observations.spans.length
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
            callId: 'matrix-held-trigger',
            name: 'read',
            arguments: { path: 'held-trigger.md' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(transientReason(preExecute)).toBe(true)
      const execute = await timed('tools/execute', () =>
        host.emit(
          'tools/execute',
          {
            agent: host.agent,
            callId: 'matrix-held-trigger',
            name: 'read',
            arguments: { path: 'held-trigger.md' },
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
            callId: 'matrix-held-trigger',
            name: 'read',
            arguments: { path: 'held-trigger.md' },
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
      const statusStartedAt = performance.now()
      const statusResponse = await tool.execute(
        { action: 'status', runId: warmRunId },
        { agent: host.agent, signal: new AbortController().signal },
      )
      const statusMs = performance.now() - statusStartedAt
      timings.push({ label: 'workflows.status', ms: statusMs })
      expect(statusMs).toBeLessThan(1_000)
      expect(typeof statusResponse.text).toBe('string')

      const startArgs = {
        action: 'start',
        definitionId: START_ID,
        requestId: 'req-matrix-start',
      }
      const startExpected = {
        ok: true,
        requestId: 'req-matrix-start',
        operation: 'start',
        status: 'submitted',
        durable: false,
        phase: 'queued',
      }
      const startFirst = await submitMutation(host, 'start', startArgs, startExpected)
      const startDuplicate = await submitMutation(host, 'start duplicate', startArgs, startExpected)
      expect(startDuplicate.receipt).toEqual(startFirst.receipt)
      await submitMutation(
        host,
        'cancel',
        { action: 'cancel', runId: cancelSeed.id, requestId: 'req-matrix-cancel' },
        {
          ok: true,
          requestId: 'req-matrix-cancel',
          operation: 'cancel',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      await submitMutation(
        host,
        'resume',
        { action: 'resume', runId: resumeSeed.id, requestId: 'req-matrix-resume' },
        {
          ok: true,
          requestId: 'req-matrix-resume',
          operation: 'resume',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      expect(holding).toBe(true)
      expect(gitGateOpen.value).toBe(true)
      expect(gitStatusCalls).toBeGreaterThan(0)
      expect(journalApplied).toEqual([])
      const service = mutationReceiptService(host)
      expect(service.receipt({ workspace, session: SESSION_ID }, 'req-matrix-start')?.status).toBe(
        'submitted',
      )
      expect(observations.runs.filter(isWatchRun)).toHaveLength(watchRunsBefore)
      expect(observations.journals.filter(isWatchCreated)).toHaveLength(watchJournalsBefore)
      const lifecycleSpans = observations.spans.slice(spanStart)
      for (const handler of [
        'agent/created',
        'agent/pre-step',
        'tools/pre-execute',
        'tools/execute',
        'tools/result',
        'agent/turn-stopping',
        'workflows.mutation',
        'workflows.status',
      ]) {
        expect(
          lifecycleSpans.some((span) => span.handler === handler),
          `${handler} span`,
        ).toBe(true)
      }
      for (const span of lifecycleSpans) {
        expect(Number.isFinite(span.ownWorkMs)).toBe(true)
        expect(span.ownWorkMs).toBeGreaterThanOrEqual(0)
        expect(span.exceeded).toBe(span.ownWorkMs > span.budgetMs)
      }
      expect(Math.max(...timings.map((entry) => entry.ms))).toBeLessThan(2_000)

      if (waiterOutcome === undefined) throw new Error('lock waiter was not started')
      const waited = await waiterOutcome
      expect(waited.acquired).toBe(false)
      if (!waited.acquired) {
        expect(waited.error).toBeInstanceOf(AdmissionLockError)
        expect(waited.elapsedMs).toBeGreaterThanOrEqual(4_000)
        expect(waited.elapsedMs).toBeLessThan(20_000)
      }
      expect(holding).toBe(true)
      expect(journalApplied).toEqual([])

      await releaseLock()
      releaseLock = undefined
      holding = false

      await waitFor(async () => {
        const runs = observations.runs.filter(isWatchRun).length
        const journals = observations.journals.filter(isWatchCreated).length
        if (runs === watchRunsBefore + 1 && journals === watchJournalsBefore + 1) return true
        if (runs < watchRunsBefore + 1) {
          await host.emit(
            'tools/pre-execute',
            {
              agent: host.agent,
              callId: 'matrix-held-trigger',
              name: 'read',
              arguments: { path: 'held-trigger.md' },
            },
            async () => ({ kind: 'continue' }),
          )
        }
        return false
      }, 'held trigger run and journal after lock release')
      expect(observations.journals.filter(isWatchCreated)).toHaveLength(watchJournalsBefore + 1)

      const startReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-matrix-start',
        (receipt) => receipt.status === 'accepted',
      )
      expect(startReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'admitted',
        operation: 'start',
        requestId: 'req-matrix-start',
      })
      expect(startReceipt.runId).toMatch(/^run-/u)
      const startedRun = await readAuthenticatedRun(workspace, startReceipt.runId ?? '', auth)
      expect(startedRun?.definition.id).toBe(START_ID)
      const rawStart = JSON.parse(
        await readFile(runPath(workspace, startedRun?.id ?? ''), 'utf8'),
      ) as { readonly signature?: unknown }
      expect(rawStart.signature).toMatch(/^[a-f0-9]{64}$/u)
      const cancelReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-matrix-cancel',
        (receipt) => receipt.status === 'accepted',
      )
      expect(cancelReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'cancelled',
        operation: 'cancel',
        requestId: 'req-matrix-cancel',
        runId: cancelSeed.id,
      })
      expect((await readAuthenticatedRun(workspace, cancelSeed.id, auth))?.status).toBe('cancelled')
      const resumeReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-matrix-resume',
        (receipt) => receipt.status === 'accepted',
      )
      expect(resumeReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'admitted',
        operation: 'resume',
        requestId: 'req-matrix-resume',
        runId: resumeSeed.id,
      })
      expect(await readAuthenticatedRun(workspace, resumeSeed.id, auth)).toBeDefined()
      const startedObserved = observations.runs.filter(
        (entry) =>
          entry.run.definition.id === START_ID &&
          entry.run.id !== resumeSeed.id &&
          entry.run.id !== cancelSeed.id,
      )
      expect(startedObserved).toHaveLength(1)
      expect(startedObserved[0]?.run.id).toBe(startReceipt.runId)
      const afterRelease = await driveWatchTrigger(host, 'matrix-held-trigger', 'held-trigger.md')
      expect(afterRelease.decision).toEqual({ kind: 'continue' })
      expect(afterRelease.nextCalled).toBe(true)
      expect(observations.runs.filter(isWatchRun)).toHaveLength(watchRunsBefore + 1)
      expect(observations.journals.filter(isWatchCreated)).toHaveLength(watchJournalsBefore + 1)

      releaseGit.resolve()
      gitGateOpen.value = false
      releaseJournal.resolve()
      releaseHistory.resolve()
      releaseSnapshot.resolve()
      const prepared = await preparedPromise
      expect(prepared.history).toEqual({ verified: true, revision: 'revision-matrix-1' })
      expect(prepared.inputs.completeness).toBe(true)
      expect(prepared.context.files['tracked.txt']).toBeDefined()
      expect(prepared.context.evidence['evidence-1']).toBeDefined()
      expect(prepared.snapshot.key).toMatch(/^[a-f0-9]{64}$/u)
      expect(prepared.snapshot.manifest.files.map((file) => file.path)).toEqual(['tracked.txt'])
      expect(prepared.snapshotKey).toMatch(/^[a-f0-9]{64}$/u)
      expect(snapshotCache.stats.builds).toBe(1)
      await expect(
        snapshotCache.verifyManifest(prepared.snapshot.directory, prepared.snapshot.manifest),
      ).resolves.toEqual(prepared.snapshot.manifest)
      await slowJournal.flush()
      expect(journalApplied).toEqual(['evt-slow-journal'])
      expect((await slowJournal.journal.records()).map((record) => record.event.eventId)).toEqual([
        'evt-slow-journal',
      ])
      expect(isInsideRoot(root, snapshotCache.cacheDir)).toBe(true)
    } finally {
      releaseGit.resolve()
      releaseJournal.resolve()
      releaseHistory.resolve()
      releaseSnapshot.resolve()
      if (releaseLock !== undefined) await releaseLock().catch(() => undefined)
      if (holding) holding = false
      preparation.dispose()
      await slowJournal.dispose().catch(() => undefined)
      await waiterOutcome?.catch(() => undefined)
    }
  })

  it('keeps mutation receipts immediate while a real run lock holds background cancel admission', async () => {
    const { workspace } = await isolatedFixture()
    await makeGitWorkspace(workspace)
    const auth = isolatedAuth()
    const cancelSeed = createRun({
      id: 'run-matrix-run-lock-cancel',
      definition: START_ID,
      trigger: 'turn.stopping',
      session: SESSION_ID,
      workspace,
      context: { name: 'run-lock-cancel-seed' },
      steps: ['requirements'],
      now: BASE_TIME,
    })
    expect(await writeRun(workspace, cancelSeed, auth)).toBe(true)
    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { maxRuns: 100 }, observations.observers)
    await runWatchTrigger(host, observations, 'run-lock-warmup', 'run-lock-warmup.md')
    const tool = host.tools.get('workflows')
    if (tool === undefined) throw new Error('workflows tool is not registered')
    const releaseLock = await acquireFileLock(workspace, `run-${cancelSeed.id}`, {
      timeoutMs: 5_000,
      pollMs: 5,
    })
    let holding = true
    try {
      const spanStart = observations.spans.length
      const startedAt = performance.now()
      const response = await tool.execute(
        { action: 'cancel', runId: cancelSeed.id, requestId: 'req-run-lock-cancel' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      const receiptMs = performance.now() - startedAt
      expect(receiptMs).toBeLessThan(1_000)
      expect(JSON.parse(response.text)).toMatchObject({
        ok: true,
        requestId: 'req-run-lock-cancel',
        operation: 'cancel',
        status: 'submitted',
        durable: false,
        phase: 'queued',
      })
      const mutationSpan = observations.spans
        .slice(spanStart)
        .find((span) => span.handler === 'workflows.mutation')
      expect(mutationSpan?.budgetMs).toBe(20)
      expect(mutationSpan?.exceeded).toBe(
        (mutationSpan?.ownWorkMs ?? 0) > (mutationSpan?.budgetMs ?? 0),
      )
      expect(mutationSpan?.ownWorkMs ?? 0).toBeLessThanOrEqual(250)
      await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, 120))
      expect((await readAuthenticatedRun(workspace, cancelSeed.id, auth))?.status).not.toBe(
        'cancelled',
      )
      expect(
        mutationReceiptService(host).receipt(
          { workspace, session: SESSION_ID },
          'req-run-lock-cancel',
        )?.status,
      ).toBe('submitted')
      holding = false
      await releaseLock()
      const cancelReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-run-lock-cancel',
        (receipt) => receipt.status === 'accepted',
      )
      expect(cancelReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'cancelled',
        operation: 'cancel',
        requestId: 'req-run-lock-cancel',
        runId: cancelSeed.id,
      })
      expect((await readAuthenticatedRun(workspace, cancelSeed.id, auth))?.status).toBe('cancelled')
    } finally {
      if (holding) await releaseLock().catch(() => undefined)
    }
  })

  it('simulates 60s and 10min held locks on a fake clock and fences a stale lease owner', async () => {
    const { root } = await isolatedFixture()
    let fakeNow = 1_000
    const scheduler = new RuntimeScheduler({ maxHeavy: 1, now: () => fakeNow })
    const order: string[] = []
    const blockerGate = deferred<void>()
    const blocker = scheduler.submit({
      id: 'p4-lock-holder',
      priority: PRIORITY.reconciliationOrRetention,
      workspaceId: 'workspace-matrix',
      run: async () => {
        order.push('lock-holder')
        await blockerGate.promise
      },
    })
    if (!blocker.ok) throw new Error(`blocker rejected: ${blocker.reason}`)
    const light = scheduler.submit({
      id: 'p0-light',
      priority: PRIORITY.requiredEvent,
      workspaceId: 'workspace-matrix',
      heavy: false,
      run: () => {
        order.push('light-p0')
      },
    })
    if (!light.ok) throw new Error(`light rejected: ${light.reason}`)
    const queuedSpecs = [
      ['stale-lock-retry', PRIORITY.reconciliationOrRetention],
      ['snapshot-refresh', PRIORITY.snapshotOrDigest],
      ['admission', PRIORITY.admissionOrPublish],
      ['gate-cancel', PRIORITY.gateOrCancel],
      ['required-persist', PRIORITY.requiredEvent],
    ] as const
    const queued = queuedSpecs.map(([id, priority]) => {
      const result = scheduler.submit({
        id,
        priority,
        workspaceId: 'workspace-matrix',
        run: () => {
          order.push(id)
        },
      })
      if (!result.ok) throw new Error(`${id} rejected: ${result.reason}`)
      return result
    })
    await light.promise
    for (const step of [60_000, 540_000]) {
      fakeNow += step
      expect(order).toEqual(['lock-holder', 'light-p0'])
      expect(scheduler.stats().waitByPriority[PRIORITY.reconciliationOrRetention].maxMs).toBe(0)
    }
    blockerGate.resolve()
    await Promise.all([blocker.promise, ...queued.map((entry) => entry.promise)])
    expect(order).toEqual([
      'lock-holder',
      'light-p0',
      'required-persist',
      'gate-cancel',
      'admission',
      'snapshot-refresh',
      'stale-lock-retry',
    ])
    expect(scheduler.stats().waitByPriority[PRIORITY.reconciliationOrRetention].maxMs).toBe(600_000)
    expect(scheduler.stats().waitByPriority[PRIORITY.requiredEvent].maxMs).toBe(600_000)

    const leaseDir = join(root, 'leases')
    let leaseClock = 1_000
    const ownerA = new LeaseManager(leaseDir, 'owner-a', {
      ttlMs: 60_000,
      now: () => leaseClock,
    })
    const ownerB = new LeaseManager(leaseDir, 'owner-b', {
      ttlMs: 60_000,
      now: () => leaseClock,
    })
    const leaseA = await ownerA.acquire()
    if (leaseA === undefined) throw new Error('expected owner-a lease')
    expect(leaseA.epoch).toBe(1)
    leaseClock += 59_999
    expect(await ownerA.withFence(leaseA, () => 'valid-before-expiry')).toBe('valid-before-expiry')
    leaseClock += 540_001
    let staleMutated = false
    await expect(
      ownerA.withFence(leaseA, () => {
        staleMutated = true
      }),
    ).rejects.toBeInstanceOf(LeaseFenceError)
    expect(staleMutated).toBe(false)
    const leaseB = await ownerB.acquire()
    expect(leaseB).toMatchObject({ ownerId: 'owner-b', epoch: 2 })
    await expect(
      ownerA.withFence(leaseA, () => {
        staleMutated = true
      }),
    ).rejects.toBeInstanceOf(LeaseFenceError)
    expect(staleMutated).toBe(false)
    if (leaseB !== undefined) expect(await ownerB.release(leaseB)).toBe(true)

    const busyDir = join(root, 'leases-busy')
    const holder = new LeaseManager(busyDir, 'owner-busy', {
      ttlMs: 600_000,
      now: () => leaseClock,
      lockWaitMs: 0,
    })
    const contender = new LeaseManager(busyDir, 'owner-busy', {
      ttlMs: 600_000,
      now: () => leaseClock,
      lockWaitMs: 0,
    })
    const heldLease = await holder.acquire()
    if (heldLease === undefined) throw new Error('expected busy lock holder lease')
    const entered = deferred<void>()
    const holdGate = deferred<void>()
    const holding = holder.withFence(heldLease, async () => {
      entered.resolve()
      await holdGate.promise
      return 'committed'
    })
    await entered.promise
    let contenderMutated = false
    const busy = await contender
      .withFence(heldLease, () => {
        contenderMutated = true
      })
      .catch((error: unknown) => error)
    expect(busy).toBeInstanceOf(LeaseBusyError)
    expect((busy as LeaseBusyError).retryable).toBe(true)
    expect(contenderMutated).toBe(false)
    holdGate.resolve()
    expect(await holding).toBe('committed')
  })
})

describe('host Stop, crash/restart and corrupt evidence', () => {
  it('denies a stopped call, restarts a crashed host without duplicating a tool trigger, and refuses tampered signed runs and snapshots', async () => {
    const { root, workspace } = await isolatedFixture()
    await makeGitWorkspace(workspace)
    const auth = isolatedAuth()
    const observationsA = observeLifecycle()
    const hostA = fakeHost(workspace)
    apply(hostA.ctx as never, { maxRuns: 100 }, observationsA.observers)

    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
    let holding = true
    try {
      const controller = new AbortController()
      controller.abort()
      const startedAt = performance.now()
      const stopped = await hostA.emit(
        'tools/pre-execute',
        {
          agent: hostA.agent,
          callId: 'matrix-stopped',
          name: 'glob',
          arguments: { pattern: '**/stopped.md' },
          signal: controller.signal,
        },
        async () => ({ kind: 'continue' }),
      )
      expect(performance.now() - startedAt).toBeLessThan(2_000)
      expect(stopped).toMatchObject({ kind: 'deny' })
      expect(holding).toBe(true)
    } finally {
      holding = false
      await release()
    }

    await runWatchTrigger(hostA, observationsA, 'matrix-tool-1', 'tool-1.md')
    const firstRunId = observationsA.runs.find(isWatchRun)?.run.id
    expect(firstRunId).toBeDefined()
    const hostARecordCount = observationsA.journals.filter(isWatchCreated).length
    expect(hostARecordCount).toBe(1)
    hostA.dispose()

    const observationsB = observeLifecycle()
    const hostB = fakeHost(workspace)
    apply(hostB.ctx as never, { maxRuns: 100 }, observationsB.observers)
    const signal = new AbortController().signal
    await hostB.emit(
      'agent/pre-step',
      {
        agent: hostB.agent,
        turn: 2,
        step: 1,
        messages: [],
        signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => ({ kind: 'continue' }),
    )
    const duplicate = await driveWatchTrigger(hostB, 'matrix-tool-1', 'tool-1.md')
    expect(duplicate.decision).toEqual({ kind: 'continue' })
    expect(duplicate.nextCalled).toBe(true)
    await runWatchTrigger(hostB, observationsB, 'matrix-tool-2', 'tool-2.md')
    await waitFor(
      async () => (await listAuthenticatedRunsReporting(workspace, auth)).runs.length === 2,
      'two distinct watch runs after host restart',
    )
    const persisted = (await listAuthenticatedRunsReporting(workspace, auth)).runs
    expect(new Set(persisted.map((run) => run.id)).size).toBe(2)
    expect(persisted.filter((run) => run.id === firstRunId)).toHaveLength(1)
    for (const run of persisted) {
      expect(await readAuthenticatedRun(workspace, run.id, auth)).toEqual(run)
    }
    hostB.dispose()

    const corruptWorkspace = join(root, 'corrupt-workspace')
    await mkdir(corruptWorkspace, { recursive: true })
    const makeRun = async (id: string, now: number): Promise<WorkflowRun> => {
      const base = createRun({
        id,
        definition: 'task-review',
        trigger: 'turn.stopping',
        session: 'session-corrupt',
        workspace: corruptWorkspace,
        context: { name: id },
        steps: ['review'],
        now,
      })
      const settled = settleStep(base, 'review', 'done', {
        at: now + 1,
        evidence: {
          kind: 'record',
          path: `.dsh/workflows/records/task-review/${id}/review.json`,
          digest: 'd'.repeat(64),
        },
      })
      expect(await writeRun(corruptWorkspace, settled, auth)).toBe(true)
      return settled
    }
    const validRun = await makeRun('run-valid', BASE_TIME)
    const tamperedRun = await makeRun('run-tampered', BASE_TIME + 10)
    let verifications = 0
    const verify = (): Promise<{
      readonly runs: WorkflowRun[]
      readonly complete: boolean
      readonly revision?: string
    }> =>
      listAuthenticatedRunsReporting(corruptWorkspace, auth, {
        onFullVerification: () => {
          verifications += 1
        },
      })
    const initial = await verify()
    expect(initial.runs).toHaveLength(2)
    expect(verifications).toBe(1)
    const raw = await readFile(runPath(corruptWorkspace, tamperedRun.id), 'utf8')
    const forged = raw.replace('"state": "done"', '"state": "failed"')
    expect(forged).not.toBe(raw)
    await writeFile(runPath(corruptWorkspace, tamperedRun.id), forged, 'utf8')
    expect(await readAuthenticatedRun(corruptWorkspace, tamperedRun.id, auth)).toBeUndefined()
    expect(await readAuthenticatedRun(corruptWorkspace, validRun.id, auth)).toEqual(validRun)
    const afterTamper = await verify()
    expect(afterTamper.runs.map((run) => run.id)).toEqual([validRun.id])
    expect(verifications).toBeGreaterThanOrEqual(2)
    const beforeSnapshotTamper = verifications
    const snapshotFile = verifiedSnapshotPath(corruptWorkspace)
    const snapshot = JSON.parse(await readFile(snapshotFile, 'utf8')) as {
      readonly signature: string
    }
    await writeFile(
      snapshotFile,
      `${JSON.stringify({ ...snapshot, signature: 'f'.repeat(64) })}\n`,
      'utf8',
    )
    const afterSnapshotTamper = await verify()
    expect(verifications).toBeGreaterThan(beforeSnapshotTamper)
    expect(afterSnapshotTamper.complete).toBe(true)
    expect(afterSnapshotTamper.runs.map((run) => run.id)).toEqual([validRun.id])
    const wrongAuth = HostAuth.fromKey(Buffer.alloc(32, 0x44))
    expect((await listAuthenticatedRunsReporting(corruptWorkspace, wrongAuth)).runs).toEqual([])

    const stopStarted = deferred<void>()
    const releaseStop = deferred<void>()
    const stoppingPrep = new HostReviewPreparation<{ readonly token: string }>()
    const stoppedPrep = stoppingPrep.prepare({
      workspace,
      scopeId: 'review:stop-boundary',
      inputDigest: 'input-stop-1',
      reviewScope: 'review-stop',
      changeDigest: 'c'.repeat(64),
      worktree: workspace,
      runGit: defaultGit,
      verifyHistory: async () => {
        stopStarted.resolve()
        await releaseStop.promise
        return { verified: true, revision: 'revision-stop' }
      },
      prepareSnapshotInputs: () => ({ token: 'stale-after-stop' }),
      verifyFreshness: () => true,
    })
    void stoppedPrep.catch(() => undefined)
    await stopStarted.promise
    stoppingPrep.dispose()
    releaseStop.resolve()
    await expect(stoppedPrep).rejects.toMatchObject({ name: 'AbortError' })

    let restartSnapshotCalls = 0
    const restartedPrep = new HostReviewPreparation<{ readonly token: string }>()
    try {
      const prepared = await restartedPrep.prepare({
        workspace,
        scopeId: 'review:stop-boundary',
        inputDigest: 'input-stop-2',
        reviewScope: 'review-stop',
        changeDigest: 'c'.repeat(64),
        worktree: workspace,
        runGit: defaultGit,
        verifyHistory: () => ({ verified: true, revision: 'revision-restart' }),
        prepareSnapshotInputs: () => {
          restartSnapshotCalls += 1
          return { token: 'fresh-after-restart' }
        },
        verifyFreshness: () => true,
      })
      expect(prepared.history).toEqual({ verified: true, revision: 'revision-restart' })
      expect(prepared.snapshot).toEqual({ token: 'fresh-after-restart' })
      expect(restartSnapshotCalls).toBe(1)
    } finally {
      restartedPrep.dispose()
    }
  })
})
