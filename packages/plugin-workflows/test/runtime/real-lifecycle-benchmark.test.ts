import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acquireFileLock } from '../../src/host/admission-lock.ts'
import { validateDefinition } from '../../src/host/definitions.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply, type WorkflowsObservers } from '../../src/host/index.ts'
import type { JournalRecord, TriggerEvaluationRecord } from '../../src/host/journal.ts'
import { definitionsRegistry } from '../../src/host/registry.ts'
import {
  createRun,
  listAuthenticatedRuns,
  listAuthenticatedRunsReporting,
  readAuthenticatedRun,
  runPath,
  setRunStatus,
  type WorkflowRun,
  writeRun,
} from '../../src/host/runs.ts'
import type { HandlerSpan } from '../../src/host/runtime/contracts.ts'
import {
  ExecutionMetrics,
  evaluateSlo,
  PERFORMANCE_INTEGRITY_COUNTERS,
  type PerformanceIntegrityCounter,
} from '../../src/host/runtime/execution-metrics.ts'
import { RuntimeJournal } from '../../src/host/runtime/journal.ts'
import {
  INCIDENT_FILE_COUNT,
  INCIDENT_LOGICAL_BYTES,
  INCIDENT_LOGICAL_MEGABYTES,
  incidentTreeFixture,
  isIsolatedTempWorkspace,
  type LiveProfileFingerprint,
  LOAD_PROCESSES,
  LOAD_SESSIONS,
  liveProfileFingerprint,
  RUN_FIXTURE_SIZES,
  realEventLoopLagFailures,
  realHandlerSpanFailures,
  startEventLoopLagProbe,
  summarizeHandlerSpans,
} from './performance-harness.ts'

/**
 * Real lifecycle benchmark: the actual plugin host `apply`, DSH handlers,
 * HostAuth HMAC signing, run-store writes, admission file lock and plugin
 * journal. Only the incident tree shape and large run counts are synthetic
 * metadata from the deterministic harness; this file materializes a small
 * signed run workload instead of 5,901 files or 2,149/10,000 runs.
 */

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const DEFINITION_ID = 'real-lifecycle-benchmark'
const ACCEPTANCE_START_DEFINITION_ID = 'real-lifecycle-acceptance-start'
const SESSION_ID = 'session-1'
const LIFECYCLE_WORKFLOW_TYPE = 'lifecycle-watch'
const BENCHMARK_SAMPLES = 20
const MATERIALIZED_RUNS = 12
const TEMP_DIRECTORIES: string[] = []
const HOSTS: Array<{ dispose(): void }> = []
const DEFINITION_CLEANUPS: Array<() => void> = []
const WATERFALL_EVENTS = new Set(['agent/pre-step', 'tools/pre-execute', 'tools/execute'])
let previousDshHome: string | undefined
let previousHostKey: string | undefined
let liveBefore: LiveProfileFingerprint | undefined

beforeEach(async () => {
  previousDshHome = process.env.DSH_HOME
  previousHostKey = process.env.DSH_WORKFLOWS_HOST_KEY
  liveBefore = await liveProfileFingerprint()
  const root = await mkdtemp(join(tmpdir(), 'workflows-real-benchmark-home-'))
  if (!isIsolatedTempWorkspace(root)) {
    await rm(root, { recursive: true, force: true })
    throw new Error('benchmark DSH_HOME escaped the isolated temp directory')
  }
  TEMP_DIRECTORIES.push(root)
  const home = join(root, 'dsh-home')
  await mkdir(home, { recursive: true })
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
})

