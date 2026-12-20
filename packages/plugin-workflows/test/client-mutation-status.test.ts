import { describe, expect, it } from 'vitest'
import { EN } from '../src/client/locale.ts'
import {
  parseMutationReceipt,
  projectMutationStatus,
  WORKFLOWS_MUTATION_PHASES,
  type WorkflowsMutationReceiptView,
} from '../src/shared/mutation-status.ts'

function receipt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    requestId: 'req_1',
    operation: 'start',
    status: 'submitted',
    durable: false,
    phase: 'queued',
    ...overrides,
  }
}

function parsed(overrides: Record<string, unknown>): WorkflowsMutationReceiptView {
  const value = parseMutationReceipt(receipt(overrides))
  if (value === undefined) throw new Error('the fixture receipt did not parse')
  return value
}

describe('mutation receipt boundary', () => {
  it('accepts each truthful submitted, accepted, cancelled, and failed shape', () => {
    expect(parseMutationReceipt(receipt())).toMatchObject({
      status: 'submitted',
      durable: false,
      phase: 'queued',
    })
    expect(
      parseMutationReceipt(
        receipt({
          status: 'accepted',
          durable: true,
          phase: 'preparing-inputs',
          runId: 'run-1',
          stepId: 'review',
        }),
      ),
    ).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'preparing-inputs',
      runId: 'run-1',
      stepId: 'review',
    })
    expect(
      parseMutationReceipt(
        receipt({ status: 'cancelled', phase: 'cancelled', reason: 'cancelled by the host' }),
      ),
    ).toMatchObject({ ok: true, status: 'cancelled', phase: 'cancelled' })
    expect(
      parseMutationReceipt(
        receipt({ ok: false, status: 'failed', phase: 'failed', reason: 'admission failed' }),
      ),
    ).toMatchObject({ ok: false, status: 'failed', phase: 'failed', reason: 'admission failed' })
  })

  it('refuses inconsistent, missing, malformed, and oversized fields', () => {
    const rejected: unknown[] = [
      null,
      [],
      receipt({ ok: false }),
      receipt({ durable: true }),
      receipt({ phase: 'running' }),
      receipt({ status: 'accepted', durable: true, phase: 'queued', runId: 'run-1' }),
      receipt({ status: 'accepted', durable: true, phase: 'admitted' }),
      receipt({ status: 'failed', phase: 'failed', reason: 'lost', ok: false, durable: true }),
      receipt({ ok: false, status: 'failed', phase: 'failed' }),
      receipt({ status: 'cancelled', phase: 'queued' }),
      receipt({ status: 'done' }),
      receipt({ operation: 'delete' }),
      receipt({ phase: 'preparing' }),
      receipt({ requestId: '' }),
      receipt({ requestId: 'r'.repeat(201) }),
      receipt({ status: 'accepted', durable: true, phase: 'admitted', runId: '' }),
      receipt({
        status: 'accepted',
        durable: true,
        phase: 'admitted',
        runId: 'run-1',
        stepId: 's'.repeat(201),
      }),
      receipt({ reason: 'r'.repeat(601) }),
    ]
    for (const value of rejected) expect(parseMutationReceipt(value)).toBeUndefined()
  })
})

