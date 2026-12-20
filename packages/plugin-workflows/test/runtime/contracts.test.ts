import { describe, expect, it } from 'vitest'
import {
  acceptedReceipt,
  type DecisionBoundaries,
  type GateRequest,
  MAX_EVENT_PAYLOAD_BYTES,
  type PreparedDecision,
  preparedDecisionAllows,
  RUNTIME_CONTRACT_VERSION,
  submittedReceipt,
  validateWorkflowEvent,
  type WorkflowEvent,
} from '../../src/host/runtime/contracts.ts'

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

function event(overrides: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    v: RUNTIME_CONTRACT_VERSION,
    eventId: 'evt-1',
    producerId: 'host-1',
    producerEpoch: 1,
    sequence: 1,
    workspaceId: 'workspace',
    kind: 'tool/requested',
    observedAt: 10,
    payload: { tool: 'read', isWrite: false },
    ...overrides,
  }
}

describe('runtime contracts', () => {
  it('accepts compact events and rejects oversized or malformed values', () => {
    expect(validateWorkflowEvent(event())).toEqual(event())
    expect(
      validateWorkflowEvent({ ...event(), payload: { text: 'x'.repeat(MAX_EVENT_PAYLOAD_BYTES) } }),
    ).toBeUndefined()
    expect(
      validateWorkflowEvent({ ...event(), payload: { nested: { bad: true } } }),
    ).toBeUndefined()
    expect(validateWorkflowEvent({ ...event(), sequence: -1 })).toBeUndefined()
    expect(validateWorkflowEvent({ ...event(), eventId: '' })).toBeUndefined()
  })

  it('allows a decision only with an unexpired exact current boundary and fingerprint', () => {
    const request: GateRequest = {
      scopeId: 'scope',
      operation: 'workflows-start',
      operationFingerprint: 'op-1',
      boundaries,
      now: 100,
    }
    const decision: PreparedDecision = {
      scopeId: 'scope',
      operation: 'workflows-start',
      verdict: 'ALLOW',
      reason: 'ready',
      boundaries,
      operationFingerprint: 'op-1',
      expiresAt: 200,
      authorizationId: 'auth-1',
    }
    expect(preparedDecisionAllows(decision, request)).toBe(true)
    expect(preparedDecisionAllows({ ...decision, expiresAt: 100 }, request)).toBe(false)
    expect(preparedDecisionAllows({ ...decision, authorizationId: undefined }, request)).toBe(false)
    expect(preparedDecisionAllows({ ...decision, operationFingerprint: 'op-2' }, request)).toBe(
      false,
    )
    expect(
      preparedDecisionAllows(
        { ...decision, boundaries: { ...boundaries, ownerFrontier: 8 } },
        request,
      ),
    ).toBe(false)
    expect(preparedDecisionAllows({ ...decision, verdict: 'PENDING' }, request)).toBe(false)
    expect(preparedDecisionAllows({ ...decision, verdict: 'DENY', reason: 'stale' }, request)).toBe(
      false,
    )
  })

  it('distinguishes submitted in-memory receipts from durable accepted receipts', () => {
    expect(submittedReceipt('req-1')).toEqual({
      ok: true,
      requestId: 'req-1',
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    expect(acceptedReceipt('req-1', 'run-1', 'preparing-inputs')).toEqual({
      ok: true,
      requestId: 'req-1',
      status: 'accepted',
      durable: true,
      phase: 'preparing-inputs',
      runId: 'run-1',
    })
  })
})
