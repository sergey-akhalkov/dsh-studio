import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { RUNTIME_CONTRACT_VERSION, type WorkflowEvent } from '../../src/host/runtime/contracts.ts'
import { RuntimeJournal } from '../../src/host/runtime/journal.ts'
import type { ShadowOutcome } from '../../src/host/runtime/shadow.ts'
import {
  assessShadowRollback,
  parseShadowParityArtifact,
  SHADOW_PARITY_ARTIFACT_KIND,
  SHADOW_PARITY_ARTIFACT_VERSION,
  ShadowHost,
  type ShadowParityArtifact,
  serializeShadowParityArtifact,
  shadowParityArtifact,
} from '../../src/host/shadow-host.ts'
import {
  assessDowngrade,
  collectRuntimeObligations,
  type RuntimeObligationSnapshot,
  type ShadowEvaluators,
} from '../../src/host/shadow-observation.ts'

const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workflows-shadow-host-'))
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

describe('live shadow host adapter', () => {
  it('records trigger, decision and obligation parity without side effects', async () => {
    const root = await tempDir()
    const workspace = join(root, 'workspace')
    const workflowsDir = join(workspace, '.dsh', 'workflows')
    await mkdir(workflowsDir, { recursive: true })
    const sentinel = join(workflowsDir, 'run.json')
    await writeFile(sentinel, '{"signed":true}\n')
    const authority = new Map<string, string>([['archive:change-1', 'ALLOW']])
    const authorityBefore = new Map(authority)
    const effects = { reviewers: 0, evidence: 0, writes: 0, authority }
    let tick = 10
    const host = new ShadowHost({ capacity: 8, now: () => ++tick })
    const calls: string[] = []
    const clean: ShadowOutcome = {
      triggers: { 'definition:task-review': 'matched' },
      decisions: { 'gate:verify': 'ALLOW' },
      obligations: ['review:1', 'retro:1'],
    }
    const triggerRecord = host.observeTrigger(
      'definition:task-review',
      { eventId: 'evt-trigger', kind: 'turn/stopping' },
      {
        legacy: (event) => {
          calls.push(`legacy:${event.eventId}`)
          return { ...clean, obligations: ['retro:1', 'review:1', 'retro:1'] }
        },
        runtime: (event) => {
          calls.push(`runtime:${event.eventId}`)
          return clean
        },
      },
    )
    expect(triggerRecord?.equal).toBe(true)
    expect(triggerRecord?.point).toEqual({ kind: 'trigger', id: 'definition:task-review' })
    expect(triggerRecord?.observedAt).toBe(11)
    const decisionRecord = host.observeDecision(
      'gate:verify',
      { eventId: 'evt-decision', runId: 'run-1' },
      { legacy: () => clean, runtime: () => clean },
    )
    expect(decisionRecord?.point).toEqual({ kind: 'decision', id: 'gate:verify' })
    expect(decisionRecord?.observedAt).toBe(12)
    expect(calls).toEqual(['legacy:evt-trigger', 'runtime:evt-trigger'])
    expect(host.report()).toMatchObject({
      compared: 2,
      equal: 2,
      mismatched: 0,
      failed: 0,
      parity: 1,
      verified: true,
    })
    expect(host.report().differences).toEqual([])
    expect(effects).toEqual({ reviewers: 0, evidence: 0, writes: 0, authority: authorityBefore })
    expect(authority).toEqual(authorityBefore)
    expect(await readdir(workflowsDir)).toEqual(['run.json'])
    expect(await readFile(sentinel, 'utf8')).toBe('{"signed":true}\n')
  })

  it('records trigger, decision and obligation drift and blocks ownership switch', () => {
    const host = new ShadowHost({ now: () => 20 })
    const legacy: ShadowOutcome = {
      triggers: { 'definition:task-review': 'matched', 'definition:verify': 'matched' },
      decisions: { 'gate:verify': 'ALLOW', 'gate:archive': 'ALLOW' },
      obligations: ['review:1', 'retro:1'],
    }
    host.observeTrigger(
      'definition:task-review',
      { eventId: 'evt-clean' },
      { legacy: () => legacy, runtime: () => legacy },
    )
    const drift = host.observeDecision(
      'gate:verify',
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
    expect(drift?.equal).toBe(false)
    expect(drift?.comparison.differences).toEqual([
      {
        section: 'triggers',
        key: 'definition:task-review',
        legacy: 'matched',
        runtime: 'suppressed',
      },
      { section: 'triggers', key: 'definition:verify', legacy: 'matched' },
      { section: 'decisions', key: 'gate:archive', legacy: 'ALLOW' },
      { section: 'decisions', key: 'gate:verify', legacy: 'ALLOW', runtime: 'PENDING' },
      { section: 'obligations', key: 'retro:1', legacy: 'true', runtime: 'false' },
    ])
    const report = host.report()
    expect(report).toMatchObject({
      compared: 2,
      equal: 1,
      mismatched: 1,
      failed: 0,
      parity: 0.5,
      verified: false,
    })
    expect(report.differences).toEqual([drift?.comparison])
    const drained: RuntimeObligationSnapshot = {
      pendingEvents: [],
      pendingOutbox: [],
      unresolvedEventIds: [],
      journalReadable: true,
    }
    const rollback = host.assessRollback(drained)
    expect(rollback.ownershipSwitchAllowed).toBe(false)
    expect(rollback.parityVerified).toBe(false)
    expect(rollback.parityBlockers).toEqual(['shadow-parity-drift:1'])
    expect(rollback.downgrade).toMatchObject({ allowed: true, mode: 'normal', blockers: [] })
  })

  it('isolates throwing, async, malformed and non-function evaluators', async () => {
    const host = new ShadowHost({ now: () => 30 })
    const clean = (): ShadowOutcome => ({ triggers: {}, decisions: {}, obligations: [] })
    const thrown = host.observeTrigger(
      'definition:verify',
      { eventId: 'evt-throw' },
      {
        legacy: () => {
          throw new Error('legacy exploded')
        },
        runtime: clean,
      },
    )
    expect(thrown?.equal).toBe(false)
    expect(thrown?.failures).toEqual([{ side: 'legacy', message: 'legacy exploded' }])

    const asyncRecord = host.observeDecision(
      'gate:verify',
      { eventId: 'evt-async' },
      {
        legacy: () => Promise.reject(new Error('late rejection')) as unknown as ShadowOutcome,
        runtime: clean,
      },
    )
    expect(asyncRecord?.failures).toEqual([
      { side: 'legacy', message: 'shadow evaluators must be synchronous' },
    ])
    await Promise.resolve()

    const malformed = host.observeTrigger(
      'definition:verify',
      { eventId: 'evt-malformed' },
      {
        legacy: () => ({ triggers: {}, decisions: {} }) as unknown as ShadowOutcome,
        runtime: clean,
      },
    )
    expect(malformed?.failures).toEqual([
      { side: 'legacy', message: 'evaluator returned an invalid shadow outcome' },
    ])

    const notFunctions = host.observeDecision('gate:verify', { eventId: 'evt-no-fn' }, {
      legacy: 'not-a-function',
      runtime: clean,
    } as unknown as ShadowEvaluators<{
      eventId: string
    }>)
    expect(notFunctions?.failures).toEqual([
      { side: 'legacy', message: 'shadow evaluator must be a function' },
    ])

    expect(
      host.observeTrigger('', { eventId: 'evt-bad-point' }, { legacy: clean, runtime: clean }),
    ).toBeUndefined()
    expect(
      host.observeTrigger('definition:verify', {} as { eventId: string }, {
        legacy: clean,
        runtime: clean,
      }),
    ).toBeUndefined()
    expect(
      host.observeDecision('gate:verify', null as never, { legacy: clean, runtime: clean }),
    ).toBeUndefined()
    expect(
      host.observeTrigger(
        'definition:verify',
        { eventId: 'evt-good' },
        { legacy: clean, runtime: clean },
      )?.equal,
    ).toBe(true)
    expect(host.report()).toMatchObject({
      compared: 5,
      equal: 1,
      mismatched: 4,
      failed: 4,
      verified: false,
    })
  })

  it('bounds live records and produces a stable serializable artifact', () => {
    let tick = 0
    const host = new ShadowHost({ capacity: 2, now: () => ++tick })
    const outcome: ShadowOutcome = {
      triggers: { t: 'matched' },
      decisions: { d: 'ALLOW' },
      obligations: [],
    }
    for (const eventId of ['evt-1', 'evt-2', 'evt-3']) {
      host.observeTrigger(
        'trigger:t',
        { eventId },
        { legacy: () => outcome, runtime: () => outcome },
      )
    }
    expect(host.records().map((record) => record.eventId)).toEqual(['evt-2', 'evt-3'])
    expect(host.report()).toMatchObject({
      compared: 2,
      equal: 2,
      mismatched: 0,
      failed: 0,
      verified: true,
    })

    const downgrade = {
      mode: 'controlled-recovery' as const,
      allowed: false,
      blockers: ['unsettled-mandatory-event:evt-9'],
      action: 'keep legacy ownership paused',
    }
    const artifact = host.artifact({ at: 1234, downgrade })
    expect(artifact).toMatchObject({
      v: SHADOW_PARITY_ARTIFACT_VERSION,
      kind: SHADOW_PARITY_ARTIFACT_KIND,
      at: 1234,
      downgrade,
    })
    const serialized = serializeShadowParityArtifact(artifact)
    expect(serialized).toBe(host.serialize({ at: 1234, downgrade }))
    expect(serialized.endsWith('\n')).toBe(true)
    expect(serializeShadowParityArtifact(artifact)).toBe(serialized)
    const parsed = parseShadowParityArtifact(serialized)
    expect(parsed.error).toBeUndefined()
    expect(parsed.artifact).toEqual(artifact)
    expect(serializeShadowParityArtifact(parsed.artifact as ShadowParityArtifact)).toBe(serialized)

    const reordered = shadowParityArtifact(
      {
        differences: [],
        verified: true,
        parity: 1,
        failed: 0,
        mismatched: 0,
        equal: 2,
        compared: 2,
      },
      { at: 1234, downgrade },
    )
    expect(serializeShadowParityArtifact(reordered)).toBe(serialized)
  })

  it('rejects malformed parity artifacts without throwing', () => {
    const validReport = {
      compared: 1,
      equal: 1,
      mismatched: 0,
      failed: 0,
      parity: 1,
      verified: true,
      differences: [],
    }
    const valid = { v: 1, kind: SHADOW_PARITY_ARTIFACT_KIND, at: 10, report: validReport }
    const cases: readonly [string, string][] = [
      ['not json', '{'],
      ['root array', '[]'],
      ['unknown root field', JSON.stringify({ ...valid, extra: true })],
      ['wrong version', JSON.stringify({ ...valid, v: 2 })],
      ['wrong kind', JSON.stringify({ ...valid, kind: 'other' })],
      ['bad timestamp', JSON.stringify({ ...valid, at: 'now' })],
      ['negative count', JSON.stringify({ ...valid, report: { ...validReport, compared: -1 } })],
      ['bad parity', JSON.stringify({ ...valid, report: { ...validReport, parity: 2 } })],
      ['bad verified', JSON.stringify({ ...valid, report: { ...validReport, verified: 'yes' } })],
      [
        'bad differences',
        JSON.stringify({ ...valid, report: { ...validReport, differences: {} } }),
      ],
      [
        'bad comparison',
        JSON.stringify({
          ...valid,
          report: {
            ...validReport,
            differences: [
              { eventId: 'e', equal: false, differences: [], legacy: validReport, runtime: {} },
            ],
          },
        }),
      ],
      [
        'bad difference section',
        JSON.stringify({
          ...valid,
          report: {
            ...validReport,
            differences: [
              {
                eventId: 'e',
                equal: false,
                differences: [{ section: 'other', key: 'k' }],
                legacy: { triggers: {}, decisions: {}, obligations: [] },
                runtime: { triggers: {}, decisions: {}, obligations: [] },
              },
            ],
          },
        }),
      ],
      [
        'bad outcome record',
        JSON.stringify({
          ...valid,
          report: {
            ...validReport,
            differences: [
              {
                eventId: 'e',
                equal: true,
                differences: [],
                legacy: { triggers: { t: 1 }, decisions: {}, obligations: [] },
                runtime: { triggers: {}, decisions: {}, obligations: [] },
              },
            ],
          },
        }),
      ],
      [
        'bad downgrade mode',
        JSON.stringify({
          ...valid,
          downgrade: { mode: 'rollback', allowed: true, blockers: [], action: 'x' },
        }),
      ],
      [
        'bad downgrade blockers',
        JSON.stringify({
          ...valid,
          downgrade: { mode: 'normal', allowed: true, blockers: [1], action: 'x' },
        }),
      ],
    ]
    for (const [name, json] of cases) {
      const parsed = parseShadowParityArtifact(json)
      expect(parsed.artifact, name).toBeUndefined()
      expect(parsed.error, name).toBeTypeOf('string')
    }
    expect(parseShadowParityArtifact(JSON.stringify(valid)).artifact).toEqual(valid)
  })

  it('assesses ownership switch and downgrade policies fail-closed', () => {
    const drained: RuntimeObligationSnapshot = {
      pendingEvents: [],
      pendingOutbox: [],
      unresolvedEventIds: [],
      journalReadable: true,
    }
    const pending: RuntimeObligationSnapshot = {
      ...drained,
      pendingEvents: [{ eventId: 'evt-2', area: 'a', sequence: 2, mandatory: true }],
      pendingOutbox: ['approval-1'],
    }
    const empty = assessShadowRollback(
      {
        compared: 0,
        equal: 0,
        mismatched: 0,
        failed: 0,
        parity: 1,
        verified: false,
        differences: [],
      },
      drained,
    )
    expect(empty).toMatchObject({
      ownershipSwitchAllowed: false,
      parityVerified: false,
      parityBlockers: ['no-shadow-observations'],
    })
    expect(empty.downgrade).toMatchObject({ allowed: true, mode: 'normal' })

    const fabricatedDrift = assessShadowRollback(
      {
        compared: 1,
        equal: 1,
        mismatched: 1,
        failed: 0,
        parity: 1,
        verified: true,
        differences: [],
      },
      drained,
    )
    expect(fabricatedDrift.ownershipSwitchAllowed).toBe(false)
    expect(fabricatedDrift.parityBlockers).toEqual(['shadow-parity-drift:1'])

    const fabricatedFailure = assessShadowRollback(
      {
        compared: 1,
        equal: 1,
        mismatched: 0,
        failed: 1,
        parity: 1,
        verified: true,
        differences: [],
      },
      pending,
    )
    expect(fabricatedFailure.ownershipSwitchAllowed).toBe(false)
    expect(fabricatedFailure.parityBlockers).toEqual(['shadow-evaluator-failure:1'])
    expect(fabricatedFailure.downgrade).toMatchObject({
      allowed: false,
      mode: 'controlled-recovery',
      blockers: ['unsettled-mandatory-event:evt-2', 'outbox:approval-1'],
    })

    const inconsistent = assessShadowRollback(
      {
        compared: 2,
        equal: 2,
        mismatched: 0,
        failed: 0,
        parity: 0.5,
        verified: true,
        differences: [],
      },
      drained,
    )
    expect(inconsistent.ownershipSwitchAllowed).toBe(false)
    expect(inconsistent.parityBlockers).toEqual(['shadow-parity-unverified'])

    const verified = assessShadowRollback(
      {
        compared: 2,
        equal: 2,
        mismatched: 0,
        failed: 0,
        parity: 1,
        verified: true,
        differences: [],
      },
      drained,
    )
    expect(verified).toMatchObject({
      ownershipSwitchAllowed: true,
      parityVerified: true,
      parityBlockers: [],
      downgrade: { allowed: true, mode: 'normal', blockers: [] },
    })
  })
})

describe('rollback with real journal and signed legacy runs', () => {
  it('preserves unfinished obligations, records controlled recovery and keeps JSON/HMAC compatible', async () => {
    const root = await tempDir()
    const workspace = join(root, 'workspace')
    const runsDir = join(workspace, '.dsh', 'workflows', 'runs')
    await mkdir(runsDir, { recursive: true })
    const auth = HostAuth.fromKey(Buffer.alloc(32, 9))
    const legacyRun = { id: 'run-legacy', status: 'running', revision: 4 }
    const legacyFile = join(runsDir, 'run-legacy.json')
    const legacyDocument = {
      ...legacyRun,
      signature: auth.sign('workflows/run/v1', legacyRun),
    }
    await writeFile(legacyFile, `${JSON.stringify(legacyDocument)}\n`)
    const legacyBytes = await readFile(legacyFile)

    const areaDir = join(workspace, '.dsh', 'workflows', 'runtime', 'area')
    const key = auth.runtimeJournalKey()
    const journal = new RuntimeJournal(areaDir, key)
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

    const snapshotFiles = async (): Promise<Map<string, Buffer>> => {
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
    const filesBefore = await snapshotFiles()

    const readObligations = async (
      unresolvedEventIds: readonly string[] = [],
    ): Promise<RuntimeObligationSnapshot> =>
      collectRuntimeObligations({
        records: await journal.records(),
        watermarks: journal.watermarks(),
        pendingOutbox: await journal.pendingOutbox(),
        unresolvedEventIds,
      })

    const host = new ShadowHost({ now: () => 500 })
    const clean: ShadowOutcome = {
      triggers: { 'definition:task-review': 'matched' },
      decisions: { 'gate:verify': 'ALLOW' },
      obligations: ['review:1'],
    }
    host.observeTrigger(
      'definition:task-review',
      { eventId: 'shadow-1' },
      { legacy: () => clean, runtime: () => clean },
    )

    const pending = await readObligations(['evt-poison'])
    expect(pending.pendingEvents).toEqual([
      { eventId: 'evt-2', area, sequence: 2, mandatory: true },
    ])
    expect(pending.pendingOutbox).toEqual(['approval-1'])
    expect(pending.unresolvedEventIds).toEqual(['evt-poison'])

    const rollback = host.assessRollback(pending)
    expect(rollback.ownershipSwitchAllowed).toBe(true)
    expect(rollback.parityVerified).toBe(true)
    expect(rollback.downgrade.allowed).toBe(false)
    expect(rollback.downgrade.mode).toBe('controlled-recovery')
    expect(rollback.downgrade.blockers).toEqual([
      'unsettled-mandatory-event:evt-2',
      'outbox:approval-1',
      'unresolved-event:evt-poison',
    ])
    const artifact = host.artifact({ at: 501, downgrade: host.downgrade(pending) })
    expect(artifact.report.verified).toBe(true)
    expect(artifact.downgrade).toEqual(rollback.downgrade)
    const parsed = parseShadowParityArtifact(serializeShadowParityArtifact(artifact))
    expect(parsed.error).toBeUndefined()
    expect(parsed.artifact).toEqual(artifact)
    expect(parsed.artifact?.downgrade).toMatchObject({
      mode: 'controlled-recovery',
      allowed: false,
    })

    // Assessment and artifact creation never rewrite the runtime journal or signed legacy runs.
    const filesAfter = await snapshotFiles()
    expect([...filesAfter.keys()].sort()).toEqual([...filesBefore.keys()].sort())
    for (const [path, bytes] of filesBefore) expect(filesAfter.get(path)).toEqual(bytes)
    expect(await readFile(legacyFile)).toEqual(legacyBytes)
    expect(
      auth.verify(
        'workflows/run/v1',
        legacyRun,
        (JSON.parse(legacyBytes.toString('utf8')) as { signature?: unknown }).signature,
      ),
    ).toBe(true)

    // A fresh journal instance with the same HMAC key still verifies JSON/HMAC records and outbox.
    const reopened = new RuntimeJournal(areaDir, key)
    await reopened.open()
    expect((await reopened.records()).map((record) => record.event.eventId)).toEqual([
      'evt-1',
      'evt-2',
    ])
    expect((await reopened.pendingOutbox()).map((entry) => entry.id)).toEqual(['approval-1'])

    for (const stage of ['observed', 'persisted', 'applied', 'settled'] as const) {
      await journal.advanceWatermark(area, stage, 2)
    }
    expect(await journal.ackOutbox('approval-1')).toBe(true)
    const drained = await readObligations()
    const recovered = host.assessRollback(drained)
    expect(recovered.ownershipSwitchAllowed).toBe(true)
    expect(recovered.downgrade).toMatchObject({ allowed: true, mode: 'normal', blockers: [] })
    const normalArtifact = host.artifact({ at: 502, downgrade: host.downgrade(drained) })
    expect(
      parseShadowParityArtifact(serializeShadowParityArtifact(normalArtifact)).artifact?.downgrade,
    ).toMatchObject({ mode: 'normal', allowed: true })
    expect(await readFile(legacyFile)).toEqual(legacyBytes)
  })

  it('detects a tampered runtime journal by HMAC and keeps downgrade in controlled recovery', async () => {
    const root = await tempDir()
    const areaDir = join(root, 'area')
    const auth = HostAuth.fromKey(Buffer.alloc(32, 5))
    const journal = new RuntimeJournal(areaDir, auth.runtimeJournalKey())
    await journal.open()
    await journal.append(runtimeEvent({ eventId: 'evt-1', sequence: 1, mandatory: true }))
    const segmentDir = join(areaDir, 'journal')
    const segments = await readdir(segmentDir)
    const segment = segments.find((name) => name.endsWith('.jsonl'))
    expect(segment).toBeDefined()
    const path = join(segmentDir, segment as string)
    const original = await readFile(path, 'utf8')
    const record = JSON.parse(original.trim()) as { checksum: string }
    const replacement = `${record.checksum.slice(0, -1)}${record.checksum.endsWith('0') ? '1' : '0'}`
    await writeFile(path, original.replace(record.checksum, replacement))
    let journalReadable = true
    let records: Awaited<ReturnType<RuntimeJournal['records']>> = []
    let watermarks: ReturnType<RuntimeJournal['watermarks']> = {}
    let outbox: Awaited<ReturnType<RuntimeJournal['pendingOutbox']>> = []
    try {
      const reopened = new RuntimeJournal(areaDir, auth.runtimeJournalKey())
      await reopened.open()
      records = await reopened.records()
      watermarks = reopened.watermarks()
      outbox = await reopened.pendingOutbox()
    } catch {
      journalReadable = false
    }
    expect(journalReadable).toBe(false)
    const obligations = collectRuntimeObligations({
      records,
      watermarks,
      pendingOutbox: outbox,
      journalReadable,
    })
    expect(assessDowngrade(obligations)).toMatchObject({
      allowed: false,
      mode: 'controlled-recovery',
      blockers: ['journal-unreadable'],
    })
  })
})
