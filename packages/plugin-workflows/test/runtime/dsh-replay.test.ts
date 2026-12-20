import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkflowEvent, WorkflowEventKind } from '../../src/host/runtime/contracts.ts'
import {
  type DshSessionEvent,
  type DshSessionEventProjector,
  type DshSessionRange,
  type DshSessionRangeRequest,
  DshSessionReplay,
  type DshSessionReplayOptions,
  type DshSessionSnapshotReader,
  type OutboxDeliveryResult,
  producerWatermarkKey,
  type ReplayApplyResult,
  type ReplayCheckpointState,
  type ReplayCheckpointStore,
  type ReplayEventSink,
  type ReplayJournalReader,
  replayScopeId,
  type WorkspaceReconciliationFacts,
  type WorkspaceReconciliationPlan,
  type WorkspaceReconciliationPort,
  type WorkspaceReconciliationScanInput,
} from '../../src/host/runtime/dsh-replay.ts'
import { JournalSequenceError, RuntimeJournal } from '../../src/host/runtime/journal.ts'

const WORKSPACE = 'ws-1'
const KEY = Buffer.alloc(32, 0x5a)
const STATE_KEY = Buffer.alloc(32, 0xa5)
const FIXED_NOW = 1_000
const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
})

async function openJournal(): Promise<{ journal: RuntimeJournal; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workflows-replay-'))
  directories.push(directory)
  const journal = new RuntimeJournal(directory, KEY)
  await journal.open()
  return { journal, directory }
}

const KINDS_BY_TYPE: Readonly<Record<string, WorkflowEventKind>> = {
  'turn/start': 'turn/started',
  'tool/request': 'tool/requested',
  'tool/result': 'tool/completed',
  'owner/message': 'owner/intent',
}

const projector: DshSessionEventProjector = (event, context) => {
  if (event.type === 'ignored') return []
  return [
    {
      eventId: `dsh:${context.sessionId}:${String(event.seq)}:${event.type}`,
      kind: KINDS_BY_TYPE[event.type] ?? 'tool/requested',
      payload: { type: event.type, seq: event.seq },
    },
  ]
}

function dshEvent(
  seq: number,
  type = 'tool/request',
  data: unknown = { callId: `call-${seq}` },
): DshSessionEvent {
  return { seq, type, time: 10_000 + seq, data }
}

function sessionEvents(count: number, type = 'tool/request'): DshSessionEvent[] {
  return Array.from({ length: count }, (_, seq) => dshEvent(seq, type))
}

class MemoryCheckpointStore implements ReplayCheckpointStore {
  state: unknown
  loads = 0
  saves = 0
  failSave = false

  constructor(initial: unknown = undefined) {
    this.state = initial
  }

  load(): unknown {
    this.loads += 1
    return this.state === undefined ? undefined : structuredClone(this.state)
  }

  save(state: ReplayCheckpointState): void {
    this.saves += 1
    if (this.failSave) throw new Error('injected checkpoint save failure')
    this.state = structuredClone(state)
  }

  snapshot(): ReplayCheckpointState {
    return this.state as ReplayCheckpointState
  }
}

type RangeTransform = (
  events: DshSessionEvent[],
  request: DshSessionRangeRequest,
  call: number,
  headSeq: number,
) => DshSessionRange

class FakeSnapshots implements DshSessionSnapshotReader {
  readonly sessions = new Map<string, DshSessionEvent[]>()
  readonly requests: DshSessionRangeRequest[] = []
  transform: RangeTransform | undefined
  failWith: Error | undefined
  gate: Promise<void> | undefined
  private calls = 0

  setSession(sessionId: string, events: readonly DshSessionEvent[]): void {
    this.sessions.set(sessionId, [...events])
  }

  async readRange(request: DshSessionRangeRequest): Promise<DshSessionRange> {
    this.calls += 1
    this.requests.push(request)
    if (this.gate !== undefined) await this.gate
    if (this.failWith !== undefined) throw this.failWith
    const all = this.sessions.get(request.sessionId) ?? []
    const events = all.filter(
      (event) => event.seq >= request.fromSeq && event.seq < request.toSeqExclusive,
    )
    const headSeq = all.reduce((maximum, event) => Math.max(maximum, event.seq + 1), 0)
    if (this.transform !== undefined) return this.transform(events, request, this.calls, headSeq)
    return { events, headSeq }
  }
}

function journalSink(
  journal: RuntimeJournal,
  options: { readonly failOnCalls?: readonly number[] } = {},
): { readonly sink: ReplayEventSink; readonly applied: WorkflowEvent[]; calls: number } {
  const applied: WorkflowEvent[] = []
  const failOnCalls = new Set(options.failOnCalls ?? [])
  const state = {
    calls: 0,
    applied,
    sink: async (event: WorkflowEvent): Promise<ReplayApplyResult> => {
      state.calls += 1
      if (failOnCalls.has(state.calls)) {
        return { status: 'retry', reason: 'injected crash before persist' }
      }
      try {
        const result = await journal.append(event)
        if (result.status === 'accepted') {
          applied.push(event)
          return { status: 'persisted' }
        }
        if (result.status === 'duplicate') return { status: 'duplicate' }
        return {
          status: 'unresolved',
          reason: `journal gap expected ${result.expectedSequence} received ${result.receivedSequence}`,
        }
      } catch (error) {
        if (error instanceof JournalSequenceError) {
          return { status: 'unresolved', reason: error.message }
        }
        throw error
      }
    },
  }
  return state
}

class FakeReconciliation implements WorkspaceReconciliationPort {
  readonly scans: WorkspaceReconciliationScanInput[] = []
  readonly applied: WorkspaceReconciliationPlan[] = []
  facts: WorkspaceReconciliationFacts = {
    complete: true,
    due: [],
    triggerSeeds: [],
    promptRefresh: false,
  }
  failScan = false
  failApply = false

  scan(input: WorkspaceReconciliationScanInput): WorkspaceReconciliationFacts {
    this.scans.push(input)
    if (this.failScan) throw new Error('workspace scan unavailable')
    return this.facts
  }

  apply(plan: WorkspaceReconciliationPlan): boolean {
    this.applied.push(plan)
    if (this.failApply) return false
    return true
  }
}

function createReplay(
  journal: ReplayJournalReader,
  overrides: Partial<DshSessionReplayOptions> = {},
): DshSessionReplay {
  return new DshSessionReplay({
    workspaceId: WORKSPACE,
    journal,
    project: projector,
    now: () => FIXED_NOW,
    ...overrides,
  })
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill
  })
  return { promise, resolve }
}

function tick(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve))
}

function journalEvents(journal: RuntimeJournal): Promise<WorkflowEvent[]> {
  return journal.records().then((records) => records.map((record) => record.event))
}

