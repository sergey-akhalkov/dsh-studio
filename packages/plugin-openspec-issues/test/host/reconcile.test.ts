import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BindingConfig, ProviderKind, ResolvedConfig } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import {
  type ProviderAdapter,
  ProviderError,
  type ProviderScan,
} from '../../lib/provider-contract.js'
import { Reconciler, type TimerApi } from '../../lib/reconciler.js'
import { emptyState, StateStore, type WorkItemRecord } from '../../lib/store.js'
import { FakeSessions, FakeTracker } from '../support/fake.js'

const DAY = Date.parse('2027-01-01T00:00:00.000Z')

class FakeClock implements TimerApi {
  now: number
  randomValue = 0
  readonly timers = new Map<number, { at: number; callback: () => void }>()
  readonly random = (): number => this.randomValue
  #next = 1

  constructor(start = DAY) {
    this.now = start
  }

  setTimeout(callback: () => void, ms: number): number {
    const id = this.#next++
    this.timers.set(id, { at: this.now + ms, callback })
    return id
  }

  clearTimeout(id: unknown): void {
    this.timers.delete(id as number)
  }

  async advance(ms: number): Promise<void> {
    const target = this.now + ms
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0]
      if (due === undefined) break
      this.timers.delete(due[0])
      this.now = due[1].at
      due[1].callback()
      await flush()
    }
    this.now = target
    await flush()
  }
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

class RecordingTracker extends FakeTracker {
  readonly listCalls: Array<{ binding: BindingConfig; since: string | undefined }> = []

  override async listCandidateIssues(
    binding: BindingConfig,
    since?: string,
  ): Promise<ProviderScan> {
    this.listCalls.push({ binding, since })
    const scan = await super.listCandidateIssues(binding, since)
    return {
      ...scan,
      ...(scan.cursor === undefined
        ? {}
        : { cursor: `${scan.cursor}#${String(this.listCalls.length)}` }),
    }
  }
}

class ControlledTracker extends FakeTracker {
  listCalls = 0
  observeCalls = 0
  inFlight = 0
  maxInFlight = 0
  readonly pending: Array<{
    resolve: (scan: ProviderScan) => void
    reject: (error: unknown) => void
  }> = []

  override listCandidateIssues(): Promise<ProviderScan> {
    this.listCalls += 1
    this.inFlight += 1
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    return new Promise<ProviderScan>((resolve, reject) => {
      this.pending.push({
        resolve: (scan) => {
          this.inFlight -= 1
          resolve(scan)
        },
        reject: (error) => {
          this.inFlight -= 1
          reject(error)
        },
      })
    })
  }

  override async observeIssue(binding: BindingConfig, number: number) {
    this.observeCalls += 1
    return await super.observeIssue(binding, number)
  }

  settle(index: number, scan: ProviderScan): void {
    this.pending[index]?.resolve(scan)
  }
}

class ScriptedFailingTracker extends FakeTracker {
  listCalls = 0
  readonly failures: ReadonlyArray<Error | undefined>

  constructor(kind: ProviderKind, failures: ReadonlyArray<Error | undefined>) {
    super(kind)
    this.failures = failures
  }

  override async listCandidateIssues(
    binding: BindingConfig,
    since?: string,
  ): Promise<ProviderScan> {
    this.listCalls += 1
    const failure = this.failures[this.listCalls - 1]
    if (failure !== undefined) throw failure
    return await super.listCandidateIssues(binding, since)
  }
}

class ThrowingSessions extends FakeSessions {
  eventCalls = 0

  override async events(_sessionId: string): Promise<never> {
    this.eventCalls += 1
    throw new Error('session log is unavailable')
  }
}

function makeBinding(id: string, provider: ProviderKind): BindingConfig {
  return {
    id,
    provider,
    server: provider === 'github' ? 'github.test' : 'onedev.test',
    scope: `owner/${id}`,
    nodeId: 'local',
    workspaceId: 'ws-1',
    targetBranch: 'main',
    agentPreset: 'openspec-issues',
    credentialRef: 'bot',
    maintainers: ['owner'],
  }
}

