import { describe, expect, it } from 'vitest'
import {
  type CompactPayload,
  type DecisionBoundaries,
  type DefinitionsState,
  type GateRequest,
  MAX_EVENT_PAYLOAD_BYTES,
  type PreparedDecision,
  RUNTIME_CONTRACT_VERSION,
} from '../../src/host/runtime/contracts.ts'
import {
  type EventInput,
  EventIntake,
  type EventRejection,
  type EventSubmitAccepted,
  type EventSubmitResult,
  eventArea,
  WORKFLOW_EVENT_KINDS,
} from '../../src/host/runtime/event-intake.ts'
import {
  type ProjectionChange,
  ProjectionStore,
  preparedDecisionKey,
} from '../../src/host/runtime/projections.ts'

function input(overrides: Partial<EventInput> = {}): EventInput {
  return {
    workspaceId: 'ws-1',
    sessionId: 'session-1',
    kind: 'turn/started',
    observedAt: 100,
    payload: { step: 1 },
    ...overrides,
  }
}

function accepted(result: EventSubmitResult): EventSubmitAccepted {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(result.message)
  return result
}

function rejected(result: EventSubmitResult): EventRejection {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected a structured rejection')
  return result
}

const boundaries: DecisionBoundaries = {
  runtimeEpoch: 2,
  workspaceGeneration: 4,
  definitionsRevision: 'defs-1',
  storeRevision: 'store-1',
  changeRevision: 'change-1',
  evidenceRevision: 'evidence-1',
  ownerFrontier: 9,
  evaluatedThrough: 12,
}

const readyDefinitions: DefinitionsState = { state: 'ready', revision: 'defs-1' }

function decision(overrides: Partial<PreparedDecision> = {}): PreparedDecision {
  return {
    scopeId: 'scope-1',
    operation: 'workflows-start',
    verdict: 'ALLOW',
    reason: 'ready',
    boundaries,
    operationFingerprint: 'op-1',
    expiresAt: 200,
    authorizationId: 'auth-1',
    ...overrides,
  }
}

function request(overrides: Partial<GateRequest> = {}): GateRequest {
  return {
    scopeId: 'scope-1',
    operation: 'workflows-start',
    operationFingerprint: 'op-1',
    boundaries,
    now: 100,
    ...overrides,
  }
}

