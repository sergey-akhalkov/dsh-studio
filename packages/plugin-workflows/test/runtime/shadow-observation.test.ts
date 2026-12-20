import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { RUNTIME_CONTRACT_VERSION, type WorkflowEvent } from '../../src/host/runtime/contracts.ts'
import { RuntimeJournal } from '../../src/host/runtime/journal.ts'
import type { ShadowOutcome } from '../../src/host/runtime/shadow.ts'
import {
  assessDowngrade,
  collectRuntimeObligations,
  type ShadowEvaluators,
  ShadowObserver,
} from '../../src/host/shadow-observation.ts'

interface TestEvent {
  readonly eventId: string
  readonly kind: string
  readonly payload?: Readonly<Record<string, unknown>>
}

const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workflows-shadow-'))
  directories.push(directory)
  return directory
}

function runtimeEvent(overrides: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    v: RUNTIME_CONTRACT_VERSION,
    eventId: 'evt-1',
    producerId: 'host-1',
    producerEpoch: 1,
    sequence: 1,
    workspaceId: 'workspace-1',
    sessionId: 'session-1',
    kind: 'tool/requested',
    observedAt: 100,
    payload: { tool: 'read', isWrite: false },
    ...overrides,
  }
}

describe('shadow differential observer', () => {
  it('compares triggers, decisions and obligations with no side effects or authority change', () => {
    const authority = new Map<string, string>([['archive:change-1', 'ALLOW']])
    const authorityBefore = new Map(authority)
    const world = { reviewers: 0, evidence: 0, writes: 0, authority }
    const legacyCalls: string[] = []
    const runtimeCalls: string[] = []
    const legacy: ShadowEvaluators<TestEvent>['legacy'] = (event) => {
      legacyCalls.push(event.eventId)
      return {
        triggers: {
          'definition:task-review': event.kind === 'turn/stopping' ? 'matched' : 'suppressed',
        },
        decisions: { 'gate:verify': 'ALLOW' },
        obligations: ['review:1', 'retro:1'],
      }
    }
    const runtime: ShadowEvaluators<TestEvent>['runtime'] = (event) => {
      runtimeCalls.push(event.eventId)
      return {
        triggers: {
          'definition:task-review': event.kind === 'turn/stopping' ? 'matched' : 'suppressed',
        },
        decisions: { 'gate:verify': 'ALLOW' },
        obligations: ['retro:1', 'review:1', 'retro:1'],
      }
    }
    const observer = new ShadowObserver({ capacity: 4, now: () => 1234 })
    expect(observer.report().verified).toBe(false)
    const record = observer.observe(
      { eventId: 'evt-1', kind: 'turn/stopping', payload: { callId: 'call-1' } },
      { legacy, runtime },
    )
    expect(record.equal).toBe(true)
    expect(record.comparison.differences).toEqual([])
    expect(record.observedAt).toBe(1234)
    expect(legacyCalls).toEqual(['evt-1'])
    expect(runtimeCalls).toEqual(['evt-1'])
    expect(observer.report()).toMatchObject({
      compared: 1,
      equal: 1,
      mismatched: 0,
      failed: 0,
      parity: 1,
      verified: true,
    })
    expect(world).toEqual({ reviewers: 0, evidence: 0, writes: 0, authority: authorityBefore })
    expect(authority).toEqual(authorityBefore)
    expect(authority.get('archive:change-1')).toBe('ALLOW')
  })

  it('reports trigger, decision and obligation drift and invalidates verified parity', () => {
    const observer = new ShadowObserver({ now: () => 7 })
    const legacy: ShadowOutcome = {
      triggers: { 'definition:task-review': 'matched', 'definition:verify': 'matched' },
      decisions: { 'gate:verify': 'ALLOW' },
      obligations: ['review:1', 'retro:1'],
    }
    const clean = observer.observe(
      { eventId: 'evt-ok' },
      { legacy: () => legacy, runtime: () => legacy },
    )
    expect(clean.equal).toBe(true)
    expect(observer.report().verified).toBe(true)
    const drift = observer.observe(
      { eventId: 'evt-drift' },
      {
        legacy: () => legacy,
        runtime: () => ({
          triggers: { 'definition:task-review': 'suppressed' },
          decisions: { 'gate:verify': 'PENDING' },
          obligations: ['review:1'],
        }),
      },
    )
    expect(drift.equal).toBe(false)
    expect(drift.failures).toEqual([])
    expect(drift.comparison.differences).toEqual([
      {
        section: 'triggers',
        key: 'definition:task-review',
        legacy: 'matched',
        runtime: 'suppressed',
      },
      { section: 'triggers', key: 'definition:verify', legacy: 'matched' },
      { section: 'decisions', key: 'gate:verify', legacy: 'ALLOW', runtime: 'PENDING' },
      { section: 'obligations', key: 'retro:1', legacy: 'true', runtime: 'false' },
    ])
    const report = observer.report()
    expect(report).toMatchObject({
      compared: 2,
      equal: 1,
      mismatched: 1,
      failed: 0,
      parity: 0.5,
      verified: false,
    })
    expect(report.differences).toEqual([drift.comparison])
  })

  it('contains throwing, asynchronous and malformed evaluators without breaking the caller', () => {
    const observer = new ShadowObserver({ now: () => 9 })
    const thrown = observer.observe(
      { eventId: 'evt-throw' },
      {
        legacy: () => {
          throw new Error('legacy exploded')
        },
        runtime: () => ({ triggers: { t: 'matched' }, decisions: {}, obligations: [] }),
      },
    )
    expect(thrown.equal).toBe(false)
    expect(thrown.failures).toEqual([{ side: 'legacy', message: 'legacy exploded' }])
    expect(thrown.comparison.differences).toEqual([
      { section: 'triggers', key: 't', runtime: 'matched' },
    ])
    const asynchronous = observer.observe(
      { eventId: 'evt-async' },
      {
        legacy: () =>
          Promise.resolve({
            triggers: {},
            decisions: {},
            obligations: [],
          }) as unknown as ShadowOutcome,
        runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
      },
    )
    expect(asynchronous.equal).toBe(false)
    expect(asynchronous.failures).toEqual([
      { side: 'legacy', message: 'shadow evaluators must be synchronous' },
    ])
    const malformed = observer.observe(
      { eventId: 'evt-invalid' },
      {
        legacy: () => ({ triggers: {}, decisions: {} }) as unknown as ShadowOutcome,
        runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
      },
    )
    expect(malformed.equal).toBe(false)
    expect(malformed.failures).toEqual([
      { side: 'legacy', message: 'evaluator returned an invalid shadow outcome' },
    ])
    const bothFailed = observer.observe(
      { eventId: 'evt-both' },
      {
        legacy: () => {
          throw new Error('legacy failed')
        },
        runtime: () => {
          throw new Error('runtime failed')
        },
      },
    )
    expect(bothFailed.comparison.equal).toBe(true)
    expect(bothFailed.equal).toBe(false)
    expect(bothFailed.failures.map((failure) => failure.side)).toEqual(['legacy', 'runtime'])
    const report = observer.report()
    expect(report.failed).toBe(4)
    expect(report.verified).toBe(false)
  })

  it('rejects non-function, rejected-promise and hostile-getter evaluators safely', async () => {
    const observer = new ShadowObserver({ now: () => 5 })
    const missingLegacy = observer.observe({ eventId: 'evt-missing' }, {
      runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
    } as unknown as ShadowEvaluators<{ eventId: string }>)
    expect(missingLegacy.equal).toBe(false)
    expect(missingLegacy.failures).toEqual([
      { side: 'legacy', message: 'shadow evaluator must be a function' },
    ])

    const rejected = observer.observe(
      { eventId: 'evt-rejected' },
      {
        legacy: () => Promise.reject(new Error('late async failure')) as unknown as ShadowOutcome,
        runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
      },
    )
    expect(rejected.equal).toBe(false)
    expect(rejected.failures).toEqual([
      { side: 'legacy', message: 'shadow evaluators must be synchronous' },
    ])
    await Promise.resolve()

    const hostile = observer.observe(
      { eventId: 'evt-getter' },
      {
        legacy: () =>
          ({
            triggers: {
              get t(): string {
                throw new Error('getter exploded')
              },
            },
            decisions: {},
            obligations: [],
          }) as unknown as ShadowOutcome,
        runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
      },
    )
    expect(hostile.equal).toBe(false)
    expect(hostile.failures).toEqual([{ side: 'legacy', message: 'getter exploded' }])

    const nonObject = observer.observe(
      { eventId: 'evt-null' },
      {
        legacy: () => null as unknown as ShadowOutcome,
        runtime: () => ({ triggers: {}, decisions: {}, obligations: [] }),
      },
    )
    expect(nonObject.equal).toBe(false)
    expect(nonObject.failures).toEqual([
      { side: 'legacy', message: 'evaluator returned an invalid shadow outcome' },
    ])
    const report = observer.report()
    expect(report.failed).toBe(4)
    expect(report.verified).toBe(false)
  })

  it('records optional point metadata, sanitizes capacities and handles malformed events', () => {
    const outcome: ShadowOutcome = {
      triggers: { t: 'matched' },
      decisions: { d: 'ALLOW' },
      obligations: [],
    }
    const observer = new ShadowObserver({ capacity: 0, now: () => 11 })
    const pointed = observer.observe(
      { eventId: 'evt-point' },
      { legacy: () => outcome, runtime: () => outcome },
      { kind: 'decision', id: 'gate:verify' },
    )
    expect(pointed.point).toEqual({ kind: 'decision', id: 'gate:verify' })
    expect(Object.isFrozen(pointed.point)).toBe(true)
    const ignoredPoint = observer.observe(
      { eventId: 'evt-other' },
      { legacy: () => outcome, runtime: () => outcome },
      { kind: 'trigger', id: '' },
    )
    expect(ignoredPoint.point).toBeUndefined()
    expect(observer.records().map((record) => record.eventId)).toEqual(['evt-other'])

    const malformedEvent = observer.observe(null as unknown as { eventId: string }, {
      legacy: () => outcome,
      runtime: () => outcome,
    })
    expect(malformedEvent.eventId).toBe('<invalid-event>')
    expect(malformedEvent.equal).toBe(true)

    const fallback = new ShadowObserver({ capacity: Number.NaN, now: () => 1 })
    for (let index = 0; index < 300; index += 1) {
      fallback.observe(
        { eventId: `evt-${index}` },
        { legacy: () => outcome, runtime: () => outcome },
      )
    }
    expect(fallback.report().compared).toBe(256)
  })

  it('keeps bounded observation records in memory and resets cleanly', async () => {
    const root = await tempDir()
    const workspace = join(root, 'workspace')
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    const sentinel = join(workspace, '.dsh', 'workflows', 'run.json')
    await writeFile(sentinel, '{"signed":true}\n')
    let tick = 0
    const observer = new ShadowObserver({ capacity: 2, now: () => ++tick })
    const outcome: ShadowOutcome = { triggers: {}, decisions: {}, obligations: [] }
    for (const eventId of ['evt-1', 'evt-2', 'evt-3']) {
      observer.observe({ eventId }, { legacy: () => outcome, runtime: () => outcome })
    }
    expect(observer.records().map((record) => record.eventId)).toEqual(['evt-2', 'evt-3'])
    expect(observer.records().map((record) => record.observedAt)).toEqual([2, 3])
    expect(observer.report().compared).toBe(2)
    expect(observer.report().verified).toBe(true)
    observer.clear()
    expect(observer.report()).toMatchObject({
      compared: 0,
      mismatched: 0,
      failed: 0,
      verified: false,
    })
    expect(observer.report().parity).toBe(1)
    expect(await readdir(join(workspace, '.dsh', 'workflows'))).toEqual(['run.json'])
    expect(await readFile(sentinel, 'utf8')).toBe('{"signed":true}\n')
  })
})