function setup(options: {
  bindings: readonly BindingConfig[]
  adapters: ReadonlyMap<ProviderKind, ProviderAdapter>
  config?: Partial<ResolvedConfig>
  sessions?: FakeSessions
  clock?: FakeClock
  assertOwnerCurrent?: () => void
}) {
  const store = new StateStore(
    join(mkdtempSync(join(tmpdir(), 'openspec-reconcile-')), 'state.json'),
  )
  const config: ResolvedConfig = {
    scanIntervalSeconds: 300,
    fullSweepSeconds: 3600,
    maxActiveItems: 2,
    ...options.config,
    cluster: options.config?.cluster ?? false,
    remoteAgentsStateDir: options.config?.remoteAgentsStateDir ?? 'remote-agents',
    bindings: options.bindings,
  }
  const sessions = options.sessions ?? new FakeSessions()
  const engine = new OpenspecIssuesEngine({
    store,
    adapters: options.adapters,
    bindings: options.bindings,
    sessions,
  })
  const clock = options.clock ?? new FakeClock()
  const reconciler = new Reconciler({
    config,
    adapters: options.adapters,
    engine,
    store,
    timers: clock,
    now: () => clock.now,
    random: clock.random,
    ...(options.assertOwnerCurrent === undefined
      ? {}
      : { assertOwnerCurrent: options.assertOwnerCurrent }),
  })
  return { store, config, engine, sessions, clock, reconciler }
}

function issueScan(tracker: FakeTracker, cursor = 'next'): ProviderScan {
  return { issues: [...tracker.issues.values()], cursor }
}