describe('EventIntake', () => {
  it('accepts ordered events, allocates per-producer sequences and answers idempotent retries', () => {
    let generated = 0
    let now = 1000
    const intake = new EventIntake({
      producerId: 'host-1',
      producerEpoch: 3,
      now: () => now,
      idFactory: () => `auto-${++generated}`,
    })
    const firstInput = input({ eventId: 'evt-a' })
    const firstResult = intake.submit(firstInput)
    expect(firstResult).not.toBeInstanceOf(Promise)
    const first = accepted(firstResult)
    expect(first.receipt).toEqual({
      ok: true,
      requestId: 'evt-a',
      eventId: 'evt-a',
      producerId: 'host-1',
      producerEpoch: 3,
      sequence: 1,
      area: 'ws-1::session-1',
      status: 'submitted',
      durable: false,
      phase: 'queued',
      queued: true,
      coalesced: false,
      mandatory: false,
    })
    expect(first.entry.event.v).toBe(RUNTIME_CONTRACT_VERSION)
    expect(first.entry.event).toMatchObject({
      eventId: 'evt-a',
      producerId: 'host-1',
      producerEpoch: 3,
      sequence: 1,
      workspaceId: 'ws-1',
      sessionId: 'session-1',
      kind: 'turn/started',
      observedAt: 100,
      payload: { step: 1 },
    })

    now = 1010
    const second = accepted(
      intake.submit(
        input({ kind: 'tool/requested', payload: { tool: 'read' }, v: RUNTIME_CONTRACT_VERSION }),
      ),
    )
    expect(second.receipt.eventId).toBe('auto-1')
    expect(second.receipt.sequence).toBe(2)
    expect(intake.pendingForPersistence().map((entry) => entry.event.eventId)).toEqual([
      'evt-a',
      'auto-1',
    ])
    const pendingCopy = intake.pendingForPersistence() as unknown as unknown[]
    pendingCopy.push('tamper')
    expect(intake.pendingForPersistence()).toHaveLength(2)

    // Retry with the same explicit eventId returns the exact receipt and queued entry,
    // even when the retry carries a newer observation timestamp.
    const retried = accepted(intake.submit({ ...firstInput, observedAt: 9999 }))
    expect(retried.receipt).toBe(first.receipt)
    expect(retried.entry).toBe(first.entry)
    expect(intake.pendingForPersistence()).toHaveLength(2)
    const conflict = rejected(intake.submit(input({ eventId: 'evt-a', payload: { step: 2 } })))
    expect(conflict).toMatchObject({
      reason: 'event_id_conflict',
      retryable: false,
      invalidatedMandatory: false,
    })
    expect(intake.metrics(1010).depth).toBe(2)

    // Sequences are monotonic per producer and independent across producers.
    const other = accepted(
      intake.submit(input({ producerId: 'host-2', producerEpoch: 7, kind: 'tool/completed' })),
    )
    expect(other.receipt).toMatchObject({ producerId: 'host-2', producerEpoch: 7, sequence: 1 })
    const thirdHost = accepted(intake.submit(input({ kind: 'step/started', payload: { step: 2 } })))
    expect(thirdHost.receipt.sequence).toBe(3)
    const nextOther = accepted(intake.submit(input({ producerId: 'host-2', kind: 'step/started' })))
    expect(nextOther.receipt.sequence).toBe(2)
    expect(rejected(intake.submit(input({ producerId: 'host-1', producerEpoch: 2 }))).reason).toBe(
      'producer_epoch_mismatch',
    )
    expect(rejected(intake.submit(input({ sequence: 3 }))).reason).toBe('sequence_regression')
    expect(rejected(intake.submit(input({ sequence: 1 }))).reason).toBe('sequence_regression')
    const explicit = accepted(intake.submit(input({ sequence: 9 })))
    expect(explicit.receipt.sequence).toBe(9)
    expect(accepted(intake.submit(input())).receipt.sequence).toBe(10)
  })

  it('rejects oversized payloads, malformed events and bounded queues without losing state', () => {
    const intake = new EventIntake({
      maxItems: 2,
      maxBytes: 100_000,
      mandatoryReserveItems: 1,
      mandatoryReserveBytes: 0,
      now: () => 500,
      idFactory: (() => {
        let next = 0
        return () => `q-${++next}`
      })(),
    })
    const oversizedPayload = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`field_${index}`, 'x'.repeat(600)]),
    ) as unknown as CompactPayload
    const oversized = rejected(intake.submit(input({ payload: oversizedPayload })))
    expect(oversized.reason).toBe('payload_too_large')
    expect(oversized.retryable).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(oversizedPayload), 'utf8')).toBeGreaterThan(
      MAX_EVENT_PAYLOAD_BYTES,
    )
    const malformed = rejected(
      intake.submit(input({ payload: { nested: { bad: true } } as unknown as CompactPayload })),
    )
    expect(malformed.reason).toBe('invalid_event')
    const unknownKind = rejected(
      intake.submit(input({ kind: 'unknown/kind' as EventInput['kind'] })),
    )
    expect(unknownKind.reason).toBe('invalid_event')
    expect(intake.metrics(500)).toMatchObject({ depth: 0, bytes: 0, rejectedCount: 3 })

    const first = accepted(intake.submit(input({ kind: 'tool/requested', payload: { tool: 'a' } })))
    const secondTry = rejected(
      intake.submit(input({ kind: 'tool/requested', payload: { tool: 'b' } })),
    )
    expect(secondTry).toMatchObject({
      reason: 'queue_full',
      retryable: true,
      invalidatedMandatory: false,
      area: 'ws-1::session-1',
    })
    const mandatory = accepted(
      intake.submit(input({ kind: 'gate/requested', payload: { gate: 'g' }, mandatory: true })),
    )
    expect(mandatory.receipt.sequence).toBe(first.receipt.sequence + 1)
    expect(intake.metrics(500)).toMatchObject({
      depth: 2,
      mandatoryDepth: 1,
      overflowCount: 1,
      mandatoryOverflowCount: 0,
      mandatoryInvalidated: false,
    })
    expect(intake.isMandatoryInvalidated()).toBe(false)
    expect(intake.pendingForPersistence()).toHaveLength(2)
  })

  it('bounds queued bytes while keeping reserved bytes for mandatory events', () => {
    const intake = new EventIntake({
      maxItems: 10,
      maxBytes: 700,
      mandatoryReserveItems: 0,
      mandatoryReserveBytes: 300,
      now: () => 100,
    })
    const first = accepted(
      intake.submit(input({ kind: 'tool/requested', payload: { pad: 'x'.repeat(80) } })),
    )
    expect(first.entry.bytes).toBeLessThan(400)
    const overflow = rejected(
      intake.submit(input({ kind: 'tool/completed', payload: { pad: 'y'.repeat(80) } })),
    )
    expect(overflow.reason).toBe('queue_full')
    expect(intake.metrics(100).depth).toBe(1)
    expect(intake.metrics(100).bytes).toBe(first.entry.bytes)
    const mandatory = accepted(
      intake.submit(
        input({ kind: 'gate/requested', payload: { pad: 'z'.repeat(80) }, mandatory: true }),
      ),
    )
    expect(mandatory.ok).toBe(true)
    const metrics = intake.metrics(100)
    expect(metrics.depth).toBe(2)
    expect(metrics.bytes).toBeLessThanOrEqual(700)
    expect(metrics.bytes).toBe(first.entry.bytes + mandatory.entry.bytes)
    expect(metrics.coalescedCount).toBe(0)
  })

  it('refuses mandatory overflow explicitly, notifies listener and invalidates mandatory', () => {
    const overflows: EventRejection[] = []
    const intake = new EventIntake({
      maxItems: 2,
      maxBytes: 100_000,
      mandatoryReserveItems: 1,
      mandatoryReserveBytes: 0,
      now: () => 100,
      onOverflow: (rejection) => {
        overflows.push(rejection)
        throw new Error('overflow observer failure must not escape')
      },
    })
    const area = 'ws-1::session-1'
    accepted(intake.submit(input({ eventId: 'ordinary-1', kind: 'tool/requested' })))
    accepted(
      intake.submit(input({ eventId: 'mandatory-1', kind: 'gate/requested', mandatory: true })),
    )
    const overflow = rejected(
      intake.submit(input({ eventId: 'mandatory-2', kind: 'gate/requested', mandatory: true })),
    )
    expect(overflow).toMatchObject({
      reason: 'mandatory_overflow',
      retryable: true,
      invalidatedMandatory: true,
      eventId: 'mandatory-2',
      area,
    })
    expect(overflows).toEqual([overflow])
    expect(intake.isMandatoryInvalidated()).toBe(true)
    expect(intake.metrics(100)).toMatchObject({
      depth: 2,
      mandatoryDepth: 1,
      overflowCount: 1,
      mandatoryOverflowCount: 1,
      rejectedCount: 1,
      mandatoryInvalidated: true,
    })
    expect(intake.pendingForPersistence().map((entry) => entry.event.eventId)).toEqual([
      'ordinary-1',
      'mandatory-1',
    ])
    // A retryable refusal is not cached as an accepted eventId; once capacity frees it succeeds.
    expect(intake.markPersisted(area, 1)).toBe(true)
    const retried = accepted(
      intake.submit(input({ eventId: 'mandatory-2', kind: 'gate/requested', mandatory: true })),
    )
    expect(retried.receipt.sequence).toBe(3)
    expect(intake.pendingForPersistence().map((entry) => entry.event.eventId)).toEqual([
      'mandatory-1',
      'mandatory-2',
    ])
  })

  it('coalesces equivalent standard invalidations but never mandatory or distinct ones', () => {
    let generated = 0
    const intake = new EventIntake({
      now: () => 42,
      idFactory: () => `gen-${++generated}`,
    })
    const first = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 10,
          payload: { paths: ['a.ts'], revision: 1 },
        }),
      ),
    )
    const merged = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 11,
          payload: { revision: 1, paths: ['a.ts'] },
        }),
      ),
    )
    expect(merged.receipt.coalesced).toBe(true)
    expect(merged.entry).toBe(first.entry)
    expect(merged.receipt.eventId).toBe(first.receipt.eventId)
    expect(merged.receipt.sequence).toBe(first.receipt.sequence)
    expect(intake.metrics(42)).toMatchObject({ depth: 1, coalescedCount: 1 })

    const distinct = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 12,
          payload: { paths: ['b.ts'], revision: 1 },
        }),
      ),
    )
    expect(distinct.receipt.eventId).not.toBe(first.receipt.eventId)
    expect(distinct.receipt.sequence).toBe(first.receipt.sequence + 1)
    expect(intake.metrics(42).depth).toBe(2)

    const keyed = accepted(
      intake.submit(
        input({
          kind: 'gate/invalidated',
          observedAt: 13,
          payload: { gate: 'a' },
          dedupeKey: 'gate-scope-x',
        }),
      ),
    )
    const keyedMerge = accepted(
      intake.submit(
        input({
          kind: 'gate/invalidated',
          observedAt: 14,
          payload: { gate: 'b' },
          dedupeKey: 'gate-scope-x',
        }),
      ),
    )
    expect(keyedMerge.receipt.coalesced).toBe(true)
    expect(keyedMerge.entry).toBe(keyed.entry)
    expect(intake.metrics(42).depth).toBe(3)

    const mandatoryOne = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 15,
          payload: { paths: ['a.ts'], revision: 1 },
          mandatory: true,
        }),
      ),
    )
    const mandatoryTwo = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 16,
          payload: { paths: ['a.ts'], revision: 1 },
          mandatory: true,
        }),
      ),
    )
    expect(mandatoryTwo.receipt.coalesced).toBe(false)
    expect(mandatoryTwo.entry).not.toBe(mandatoryOne.entry)
    expect(mandatoryTwo.receipt.sequence).toBe(mandatoryOne.receipt.sequence + 1)
    expect(intake.metrics(42).depth).toBe(5)
    expect(intake.metrics(42).coalescedCount).toBe(2)

    const area = eventArea(first.entry.event)
    expect(intake.markPersisted(area, first.receipt.sequence)).toBe(true)
    const afterPersistence = accepted(
      intake.submit(
        input({
          kind: 'workspace/invalidated',
          observedAt: 17,
          payload: { paths: ['a.ts'], revision: 1 },
        }),
      ),
    )
    expect(afterPersistence.receipt.coalesced).toBe(false)
    expect(afterPersistence.entry).not.toBe(first.entry)
    expect(afterPersistence.receipt.sequence).toBe(mandatoryTwo.receipt.sequence + 1)
  })

  it('tracks monotonic per-area observed, submitted, persisted, applied and settled watermarks', () => {
    let now = 1000
    const intake = new EventIntake({ now: () => now, producerId: 'host' })
    const a1 = accepted(
      intake.submit(input({ workspaceId: 'ws', sessionId: 's1', kind: 'tool/requested' })),
    )
    now = 1100
    const b1 = accepted(
      intake.submit(input({ workspaceId: 'ws', sessionId: undefined, kind: 'tool/completed' })),
    )
    now = 1200
    const a2 = accepted(
      intake.submit(input({ workspaceId: 'ws', sessionId: 's1', kind: 'tool/completed' })),
    )
    const areaA = eventArea(a1.entry.event)
    const areaB = eventArea(b1.entry.event)
    expect(areaA).toBe('ws::s1')
    expect(areaB).toBe('ws')
    expect(intake.watermarks(areaA)).toEqual({
      observedSequence: 3,
      submittedSequence: 3,
      persistedSequence: 0,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(intake.watermarks(areaB)).toEqual({
      observedSequence: 2,
      submittedSequence: 2,
      persistedSequence: 0,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(intake.metrics(1300).oldestAgeMs).toBe(300)

    expect(intake.markApplied(areaA, 1)).toBe(false)
    expect(intake.markSettled(areaA, 1)).toBe(false)
    expect(intake.markPersisted(areaA, 4)).toBe(false)
    expect(intake.markPersisted(areaA, -1)).toBe(false)
    expect(intake.markPersisted('missing', 1)).toBe(false)
    expect(intake.markPersisted(areaA, 1)).toBe(true)
    expect(intake.watermarks(areaA).persistedSequence).toBe(1)
    expect(intake.pendingForPersistence().map((entry) => entry.event.eventId)).toEqual([
      b1.receipt.eventId,
      a2.receipt.eventId,
    ])
    expect(intake.metrics(1300).oldestAgeMs).toBe(200)
    expect(intake.markPersisted(areaA, 1)).toBe(false)
    expect(intake.markPersisted(areaA, 0)).toBe(false)
    expect(intake.markApplied(areaA, 3)).toBe(false)
    expect(intake.markApplied(areaA, 1)).toBe(true)
    expect(intake.markApplied(areaA, 1)).toBe(false)
    expect(intake.markApplied(areaA, 0)).toBe(false)
    expect(intake.markSettled(areaA, 3)).toBe(false)
    expect(intake.markSettled(areaA, 1)).toBe(true)
    expect(intake.markSettled(areaA, 1)).toBe(false)
    expect(intake.watermarks(areaA)).toEqual({
      observedSequence: 3,
      submittedSequence: 3,
      persistedSequence: 1,
      appliedSequence: 1,
      settledSequence: 1,
    })

    expect(intake.markPersisted(areaA, 3)).toBe(true)
    expect(intake.pendingForPersistence().map((entry) => entry.event.eventId)).toEqual([
      b1.receipt.eventId,
    ])
    expect(intake.watermarks(areaA).appliedSequence).toBe(1)
    expect(intake.markApplied(areaA, 3)).toBe(true)
    expect(intake.markSettled(areaA, 3)).toBe(true)
    expect(intake.watermarks(areaA)).toEqual({
      observedSequence: 3,
      submittedSequence: 3,
      persistedSequence: 3,
      appliedSequence: 3,
      settledSequence: 3,
    })
    expect(intake.markApplied(areaB, 2)).toBe(false)
    expect(intake.markPersisted(areaB, 2)).toBe(true)
    expect(intake.pendingForPersistence()).toEqual([])
    expect(intake.markApplied(areaB, 2)).toBe(true)
    expect(intake.markSettled(areaB, 2)).toBe(true)
    expect(intake.watermarks(areaB)).toEqual({
      observedSequence: 2,
      submittedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 2,
      settledSequence: 2,
    })
    expect(intake.metrics(1300)).toMatchObject({ depth: 0, bytes: 0, oldestAgeMs: 0 })
    expect(WORKFLOW_EVENT_KINDS).toContain('workspace/invalidated')
  })

  it('delivers new events to subscribers only once and isolates subscriber failures', () => {
    const intake = new EventIntake({ now: () => 100 })
    const delivered: string[] = []
    const unsubscribe = intake.subscribe((entry, receipt) => {
      delivered.push(`${entry.event.eventId}:${receipt.status}:${receipt.durable}`)
      throw new Error('subscriber failure')
    })
    const first = accepted(
      intake.submit(
        input({
          eventId: 'evt-sub',
          kind: 'workspace/invalidated',
          payload: { paths: ['x'] },
        }),
      ),
    )
    expect(first.receipt).toMatchObject({ status: 'submitted', durable: false, phase: 'queued' })
    expect(delivered).toEqual(['evt-sub:submitted:false'])
    const coalesced = accepted(
      intake.submit(
        input({
          eventId: 'evt-coalesced',
          kind: 'workspace/invalidated',
          payload: { paths: ['x'] },
        }),
      ),
    )
    expect(coalesced.receipt).toMatchObject({ coalesced: true, eventId: 'evt-sub' })
    const coalescedRetry = accepted(
      intake.submit(
        input({
          eventId: 'evt-coalesced',
          kind: 'workspace/invalidated',
          payload: { paths: ['x'] },
        }),
      ),
    )
    expect(coalescedRetry.receipt).toBe(coalesced.receipt)
    expect(coalescedRetry.entry).toBe(first.entry)
    expect(intake.metrics(100).coalescedCount).toBe(1)
    accepted(
      intake.submit(
        input({
          eventId: 'evt-sub',
          kind: 'workspace/invalidated',
          payload: { paths: ['x'] },
        }),
      ),
    )
    expect(delivered).toHaveLength(1)
    unsubscribe()
    accepted(intake.submit(input({ eventId: 'evt-after', kind: 'tool/requested' })))
    expect(delivered).toHaveLength(1)
  })
})

describe('ProjectionStore', () => {
  it('applies deltas atomically and looks up only exact current decisions', () => {
    const store = new ProjectionStore()
    const changes: ProjectionChange[] = []
    const unsubscribe = store.subscribe((change) => changes.push(change))
    const original = decision()
    expect(
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsRevision: 'defs-1',
        storeRevision: 'store-1',
        definitionsState: readyDefinitions,
        decisions: [original],
      }),
    ).toBe(true)
    const snap = store.snapshot('ws')
    expect(snap).toMatchObject({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      generation: 1,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      truncated: false,
      invalidatedScopes: [],
    })
    expect(snap.decisions).toEqual([original])
    expect(changes.map((change) => change.kind)).toEqual(['delta'])
    expect(changes[0]?.generation).toBe(1)
    expect(store.lookupDecision('ws', request())).toEqual(original)

    const updated = decision({ reason: 'recomputed', expiresAt: 300 })
    store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 2, decisions: [updated] })
    expect(store.snapshot('ws').decisions).toEqual([updated])
    expect(snap.decisions).toEqual([original])
    expect(store.lookupDecision('ws', request())?.reason).toBe('recomputed')

    const nextFingerprint = decision({ operationFingerprint: 'op-2', reason: 'new-op' })
    store.publishDecision('ws', nextFingerprint)
    expect(store.snapshot('ws').decisions).toEqual([nextFingerprint])
    expect(preparedDecisionKey(original)).not.toBe(preparedDecisionKey(nextFingerprint))
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(store.lookupDecision('ws', request({ operationFingerprint: 'op-2' }))?.reason).toBe(
      'new-op',
    )

    expect(store.invalidateScope('ws', 'scope-1')).toBe(1)
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.snapshot('ws').invalidatedScopes).toEqual(['scope-1'])
    expect(store.lookupDecision('ws', request({ operationFingerprint: 'op-2' }))).toBeUndefined()
    store.publishDecision('ws', nextFingerprint)
    expect(store.snapshot('ws').invalidatedScopes).toEqual([])

    const generationBefore = store.snapshot('ws').generation
    expect(store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 1, decisions: [original] })).toBe(
      false,
    )
    expect(store.snapshot('ws').generation).toBe(generationBefore)
    expect(store.snapshot('ws').decisions).toEqual([nextFingerprint])
    expect(store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 3 })).toBe(true)
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.snapshot('ws').runtimeEpoch).toBe(3)

    store.applyDelta({
      workspaceId: 'ws2',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      decisions: [decision()],
    })
    expect(store.invalidateScope('ws2', '*')).toBe(1)
    expect(store.snapshot('ws2').decisions).toEqual([])
    expect(store.snapshot('ws2').invalidatedScopes).toEqual(['*'])
    unsubscribe()
    expect(changes.map((change) => change.kind)).toContain('decision')
    expect(changes.map((change) => change.kind)).toContain('invalidation')
  })

  it('rejects an invalid delta without partially applying it', () => {
    const store = new ProjectionStore()
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      decisions: [decision()],
    })
    const before = store.snapshot('ws')
    const staleDecision = decision({
      scopeId: 'scope-2',
      boundaries: { ...boundaries, runtimeEpoch: 1 },
    })
    expect(() =>
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        poisonedEventIds: ['evt-x'],
        decisions: [staleDecision],
      }),
    ).toThrow(RangeError)
    expect(store.snapshot('ws')).toEqual(before)
    expect(store.isPoisoned('ws', 'evt-x')).toBe(false)
    expect(() =>
      store.applyDelta({
        workspaceId: 'ws',
        runtimeEpoch: 2,
        definitionsState: { state: 'broken' } as unknown as DefinitionsState,
      }),
    ).toThrow(TypeError)
    expect(store.snapshot('ws')).toEqual(before)
  })

  it('rejects expired, wrong-fingerprint, unauthorized and stale-boundary decisions', () => {
    const store = new ProjectionStore()
    const base = decision()
    store.publishDecision('ws', base)
    store.setDefinitionsState('ws', readyDefinitions)
    expect(store.lookupDecision('ws', request())).toEqual(base)
    expect(store.lookupDecision('ws', request({ now: 199 }))).toEqual(base)
    expect(store.lookupDecision('ws', request({ now: 200 }))).toBeUndefined()
    expect(store.lookupDecision('ws', request({ now: 201 }))).toBeUndefined()
    expect(
      store.lookupDecision('ws', request({ operationFingerprint: 'op-other' })),
    ).toBeUndefined()
    expect(store.lookupDecision('ws', request({ scopeId: 'scope-other' }))).toBeUndefined()
    expect(store.lookupDecision('ws', request({ operation: 'archive' }))).toBeUndefined()
    expect(
      store.lookupDecision('ws', request({ boundaries: { ...boundaries, evaluatedThrough: 13 } })),
    ).toBeUndefined()
    expect(
      store.lookupDecision('ws', request({ boundaries: { ...boundaries, evaluatedThrough: 11 } })),
    ).toEqual(base)
    expect(
      store.lookupDecision('ws', request({ boundaries: { ...boundaries, ownerFrontier: 10 } })),
    ).toBeUndefined()
    expect(
      store.lookupDecision(
        'ws',
        request({ boundaries: { ...boundaries, workspaceGeneration: 5 } }),
      ),
    ).toBeUndefined()

    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      decisions: [decision({ authorizationId: undefined })],
    })
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      decisions: [decision({ verdict: 'PENDING' })],
    })
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      decisions: [decision({ verdict: 'DENY', reason: 'stale' })],
    })
    expect(store.lookupDecision('ws', request())).toBeUndefined()

    store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 2, decisions: [base] })
    expect(store.lookupDecision('ws', request())).toEqual(base)
    store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 2, storeRevision: 'store-2' })
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(
      store.lookupDecision(
        'ws',
        request({ boundaries: { ...boundaries, storeRevision: 'store-2' } }),
      ),
    ).toBeUndefined()

    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      decisions: [base],
    })
    expect(store.lookupDecision('ws', request())).toEqual(base)
    store.applyDelta({ workspaceId: 'ws', runtimeEpoch: 2, definitionsRevision: 'defs-2' })
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.lookupDecision('ws', request())).toBeUndefined()
    expect(
      store.lookupDecision(
        'ws',
        request({ boundaries: { ...boundaries, definitionsRevision: 'defs-2' } }),
      ),
    ).toBeUndefined()
    expect(() =>
      store.publishDecision('ws', decision({ boundaries: { ...boundaries, runtimeEpoch: 1 } })),
    ).toThrow(RangeError)
  })

  it('isolates poisoned events and resolves only the exact event id', () => {
    const store = new ProjectionStore()
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      decisions: [decision()],
      poisonedEventIds: ['evt-1'],
    })
    expect(store.isPoisoned('ws', 'evt-1')).toBe(true)
    expect(store.poisonCount('ws')).toBe(1)
    expect(store.snapshot('ws').poisonedEventIds).toEqual(['evt-1'])
    expect(store.snapshot('ws').unresolvedEventIds).toEqual(['evt-1'])
    store.poisonEvent('ws', 'evt-2')
    expect(store.poisonCount('ws')).toBe(2)
    expect(store.lookupDecision('ws', request())).toEqual(decision())

    expect(store.resolvePoisonEvent('ws', 'evt-1')).toBe(true)
    expect(store.isPoisoned('ws', 'evt-1')).toBe(false)
    expect(store.isPoisoned('ws', 'evt-2')).toBe(true)
    expect(store.poisonCount('ws')).toBe(1)
    expect(store.resolvePoisonEvent('ws', 'evt-')).toBe(false)
    expect(store.resolvePoisonEvent('ws', 'evt-2-extra')).toBe(false)
    expect(store.isPoisoned('ws', 'evt-2')).toBe(true)
    expect(store.resolvePoisonEvent('ws', 'evt-2')).toBe(true)
    expect(store.resolvePoisonEvent('ws', 'evt-2')).toBe(false)
    expect(store.poisonCount('ws')).toBe(0)

    store.poisonEvent('ws', 'evt-3')
    store.poisonEvent('ws', 'evt-4')
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      resolvedEventIds: ['evt-3'],
      poisonedEventIds: ['evt-5'],
    })
    expect(store.isPoisoned('ws', 'evt-3')).toBe(false)
    expect(store.isPoisoned('ws', 'evt-4')).toBe(true)
    expect(store.isPoisoned('ws', 'evt-5')).toBe(true)
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      poisonedEventIds: ['evt-6'],
      resolvedEventIds: ['evt-6'],
    })
    expect(store.isPoisoned('ws', 'evt-6')).toBe(true)

    const bounded = new ProjectionStore({ maxPoisonedEventIdsPerWorkspace: 2 })
    bounded.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      decisions: [decision()],
    })
    expect(bounded.lookupDecision('ws', request())).toEqual(decision())
    expect(bounded.poisonEvent('ws', 'a')).toBe(true)
    expect(bounded.poisonEvent('ws', 'b')).toBe(true)
    expect(bounded.poisonEvent('ws', 'c')).toBe(true)
    expect(bounded.poisonCount('ws')).toBe(2)
    expect(bounded.isPoisoned('ws', 'c')).toBe(false)
    expect(bounded.snapshot('ws').unresolvedOverflow).toBe(true)
    expect(bounded.lookupDecision('ws', request())).toBeUndefined()
  })

  it('distinguishes failed definitions from a successfully empty catalog', () => {
    const store = new ProjectionStore()
    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: { state: 'ready', revision: 'defs-1' },
      decisions: [decision()],
    })
    expect(store.lookupDecision('ws', request())).toEqual(decision())

    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsState: { state: 'loading', revision: 'defs-1' },
    })
    expect(store.snapshot('ws').definitionsState).toEqual({
      state: 'loading',
      revision: 'defs-1',
    })
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.lookupDecision('ws', request())).toBeUndefined()

    store.applyDelta({
      workspaceId: 'ws',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: { state: 'failed', revision: 'defs-1', error: 'corrupt catalog' },
      decisions: [decision()],
    })
    expect(store.snapshot('ws').definitionsState).toEqual({
      state: 'failed',
      revision: 'defs-1',
      error: 'corrupt catalog',
    })
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.lookupDecision('ws', request())).toBeUndefined()

    const emptyDefinitions: DefinitionsState = { state: 'empty', revision: 'defs-2' }
    store.setDefinitionsState('ws', emptyDefinitions)
    expect(store.snapshot('ws').definitionsState).toEqual(emptyDefinitions)
    expect(store.snapshot('ws').definitionsRevision).toBe('defs-2')
    const emptyBoundaries = { ...boundaries, definitionsRevision: 'defs-2' }
    const emptyDecision = decision({ boundaries: emptyBoundaries })
    store.publishDecision('ws', emptyDecision)
    const emptyRequest = request({ boundaries: emptyBoundaries })
    expect(store.lookupDecision('ws', emptyRequest)).toEqual(emptyDecision)

    store.setDefinitionsState('ws', {
      state: 'failed',
      revision: 'defs-2',
      error: 'unreadable',
    })
    expect(store.snapshot('ws').decisions).toEqual([])
    expect(store.lookupDecision('ws', emptyRequest)).toBeUndefined()
  })

  it('bounds snapshots, tracks leases and publishes immutable-ish changes to subscribers', () => {
    const store = new ProjectionStore({ snapshotLimits: { decisions: 2, workspaces: 1 } })
    const changes: ProjectionChange[] = []
    const unsubscribe = store.subscribe((change) => {
      changes.push(change)
      throw new Error('subscriber failure must not escape')
    })
    const decisions = [
      decision({ scopeId: 'scope-a', operationFingerprint: 'op-a' }),
      decision({ scopeId: 'scope-b', operationFingerprint: 'op-b' }),
      decision({ scopeId: 'scope-c', operationFingerprint: 'op-c' }),
    ]
    const lease = { ownerId: 'owner-1', epoch: 3, expiresAt: 5000, storeRevision: 'store-1' }
    store.applyDelta({
      workspaceId: 'ws-b',
      runtimeEpoch: 2,
      definitionsRevision: 'defs-1',
      storeRevision: 'store-1',
      definitionsState: readyDefinitions,
      decisions,
      leases: [lease],
    })
    store.applyDelta({ workspaceId: 'ws-a', runtimeEpoch: 2 })
    const snap = store.snapshot('ws-b')
    expect(snap.decisions).toHaveLength(2)
    expect(snap.truncated).toBe(true)
    expect(snap.leases).toEqual([lease])
    expect(Object.isFrozen(snap)).toBe(true)
    expect(Object.isFrozen(snap.decisions)).toBe(true)
    const all = store.snapshot()
    expect(all.workspaces.map((workspace) => workspace.workspaceId)).toEqual(['ws-a'])
    expect(all.truncated).toBe(true)
    expect(changes.every((change) => change.state.workspaceId === change.workspaceId)).toBe(true)
    expect(changes.map((change) => change.kind)).toContain('delta')
    store.poisonEvent('ws-b', 'evt-1')
    expect(changes.at(-1)?.kind).toBe('poison')
    const countAfterPoison = changes.length
    unsubscribe()
    expect(store.resolvePoisonEvent('ws-b', 'evt-1')).toBe(true)
    expect(changes).toHaveLength(countAfterPoison)
    store.applyDelta({ workspaceId: 'ws-b', runtimeEpoch: 2, leases: [] })
    expect(store.snapshot('ws-b').leases).toEqual([])
    expect(store.snapshot('ws-b').generation).toBe(4)
  })
})