describe('DSH session-event replay', () => {
  it('replays out-of-order duplicate ranges in order and never duplicates on restart', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(5))
    snapshots.transform = (events, _request, _call, headSeq) => ({
      events: [...events].reverse().flatMap((event) => [event, event]),
      headSeq,
    })
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
    })

    const report = await replay.start([{ sessionId: 's1' }])
    expect(report.integrity).toBe('ok')
    expect(report.issues).toEqual([])
    expect(report.reconstructedEventIds).toHaveLength(5)
    expect(report.sessions[0]).toMatchObject({
      sessionId: 's1',
      fromSeq: 0,
      toSeq: 5,
      headSeq: 5,
      reads: 1,
      projectedEvents: 5,
      persistedEvents: 5,
      duplicateEvents: 0,
    })
    expect(replay.checkProtected(replayScopeId('s1'))).toEqual({ allowed: true, verdict: 'ALLOW' })

    const events = await journalEvents(journal)
    expect(events.map((event) => event.eventId)).toEqual([
      'dsh:s1:0:tool/request',
      'dsh:s1:1:tool/request',
      'dsh:s1:2:tool/request',
      'dsh:s1:3:tool/request',
      'dsh:s1:4:tool/request',
    ])
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5])
    expect(events.map((event) => event.payload.seq)).toEqual([0, 1, 2, 3, 4])
    expect(events.every((event) => event.observedAt === 10_000 + Number(event.payload.seq))).toBe(
      true,
    )
    expect(store.snapshot().cursors).toEqual([
      {
        sessionId: 's1',
        scopeId: 'session:s1',
        producerId: 'replay:s1',
        producerEpoch: 1,
        nextSessionSeq: 5,
        persistedSequence: 5,
        lastEventId: 'dsh:s1:4:tool/request',
      },
    ])

    const restartSnapshots = new FakeSnapshots()
    restartSnapshots.setSession('s1', sessionEvents(5))
    const restartSink = journalSink(journal)
    const restarted = createReplay(journal, {
      snapshots: restartSnapshots,
      storage: store,
      applyEvent: restartSink.sink,
    })
    const restartReport = await restarted.start([{ sessionId: 's1' }])
    expect(restartReport.reconstructedEventIds).toEqual([])
    expect(restartReport.sessions[0]).toMatchObject({
      fromSeq: 5,
      toSeq: 5,
      reads: 1,
      persistedEvents: 0,
      duplicateEvents: 0,
    })
    expect(restartSnapshots.requests).toEqual([
      {
        workspaceId: WORKSPACE,
        sessionId: 's1',
        fromSeq: 5,
        toSeqExclusive: 5 + 128,
        maxEvents: 128,
      },
    ])
    expect(restartSink.calls).toBe(0)
    expect(await journal.records()).toHaveLength(5)
    expect(restarted.checkProtected(replayScopeId('s1')).allowed).toBe(true)
  })

  it('recovers duplicates after journal persistence without a saved checkpoint', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(2))
    const store = new MemoryCheckpointStore()
    store.failSave = true
    const firstSink = journalSink(journal)
    const first = createReplay(journal, { snapshots, storage: store, applyEvent: firstSink.sink })
    const firstReport = await first.start([{ sessionId: 's1' }])
    expect(firstReport.saved).toBe(false)
    expect(firstReport.error).toContain('injected checkpoint save failure')
    expect(firstSink.applied).toHaveLength(2)
    expect(store.state).toBeUndefined()

    store.failSave = false
    const secondSnapshots = new FakeSnapshots()
    secondSnapshots.setSession('s1', sessionEvents(2))
    const secondSink = journalSink(journal)
    const second = createReplay(journal, {
      snapshots: secondSnapshots,
      storage: store,
      applyEvent: secondSink.sink,
    })
    const secondReport = await second.start([{ sessionId: 's1' }])
    expect(secondReport.reconstructedEventIds).toEqual([])
    expect(secondReport.duplicateEvents).toBe(2)
    expect(secondReport.sessions[0]).toMatchObject({
      fromSeq: 0,
      toSeq: 2,
      persistedEvents: 0,
      duplicateEvents: 2,
    })
    expect(secondSink.calls).toBe(0)
    expect(await journal.records()).toHaveLength(2)
    expect(store.snapshot().cursors[0]).toMatchObject({
      nextSessionSeq: 2,
      persistedSequence: 2,
      lastEventId: 'dsh:s1:1:tool/request',
    })
    expect(second.checkProtected(replayScopeId('s1')).allowed).toBe(true)
  })

  it('replays after a crash before persistence and resumes from partial progress exactly once', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(3))
    const store = new MemoryCheckpointStore()
    const flakySink = journalSink(journal, { failOnCalls: [2] })
    const first = createReplay(journal, { snapshots, storage: store, applyEvent: flakySink.sink })
    const firstReport = await first.start([{ sessionId: 's1' }])
    expect(firstReport.reconstructedEventIds).toEqual(['dsh:s1:0:tool/request'])
    expect(firstReport.sessions[0]?.persistedEvents).toBe(1)
    expect(firstReport.issues).toMatchObject([
      { scopeId: 'session:s1', code: 'replay_apply_retry', retryable: true },
    ])
    expect(first.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_apply_retry',
    })
    expect(store.snapshot().cursors[0]).toMatchObject({
      nextSessionSeq: 1,
      persistedSequence: 1,
      lastEventId: 'dsh:s1:0:tool/request',
    })
    expect(firstReport.reconciliation.scanned).toBe(false)

    const secondSnapshots = new FakeSnapshots()
    secondSnapshots.setSession('s1', sessionEvents(3))
    const secondSink = journalSink(journal)
    const second = createReplay(journal, {
      snapshots: secondSnapshots,
      storage: store,
      applyEvent: secondSink.sink,
    })
    const secondReport = await second.start([{ sessionId: 's1' }])
    expect(secondReport.reconstructedEventIds).toEqual([
      'dsh:s1:1:tool/request',
      'dsh:s1:2:tool/request',
    ])
    expect(secondReport.sessions[0]).toMatchObject({ fromSeq: 1, toSeq: 3, persistedEvents: 2 })
    expect(second.checkProtected(replayScopeId('s1')).allowed).toBe(true)
    const events = await journalEvents(journal)
    expect(events.map((event) => event.eventId)).toEqual([
      'dsh:s1:0:tool/request',
      'dsh:s1:1:tool/request',
      'dsh:s1:2:tool/request',
    ])
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3])

    const third = createReplay(journal, {
      snapshots: secondSnapshots,
      storage: store,
      applyEvent: secondSink.sink,
    })
    const thirdReport = await third.start([{ sessionId: 's1' }])
    expect(thirdReport.reconstructedEventIds).toEqual([])
    expect(await journal.records()).toHaveLength(3)
  })

  it('blocks a gapped scope as DENY while unrelated scopes proceed, until reconciliation completes', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', [dshEvent(0), dshEvent(2)])
    snapshots.setSession('s2', sessionEvents(2))
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
    })
    const report = await replay.start([{ sessionId: 's1' }, { sessionId: 's2' }])
    expect(report.issues).toEqual([
      expect.objectContaining({
        scopeId: 'session:s1',
        code: 'replay_gap',
        retryable: false,
        clearableByReconciliation: true,
      }),
    ])
    expect(report.sessions.find((session) => session.sessionId === 's1')).toMatchObject({
      fromSeq: 0,
      toSeq: 1,
      persistedEvents: 1,
      issue: { code: 'replay_gap' },
    })
    expect(report.sessions.find((session) => session.sessionId === 's2')).toMatchObject({
      fromSeq: 0,
      toSeq: 2,
      persistedEvents: 2,
    })
    expect(replay.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_gap',
      retryable: false,
    })
    expect(replay.checkProtected(replayScopeId('s2')).allowed).toBe(true)
    expect(replay.checkProtected('change:unrelated').allowed).toBe(true)
    expect((await journalEvents(journal)).map((event) => event.eventId)).toEqual([
      'dsh:s1:0:tool/request',
      'dsh:s2:0:tool/request',
      'dsh:s2:1:tool/request',
    ])

    const reconciliation = new FakeReconciliation()
    const gated = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const gatedReport = await gated.start([{ sessionId: 's1' }, { sessionId: 's2' }])
    expect(reconciliation.scans).toHaveLength(1)
    expect(reconciliation.scans[0]?.reason).toBe('replay-gap')
    expect(gatedReport.reconciliation.proven).toBe(true)
    expect(gated.checkProtected(replayScopeId('s1')).allowed).toBe(true)
    expect(store.snapshot().cursors.every((cursor) => cursor.nextSessionSeq > 0)).toBe(true)
  })

  it('keeps a transient reader failure PENDING and re-reads the same range after restart', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(2))
    snapshots.failWith = new Error('session log temporarily busy')
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
    })
    const firstReport = await first.start([{ sessionId: 's1' }])
    expect(firstReport.issues).toMatchObject([
      { scopeId: 'session:s1', code: 'replay_reader_unavailable', retryable: true },
    ])
    expect(first.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      retryable: true,
    })
    expect(await journal.records()).toHaveLength(0)

    snapshots.failWith = undefined
    const secondSink = journalSink(journal)
    const second = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: secondSink.sink,
    })
    const secondReport = await second.start([{ sessionId: 's1' }])
    expect(secondReport.reconstructedEventIds).toHaveLength(2)
    expect(second.checkProtected(replayScopeId('s1')).allowed).toBe(true)
    expect(await journal.records()).toHaveLength(2)
  })

  it('serializes concurrent starts and blocks protected authority while loading', async () => {
    let recordsCalls = 0
    let activeRecords = 0
    let maxActiveRecords = 0
    const gates: Array<{ readonly promise: Promise<void>; readonly release: () => void }> = []
    const journal: ReplayJournalReader = {
      records: async () => {
        recordsCalls += 1
        activeRecords += 1
        maxActiveRecords = Math.max(maxActiveRecords, activeRecords)
        if (recordsCalls <= 2) {
          const gate = deferred<void>()
          gates.push({ promise: gate.promise, release: () => gate.resolve(undefined) })
          await gate.promise
        }
        activeRecords -= 1
        return []
      },
      watermarks: () => ({}),
    }
    const replay = createReplay(journal, { snapshots: new FakeSnapshots() })
    const first = replay.start([{ sessionId: 's1' }])
    await tick()
    expect(recordsCalls).toBe(1)
    expect(replay.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_not_ready',
    })

    const second = replay.start([{ sessionId: 's1' }])
    await tick()
    expect(recordsCalls).toBe(1)
    expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(false)
    gates[0]?.release()
    await tick()
    expect(recordsCalls).toBe(2)
    expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(false)
    gates[1]?.release()
    const [firstReport, secondReport] = await Promise.all([first, second])
    expect(firstReport.issues).toEqual([])
    expect(secondReport.issues).toEqual([])
    expect(recordsCalls).toBe(2)
    expect(maxActiveRecords).toBe(1)
    expect(replay.checkProtected(replayScopeId('s1'))).toEqual({
      allowed: true,
      verdict: 'ALLOW',
    })
  })

  it('revokes an earlier ALLOW during a repeated start while a session range is in flight', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(1))
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
    })
    await replay.start([{ sessionId: 's1' }])
    expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(true)

    const gate = deferred<void>()
    snapshots.gate = gate.promise
    const repeated = replay.start([{ sessionId: 's1' }])
    await tick()
    expect(replay.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_not_ready',
    })
    gate.resolve(undefined)
    const report = await repeated
    expect(report.issues).toEqual([])
    expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(true)
  })

  it('blocks the scope until a mandatory event is applied and settled', async () => {
    const { journal } = await openJournal()
    const mandatoryEvent: WorkflowEvent = {
      v: 1,
      eventId: 'mandatory-1',
      producerId: 'host',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'record/submitted',
      observedAt: 500,
      payload: { change: 'alpha' },
      mandatory: true,
    }
    expect((await journal.append(mandatoryEvent)).status).toBe('accepted')
    const area = `${WORKSPACE}::s1`
    await journal.advanceWatermark(area, 'observed', 1)
    await journal.advanceWatermark(area, 'persisted', 1)
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    const replay = createReplay(journal, { storage: store, reconciliation })

    const pendingReport = await replay.start()
    expect(pendingReport.issues).toMatchObject([
      {
        scopeId: 'session:s1',
        code: 'replay_unsettled_mandatory',
        retryable: true,
        clearableByReconciliation: false,
      },
    ])
    expect(pendingReport.reconciliation.proven).toBe(true)
    expect(replay.checkProtected('session:s1')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_unsettled_mandatory',
    })
    expect(replay.checkProtected('change:unrelated').allowed).toBe(true)
    expect(replay.checkProtected('*').allowed).toBe(false)

    await journal.advanceWatermark(area, 'applied', 1)
    const appliedReplay = createReplay(journal, { storage: store, reconciliation })
    const appliedReport = await appliedReplay.start()
    expect(appliedReport.issues).toMatchObject([{ code: 'replay_unsettled_mandatory' }])
    expect(appliedReplay.checkProtected('session:s1').allowed).toBe(false)

    await journal.advanceWatermark(area, 'settled', 1)
    const settledReplay = createReplay(journal, { storage: store, reconciliation })
    const settledReport = await settledReplay.start()
    expect(settledReport.issues).toEqual([])
    expect(settledReplay.checkProtected('session:s1')).toEqual({
      allowed: true,
      verdict: 'ALLOW',
    })
    expect(settledReplay.checkProtected('*').allowed).toBe(true)

    const snapshots = new FakeSnapshots()
    snapshots.setSession('s2', [dshEvent(0)])
    const sink = journalSink(journal)
    const reconstruct = createReplay(journal, {
      snapshots,
      applyEvent: sink.sink,
      project: (dsh, context) => [
        {
          eventId: `dsh:${context.sessionId}:${String(dsh.seq)}:mandatory`,
          kind: 'record/submitted',
          payload: { seq: dsh.seq },
          mandatory: true,
        },
      ],
    })
    const reconstructReport = await reconstruct.start([{ sessionId: 's2' }])
    expect(reconstructReport.reconstructedEventIds).toHaveLength(1)
    expect(reconstructReport.issues).toMatchObject([
      {
        scopeId: 'session:s2',
        code: 'replay_unsettled_mandatory',
        clearableByReconciliation: false,
      },
    ])
    expect(reconstruct.checkProtected('session:s2').allowed).toBe(false)
  })

  it('does not let one producer settle another producer mandatory event in the same session', async () => {
    const { journal } = await openJournal()
    const completed: WorkflowEvent = {
      v: 1,
      eventId: 'evt-a-1',
      producerId: 'producer-a',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'tool/completed',
      observedAt: 100,
      payload: { ok: true },
    }
    const mandatory: WorkflowEvent = {
      v: 1,
      eventId: 'evt-b-1',
      producerId: 'producer-b',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'record/submitted',
      observedAt: 101,
      payload: { change: 'alpha' },
      mandatory: true,
    }
    expect((await journal.append(completed)).status).toBe('accepted')
    expect((await journal.append(mandatory)).status).toBe('accepted')
    const area = `${WORKSPACE}::s1`
    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 1)
    }
    const reconciliation = new FakeReconciliation()
    const blocked = createReplay(journal, { reconciliation })
    const report = await blocked.start()
    expect(report.issues).toMatchObject([
      {
        scopeId: 'session:s1',
        code: 'replay_unsettled_mandatory',
        retryable: true,
        clearableByReconciliation: false,
      },
    ])
    expect(report.reconciliation.proven).toBe(true)
    expect(blocked.checkProtected('session:s1')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_unsettled_mandatory',
    })
    expect(blocked.checkProtected('change:unrelated').allowed).toBe(true)

    const producerKey = producerWatermarkKey('producer-b', 1)
    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(producerKey, stage, 1)
    }
    const settled = createReplay(journal, { reconciliation })
    const settledReport = await settled.start()
    expect(settledReport.issues).toEqual([])
    expect(settled.checkProtected('session:s1')).toEqual({
      allowed: true,
      verdict: 'ALLOW',
    })
  })

  it('rolls back cursor progress when only some drafts of a DSH event persist', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', [dshEvent(0)])
    const store = new MemoryCheckpointStore()
    const project: DshSessionEventProjector = (dsh, context) => [
      {
        eventId: `pair:${context.sessionId}:${String(dsh.seq)}:a`,
        kind: 'tool/requested',
        payload: { part: 'a', seq: dsh.seq },
      },
      {
        eventId: `pair:${context.sessionId}:${String(dsh.seq)}:b`,
        kind: 'tool/requested',
        payload: { part: 'b', seq: dsh.seq },
      },
    ]
    const flaky = journalSink(journal, { failOnCalls: [2] })
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: flaky.sink,
      project,
    })
    const firstReport = await first.start([{ sessionId: 's1' }])
    expect(firstReport.issues).toMatchObject([
      { scopeId: 'session:s1', code: 'replay_apply_retry', retryable: true },
    ])
    expect(store.snapshot().cursors[0]).toMatchObject({
      nextSessionSeq: 0,
      persistedSequence: 0,
    })
    expect(store.snapshot().cursors[0]?.lastEventId).toBeUndefined()
    expect((await journalEvents(journal)).map((event) => event.eventId)).toEqual(['pair:s1:0:a'])
    expect(first.checkProtected(replayScopeId('s1')).allowed).toBe(false)

    const secondSink = journalSink(journal)
    const second = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: secondSink.sink,
      project,
    })
    const secondReport = await second.start([{ sessionId: 's1' }])
    expect(secondReport.issues).toEqual([])
    expect(secondReport.duplicateEvents).toBe(1)
    expect(secondReport.reconstructedEventIds).toEqual(['pair:s1:0:b'])
    const events = await journalEvents(journal)
    expect(events.map((event) => event.eventId)).toEqual(['pair:s1:0:a', 'pair:s1:0:b'])
    expect(events.map((event) => event.sequence)).toEqual([1, 2])
    expect(store.snapshot().cursors[0]).toMatchObject({
      nextSessionSeq: 1,
      persistedSequence: 2,
      lastEventId: 'pair:s1:0:b',
    })
    expect(second.checkProtected(replayScopeId('s1')).allowed).toBe(true)

    const thirdSink = journalSink(journal)
    const third = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: thirdSink.sink,
      project,
    })
    const thirdReport = await third.start([{ sessionId: 's1' }])
    expect(thirdReport.issues).toEqual([])
    expect(await journal.records()).toHaveLength(2)
  })

  it('blocks dependent scopes when a producer watermark has an observed-persisted gap', async () => {
    const { journal } = await openJournal()
    const event: WorkflowEvent = {
      v: 1,
      eventId: 'evt-b-1',
      producerId: 'producer-b',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'tool/completed',
      observedAt: 100,
      payload: { ok: true },
    }
    expect((await journal.append(event)).status).toBe('accepted')
    const area = `${WORKSPACE}::s1`
    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 1)
    }
    const producerKey = producerWatermarkKey('producer-b', 1)
    await journal.advanceWatermark(producerKey, 'observed', 1)

    const store = new MemoryCheckpointStore()
    const blocked = createReplay(journal, { storage: store })
    const blockedReport = await blocked.start()
    expect(blockedReport.issues).toMatchObject([
      {
        scopeId: 'session:s1',
        code: 'replay_watermark_gap',
        retryable: true,
        clearableByReconciliation: true,
      },
    ])
    expect(blocked.checkProtected('session:s1')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_watermark_gap',
    })
    expect(blocked.checkProtected('change:unrelated').allowed).toBe(true)

    const reconciliation = new FakeReconciliation()
    const recovered = createReplay(journal, { storage: store, reconciliation })
    const recoveredReport = await recovered.start()
    expect(recoveredReport.issues).toEqual([])
    expect(recoveredReport.reconciliation.proven).toBe(true)
    expect(recovered.checkProtected('session:s1').allowed).toBe(true)

    for (const stage of ['persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(producerKey, stage, 1)
    }
    const caughtUp = createReplay(journal, { storage: store })
    const caughtUpReport = await caughtUp.start()
    expect(caughtUpReport.issues).toEqual([])
    expect(caughtUp.checkProtected('session:s1').allowed).toBe(true)
  })

  it('blocks registered isolated and derived scopes for watermark gaps and mandatory events', async () => {
    const { journal } = await openJournal()
    const completed: WorkflowEvent = {
      v: 1,
      eventId: 'evt-a-1',
      producerId: 'producer-a',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'tool/completed',
      observedAt: 100,
      payload: { ok: true },
    }
    const mandatory: WorkflowEvent = {
      v: 1,
      eventId: 'evt-b-1',
      producerId: 'producer-b',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's1',
      kind: 'record/submitted',
      observedAt: 101,
      payload: { change: 'alpha' },
      mandatory: true,
    }
    expect((await journal.append(completed)).status).toBe('accepted')
    expect((await journal.append(mandatory)).status).toBe('accepted')
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const hints = [{ sessionId: 's1', scopeId: 'change:alpha' }]
    const replay = createReplay(journal, { snapshots, storage: store })

    const mandatoryReport = await replay.start(hints)
    expect(mandatoryReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeId: 'session:s1', code: 'replay_unsettled_mandatory' }),
        expect.objectContaining({ scopeId: 'change:alpha', code: 'replay_unsettled_mandatory' }),
      ]),
    )
    expect(replay.checkProtected('change:alpha')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_unsettled_mandatory',
    })
    expect(replay.checkProtected('session:s1').allowed).toBe(false)
    expect(replay.checkProtected('change:beta').allowed).toBe(true)

    const producerBKey = producerWatermarkKey('producer-b', 1)
    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(producerBKey, stage, 1)
    }
    const area = `${WORKSPACE}::s1`
    await journal.advanceWatermark(area, 'observed', 1)
    const areaGapReplay = createReplay(journal, { snapshots, storage: store })
    const areaGapReport = await areaGapReplay.start(hints)
    expect(areaGapReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeId: 'session:s1', code: 'replay_watermark_gap' }),
        expect.objectContaining({ scopeId: 'change:alpha', code: 'replay_watermark_gap' }),
      ]),
    )
    expect(areaGapReplay.checkProtected('change:alpha')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_watermark_gap',
    })
    expect(areaGapReplay.checkProtected('change:beta').allowed).toBe(true)

    for (const stage of ['persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 1)
    }
    const producerAKey = producerWatermarkKey('producer-a', 1)
    await journal.advanceWatermark(producerAKey, 'observed', 1)
    const producerGapReplay = createReplay(journal, { snapshots, storage: store })
    const producerGapReport = await producerGapReplay.start(hints)
    expect(producerGapReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeId: 'session:s1', code: 'replay_watermark_gap' }),
        expect.objectContaining({ scopeId: 'change:alpha', code: 'replay_watermark_gap' }),
      ]),
    )
    expect(producerGapReplay.checkProtected('change:alpha')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_watermark_gap',
    })
    expect(producerGapReplay.checkProtected('change:beta').allowed).toBe(true)
  })

  it('blocks cursors matching a producer gap even when they have no saved events', async () => {
    const { journal } = await openJournal()
    const event: WorkflowEvent = {
      v: 1,
      eventId: 'evt-x-1',
      producerId: 'producer-x',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: WORKSPACE,
      sessionId: 's2',
      kind: 'tool/completed',
      observedAt: 100,
      payload: { ok: true },
    }
    expect((await journal.append(event)).status).toBe('accepted')
    const producerKey = producerWatermarkKey('producer-x', 1)
    await journal.advanceWatermark(producerKey, 'observed', 1)
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const replay = createReplay(journal, { snapshots, storage: store })
    const report = await replay.start([
      {
        sessionId: 's1',
        producerId: 'producer-x',
        producerEpoch: 1,
        scopeId: 'change:alpha',
      },
    ])
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeId: 'session:s1', code: 'replay_watermark_gap' }),
        expect.objectContaining({ scopeId: 'change:alpha', code: 'replay_watermark_gap' }),
        expect.objectContaining({ scopeId: 'session:s2', code: 'replay_watermark_gap' }),
      ]),
    )
    expect(replay.checkProtected('change:alpha')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_watermark_gap',
    })
    expect(replay.checkProtected('session:s1').allowed).toBe(false)
    expect(replay.checkProtected('session:s2').allowed).toBe(false)
    expect(replay.checkProtected('change:beta').allowed).toBe(true)
  })
})