describe('openspec issues reconciler', () => {
  it('coalesces overlapping triggers into one scanning pass per binding', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new ControlledTracker('github')
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
    })
    reconciler.start()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)
    expect(tracker.inFlight).toBe(1)

    reconciler.trigger()
    reconciler.trigger()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)
    expect(tracker.maxInFlight).toBe(1)

    tracker.settle(0, { issues: [], cursor: 'c1' })
    await flush()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(2)
    expect(tracker.maxInFlight).toBe(1)

    tracker.settle(1, { issues: [], cursor: 'c2' })
    await flush()
    expect(tracker.listCalls).toBe(2)
    expect(tracker.maxInFlight).toBe(1)
    expect(clock.timers.size).toBe(1)
    expect(store.read().bindings.main?.cursor).toBe('c2')
  })

  it('scans immediately on activation and schedules the next timer only after settlement', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new ControlledTracker('github')
    const { clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
    })
    const startedAt = clock.now
    reconciler.start()
    expect(tracker.listCalls).toBe(0)
    expect([...clock.timers.values()].map((timer) => timer.at)).toEqual([startedAt])

    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)
    expect(clock.timers.size).toBe(0)

    tracker.settle(0, { issues: [], cursor: 'c1' })
    await flush()
    expect(clock.timers.size).toBe(1)
    expect([...clock.timers.values()][0]?.at).toBe(startedAt + 300_000)
  })

  it('applies jitter after settlement, not from the scan start', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new ControlledTracker('github')
    const { clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
    })
    clock.randomValue = 0.5
    const startedAt = clock.now
    reconciler.start()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)

    clock.now += 10_000
    tracker.settle(0, { issues: [], cursor: 'c1' })
    await flush()
    expect([...clock.timers.values()][0]?.at).toBe(clock.now + 300_000 + 15_000)
    await clock.advance(315_000 - 1)
    expect(tracker.listCalls).toBe(1)
    await clock.advance(1)
    expect(tracker.listCalls).toBe(2)
    expect(clock.timers.size).toBe(0)
    expect(clock.now).toBeGreaterThan(startedAt + 300_000)
  })

  it('runs an idle scan without creating a session or prompting a model', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new RecordingTracker('github')
    const sessions = new FakeSessions()
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
      sessions,
    })
    reconciler.start()
    await clock.advance(0)
    expect(tracker.listCalls).toHaveLength(1)
    expect(tracker.listCalls[0]?.since).toBeUndefined()
    expect(sessions.existing.size).toBe(0)
    expect(sessions.prompts).toHaveLength(0)
    expect(store.read().items).toEqual({})
    expect(store.read().bindings.main?.lastScanAt).toBe(new Date(clock.now).toISOString())

    await clock.advance(300_000)
    expect(tracker.listCalls).toHaveLength(2)
    expect(tracker.listCalls[1]?.since).toBeDefined()
    expect(sessions.existing.size).toBe(0)
    expect(sessions.prompts).toHaveLength(0)
  })

  it('preserves lastFullSweepAt across delta scans and advances it only on full sweeps', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new RecordingTracker('github')
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
      config: { scanIntervalSeconds: 60, fullSweepSeconds: 180 },
    })
    reconciler.start()
    await clock.advance(0)
    let state = store.read()
    expect(tracker.listCalls[0]?.since).toBeUndefined()
    expect(state.bindings.main?.lastScanAt).toBe(new Date(DAY).toISOString())
    expect(state.bindings.main?.lastFullSweepAt).toBe(new Date(DAY).toISOString())
    const firstCursor = state.bindings.main?.cursor
    expect(firstCursor).toBeDefined()

    await clock.advance(60_000)
    state = store.read()
    expect(tracker.listCalls[1]?.since).toBe(firstCursor)
    expect(state.bindings.main?.lastScanAt).toBe(new Date(DAY + 60_000).toISOString())
    expect(state.bindings.main?.lastFullSweepAt).toBe(new Date(DAY).toISOString())
    const secondCursor = state.bindings.main?.cursor
    expect(secondCursor).toBeDefined()

    await clock.advance(60_000)
    state = store.read()
    expect(tracker.listCalls[2]?.since).toBe(secondCursor)
    expect(state.bindings.main?.lastFullSweepAt).toBe(new Date(DAY).toISOString())

    await clock.advance(60_000)
    state = store.read()
    expect(tracker.listCalls[3]?.since).toBeUndefined()
    expect(state.bindings.main?.lastScanAt).toBe(new Date(DAY + 180_000).toISOString())
    expect(state.bindings.main?.lastFullSweepAt).toBe(new Date(DAY + 180_000).toISOString())
  })

  it('backs off a throttled binding while leaving a healthy binding scanning', async () => {
    const github = makeBinding('gh', 'github')
    const onedev = makeBinding('od', 'onedev')
    const failing = new ScriptedFailingTracker('github', [
      new ProviderError('rate-limited', 'slow down', true, 429, 90_000),
      new ProviderError('network', 'network down', false),
    ])
    const healthy = new RecordingTracker('onedev')
    const adapters = new Map<ProviderKind, ProviderAdapter>([
      ['github', failing],
      ['onedev', healthy],
    ])
    const { store, clock, reconciler } = setup({
      bindings: [github, onedev],
      adapters,
      config: { scanIntervalSeconds: 60, fullSweepSeconds: 3600 },
    })
    store.update((draft) => {
      draft.bindings[github.id] = {
        cursor: 'verified-cursor',
        lastScanAt: new Date(DAY).toISOString(),
        lastFullSweepAt: new Date(DAY).toISOString(),
      }
    })
    reconciler.start()
    await clock.advance(0)
    let state = store.read()
    expect(failing.listCalls).toBe(1)
    expect(healthy.listCalls).toHaveLength(1)
    expect(state.bindings.gh?.cursor).toBe('verified-cursor')
    expect(state.bindings.gh?.lastFullSweepAt).toBe(new Date(DAY).toISOString())
    expect(state.bindings.gh?.backoffMs).toBe(90_000)
    expect(state.bindings.gh?.backoffUntil).toBe(new Date(DAY + 90_000).toISOString())
    expect(state.bindings.gh?.lastError).toBe('slow down')
    expect(state.bindings.od?.lastScanAt).toBe(new Date(DAY).toISOString())
    expect(state.bindings.od?.backoffUntil).toBeUndefined()
    expect(state.bindings.od?.lastError).toBeUndefined()

    await clock.advance(60_000)
    state = store.read()
    expect(failing.listCalls).toBe(1)
    expect(healthy.listCalls).toHaveLength(2)
    expect(state.bindings.gh?.backoffUntil).toBe(new Date(DAY + 90_000).toISOString())
    expect(state.bindings.od?.lastScanAt).toBe(new Date(DAY + 60_000).toISOString())
    expect(state.bindings.od?.backoffUntil).toBeUndefined()

    await clock.advance(60_000)
    state = store.read()
    expect(failing.listCalls).toBe(2)
    expect(healthy.listCalls).toHaveLength(3)
    expect(state.bindings.gh?.backoffMs).toBe(180_000)
    expect(state.bindings.gh?.backoffUntil).toBe(new Date(DAY + 120_000 + 180_000).toISOString())
    expect(state.bindings.gh?.lastError).toBe('network down')
    expect(state.bindings.od?.lastScanAt).toBe(new Date(DAY + 120_000).toISOString())
    expect(state.bindings.od?.backoffUntil).toBeUndefined()
    expect(state.bindings.od?.lastError).toBeUndefined()

    await clock.advance(60_000)
    state = store.read()
    expect(failing.listCalls).toBe(2)
    expect(healthy.listCalls).toHaveLength(4)
    expect(state.bindings.od?.backoffUntil).toBeUndefined()
  })

  it('syncs only the current binding sessions and isolates item errors', async () => {
    const github = makeBinding('gh', 'github')
    const onedev = makeBinding('od', 'onedev')
    const githubTracker = new RecordingTracker('github')
    githubTracker.addIssue(1, [])
    const onedevTracker = new RecordingTracker('onedev')
    const sessions = new ThrowingSessions()
    const { store, clock, reconciler } = setup({
      bindings: [github, onedev],
      adapters: new Map([
        ['github', githubTracker],
        ['onedev', onedevTracker],
      ]),
      sessions,
    })
    const queued: WorkItemRecord = {
      workItemId: 'work-1',
      bindingId: 'gh',
      issueNumber: 1,
      issueUrl: 'https://tracker.test/1',
      sessionId: 'session-gh',
      workspaceId: 'ws-1',
      agentPreset: 'openspec-issues',
      phase: 'explore',
      state: 'working',
      generation: 1,
      planIteration: 0,
      processedRevisions: {},
      consumedAnswers: [],
      prs: [],
      outbox: [],
      job: {
        id: 'job-1',
        requestId: 'req-1',
        generation: 1,
        phase: 'explore',
        promptDigest: 'digest',
        state: 'queued',
        createdAt: new Date(DAY).toISOString(),
      },
    }
    store.update((draft) => {
      draft.items['gh:1'] = queued
    })
    reconciler.start()
    await clock.advance(0)
    const state = store.read()
    expect(githubTracker.listCalls).toHaveLength(1)
    expect(onedevTracker.listCalls).toHaveLength(1)
    expect(sessions.eventCalls).toBe(1)
    expect(sessions.prompts).toHaveLength(0)
    expect(state.bindings.gh?.lastScanAt).toBe(new Date(DAY).toISOString())
    expect(state.bindings.gh?.backoffUntil).toBeUndefined()
    expect(state.bindings.gh?.lastError).toBeUndefined()
    expect(state.bindings.od?.lastScanAt).toBe(new Date(DAY).toISOString())
    expect(state.bindings.od?.backoffUntil).toBeUndefined()
    expect(state.bindings.od?.lastError).toBeUndefined()
  })

  it('drops an in-flight scan after stop without committing state or touching sessions', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new ControlledTracker('github')
    tracker.addIssue(1, ['openspec-explore'])
    const sessions = new FakeSessions()
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
      sessions,
    })
    reconciler.start()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)

    reconciler.stop()
    tracker.settle(0, issueScan(tracker, 'late'))
    await flush()
    expect(tracker.observeCalls).toBe(0)
    expect(store.read()).toEqual(emptyState())
    expect(sessions.existing.size).toBe(0)
    expect(sessions.prompts).toHaveLength(0)
    expect(clock.timers.size).toBe(0)
  })

  it('halts old-owner work when the guard rejects after an awaited provider call', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new ControlledTracker('github')
    tracker.addIssue(1, ['openspec-explore'])
    const sessions = new FakeSessions()
    let current = true
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
      sessions,
      assertOwnerCurrent: () => {
        if (!current) throw new Error('openspec-issues: owner lease was superseded')
      },
    })
    reconciler.start()
    await clock.advance(0)
    expect(tracker.listCalls).toBe(1)

    current = false
    tracker.settle(0, issueScan(tracker, 'late'))
    await flush()
    expect(tracker.observeCalls).toBe(0)
    expect(store.read()).toEqual(emptyState())
    expect(sessions.existing.size).toBe(0)
    expect(sessions.prompts).toHaveLength(0)
    expect(clock.timers.size).toBe(0)
  })

  it('does not scan when the owner guard rejects before the timer fires', async () => {
    const binding = makeBinding('main', 'github')
    const tracker = new RecordingTracker('github')
    let current = true
    const { store, clock, reconciler } = setup({
      bindings: [binding],
      adapters: new Map([['github', tracker]]),
      assertOwnerCurrent: () => {
        if (!current) throw new Error('openspec-issues: owner lease was released')
      },
    })
    reconciler.start()
    current = false
    await clock.advance(0)
    expect(tracker.listCalls).toHaveLength(0)
    expect(store.read()).toEqual(emptyState())
    expect(clock.timers.size).toBe(0)
  })
})