describe('rollback with unfinished durable obligations', () => {
  it('requires controlled recovery until durable events and outbox items are settled', async () => {
    const root = await tempDir()
    const workspace = join(root, 'workspace')
    const runsDir = join(workspace, '.dsh', 'workflows', 'runs')
    await mkdir(runsDir, { recursive: true })
    const auth = HostAuth.fromKey(Buffer.alloc(32, 7))
    const legacyRun = { id: 'run-legacy', status: 'running', revision: 3 }
    const legacyFile = join(runsDir, 'run-legacy.json')
    const legacyDocument = {
      ...legacyRun,
      signature: auth.sign('workflows/run/v1', legacyRun),
    }
    await writeFile(legacyFile, `${JSON.stringify(legacyDocument)}\n`)
    const legacyBytes = await readFile(legacyFile)

    const areaDir = join(workspace, '.dsh', 'workflows', 'runtime', 'area')
    const journal = new RuntimeJournal(areaDir, auth.runtimeJournalKey())
    await journal.open()
    expect((await journal.append(runtimeEvent({ eventId: 'evt-1', sequence: 1 }))).status).toBe(
      'accepted',
    )
    expect(
      (
        await journal.append(
          runtimeEvent({
            eventId: 'evt-2',
            sequence: 2,
            kind: 'tool/completed',
            mandatory: true,
          }),
        )
      ).status,
    ).toBe('accepted')
    const area = 'workspace-1::session-1'
    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 1)
    }
    await journal.enqueueOutbox({ id: 'approval-1', kind: 'approval/publish' })
    const journalFiles = async (): Promise<Map<string, Buffer>> => {
      const files = new Map<string, Buffer>()
      const walk = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name)
          if (entry.isDirectory()) await walk(path)
          else if (entry.isFile()) files.set(path, await readFile(path))
        }
      }
      await walk(areaDir)
      return files
    }
    const filesBefore = await journalFiles()

    const readObligations = async (unresolvedEventIds: readonly string[] = []) =>
      collectRuntimeObligations({
        records: await journal.records(),
        watermarks: journal.watermarks(),
        pendingOutbox: await journal.pendingOutbox(),
        unresolvedEventIds,
      })

    const pending = await readObligations(['evt-poison'])
    expect(pending.pendingEvents).toEqual([
      { eventId: 'evt-2', area, sequence: 2, mandatory: true },
    ])
    expect(pending.pendingOutbox).toEqual(['approval-1'])
    const blocked = assessDowngrade(pending)
    expect(blocked.allowed).toBe(false)
    expect(blocked.mode).toBe('controlled-recovery')
    expect(blocked.blockers).toEqual([
      'unsettled-mandatory-event:evt-2',
      'outbox:approval-1',
      'unresolved-event:evt-poison',
    ])
    expect(blocked.action).toContain('controlled recovery')
    expect((await journal.records()).map((record) => record.event.eventId)).toEqual([
      'evt-1',
      'evt-2',
    ])
    expect((await journal.pendingOutbox()).map((entry) => entry.id)).toEqual(['approval-1'])
    const filesAfter = await journalFiles()
    expect([...filesAfter.keys()].sort()).toEqual([...filesBefore.keys()].sort())
    for (const [path, bytes] of filesBefore) expect(filesAfter.get(path)).toEqual(bytes)
    const reopened = new RuntimeJournal(areaDir, auth.runtimeJournalKey())
    await reopened.open()
    expect((await reopened.records()).map((record) => record.event.eventId)).toEqual([
      'evt-1',
      'evt-2',
    ])
    expect((await reopened.pendingOutbox()).map((entry) => entry.id)).toEqual(['approval-1'])
    expect(await readFile(legacyFile)).toEqual(legacyBytes)
    expect(
      auth.verify(
        'workflows/run/v1',
        legacyRun,
        (JSON.parse(legacyBytes.toString('utf8')) as { signature?: unknown }).signature,
      ),
    ).toBe(true)

    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 2)
    }
    expect(await journal.ackOutbox('approval-1')).toBe(true)
    const drained = await readObligations()
    expect(drained).toEqual({
      pendingEvents: [],
      pendingOutbox: [],
      unresolvedEventIds: [],
      journalReadable: true,
    })
    const allowed = assessDowngrade(drained)
    expect(allowed).toMatchObject({ allowed: true, mode: 'normal', blockers: [] })
    expect(await readFile(legacyFile)).toEqual(legacyBytes)
  })

  it('treats any unsettled event or pending outbox as a blocker', () => {
    const snapshot = collectRuntimeObligations({
      records: [{ position: 1, event: runtimeEvent({ eventId: 'evt-1' }), persistedAt: 10 }],
      watermarks: {},
      pendingOutbox: [
        {
          id: 'approval-2',
          kind: 'approval/publish',
          payload: {},
          createdAt: 1,
          attempts: 0,
        },
      ],
    })
    const assessment = assessDowngrade(snapshot)
    expect(assessment.allowed).toBe(false)
    expect(assessment.mode).toBe('controlled-recovery')
    expect(assessment.blockers).toEqual(['unsettled-event:evt-1', 'outbox:approval-2'])
  })

  it('refuses normal downgrade when the runtime journal cannot be read', () => {
    const assessment = assessDowngrade({
      pendingEvents: [],
      pendingOutbox: [],
      unresolvedEventIds: [],
      journalReadable: false,
    })
    expect(assessment.allowed).toBe(false)
    expect(assessment.mode).toBe('controlled-recovery')
    expect(assessment.blockers).toEqual(['journal-unreadable'])
  })
})