describe('startup workspace reconciliation', () => {
  it('coalesces due, trigger seed and prompt refresh per workspace and applies only deltas', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    for (const sessionId of ['s1', 's2', 's3', 's4']) {
      snapshots.setSession(sessionId, [dshEvent(0)])
    }
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [{ key: 'task-a', fingerprint: 'f1', sessionId: 's1' }],
      triggerSeeds: [{ key: 'trigger:spec', fingerprint: 'g1' }],
      promptRefresh: true,
    }
    const hints = ['s1', 's2', 's3', 's4'].map((sessionId) => ({ sessionId }))
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const firstReport = await first.start(hints)
    expect(reconciliation.scans).toHaveLength(1)
    expect(reconciliation.scans[0]).toMatchObject({
      workspaceId: WORKSPACE,
      sessionCount: 4,
      reason: 'startup',
      pendingOutboxIds: [],
    })
    expect(reconciliation.applied).toHaveLength(1)
    expect(reconciliation.applied[0]).toMatchObject({
      workspaceId: WORKSPACE,
      dueUpserts: [{ key: 'task-a', fingerprint: 'f1', since: FIXED_NOW, sessions: ['s1'] }],
      dueRemovedKeys: [],
      newTriggers: [{ key: 'trigger:spec', fingerprint: 'g1' }],
      promptRefresh: true,
    })
    expect(firstReport.reconciliation).toMatchObject({
      scanned: true,
      complete: true,
      applied: true,
      dueUpserts: 1,
      dueRemoved: 0,
      newTriggers: 1,
      promptRefresh: true,
      proven: true,
    })
    expect(firstReport.outbox).toEqual([])
    expect(await journal.records()).toHaveLength(4)
    expect(store.snapshot().due).toEqual([
      { key: 'task-a', fingerprint: 'f1', since: FIXED_NOW, sessions: ['s1'] },
    ])
    expect(store.snapshot().triggers).toEqual([
      { key: 'trigger:spec', fingerprint: 'g1', seededAt: FIXED_NOW },
    ])
    const frontier = firstReport.reconciliation.frontier
    expect(store.snapshot().promptRefreshedFrontier).toBe(frontier)
    expect(firstReport.reconciliation.scanned).toBe(true)

    const second = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const secondReport = await second.start(hints)
    expect(reconciliation.scans).toHaveLength(2)
    expect(reconciliation.scans[1]?.sessionCount).toBe(4)
    expect(reconciliation.applied).toHaveLength(1)
    expect(secondReport.reconciliation).toMatchObject({
      scanned: true,
      complete: true,
      applied: false,
      dueUpserts: 0,
      dueRemoved: 0,
      newTriggers: 0,
      promptRefresh: false,
      proven: true,
    })
    expect(store.snapshot().due[0]?.since).toBe(FIXED_NOW)

    reconciliation.facts = {
      complete: true,
      due: [
        { key: 'task-a', fingerprint: 'f1', sessionId: 's2' },
        { key: 'task-b', fingerprint: 'f2', sessionId: 's2' },
      ],
      triggerSeeds: [
        { key: 'trigger:spec', fingerprint: 'g1' },
        { key: 'trigger:intent', fingerprint: 'g2' },
      ],
      promptRefresh: true,
      frontier: 'rev-2',
    }
    const third = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const thirdReport = await third.start(hints)
    expect(reconciliation.applied).toHaveLength(2)
    expect(reconciliation.applied[1]).toMatchObject({
      frontier: 'rev-2',
      dueUpserts: [
        { key: 'task-a', fingerprint: 'f1', since: FIXED_NOW, sessions: ['s1', 's2'] },
        { key: 'task-b', fingerprint: 'f2', since: FIXED_NOW, sessions: ['s2'] },
      ],
      dueRemovedKeys: [],
      newTriggers: [{ key: 'trigger:intent', fingerprint: 'g2' }],
      promptRefresh: true,
    })
    expect(thirdReport.reconciliation).toMatchObject({
      applied: true,
      dueUpserts: 2,
      newTriggers: 1,
      promptRefresh: true,
    })
    expect(store.snapshot().promptRefreshedFrontier).toBe('rev-2')

    reconciliation.facts = {
      complete: true,
      due: [{ key: 'task-a', fingerprint: 'f1', sessionId: 's2' }],
      triggerSeeds: [{ key: 'trigger:spec', fingerprint: 'g1' }],
      promptRefresh: false,
    }
    const fourth = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const fourthReport = await fourth.start(hints)
    expect(reconciliation.applied).toHaveLength(3)
    expect(reconciliation.applied[2]).toMatchObject({
      dueUpserts: [],
      dueRemovedKeys: ['task-b'],
      newTriggers: [],
      promptRefresh: false,
    })
    expect(fourthReport.reconciliation).toMatchObject({ applied: true, dueRemoved: 1 })
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['task-a'])
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual([
      'trigger:intent',
      'trigger:spec',
    ])
  })

  it('uses the journal fallback when no snapshot reader exists and unblocks only after proof', async () => {
    const { journal } = await openJournal()
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const fallback = createReplay(journal, { storage: store, applyEvent: sink.sink })
    const report = await fallback.start([{ sessionId: 's1' }])
    expect(report.sessions[0]?.issue).toMatchObject({
      code: 'replay_fallback_reconciliation',
      retryable: true,
      clearableByReconciliation: true,
    })
    expect(fallback.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_fallback_reconciliation',
    })
    expect(fallback.checkProtected('change:unrelated')).toEqual({
      allowed: true,
      verdict: 'ALLOW',
    })
    expect(await journal.records()).toHaveLength(0)

    const reconciliation = new FakeReconciliation()
    const proven = createReplay(journal, {
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const provenReport = await proven.start([{ sessionId: 's1' }])
    expect(reconciliation.scans[0]).toMatchObject({ reason: 'fallback', sessionCount: 1 })
    expect(provenReport.reconciliation.proven).toBe(true)
    expect(proven.checkProtected(replayScopeId('s1')).allowed).toBe(true)
    expect(proven.checkProtected('*').allowed).toBe(true)

    reconciliation.failScan = true
    const failed = createReplay(journal, {
      storage: store,
      applyEvent: sink.sink,
      reconciliation,
    })
    const failedReport = await failed.start([{ sessionId: 's1' }])
    expect(failedReport.reconciliation).toMatchObject({ scanned: true, proven: false })
    expect(failedReport.reconciliation.error).toContain('workspace scan unavailable')
    expect(failed.checkProtected(replayScopeId('s1')).verdict).toBe('PENDING')
    expect(failed.checkProtected('change:unrelated').allowed).toBe(true)
  })

  it('keeps prompt refresh idempotent when the sink advances durable journal watermarks', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(2))
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = { complete: true, due: [], triggerSeeds: [], promptRefresh: true }
    const makeSink = (): ReplayEventSink => {
      const base = journalSink(journal)
      return async (event) => {
        const result = await base.sink(event)
        if (result.status === 'persisted' && event.sessionId !== undefined) {
          const area = `${WORKSPACE}::${event.sessionId}`
          await journal.advanceWatermark(area, 'observed', event.sequence)
          await journal.advanceWatermark(area, 'persisted', event.sequence)
        }
        return result
      }
    }
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: makeSink(),
      reconciliation,
    })
    const firstReport = await first.start([{ sessionId: 's1' }])
    expect(firstReport.reconciliation.promptRefresh).toBe(true)
    expect(firstReport.reconciliation.proven).toBe(true)
    expect(reconciliation.applied).toHaveLength(1)

    const second = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: makeSink(),
      reconciliation,
    })
    const secondReport = await second.start([{ sessionId: 's1' }])
    expect(secondReport.reconciliation).toMatchObject({
      promptRefresh: false,
      applied: false,
      proven: true,
    })
    expect(reconciliation.applied).toHaveLength(1)
    expect(secondReport.issues).toEqual([])
  })

  it('delivers durable outbox items idempotently and blocks only their scope', async () => {
    const { journal } = await openJournal()
    await journal.enqueueOutbox({
      id: 'req-scope',
      kind: 'run/requested',
      payload: { scopeId: 'change:alpha' },
      createdAt: 100,
    })
    await journal.enqueueOutbox({
      id: 'req-session',
      kind: 'session/refresh',
      payload: { sessionId: 's9' },
      createdAt: 101,
    })
    const store = new MemoryCheckpointStore()
    const deliveries: string[] = []
    let firstAttempt = true
    const deliverer = async (entry: {
      readonly id: string
      readonly kind: string
    }): Promise<OutboxDeliveryResult> => {
      deliveries.push(entry.id)
      if (entry.id === 'req-scope' && firstAttempt) {
        firstAttempt = false
        return { status: 'retry', reason: 'transport busy' }
      }
      if (entry.id === 'req-session') return { status: 'unresolved', reason: 'session is gone' }
      return { status: 'delivered' }
    }
    const first = createReplay(journal, {
      storage: store,
      deliverOutbox: deliverer,
    })
    const firstReport = await first.start()
    expect(firstReport.outbox).toMatchObject([
      { id: 'req-scope', scopeId: 'change:alpha', status: 'retry', acknowledged: false },
      {
        id: 'req-session',
        scopeId: 'session:s9',
        status: 'unresolved',
        acknowledged: false,
      },
    ])
    expect(first.checkProtected('change:alpha')).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_outbox_pending',
    })
    expect(first.checkProtected('session:s9')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_outbox_unresolved',
    })
    expect(first.checkProtected('change:beta').allowed).toBe(true)
    expect((await journal.pendingOutbox()).map((entry) => entry.id)).toEqual([
      'req-scope',
      'req-session',
    ])

    const restartedDeliverer = async (entry: {
      readonly id: string
    }): Promise<OutboxDeliveryResult> => {
      deliveries.push(entry.id)
      return { status: 'delivered' }
    }
    const second = createReplay(journal, {
      storage: store,
      deliverOutbox: restartedDeliverer,
    })
    const secondReport = await second.start()
    expect(secondReport.outbox).toEqual([
      { id: 'req-scope', scopeId: 'change:alpha', status: 'delivered', acknowledged: true },
      { id: 'req-session', scopeId: 'session:s9', status: 'delivered', acknowledged: true },
    ])
    expect(await journal.pendingOutbox()).toEqual([])
    expect(second.checkProtected('change:alpha').allowed).toBe(true)
    expect(second.checkProtected('session:s9').allowed).toBe(true)
    expect(deliveries).toEqual(['req-scope', 'req-session', 'req-scope', 'req-session'])

    const third = createReplay(journal, { storage: store, deliverOutbox: restartedDeliverer })
    const thirdReport = await third.start()
    expect(thirdReport.outbox).toEqual([])
    expect(deliveries).toHaveLength(4)
  })

  it('preserves saved due and trigger obligations during an incomplete scan', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [
        { key: 'task-a', fingerprint: 'f-a', sessionId: 's1' },
        { key: 'task-b', fingerprint: 'f-b', sessionId: 's1' },
      ],
      triggerSeeds: [
        { key: 'trigger:a', fingerprint: 'g-a' },
        { key: 'trigger:b', fingerprint: 'g-b' },
      ],
      promptRefresh: false,
    }
    const first = createReplay(journal, { snapshots, storage: store, reconciliation })
    const firstReport = await first.start()
    expect(firstReport.reconciliation).toMatchObject({
      complete: true,
      applied: true,
      dueUpserts: 2,
      newTriggers: 2,
      proven: true,
    })
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['task-a', 'task-b'])
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['trigger:a', 'trigger:b'])

    reconciliation.facts = { complete: false, due: [], triggerSeeds: [], promptRefresh: false }
    const partial = createReplay(journal, { snapshots, storage: store, reconciliation })
    const partialReport = await partial.start()
    expect(partialReport.reconciliation).toMatchObject({
      scanned: true,
      complete: false,
      applied: false,
      dueRemoved: 0,
      proven: false,
    })
    expect(reconciliation.applied).toHaveLength(1)
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['task-a', 'task-b'])
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['trigger:a', 'trigger:b'])

    reconciliation.facts = {
      complete: false,
      due: [{ key: 'task-a', fingerprint: 'f-a', sessionId: 's2' }],
      triggerSeeds: [{ key: 'trigger:a', fingerprint: 'g-a' }],
      promptRefresh: false,
    }
    const partialUpdate = createReplay(journal, { snapshots, storage: store, reconciliation })
    const partialUpdateReport = await partialUpdate.start()
    expect(partialUpdateReport.reconciliation).toMatchObject({
      complete: false,
      applied: true,
      dueUpserts: 1,
      dueRemoved: 0,
      newTriggers: 0,
      proven: false,
    })
    expect(reconciliation.applied).toHaveLength(2)
    expect(reconciliation.applied[1]?.dueRemovedKeys).toEqual([])
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['task-a', 'task-b'])
    expect(store.snapshot().due.find((row) => row.key === 'task-a')?.sessions).toEqual(['s1', 's2'])
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['trigger:a', 'trigger:b'])

    reconciliation.facts = {
      complete: true,
      due: [{ key: 'task-a', fingerprint: 'f-a' }],
      triggerSeeds: [{ key: 'trigger:a', fingerprint: 'g-a' }],
      promptRefresh: false,
    }
    const complete = createReplay(journal, { snapshots, storage: store, reconciliation })
    const completeReport = await complete.start()
    expect(completeReport.reconciliation).toMatchObject({
      complete: true,
      applied: true,
      dueRemoved: 1,
      proven: true,
    })
    expect(reconciliation.applied).toHaveLength(3)
    expect(reconciliation.applied[2]?.dueRemovedKeys).toEqual(['task-b'])
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['task-a'])
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['trigger:a', 'trigger:b'])
  })

  it('compacts trigger seeds deterministically so the bounded checkpoint round-trips', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 3,
    })
    const firstReport = await first.start()
    expect(firstReport.reconciliation).toMatchObject({
      complete: true,
      applied: true,
      newTriggers: 3,
      proven: true,
    })
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-a', 't-b', 't-c'])

    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
        { key: 't-d', fingerprint: 'd' },
      ],
      promptRefresh: false,
    }
    const second = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 3,
    })
    const secondReport = await second.start()
    expect(secondReport.reconciliation).toMatchObject({
      complete: true,
      applied: true,
      newTriggers: 1,
      proven: true,
    })
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-b', 't-c', 't-d'])

    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
        { key: 't-d', fingerprint: 'd' },
      ],
      promptRefresh: false,
    }
    const restarted = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 3,
    })
    const restartedReport = await restarted.start()
    expect(restartedReport.integrity).toBe('ok')
    expect(restartedReport.issues).toEqual([])
    expect(restartedReport.reconciliation).toMatchObject({
      complete: true,
      applied: false,
      newTriggers: 0,
      proven: true,
    })
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-b', 't-c', 't-d'])
  })

  it('fails closed globally on reconciliation capacity overflow until recovered', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
      ],
      promptRefresh: false,
    }
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    await first.start()
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-a', 't-b'])

    reconciliation.facts = {
      complete: false,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const overflow = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const overflowReport = await overflow.start()
    expect(overflowReport.reconciliation).toMatchObject({
      complete: false,
      applied: false,
      proven: false,
    })
    expect(overflowReport.reconciliation.error).toContain('incomplete reconciliation cannot evict')
    expect(overflowReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded', retryable: false },
    ])
    expect(overflow.checkProtected('session:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(overflow.checkProtected('*').allowed).toBe(false)
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-a', 't-b'])

    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const recovered = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const recoveredReport = await recovered.start()
    expect(recoveredReport.issues).toEqual([])
    expect(recovered.checkProtected('session:any').allowed).toBe(true)
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-b', 't-c'])

    reconciliation.facts = {
      complete: true,
      due: [
        { key: 'd-a', fingerprint: 'fa' },
        { key: 'd-b', fingerprint: 'fb' },
      ],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const dueSeed = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
      maxDueRows: 2,
    })
    await dueSeed.start()
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['d-a', 'd-b'])

    reconciliation.facts = {
      complete: false,
      due: [
        { key: 'd-a', fingerprint: 'fa' },
        { key: 'd-c', fingerprint: 'fc' },
      ],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const dueOverflow = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
      maxDueRows: 2,
    })
    const dueOverflowReport = await dueOverflow.start()
    expect(dueOverflowReport.reconciliation).toMatchObject({
      complete: false,
      applied: false,
      proven: false,
    })
    expect(dueOverflowReport.reconciliation.error).toContain('due obligations exceed')
    expect(dueOverflowReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(dueOverflow.checkProtected('change:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['d-a', 'd-b'])

    reconciliation.facts = {
      complete: true,
      due: [
        { key: 'd-a', fingerprint: 'fa' },
        { key: 'd-c', fingerprint: 'fc' },
      ],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const dueRecovered = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
      maxDueRows: 2,
    })
    const dueRecoveredReport = await dueRecovered.start()
    expect(dueRecoveredReport.issues).toEqual([])
    expect(dueRecovered.checkProtected('change:any').allowed).toBe(true)
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['d-a', 'd-c'])
  })

  it('blocks globally when reconciliation facts exceed normalization bounds', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [
        { key: 'd-a', fingerprint: 'fa' },
        { key: 'd-b', fingerprint: 'fb' },
        { key: 'd-c', fingerprint: 'fc' },
      ],
      triggerSeeds: [],
      promptRefresh: false,
    }
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxDueRows: 2,
      maxTriggerSeeds: 2,
    })
    const report = await replay.start()
    expect(report.reconciliation).toMatchObject({
      scanned: true,
      complete: false,
      applied: false,
      proven: false,
    })
    expect(report.reconciliation.error).toContain('due rows exceed')
    expect(report.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded', retryable: false },
    ])
    expect(replay.checkProtected('session:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(reconciliation.applied).toHaveLength(0)
    expect(store.saves).toBe(1)
    expect(store.snapshot().capacityBlock).toContain('due rows exceed')

    reconciliation.facts = {
      complete: true,
      due: [{ key: 'd-a', fingerprint: 'fa' }],
      triggerSeeds: [],
      promptRefresh: false,
    }
    const recoveredReport = await replay.start()
    expect(recoveredReport.issues).toEqual([])
    expect(replay.checkProtected('session:any').allowed).toBe(true)
    expect(store.snapshot().due.map((row) => row.key)).toEqual(['d-a'])
    expect(store.snapshot().capacityBlock).toBeUndefined()

    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const appliesBefore = reconciliation.applied.length
    const triggerOverflow = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxDueRows: 2,
      maxTriggerSeeds: 2,
    })
    const triggerReport = await triggerOverflow.start()
    expect(triggerReport.reconciliation.error).toContain('trigger seeds exceed')
    expect(triggerReport.issues).toMatchObject([{ scopeId: '*', code: 'replay_capacity_exceeded' }])
    expect(triggerOverflow.checkProtected('change:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(reconciliation.applied).toHaveLength(appliesBefore)
  })

  it('retains the capacity block across failed restarts until complete reconciliation saves', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
      ],
      promptRefresh: false,
    }
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    await replay.start()
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-a', 't-b'])

    reconciliation.facts = {
      complete: false,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const overflowReport = await replay.start()
    expect(overflowReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(replay.checkProtected('session:any')).toMatchObject({
      allowed: false,
      code: 'replay_capacity_exceeded',
    })

    reconciliation.failScan = true
    const scanFailedReport = await replay.start()
    expect(scanFailedReport.reconciliation).toMatchObject({ proven: false })
    expect(scanFailedReport.reconciliation.error).toContain('workspace scan unavailable')
    expect(scanFailedReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(replay.checkProtected('session:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })

    reconciliation.failScan = false
    reconciliation.facts = {
      complete: false,
      due: [],
      triggerSeeds: [{ key: 't-a', fingerprint: 'a' }],
      promptRefresh: false,
    }
    const partialReport = await replay.start()
    expect(partialReport.reconciliation).toMatchObject({ complete: false, proven: false })
    expect(partialReport.issues).toMatchObject([{ scopeId: '*', code: 'replay_capacity_exceeded' }])
    expect(replay.checkProtected('session:any').allowed).toBe(false)

    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    store.failSave = true
    const saveFailedReport = await replay.start()
    expect(saveFailedReport.saved).toBe(false)
    expect(saveFailedReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(replay.checkProtected('session:any')).toMatchObject({
      allowed: false,
      code: 'replay_capacity_exceeded',
    })

    store.failSave = false
    const recoveredReport = await replay.start()
    expect(recoveredReport.issues).toEqual([])
    expect(recoveredReport.reconciliation.proven).toBe(true)
    expect(replay.checkProtected('session:any').allowed).toBe(true)
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-b', 't-c'])
  })

  it('persists the capacity block across restart until a complete reconciliation save clears it', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-b', fingerprint: 'b' },
      ],
      promptRefresh: false,
    }
    const seed = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    await seed.start()
    reconciliation.facts = {
      complete: false,
      due: [],
      triggerSeeds: [
        { key: 't-a', fingerprint: 'a' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const overflow = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const overflowReport = await overflow.start()
    expect(overflowReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(store.snapshot().capacityBlock).toContain('incomplete reconciliation cannot evict')

    reconciliation.failScan = true
    const restartedFailed = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const failedReport = await restartedFailed.start()
    expect(failedReport.reconciliation).toMatchObject({ proven: false })
    expect(failedReport.issues).toMatchObject([{ scopeId: '*', code: 'replay_capacity_exceeded' }])
    expect(restartedFailed.checkProtected('session:any')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(store.snapshot().capacityBlock).toBeDefined()

    reconciliation.failScan = false
    reconciliation.facts = {
      complete: true,
      due: [],
      triggerSeeds: [
        { key: 't-b', fingerprint: 'b' },
        { key: 't-c', fingerprint: 'c' },
      ],
      promptRefresh: false,
    }
    const restartedRecovered = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const recoveredReport = await restartedRecovered.start()
    expect(recoveredReport.issues).toEqual([])
    expect(restartedRecovered.checkProtected('session:any').allowed).toBe(true)
    expect(store.snapshot().capacityBlock).toBeUndefined()
    expect(store.snapshot().triggers.map((row) => row.key)).toEqual(['t-b', 't-c'])

    const restartedAfter = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxTriggerSeeds: 2,
    })
    const afterReport = await restartedAfter.start()
    expect(afterReport.issues).toEqual([])
    expect(restartedAfter.checkProtected('session:any').allowed).toBe(true)
  })

  it('keeps the cursor set bounded across maxScopes overflow restarts', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    const store = new MemoryCheckpointStore()
    const reconciliation = new FakeReconciliation()
    const hints = [{ sessionId: 's1' }, { sessionId: 's2', scopeId: 'change:beta' }]
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxScopes: 1,
    })
    const firstReport = await replay.start(hints)
    expect(firstReport.integrity).toBe('ok')
    expect(firstReport.issues).toMatchObject([{ scopeId: '*', code: 'replay_capacity_exceeded' }])
    expect(store.snapshot().cursors.map((cursor) => cursor.sessionId)).toEqual(['s1'])
    expect(store.snapshot().capacityBlock).toContain('scopes exceed')
    expect(replay.checkProtected('session:s1')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_capacity_exceeded',
    })
    expect(replay.checkProtected('change:beta').allowed).toBe(false)

    const repeatedReport = await replay.start(hints)
    expect(repeatedReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(store.snapshot().cursors.map((cursor) => cursor.sessionId)).toEqual(['s1'])

    const restartedReplay = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxScopes: 1,
    })
    const restartedReport = await restartedReplay.start(hints)
    expect(restartedReport.integrity).toBe('ok')
    expect(restartedReport.issues).toMatchObject([
      { scopeId: '*', code: 'replay_capacity_exceeded' },
    ])
    expect(store.snapshot().cursors.map((cursor) => cursor.sessionId)).toEqual(['s1'])

    const recoveredReplay = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxScopes: 1,
    })
    const recoveredReport = await recoveredReplay.start([{ sessionId: 's1' }])
    expect(recoveredReport.issues).toEqual([])
    expect(recoveredReport.saved).toBe(true)
    expect(store.snapshot().cursors.map((cursor) => cursor.sessionId)).toEqual(['s1'])
    expect(store.snapshot().capacityBlock).toBeUndefined()
    expect(recoveredReplay.checkProtected('session:s1').allowed).toBe(true)

    const afterRestart = createReplay(journal, {
      snapshots,
      storage: store,
      reconciliation,
      maxScopes: 1,
    })
    const afterReport = await afterRestart.start([{ sessionId: 's1' }])
    expect(afterReport.integrity).toBe('ok')
    expect(afterReport.issues).toEqual([])
    expect(afterRestart.checkProtected('session:s1').allowed).toBe(true)
  })
})