afterEach(async () => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  if (previousHostKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
  else process.env.DSH_WORKFLOWS_HOST_KEY = previousHostKey
  for (const host of HOSTS.splice(0)) host.dispose()
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
  expect(await liveProfileFingerprint()).toEqual(liveBefore)
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-real-benchmark-'))
  if (!isIsolatedTempWorkspace(directory)) {
    await rm(directory, { recursive: true, force: true })
    throw new Error('benchmark workspace escaped the isolated temp directory')
  }
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function registerLifecycleDefinition(): void {
  const definition = validateDefinition({
    v: 1,
    id: DEFINITION_ID,
    name: 'Real lifecycle benchmark watch',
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
  const unregister = definitionsRegistry.register({
    source: 'real-lifecycle-benchmark-test',
    definitions: [definition],
  })
  DEFINITION_CLEANUPS.push(unregister)
}

function registerAcceptanceStartDefinition(): void {
  const definition = validateDefinition({
    v: 1,
    id: ACCEPTANCE_START_DEFINITION_ID,
    name: 'Real host acceptance start',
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
  })
  const unregister = definitionsRegistry.register({
    source: 'real-lifecycle-benchmark-acceptance-test',
    definitions: [definition],
  })
  DEFINITION_CLEANUPS.push(unregister)
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const tools = new Map<
    string,
    { execute: (args: unknown, exec: unknown) => Promise<{ text: string }> }
  >()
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
  const agent = {
    id: SESSION_ID,
    status: 'idle',
    session: { id: SESSION_ID, header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: (name: string, listener: Listener) => add(name, listener) },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const ctx = {
    systemPrompt: { context: () => () => {} },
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
          register: (definition: {
            name: string
            execute: (args: unknown, exec: unknown) => Promise<{ text: string }>
          }) => {
            tools.set(definition.name, definition)
            return () => {
              tools.delete(definition.name)
            }
          },
        }
      }
      if (name === 'commands') return { register: () => () => {} }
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
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // Disposal is best-effort in the fake host.
      }
    }
  }
  const host = { ctx, agent, tools, listeners, emit, dispose }
  HOSTS.push(host)
  return host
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

interface LifecycleObservations {
  readonly runs: ObservedRun[]
  readonly journals: ObservedJournal[]
  readonly spans: HandlerSpan[]
  readonly observers: WorkflowsObservers
}

function observeLifecycle(): LifecycleObservations {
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

function isLifecycleCreated(entry: ObservedJournal): boolean {
  return entry.evaluations.some(
    (row) => row.id === `definition:${DEFINITION_ID}` && row.reason === 'run-created',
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

interface LifecycleDriver {
  readonly emit: (name: string, ...args: unknown[]) => Promise<unknown>
  readonly agent: unknown
}

interface LifecycleResult {
  readonly callId: string
  readonly requestedAt: number
  readonly actionableAt: number
  readonly attempts: number
  readonly decision: unknown
  readonly nextCalled: boolean
  readonly runs: readonly ObservedRun[]
  readonly journals: readonly ObservedJournal[]
}

async function driveLifecycle(
  host: LifecycleDriver,
  observations: LifecycleObservations,
  callId: string,
  path: string,
): Promise<LifecycleResult> {
  const requestedAt = performance.now()
  const runStart = observations.runs.length
  const journalStart = observations.journals.length
  let attempts = 0
  let nextCalled = false
  let decision: unknown
  for (;;) {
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
    if (!transientReason(decision)) break
    if (attempts >= 500) throw new Error(`lifecycle stayed transient: ${JSON.stringify(decision)}`)
    const recorded = observations.journals
      .slice(journalStart)
      .some((entry) => isLifecycleCreated(entry))
    await new Promise((resolve) => setTimeout(resolve, recorded ? 0 : 2))
  }
  const actionableAt = performance.now()
  return {
    callId,
    requestedAt,
    actionableAt,
    attempts,
    decision,
    nextCalled,
    runs: observations.runs
      .slice(runStart)
      .filter((entry) => entry.run.definition.id === DEFINITION_ID),
    journals: observations.journals
      .slice(journalStart)
      .filter((entry) => isLifecycleCreated(entry)),
  }
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

interface MutationReceiptView {
  readonly status?: string
  readonly durable?: boolean
  readonly phase?: string
  readonly runId?: string
  readonly operation?: string
  readonly requestId?: string
}

async function waitForMutationReceipt(
  host: ReturnType<typeof fakeHost>,
  workspace: string,
  requestId: string,
  predicate: (receipt: MutationReceiptView) => boolean,
  timeoutMs = 20_000,
): Promise<MutationReceiptView> {
  const service = host.ctx.get('workflowsMutationReceipts') as
    | {
        receipt(
          scope: { readonly workspace: string; readonly session: string },
          id: string,
        ): MutationReceiptView | undefined
      }
    | undefined
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const receipt = service?.receipt({ workspace, session: SESSION_ID }, requestId)
    if (receipt !== undefined && predicate(receipt)) return receipt
    if (Date.now() > deadline) {
      throw new Error(
        `mutation ${requestId} did not reach its expected receipt: ${JSON.stringify(receipt)}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('real Workflows lifecycle benchmark', () => {
  it('measures actual plugin host trigger-to-actionable-result and integrity', async () => {
    registerLifecycleDefinition()
    const workspace = await tempWorkspace()
    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { maxRuns: 100 }, observations.observers)

    const warmup = await driveLifecycle(host, observations, 'bench-warmup', 'benchmark-warmup.md')
    expect(warmup.decision).toEqual({ kind: 'continue' })
    expect(warmup.nextCalled).toBe(true)
    expect(warmup.runs).toHaveLength(1)
    expect(warmup.journals).toHaveLength(1)

    const metrics = new ExecutionMetrics()
    const samples: LifecycleResult[] = []
    const lagProbe = startEventLoopLagProbe()
    for (let index = 0; index < BENCHMARK_SAMPLES; index += 1) {
      const sample = await driveLifecycle(
        host,
        observations,
        `bench-call-${String(index)}`,
        `benchmark-${String(index)}.md`,
      )
      expect(sample.decision).toEqual({ kind: 'continue' })
      expect(sample.nextCalled).toBe(true)
      expect(sample.attempts).toBeGreaterThan(0)
      expect(sample.runs).toHaveLength(1)
      expect(sample.journals).toHaveLength(1)
      const run = sample.runs[0]?.run
      expect(run).toBeDefined()
      if (run === undefined) continue
      const journalRow = sample.journals[0]?.evaluations.find(
        (row) => row.id === `definition:${DEFINITION_ID}` && row.reason === 'run-created',
      )
      expect(journalRow?.runId).toBe(run.id)
      expect(sample.actionableAt).toBeGreaterThan(sample.requestedAt)
      const persistedAt = sample.runs[0]?.at ?? 0
      const journaledAt = sample.journals[0]?.at ?? 0
      expect(persistedAt).toBeGreaterThanOrEqual(sample.requestedAt)
      expect(persistedAt).toBeLessThanOrEqual(sample.actionableAt)
      expect(journaledAt).toBeGreaterThanOrEqual(sample.requestedAt)
      expect(journaledAt).toBeLessThanOrEqual(sample.actionableAt)
      metrics.beginRun({
        runId: run.id,
        workflowType: LIFECYCLE_WORKFLOW_TYPE,
        workload: 'warm',
        sessionId: SESSION_ID,
        requestId: sample.callId,
        processId: process.pid,
        blocksSdlc: true,
        at: sample.requestedAt,
      })
      metrics.mark(run.id, 'nextStep', sample.actionableAt)
      samples.push(sample)
    }
    const eventLoopLag = lagProbe.stop()
    expect(samples).toHaveLength(BENCHMARK_SAMPLES)
    expect(realEventLoopLagFailures(eventLoopLag)).toEqual([])

    const report = metrics.report()
    const evaluation = evaluateSlo(report)
    const fullRun = evaluation.checks.find(
      (check) => check.id === `full-run.${LIFECYCLE_WORKFLOW_TYPE}`,
    )
    const overhead = evaluation.checks.find((check) => check.id === 'engine.engineOverheadMs.warm')
    expect(report.completedRuns).toBe(BENCHMARK_SAMPLES)
    expect(report.runs.map((run) => run.runId)).toEqual(
      samples.map((sample) => sample.runs[0]?.run.id),
    )
    for (const sample of samples) {
      const runId = sample.runs[0]?.run.id ?? ''
      const recordedRun = report.runs.find((run) => run.runId === runId)
      expect(recordedRun?.requestAt).toBe(sample.requestedAt)
      expect(recordedRun?.triggerToActionableResultMs).toBe(
        roundMs(sample.actionableAt - sample.requestedAt),
      )
    }
    expect(fullRun).toMatchObject({
      pass: true,
      budgetSource: 'generic',
      observed: { count: BENCHMARK_SAMPLES },
    })
    expect(fullRun?.observed.p95Ms).toBe(report.triggerToActionableResult.p95Ms)
    expect(fullRun?.observed.p95Ms).toBeLessThanOrEqual(fullRun?.budget.p95Ms ?? 0)
    expect(overhead?.pass).toBe(true)
    expect(evaluation.pass).toBe(true)
    expect(evaluation.failureMessages).toEqual([])

    const auth = await HostAuth.load()
    expect(auth.authority()).toMatch(/^[a-f0-9]{64}$/u)
    const journalFile = join(workspace, '.dsh', 'workflows', 'events', `${SESSION_ID}.jsonl`)
    const journalRecords = (await readFile(journalFile, 'utf8'))
      .trim()
      .split('\n')
      .filter((line) => line !== '')
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly triggers?: readonly {
              readonly id?: unknown
              readonly reason?: unknown
              readonly runId?: unknown
            }[]
          },
      )
    const createdRows = journalRecords
      .flatMap((record) => record.triggers ?? [])
      .filter((row) => row.id === `definition:${DEFINITION_ID}` && row.reason === 'run-created')
    const durableCreatedIds = createdRows
      .map((row) => row.runId)
      .filter((runId): runId is string => typeof runId === 'string')
    const expectedIds = [
      warmup.runs[0]?.run.id,
      ...samples.map((sample) => sample.runs[0]?.run.id),
    ].filter((id): id is string => typeof id === 'string')
    expect(expectedIds).toHaveLength(BENCHMARK_SAMPLES + 1)
    const runFiles = (await readdir(join(workspace, '.dsh', 'workflows', 'runs'))).filter((name) =>
      name.endsWith('.json'),
    )
    expect(runFiles).toHaveLength(expectedIds.length)
    const authenticated = new Map<string, WorkflowRun>()
    for (const id of expectedIds) {
      const verified = await readAuthenticatedRun(workspace, id, auth)
      expect(verified?.id).toBe(id)
      if (verified !== undefined) authenticated.set(id, verified)
      const raw = JSON.parse(await readFile(runPath(workspace, id), 'utf8')) as {
        readonly signature?: unknown
      }
      expect(raw.signature).toMatch(/^[a-f0-9]{64}$/u)
    }
    const observedForDefinition = observations.runs.filter(
      (entry) => entry.run.definition.id === DEFINITION_ID,
    )
    const integrity: Record<PerformanceIntegrityCounter, number> = {
      missingTriggers: expectedIds.filter(
        (id) => !durableCreatedIds.includes(id) || !authenticated.has(id),
      ).length,
      duplicateTriggers:
        Math.max(0, createdRows.length - new Set(durableCreatedIds).size) +
        Math.max(0, runFiles.length - expectedIds.length) +
        Math.max(
          0,
          observedForDefinition.length -
            new Set(observedForDefinition.map((entry) => entry.run.id)).size,
        ),
      partialSnapshots: [...authenticated.values()].filter((run) =>
        run.steps.some(
          (step) =>
            (step.reviewMode !== undefined || step.phases !== undefined) &&
            step.phases?.snapshotPreparedAt === undefined,
        ),
      ).length,
      lostEvidence: createdRows.filter(
        (row) => typeof row.runId !== 'string' || !authenticated.has(row.runId),
      ).length,
      weakenedReviews: [...authenticated.values()].filter((run) =>
        run.steps.some((step) => step.state === 'done' && step.evidence === undefined),
      ).length,
    }
    expect(createdRows).toHaveLength(expectedIds.length)
    for (const counter of PERFORMANCE_INTEGRITY_COUNTERS) expect(integrity[counter]).toBe(0)

    expect(observations.spans.length).toBeGreaterThan(0)
    expect(observations.spans.some((span) => span.handler === 'tools/pre-execute')).toBe(true)
    expect(observations.spans.some((span) => span.handler === 'gate.lookup')).toBe(true)
    for (const span of observations.spans) {
      expect(Number.isFinite(span.ownWorkMs)).toBe(true)
      expect(span.ownWorkMs).toBeGreaterThanOrEqual(0)
      expect(span.exceeded).toBe(span.ownWorkMs > span.budgetMs)
    }
    const handlerSummary = summarizeHandlerSpans(observations.spans)
    expect(handlerSummary.map((entry) => entry.handler)).toEqual(
      expect.arrayContaining(['tools/pre-execute', 'gate.lookup']),
    )
    for (const entry of handlerSummary) {
      expect(entry.ownWorkMs.median).toBeLessThanOrEqual(entry.ownWorkMs.p95)
      expect(entry.ownWorkMs.p95).toBeLessThanOrEqual(entry.ownWorkMs.p99)
      expect(entry.ownWorkMs.p99).toBeLessThanOrEqual(entry.ownWorkMs.max)
    }
    expect(realHandlerSpanFailures(handlerSummary)).toEqual([])
  })

  it('keeps handlers responsive while a held admission lock delays background lifecycle work', async () => {
    registerLifecycleDefinition()
    const workspace = await tempWorkspace()
    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, {}, observations.observers)
    const warmup = await driveLifecycle(host, observations, 'held-warmup', 'held-warmup.md')
    expect(warmup.runs).toHaveLength(1)

    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    let holding = true
    try {
      const runsBefore = observations.runs.length
      const lifecycleJournalsBefore = observations.journals.filter(isLifecycleCreated).length
      const trigger = {
        callId: 'held-trigger',
        path: 'held-trigger.md',
      }
      const triggerStartedAt = performance.now()
      const first = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: trigger.callId,
          name: 'read',
          arguments: { path: trigger.path },
        },
        async () => ({ kind: 'continue' }),
      )
      expect(transientReason(first)).toBe(true)
      expect(holding).toBe(true)

      const probeSpansStart = observations.spans.length
      const probes: Array<{ readonly elapsedMs: number; readonly holding: boolean }> = []
      const holdUntil = performance.now() + 120
      for (let index = 0; index < 1000; index += 1) {
        const probeStart = performance.now()
        const indexForProbe = index
        const result = await host.emit(
          'tools/pre-execute',
          {
            agent: host.agent,
            callId: `held-probe-${String(indexForProbe)}`,
            name: 'glob',
            arguments: { pattern: `**/held-probe-${String(indexForProbe)}.md` },
          },
          async () => ({ kind: 'continue' }),
        )
        expect(result).toEqual({ kind: 'continue' })
        probes.push({ elapsedMs: performance.now() - probeStart, holding })
        if (performance.now() >= holdUntil) break
      }
      expect(probes.length).toBeGreaterThan(0)
      const statusTool = host.tools.get('workflows')
      expect(statusTool).toBeDefined()
      const status = await statusTool?.execute(
        { action: 'status', runId: warmup.runs[0]?.run.id },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(typeof status?.text).toBe('string')
      expect(holding).toBe(true)
      expect(probes.every((probe) => probe.holding)).toBe(true)

      expect(observations.runs.length).toBe(runsBefore)
      expect(observations.journals.filter(isLifecycleCreated).length).toBe(lifecycleJournalsBefore)
      const stillPending = await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId: trigger.callId,
          name: 'read',
          arguments: { path: trigger.path },
        },
        async () => ({ kind: 'continue' }),
      )
      expect(transientReason(stillPending)).toBe(true)
      expect(observations.runs.length).toBe(runsBefore)

      holding = false
      await release()
      const releasedWall = Date.now()
      let finalDecision: unknown
      let nextCalled = false
      for (let attempts = 0; ; attempts += 1) {
        nextCalled = false
        finalDecision = await host.emit(
          'tools/pre-execute',
          {
            agent: host.agent,
            callId: trigger.callId,
            name: 'read',
            arguments: { path: trigger.path },
          },
          async () => {
            nextCalled = true
            return { kind: 'continue' }
          },
        )
        if (!transientReason(finalDecision)) break
        if (attempts >= 500) throw new Error('held lifecycle did not resume after release')
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      const completedAt = performance.now()
      expect(finalDecision).toEqual({ kind: 'continue' })
      expect(nextCalled).toBe(true)
      const created = observations.runs
        .slice(runsBefore)
        .filter((entry) => entry.run.definition.id === DEFINITION_ID)
      expect(created).toHaveLength(1)
      const run = created[0]?.run
      expect(run).toBeDefined()
      if (run === undefined) return
      expect(run.createdAt).toBeGreaterThanOrEqual(releasedWall)
      const lifecycleJournals = observations.journals
        .slice(lifecycleJournalsBefore)
        .filter(isLifecycleCreated)
      expect(lifecycleJournals).toHaveLength(1)
      expect(
        lifecycleJournals[0]?.evaluations.some(
          (row) =>
            row.id === `definition:${DEFINITION_ID}` &&
            row.reason === 'run-created' &&
            row.runId === run.id,
        ),
      ).toBe(true)
      const auth = await HostAuth.load()
      expect(await readAuthenticatedRun(workspace, run.id, auth)).toMatchObject({ id: run.id })

      const heldSpans = observations.spans.slice(probeSpansStart)
      expect(heldSpans.some((span) => span.handler === 'tools/pre-execute')).toBe(true)
      expect(heldSpans.some((span) => span.handler === 'workflows.status')).toBe(true)
      for (const span of heldSpans) {
        expect(Number.isFinite(span.ownWorkMs)).toBe(true)
        expect(span.ownWorkMs).toBeGreaterThanOrEqual(0)
        expect(span.exceeded).toBe(span.ownWorkMs > span.budgetMs)
      }
      expect(realHandlerSpanFailures(summarizeHandlerSpans(heldSpans))).toEqual([])
      expect(completedAt).toBeGreaterThanOrEqual(triggerStartedAt)
      expect(Math.max(...probes.map((probe) => probe.elapsedMs))).toBeLessThan(2_000)
    } finally {
      if (holding) {
        holding = false
        await release()
      }
    }
  })

  it('keeps the complete real host lifecycle and submitted mutation receipts responsive under a held admission lock', {
    timeout: 300_000,
  }, async () => {
    registerLifecycleDefinition()
    registerAcceptanceStartDefinition()
    const workspace = await tempWorkspace()
    const auth = await HostAuth.load()
    const baseTime = 1_700_000_000_000
    const resumeSeed = setRunStatus(
      createRun({
        id: 'run-acceptance-resume-seed',
        definition: ACCEPTANCE_START_DEFINITION_ID,
        trigger: 'turn.stopping',
        session: SESSION_ID,
        workspace,
        context: { name: 'resume-seed' },
        steps: ['requirements'],
        now: baseTime,
      }),
      'failed',
      baseTime + 1,
      'seeded failure for resume receipt',
    )
    const cancelSeed = createRun({
      id: 'run-acceptance-cancel-seed',
      definition: ACCEPTANCE_START_DEFINITION_ID,
      trigger: 'turn.stopping',
      session: SESSION_ID,
      workspace,
      context: { name: 'cancel-seed' },
      steps: ['requirements'],
      now: baseTime + 2,
    })
    expect(await writeRun(workspace, resumeSeed, auth)).toBe(true)
    expect(await writeRun(workspace, cancelSeed, auth)).toBe(true)
    for (let index = 0; index < 4; index += 1) {
      const filler = setRunStatus(
        createRun({
          id: `run-acceptance-signed-${String(index)}`,
          definition: ACCEPTANCE_START_DEFINITION_ID,
          trigger: 'turn.stopping',
          session: SESSION_ID,
          workspace,
          context: { name: `signed-${String(index)}` },
          steps: ['requirements'],
          now: baseTime + 10 + index,
        }),
        'completed',
        baseTime + 20 + index,
      )
      expect(await writeRun(workspace, filler, auth)).toBe(true)
    }
    const listing = await listAuthenticatedRunsReporting(workspace, auth)
    expect(listing).toMatchObject({ complete: true })
    expect(listing.runs).toHaveLength(6)

    const observations = observeLifecycle()
    const host = fakeHost(workspace)
    apply(host.ctx as never, { maxRuns: 100 }, observations.observers)
    const warmup = await driveLifecycle(
      host,
      observations,
      'acceptance-warmup',
      'acceptance-warmup.md',
    )
    expect(warmup.decision).toEqual({ kind: 'continue' })
    expect(warmup.runs).toHaveLength(1)
    const lifecycleRunsBefore = observations.runs.filter(
      (entry) => entry.run.definition.id === DEFINITION_ID,
    ).length
    const lifecycleJournalsBefore = observations.journals.filter(isLifecycleCreated).length

    const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 10_000, pollMs: 5 })
    let holding = true
    const lagProbe = startEventLoopLagProbe()
    let eventLoopLag: ReturnType<typeof lagProbe.stop> | undefined
    try {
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
            turn: 1,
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
            callId: 'acceptance-trigger',
            name: 'read',
            arguments: { path: 'acceptance-trigger.md' },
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
            callId: 'acceptance-trigger',
            name: 'read',
            arguments: { path: 'acceptance-trigger.md' },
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
            callId: 'acceptance-trigger',
            name: 'read',
            arguments: { path: 'acceptance-trigger.md' },
          },
          { isError: false, content: [{ type: 'text', text: 'ok' }] },
        ),
      )
      const nextPreStep = await timed('agent/pre-step:2', () =>
        host.emit(
          'agent/pre-step',
          {
            agent: host.agent,
            turn: 1,
            step: 2,
            messages: [],
            signal,
            modelSelection: { provider: 'p', model: 'm' },
          },
          async () => ({ kind: 'continue' }),
        ),
      )
      expect(nextPreStep).toEqual({ kind: 'continue' })
      await timed('agent/turn-stopping', () =>
        host.emit('agent/turn-stopping', { agent: host.agent, turn: 1, signal }),
      )

      const tool = host.tools.get('workflows')
      expect(tool).toBeDefined()
      if (tool === undefined) return
      const toolExec = { agent: host.agent, signal: new AbortController().signal }
      const mutationTimings: Array<{ readonly label: string; readonly ms: number }> = []
      const submitMutation = async (
        label: string,
        args: Record<string, unknown>,
        expected: Record<string, unknown>,
      ): Promise<void> => {
        const startedAt = performance.now()
        const response = await tool.execute(args, toolExec)
        const ms = performance.now() - startedAt
        mutationTimings.push({ label, ms })
        expect(ms, `${label} mutation receipt wall time`).toBeLessThan(1_000)
        expect(JSON.parse(response.text)).toMatchObject(expected)
      }
      await submitMutation(
        'start',
        {
          action: 'start',
          definitionId: ACCEPTANCE_START_DEFINITION_ID,
          requestId: 'req-accept-start',
        },
        {
          ok: true,
          requestId: 'req-accept-start',
          operation: 'start',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      await submitMutation(
        'cancel',
        {
          action: 'cancel',
          runId: cancelSeed.id,
          requestId: 'req-accept-cancel',
        },
        {
          ok: true,
          requestId: 'req-accept-cancel',
          operation: 'cancel',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      await submitMutation(
        'resume',
        {
          action: 'resume',
          runId: resumeSeed.id,
          requestId: 'req-accept-resume',
        },
        {
          ok: true,
          requestId: 'req-accept-resume',
          operation: 'resume',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      )
      expect(holding).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 40))
      const mutationService = host.ctx.get('workflowsMutationReceipts') as
        | {
            receipt(
              scope: { readonly workspace: string; readonly session: string },
              id: string,
            ): MutationReceiptView | undefined
          }
        | undefined
      expect(
        mutationService?.receipt({ workspace, session: SESSION_ID }, 'req-accept-start')?.status,
      ).toBe('submitted')
      expect(
        observations.runs.filter((entry) => entry.run.definition.id === DEFINITION_ID),
      ).toHaveLength(lifecycleRunsBefore)
      expect(observations.journals.filter(isLifecycleCreated)).toHaveLength(lifecycleJournalsBefore)
      const lifecycleSpans = observations.spans.slice(spanStart)
      for (const handler of [
        'agent/created',
        'agent/pre-step',
        'tools/pre-execute',
        'tools/execute',
        'tools/result',
        'agent/turn-stopping',
        'workflows.mutation',
      ]) {
        expect(
          lifecycleSpans.some((span) => span.handler === handler),
          handler,
        ).toBe(true)
      }
      for (const span of lifecycleSpans) {
        expect(Number.isFinite(span.ownWorkMs)).toBe(true)
        expect(span.ownWorkMs).toBeGreaterThanOrEqual(0)
        expect(span.exceeded).toBe(span.ownWorkMs > span.budgetMs)
      }
      const handlerSummary = summarizeHandlerSpans(lifecycleSpans)
      expect(handlerSummary.map((entry) => entry.handler)).toEqual(
        expect.arrayContaining([
          'agent/created',
          'agent/pre-step',
          'tools/pre-execute',
          'tools/execute',
          'tools/result',
          'agent/turn-stopping',
          'workflows.mutation',
        ]),
      )
      for (const entry of handlerSummary) {
        expect(entry.count).toBeGreaterThan(0)
        expect(entry.budgetMs).toBeGreaterThan(0)
        expect(Number.isFinite(entry.ownWorkMs.median)).toBe(true)
        expect(entry.ownWorkMs.median).toBeLessThanOrEqual(entry.ownWorkMs.p95)
        expect(entry.ownWorkMs.p95).toBeLessThanOrEqual(entry.ownWorkMs.p99)
        expect(entry.ownWorkMs.p99).toBeLessThanOrEqual(entry.ownWorkMs.max)
        expect(entry.ownWorkMs.max).toBeGreaterThanOrEqual(0)
        expect(entry.exceeded).toBeGreaterThanOrEqual(0)
        expect(entry.exceeded).toBeLessThanOrEqual(entry.count)
      }
      expect(realHandlerSpanFailures(handlerSummary)).toEqual([])
      expect(Math.max(...timings.map((entry) => entry.ms))).toBeLessThan(2_000)
      expect(Math.max(...mutationTimings.map((entry) => entry.ms))).toBeLessThan(1_000)

      holding = false
      await release()
      const releasedAt = performance.now()
      const startReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-accept-start',
        (receipt) => receipt.status === 'accepted',
      )
      expect(startReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'admitted',
        operation: 'start',
        requestId: 'req-accept-start',
      })
      expect(startReceipt.runId).toMatch(/^run-/u)
      const startedRun = await readAuthenticatedRun(workspace, startReceipt.runId ?? '', auth)
      expect(startedRun?.definition.id).toBe(ACCEPTANCE_START_DEFINITION_ID)
      const rawStart = JSON.parse(
        await readFile(runPath(workspace, startedRun?.id ?? ''), 'utf8'),
      ) as {
        readonly signature?: unknown
      }
      expect(rawStart.signature).toMatch(/^[a-f0-9]{64}$/u)
      const cancelReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-accept-cancel',
        (receipt) => receipt.status === 'accepted',
      )
      expect(cancelReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'cancelled',
        operation: 'cancel',
        requestId: 'req-accept-cancel',
        runId: cancelSeed.id,
      })
      expect((await readAuthenticatedRun(workspace, cancelSeed.id, auth))?.status).toBe('cancelled')
      const resumeReceipt = await waitForMutationReceipt(
        host,
        workspace,
        'req-accept-resume',
        (receipt) => receipt.status === 'accepted',
      )
      expect(resumeReceipt).toMatchObject({
        ok: true,
        durable: true,
        phase: 'admitted',
        operation: 'resume',
        requestId: 'req-accept-resume',
        runId: resumeSeed.id,
      })
      expect(await readAuthenticatedRun(workspace, resumeSeed.id, auth)).toBeDefined()

      const deadline = Date.now() + 120_000
      const lifecycleRuns = () =>
        observations.runs.filter((entry) => entry.run.definition.id === DEFINITION_ID)
      while (
        (lifecycleRuns().length < lifecycleRunsBefore + 1 ||
          observations.journals.filter(isLifecycleCreated).length < lifecycleJournalsBefore + 1) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(lifecycleRuns()).toHaveLength(lifecycleRunsBefore + 1)
      expect(observations.journals.filter(isLifecycleCreated)).toHaveLength(
        lifecycleJournalsBefore + 1,
      )
      const heldTriggerRun = lifecycleRuns().at(-1)
      expect(heldTriggerRun?.at).toBeGreaterThanOrEqual(releasedAt)
      expect(new Set(lifecycleRuns().map((entry) => entry.run.id)).size).toBe(
        lifecycleRunsBefore + 1,
      )
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(lifecycleRuns()).toHaveLength(lifecycleRunsBefore + 1)
      expect(observations.journals.filter(isLifecycleCreated)).toHaveLength(
        lifecycleJournalsBefore + 1,
      )
    } finally {
      if (holding) {
        holding = false
        await release()
      }
      eventLoopLag = lagProbe.stop()
    }
    expect(eventLoopLag).toBeDefined()
    if (eventLoopLag !== undefined) expect(realEventLoopLagFailures(eventLoopLag)).toEqual([])
  })

  it('materializes real signed runs for a small workload with incident-shaped metadata', async () => {
    const workspace = await tempWorkspace()
    const auth = await HostAuth.load()
    const definitions = ['task-review', 'lane-review', 'spec-review', 'integration', 'verify']
    const baseTime = 1_700_000_000_000
    const created: WorkflowRun[] = []
    const materializeStartedAt = performance.now()
    for (let index = 0; index < MATERIALIZED_RUNS; index += 1) {
      const requestId = `real-${String(index).padStart(4, '0')}`
      const run = createRun({
        id: `run-${requestId}`,
        definition: definitions[index % definitions.length] ?? 'verify',
        trigger: index % 2 === 0 ? 'turn.stopping' : 'fs.change',
        session: `session-${String((index % 4) + 1)}`,
        workspace,
        context: {
          name: requestId,
          incident: {
            files: INCIDENT_FILE_COUNT,
            logicalBytes: INCIDENT_LOGICAL_BYTES,
            logicalMegabytes: INCIDENT_LOGICAL_MEGABYTES,
            materialized: false,
          },
        },
        steps: ['requirements', 'review'],
        now: baseTime + index,
      })
      expect(await writeRun(workspace, run, auth)).toBe(true)
      created.push(run)
    }
    const materializationMs = performance.now() - materializeStartedAt

    const listing = await listAuthenticatedRunsReporting(workspace, auth)
    expect(listing.complete).toBe(true)
    expect(listing.revision).toBeDefined()
    expect(listing.runs).toHaveLength(MATERIALIZED_RUNS)
    const files = (await readdir(join(workspace, '.dsh', 'workflows', 'runs'))).filter((name) =>
      name.endsWith('.json'),
    )
    expect(files).toHaveLength(MATERIALIZED_RUNS)
    let totalBytes = 0
    for (const run of created) {
      const raw = await readFile(runPath(workspace, run.id), 'utf8')
      totalBytes += Buffer.byteLength(raw, 'utf8')
      const parsed = JSON.parse(raw) as { readonly signature?: unknown }
      expect(parsed.signature).toMatch(/^[a-f0-9]{64}$/u)
      expect(await readAuthenticatedRun(workspace, run.id, auth)).toEqual(run)
    }
    const wrongAuth = HostAuth.fromKey(Buffer.alloc(32, 9))
    const first = created[0]
    const last = created.at(-1)
    expect(first).toBeDefined()
    expect(last).toBeDefined()
    if (first === undefined || last === undefined) return
    expect(await readAuthenticatedRun(workspace, first.id, wrongAuth)).toBeUndefined()
    expect(await listAuthenticatedRuns(workspace, wrongAuth)).toHaveLength(0)

    const original = await readFile(runPath(workspace, last.id), 'utf8')
    const tampered = original.replace('"status": "running"', '"status": "failed"')
    expect(tampered).not.toBe(original)
    await writeFile(runPath(workspace, last.id), tampered, 'utf8')
    expect(await readAuthenticatedRun(workspace, last.id, auth)).toBeUndefined()
    expect((await listAuthenticatedRuns(workspace, auth)).map((run) => run.id)).not.toContain(
      last.id,
    )
    expect(await writeRun(workspace, last, auth)).toBe(true)
    expect(await readAuthenticatedRun(workspace, last.id, auth)).toEqual(last)

    const metadata = {
      schemaVersion: 1,
      real: {
        signedRunCount: created.length,
        verifiedRunCount: listing.runs.length,
        totalBytes,
        signatureAlgorithm: 'HMAC-SHA256',
        materializationMs: roundMs(materializationMs),
      },
      incidentShape: {
        materialized: false,
        largeTree: incidentTreeFixture('large'),
        oneFileTree: incidentTreeFixture('one-file'),
        runSizes: [...RUN_FIXTURE_SIZES],
        sessions: [...LOAD_SESSIONS],
        processes: [...LOAD_PROCESSES],
      },
    }
    const metadataPath = join(workspace, 'benchmark-metadata.json')
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8')
    expect(JSON.parse(await readFile(metadataPath, 'utf8'))).toEqual(metadata)
    expect(metadata.real).toMatchObject({
      signedRunCount: MATERIALIZED_RUNS,
      verifiedRunCount: MATERIALIZED_RUNS,
      signatureAlgorithm: 'HMAC-SHA256',
    })
    expect(metadata.real.totalBytes).toBeGreaterThan(0)
    expect(metadata.incidentShape.largeTree).toMatchObject({
      kind: 'incident-large-tree',
      files: INCIDENT_FILE_COUNT,
      logicalBytes: INCIDENT_LOGICAL_BYTES,
      logicalMegabytes: INCIDENT_LOGICAL_MEGABYTES,
    })
    expect(metadata.incidentShape.oneFileTree.snapshotFiles).toBe(1)
  })

  it('runs scheduler and journal sanity across two concurrent worker processes', async () => {
    const workspace = await tempWorkspace()
    const scriptPath = join(workspace, 'runtime-worker.mjs')
    const libDir = fileURLToPath(new URL('../../lib', import.meta.url))
    const script = [
      'import { readFile, writeFile } from "node:fs/promises"',
      'import { join } from "node:path"',
      'import { pathToFileURL } from "node:url"',
      '',
      'const [, , libDir, areaDir, id, producerId, barrierDir] = process.argv',
      'const importLib = (relative) =>',
      '  import(pathToFileURL(join(libDir, relative)).href)',
      'const { RUNTIME_CONTRACT_VERSION } = await importLib("runtime/contracts.js")',
      'const { RuntimeJournal } = await importLib("runtime/journal.js")',
      'const { RuntimeScheduler } = await importLib("runtime/scheduler.js")',
      '',
      'await writeFile(join(barrierDir, "ready-" + id), process.pid + "\\n")',
      'const peer = id === "0" ? "1" : "0"',
      'const deadline = Date.now() + 10_000',
      'for (;;) {',
      '  try {',
      '    await readFile(join(barrierDir, "ready-" + peer))',
      '    break',
      '  } catch {',
      '    if (Date.now() > deadline) throw new Error("worker " + id + " timed out waiting for peer")',
      '    await new Promise((resolve) => setTimeout(resolve, 5))',
      '  }',
      '}',
      '',
      'const scheduler = new RuntimeScheduler({ maxHeavy: 1 })',
      'const order = []',
      'let releaseBlocker',
      'const blockerGate = new Promise((resolve) => { releaseBlocker = resolve })',
      'const blocker = scheduler.submit({',
      '  id: "blocker-" + id,',
      '  priority: 4,',
      '  workspaceId: "workspace-" + id,',
      '  run: async () => {',
      '    order.push("blocker-start")',
      '    await blockerGate',
      '    order.push("blocker-end")',
      '  },',
      '})',
      'if (!blocker.ok) throw new Error("blocker rejected")',
      'const queued = []',
      'for (const [jobId, priority] of [',
      '  ["priority-3-" + id, 3],',
      '  ["priority-1-" + id, 1],',
      '  ["priority-2-" + id, 2],',
      ']) {',
      '  const result = scheduler.submit({',
      '    id: jobId,',
      '    priority,',
      '    workspaceId: "workspace-" + id,',
      '    run: async () => { order.push(jobId) },',
      '  })',
      '  if (!result.ok) throw new Error("job rejected: " + jobId)',
      '  queued.push(result)',
      '}',
      'const queuedWhileBlocked = scheduler.stats().queued',
      'releaseBlocker()',
      'await Promise.all([blocker.promise, ...queued.map((entry) => entry.promise)])',
      'const schedulerStats = scheduler.stats()',
      'await scheduler.dispose()',
      '',
      'const journal = new RuntimeJournal(areaDir, Buffer.alloc(32, 0x5a))',
      'await journal.open()',
      'const area = "workspace-" + id + "::session-" + id',
      'const appended = []',
      'for (const sequence of [1, 2, 3]) {',
      '  const result = await journal.append({',
      '    v: RUNTIME_CONTRACT_VERSION,',
      '    eventId: "event-" + id + "-" + sequence,',
      '    producerId,',
      '    producerEpoch: 1,',
      '    sequence,',
      '    workspaceId: "workspace-" + id,',
      '    sessionId: "session-" + id,',
      '    kind: "tool/requested",',
      '    observedAt: Date.now(),',
      '    payload: { tool: "read", isWrite: false },',
      '  })',
      '  if (result.status !== "accepted") throw new Error("append not accepted: " + result.status)',
      '  appended.push(result.record.position)',
      '}',
      'for (const sequence of [1, 2, 3]) {',
      '  for (const stage of ["observed", "persisted", "applied", "settled"]) {',
      '    await journal.advanceWatermark(area, stage, sequence)',
      '  }',
      '}',
      'const savedAt = Date.now()',
      'await journal.saveCheckpoint({',
      '  area,',
      '  throughSequence: 3,',
      '  position: 3,',
      '  savedAt,',
      '  appliedThrough: { [area]: 3 },',
      '})',
      'const records = await journal.records()',
      'const watermarks = journal.watermarks()[area]',
      'console.log(JSON.stringify({',
      '  id,',
      '  pid: process.pid,',
      '  order,',
      '  queuedWhileBlocked,',
      '  schedulerStats: {',
      '    completed: schedulerStats.completed,',
      '    failed: schedulerStats.failed,',
      '    active: schedulerStats.active,',
      '    queued: schedulerStats.queued,',
      '    dispatched: schedulerStats.dispatched,',
      '  },',
      '  appended,',
      '  positions: records.map((record) => record.position),',
      '  checksumLengths: records.map((record) => record.checksum?.length ?? 0),',
      '  watermarks,',
      '  savedAt,',
      '}))',
    ].join('\n')
    await writeFile(scriptPath, `${script}\n`, 'utf8')

    const run = promisify(execFile)
    const results = await Promise.all(
      ['0', '1'].map(async (id) => {
        const areaDir = join(workspace, `runtime-area-${id}`)
        const { stdout } = await run(
          process.execPath,
          [scriptPath, libDir, areaDir, id, `worker-${id}`, workspace],
          { cwd: workspace, timeout: 30_000, windowsHide: true },
        )
        return {
          areaDir,
          worker: JSON.parse(stdout.trim()) as {
            readonly id: string
            readonly pid: number
            readonly order: readonly string[]
            readonly queuedWhileBlocked: number
            readonly schedulerStats: {
              readonly completed: number
              readonly failed: number
              readonly active: number
              readonly queued: number
            }
            readonly appended: readonly number[]
            readonly positions: readonly number[]
            readonly checksumLengths: readonly number[]
            readonly watermarks: Readonly<Record<string, number>>
            readonly savedAt: number
          },
        }
      }),
    )
    expect(new Set(results.map((entry) => entry.worker.id))).toEqual(new Set(['0', '1']))
    expect(results[0]?.worker.pid).not.toBe(results[1]?.worker.pid)
    expect(results.map((entry) => entry.worker.pid)).not.toContain(process.pid)
    const key = Buffer.alloc(32, 0x5a)
    for (const { areaDir, worker } of results) {
      const id = worker.id
      expect(worker.order[0]).toBe('blocker-start')
      expect(worker.order).toContain('blocker-end')
      expect(worker.order.filter((entry) => entry.startsWith('priority-'))).toEqual([
        `priority-1-${id}`,
        `priority-2-${id}`,
        `priority-3-${id}`,
      ])
      expect(worker.queuedWhileBlocked).toBe(3)
      expect(worker.schedulerStats).toMatchObject({
        completed: 4,
        failed: 0,
        active: 0,
        queued: 0,
      })
      expect(worker.appended).toEqual([1, 2, 3])
      expect(worker.positions).toEqual([1, 2, 3])
      expect(worker.checksumLengths).toEqual([64, 64, 64])
      const area = `workspace-${id}::session-${id}`
      expect(worker.watermarks).toEqual({
        observedSequence: 3,
        persistedSequence: 3,
        appliedSequence: 3,
        settledSequence: 3,
      })
      const reopened = new RuntimeJournal(areaDir, key)
      const checkpoint = await reopened.open()
      expect(checkpoint).toMatchObject({ area, throughSequence: 3, position: 3 })
      const records = await reopened.records()
      expect(records.map((record) => record.event.eventId)).toEqual([
        `event-${id}-1`,
        `event-${id}-2`,
        `event-${id}-3`,
      ])
      expect(records.map((record) => record.position)).toEqual([1, 2, 3])
      expect(reopened.watermarks()[area]).toEqual(worker.watermarks)
      await expect(new RuntimeJournal(areaDir, Buffer.alloc(32, 0x5b)).open()).rejects.toThrow()
    }
  })
})