describe('mutation status projection', () => {
  it('reports submitted/queued as pending, non-durable, and cancellable by request', () => {
    const projection = projectMutationStatus(parsed({}), { startedAt: 1_000, now: 4_500 })
    expect(projection).toMatchObject({
      requestId: 'req_1',
      operation: 'start',
      status: 'submitted',
      phase: 'queued',
      durable: false,
      pending: true,
      terminal: false,
      phaseKey: 'mutation.phase.queued',
      waitingReasonKey: 'mutation.waiting.admission',
      cancelAvailability: 'request',
      cancelAvailable: true,
      elapsedMs: 3_500,
    })
  })

  it('reports accepted preparation phases monotonically with a run cancellation path', () => {
    const cases = [
      ['accepted', 'mutation.phase.accepted', 'mutation.waiting.preparation'],
      ['admitted', 'mutation.phase.admitted', 'mutation.waiting.preparation'],
      ['preparing-inputs', 'mutation.phase.preparing-inputs', 'mutation.waiting.preparing-inputs'],
      ['snapshot-ready', 'mutation.phase.snapshot-ready', 'mutation.waiting.activation'],
      ['activating', 'mutation.phase.activating', 'mutation.waiting.activation-confirmation'],
      ['running', 'mutation.phase.running', 'mutation.waiting.reviewer'],
    ] as const
    for (const [phase, phaseKey, waitingReasonKey] of cases) {
      const projection = projectMutationStatus(
        parsed({
          status: 'accepted',
          durable: true,
          phase,
          runId: 'run-1',
          reason: 'queued behind the snapshot',
        }),
        { startedAt: 1_000, now: 2_000 },
      )
      expect(projection).toMatchObject({
        phase,
        durable: true,
        pending: true,
        terminal: false,
        phaseKey,
        waitingReasonKey,
        cancelAvailability: 'run',
        cancelAvailable: true,
        elapsedMs: 1_000,
        reason: 'queued behind the snapshot',
      })
    }
  })

  it('reports terminal phases, failures, and cancellations without elapsed or cancel', () => {
    for (const phase of ['completed', 'failed', 'cancelled'] as const) {
      const projection = projectMutationStatus(
        parsed({ status: 'accepted', durable: true, phase, runId: 'run-1' }),
        { startedAt: 1_000, now: 2_000 },
      )
      expect(projection).toMatchObject({
        pending: false,
        terminal: true,
        cancelAvailability: 'none',
        cancelAvailable: false,
      })
      expect(projection.waitingReasonKey).toBeUndefined()
      expect(projection.elapsedMs).toBeUndefined()
    }
    const failed = projectMutationStatus(
      parsed({ ok: false, status: 'failed', phase: 'failed', reason: 'queue full' }),
      { startedAt: 1_000, now: 2_000 },
    )
    expect(failed).toMatchObject({
      status: 'failed',
      reason: 'queue full',
      pending: false,
      terminal: true,
      cancelAvailability: 'none',
    })
    expect(failed.elapsedMs).toBeUndefined()
    const cancelled = projectMutationStatus(
      parsed({ status: 'cancelled', phase: 'cancelled', reason: 'stopped by the host' }),
    )
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      reason: 'stopped by the host',
      pending: false,
      terminal: true,
      cancelAvailability: 'none',
    })
  })

  it('leaves elapsed unknown without a truthful start or clock', () => {
    const value = parsed({})
    expect(projectMutationStatus(value).elapsedMs).toBeUndefined()
    expect(projectMutationStatus(value, { now: 5_000 }).elapsedMs).toBeUndefined()
    expect(projectMutationStatus(value, { startedAt: 1_000 }).elapsedMs).toBeUndefined()
    expect(projectMutationStatus(value, { startedAt: 5_000, now: 4_000 }).elapsedMs).toBeUndefined()
    expect(
      projectMutationStatus(value, { startedAt: Number.NaN, now: 5_000 }).elapsedMs,
    ).toBeUndefined()
  })

  it('names every phase and waiting-reason copy in the client dictionary', () => {
    for (const phase of WORKFLOWS_MUTATION_PHASES) {
      const projection = projectMutationStatus(
        parsed(
          phase === 'queued'
            ? {}
            : {
                status: 'accepted',
                durable: true,
                phase,
                runId: 'run-1',
              },
        ),
      )
      expect(EN[projection.phaseKey], projection.phaseKey).toBeTypeOf('string')
      if (projection.waitingReasonKey !== undefined) {
        expect(EN[projection.waitingReasonKey], projection.waitingReasonKey).toBeTypeOf('string')
      }
    }
    for (const key of ['mutation.cancel.request', 'mutation.cancel.run', 'mutation.cancel.none']) {
      expect(EN[key], key).toBeTypeOf('string')
    }
  })
})