describe('replay safety boundaries', () => {
  it('gates an observed watermark ahead of persistence until DSH replay and reconciliation prove it', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', [dshEvent(0)])
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const first = createReplay(journal, { snapshots, storage: store, applyEvent: sink.sink })
    await first.start([{ sessionId: 's1' }])
    expect(await journal.records()).toHaveLength(1)

    const area = `${WORKSPACE}::s1`
    await journal.advanceWatermark(area, 'observed', 1)
    await journal.advanceWatermark(area, 'persisted', 1)
    await journal.advanceWatermark(area, 'observed', 2)
    snapshots.setSession('s1', [dshEvent(0), dshEvent(1)])

    const secondSink = journalSink(journal)
    const blocked = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: secondSink.sink,
    })
    const blockedReport = await blocked.start([{ sessionId: 's1' }])
    expect(blockedReport.reconstructedEventIds).toEqual(['dsh:s1:1:tool/request'])
    expect(blockedReport.issues).toMatchObject([
      { scopeId: 'session:s1', code: 'replay_watermark_gap', retryable: true },
    ])
    expect(blocked.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'PENDING',
      code: 'replay_watermark_gap',
    })
    expect((await journalEvents(journal)).map((event) => event.sequence)).toEqual([1, 2])

    const reconciliation = new FakeReconciliation()
    const thirdSink = journalSink(journal)
    const proven = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: thirdSink.sink,
      reconciliation,
    })
    const provenReport = await proven.start([{ sessionId: 's1' }])
    expect(provenReport.issues).toEqual([])
    expect(reconciliation.scans[0]?.reason).toBe('replay-gap')
    expect(provenReport.reconciliation.proven).toBe(true)
    expect(proven.checkProtected(replayScopeId('s1')).allowed).toBe(true)
    expect(await journal.records()).toHaveLength(2)
  })

  it('enforces bounded reads and fails closed when the session reader exceeds its range', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(20))
    const store = new MemoryCheckpointStore()
    const hints = [{ sessionId: 's1' }]
    const limits = { maxEventsPerRead: 3, maxReadsPerSession: 2 }

    let sink = journalSink(journal)
    let replay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      ...limits,
    })
    for (let pass = 0; pass < 4; pass += 1) {
      const report = await replay.start(hints)
      expect(report.reads).toBeLessThanOrEqual(2)
      expect(report.sessions[0]?.reads).toBeLessThanOrEqual(2)
      if (pass < 3) {
        expect(report.sessions[0]?.issue?.code).toBe('replay_pending')
        expect(report.sessions[0]?.issue?.retryable).toBe(true)
        expect(replay.checkProtected(replayScopeId('s1')).verdict).toBe('PENDING')
      } else {
        expect(report.issues).toEqual([])
        expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(true)
      }
      sink = journalSink(journal)
      replay = createReplay(journal, {
        snapshots,
        storage: store,
        applyEvent: sink.sink,
        ...limits,
      })
    }
    expect(snapshots.requests).toHaveLength(7)
    for (const request of snapshots.requests) {
      expect(request.maxEvents).toBe(3)
      expect(request.toSeqExclusive - request.fromSeq).toBe(3)
    }
    expect(snapshots.requests.map((request) => request.fromSeq)).toEqual([0, 3, 6, 9, 12, 15, 18])
    expect(await journal.records()).toHaveLength(20)

    const unbounded = new FakeSnapshots()
    unbounded.setSession('s2', sessionEvents(6))
    unbounded.transform = (events, _request, _call, headSeq) => ({
      events: [...events, ...events.slice(0, 1)],
      headSeq,
    })
    const unboundedSink = journalSink(journal)
    const reconciliation = new FakeReconciliation()
    const rejected = createReplay(journal, {
      snapshots: unbounded,
      applyEvent: unboundedSink.sink,
      reconciliation,
      ...limits,
    })
    const rejectedReport = await rejected.start([{ sessionId: 's2' }])
    expect(rejectedReport.issues).toMatchObject([
      {
        scopeId: 'session:s2',
        code: 'replay_range_invalid',
        retryable: false,
        clearableByReconciliation: false,
      },
    ])
    expect(rejected.checkProtected(replayScopeId('s2'))).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_range_invalid',
    })
    expect(unboundedSink.calls).toBe(0)
    expect(await journal.records()).toHaveLength(20)
  })

  it('fails closed on a tampered journal without rewriting checkpoints or applying events', async () => {
    const { journal, directory } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(2))
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const replay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      checkpointKey: STATE_KEY,
    })
    const report = await replay.start([{ sessionId: 's1' }])
    expect(report.issues).toEqual([])
    expect(store.saves).toBe(1)
    expect(replay.checkProtected(replayScopeId('s1')).allowed).toBe(true)

    const segmentDirectory = join(directory, 'journal')
    const [segment] = (await readdir(segmentDirectory)).filter((name) => name.endsWith('.jsonl'))
    expect(segment).toBeDefined()
    const segmentPath = join(segmentDirectory, segment ?? '')
    const original = await readFile(segmentPath, 'utf8')
    const tampered = original.replace('"type":"tool/request"', '"type":"tool/requesX"')
    expect(tampered).not.toBe(original)
    await writeFile(segmentPath, tampered, 'utf8')

    const otherSink = journalSink(journal)
    const tamperedReplay = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: otherSink.sink,
      checkpointKey: STATE_KEY,
      reconciliation: new FakeReconciliation(),
    })
    const tamperedReport = await tamperedReplay.start([{ sessionId: 's1' }])
    expect(tamperedReport.integrity).toBe('failed')
    expect(tamperedReport.issues).toMatchObject([
      { scopeId: '*', code: 'journal_integrity_failed', retryable: false },
    ])
    expect(tamperedReplay.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'journal_integrity_failed',
    })
    expect(tamperedReplay.checkProtected('*').allowed).toBe(false)
    expect(store.saves).toBe(1)
    expect(otherSink.calls).toBe(0)
  })

  it('rejects tampered signed checkpoints and cursors that claim states ahead of the journal', async () => {
    const { journal } = await openJournal()
    const snapshots = new FakeSnapshots()
    snapshots.setSession('s1', sessionEvents(1))
    const store = new MemoryCheckpointStore()
    const sink = journalSink(journal)
    const first = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      checkpointKey: STATE_KEY,
    })
    await first.start([{ sessionId: 's1' }])
    const saved = store.snapshot()
    expect(saved.hmac).toMatch(/^[a-f0-9]{64}$/u)
    expect(store.saves).toBe(1)

    const tamperedState = structuredClone(saved) as unknown as {
      cursors: { nextSessionSeq: number }[]
    }
    const firstCursor = tamperedState.cursors[0]
    if (firstCursor === undefined) throw new Error('expected a stored cursor')
    firstCursor.nextSessionSeq += 10
    store.state = tamperedState
    const tampered = createReplay(journal, {
      snapshots,
      storage: store,
      applyEvent: sink.sink,
      checkpointKey: STATE_KEY,
    })
    const tamperedReport = await tampered.start([{ sessionId: 's1' }])
    expect(tamperedReport.integrity).toBe('failed')
    expect(tamperedReport.issues).toMatchObject([
      { code: 'replay_checkpoint_invalid', retryable: false },
    ])
    expect(tampered.checkProtected('session:s1')).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_checkpoint_invalid',
    })
    expect(store.saves).toBe(1)

    const emptyJournal: ReplayJournalReader = {
      records: () => [],
      watermarks: () => ({}),
    }
    const cursorStore = new MemoryCheckpointStore({
      v: 1,
      workspaceId: WORKSPACE,
      cursors: [
        {
          sessionId: 's1',
          scopeId: replayScopeId('s1'),
          producerId: 'replay:s1',
          producerEpoch: 1,
          nextSessionSeq: 5,
          persistedSequence: 5,
          lastEventId: 'ghost-event',
        },
      ],
      due: [],
      triggers: [],
    } satisfies ReplayCheckpointState)
    const aheadReplay = createReplay(emptyJournal, {
      snapshots,
      storage: cursorStore,
      reconciliation: new FakeReconciliation(),
    })
    const aheadReport = await aheadReplay.start([{ sessionId: 's1' }])
    expect(aheadReport.issues).toMatchObject([
      {
        scopeId: 'session:s1',
        code: 'replay_cursor_mismatch',
        retryable: false,
        clearableByReconciliation: false,
      },
    ])
    expect(aheadReplay.checkProtected(replayScopeId('s1'))).toMatchObject({
      allowed: false,
      verdict: 'DENY',
      code: 'replay_cursor_mismatch',
    })
    expect(cursorStore.saves).toBe(0)

    const invalidDraftReplay = createReplay(emptyJournal, {
      snapshots,
      project: () => [{ eventId: '', kind: 'tool/requested', payload: {} }],
    })
    snapshots.setSession('s3', [dshEvent(0)])
    const invalidDraftReport = await invalidDraftReplay.start([
      { sessionId: 's3', producerId: 'replay:s3', scopeId: 'session:s3' },
    ])
    expect(invalidDraftReport.issues).toMatchObject([
      { scopeId: 'session:s3', code: 'replay_projection_invalid' },
    ])
    expect(invalidDraftReplay.checkProtected('session:s3').allowed).toBe(false)
  })
})
