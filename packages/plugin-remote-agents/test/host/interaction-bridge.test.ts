import { describe, expect, it, vi } from 'vitest'
import { PendingInteractionBridge } from '../../src/host/interaction-bridge.js'

function approvalEvent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    agent: { id: 'session-1' },
    toolName: 'shell',
    callId: 'call-1',
    reason: 'Run the test suite',
    ...overrides,
  }
}

function firstPending(bridge: PendingInteractionBridge, sessionId?: string) {
  const interaction = bridge.pending(sessionId)[0]
  if (interaction === undefined) throw new Error('expected a pending interaction')
  return interaction
}

describe('pending interaction bridge', () => {
  it('delegates to the next answerer when the session is not watched', async () => {
    const bridge = new PendingInteractionBridge()
    const next = vi.fn(async () => 'allowed-once' as const)
    await expect(bridge.handleApproval(approvalEvent(), next)).resolves.toBe('allowed-once')
    expect(next).toHaveBeenCalledOnce()
    expect(bridge.list()).toEqual([])
  })

  it('holds a watched approval and delivers the first decision to the original request', async () => {
    const bridge = new PendingInteractionBridge()
    const release = bridge.watch('session-1')
    const pending = bridge.handleApproval(approvalEvent(), async () => 'rejected')
    const interaction = firstPending(bridge, 'session-1')
    expect(interaction).toMatchObject({
      kind: 'approval',
      sessionId: 'session-1',
      toolName: 'shell',
      callId: 'call-1',
      reason: 'Run the test suite',
      status: 'pending',
    })
    const decided = bridge.decide(interaction.id, 'allowed-once', 'remote-owner')
    expect(decided).toMatchObject({
      status: 'answered',
      decision: { value: 'allowed-once', source: 'remote-owner' },
    })
    await expect(pending).resolves.toBe('allowed-once')
    expect(() => bridge.decide(interaction.id, 'rejected', 'local-owner-ui')).toThrow(
      /already closed/,
    )
    expect(bridge.list('session-1')).toHaveLength(1)
    release()
    expect(bridge.isWatched('session-1')).toBe(false)
  })

  it('denial rejects the approval but leaves the session running', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const pending = bridge.handleApproval(approvalEvent(), async () => 'unavailable')
    const interaction = firstPending(bridge)
    bridge.decide(interaction.id, 'rejected', 'local-owner-ui')
    await expect(pending).resolves.toBe('rejected')
    expect(bridge.get(interaction.id)).toMatchObject({ status: 'answered' })
  })

  it('closes an approval as cancelled when the DSH request aborts', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const controller = new AbortController()
    const pending = bridge.handleApproval(
      approvalEvent({ signal: controller.signal }),
      async () => 'unavailable',
    )
    const interaction = firstPending(bridge)
    controller.abort()
    await expect(pending).resolves.toBe('cancelled')
    expect(bridge.get(interaction.id)).toMatchObject({
      status: 'closed',
      closedReason: 'cancelled',
    })
    expect(() => bridge.decide(interaction.id, 'allowed-once', 'local-owner-ui')).toThrow(
      /already closed/,
    )
  })

  it('bridges a question and validates its structured answer', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const questions = [
      {
        id: 'q1',
        question: 'Which branch?',
        options: [{ label: 'main' }, { label: 'feature' }],
      },
    ]
    const pending = bridge.handleQuestion(
      { agent: { id: 'session-1' }, questions, wait: { callId: 'call-2' } },
      async () => ({ answers: [] }),
    )
    const interaction = firstPending(bridge, 'session-1')
    expect(interaction).toMatchObject({ kind: 'question', questions, callId: 'call-2' })
    expect(() => bridge.decide(interaction.id, 'not-an-answer', 'local-owner-ui')).toThrow(
      /answers array/,
    )
    expect(() => bridge.decide(interaction.id, { answers: [] }, 'local-owner-ui')).toThrow(
      /every question needs exactly one answer/,
    )
    expect(() =>
      bridge.decide(
        interaction.id,
        { answers: [{ id: 'q1', selected: ['unknown-option'] }] },
        'local-owner-ui',
      ),
    ).toThrow(/not a question option/)
    expect(bridge.get(interaction.id)).toMatchObject({ status: 'pending' })
    expect(() =>
      bridge.decide(
        interaction.id,
        { answers: [{ id: 'q1', selected: ['main'] }] },
        'local-owner-ui',
      ),
    ).not.toThrow()
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['main'] }],
    })
  })

  it('records a timeout reason from the DSH deadline abort and exposes expiresAt', async () => {
    const bridge = new PendingInteractionBridge({ now: () => 1_000 })
    bridge.watch('session-1')
    const controller = new AbortController()
    const pending = bridge.handleQuestion(
      {
        agent: { id: 'session-1' },
        questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'yes' }] }],
        timeout: { id: 'deadline-1', remainingMs: 50 },
        signal: controller.signal,
      },
      async () => ({ answers: [] }),
    )
    const interaction = firstPending(bridge, 'session-1')
    expect(interaction).toMatchObject({ expiresAt: 1_050 })
    controller.abort(
      Object.assign(new Error('question timed out'), {
        name: 'TimeoutError',
        code: 'ASK_TIMED_OUT',
      }),
    )
    await expect(pending).rejects.toThrow(/timed out/i)
    expect(bridge.get(interaction.id)).toMatchObject({
      status: 'closed',
      closedReason: 'timed-out',
    })
  })

  it('streams opened, decided and closed interaction events from a consistent cursor', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const baseline = bridge.snapshot('session-1')
    expect(baseline).toMatchObject({ cursor: 0, interactions: [] })
    const pending = bridge.handleApproval(approvalEvent(), async () => 'unavailable')
    const opened = bridge.eventsSince(baseline.cursor, 'session-1', baseline.incarnation)
    expect(opened).toMatchObject({
      reset: false,
      events: [{ type: 'opened', interaction: { kind: 'approval', status: 'pending' } }],
    })
    const interaction = firstPending(bridge, 'session-1')
    bridge.decide(interaction.id, 'allowed-once', 'local-owner-ui')
    await expect(pending).resolves.toBe('allowed-once')
    const decided = bridge.eventsSince(opened.cursor, 'session-1', opened.incarnation)
    expect(decided).toMatchObject({
      reset: false,
      events: [{ type: 'decided', interaction: { status: 'answered' } }],
    })
    expect(bridge.eventsSince(999, 'session-1', decided.incarnation)).toMatchObject({
      reset: true,
      interactions: [{ id: interaction.id, status: 'answered' }],
    })
    expect(bridge.snapshot('other-session')).toMatchObject({
      cursor: decided.cursor,
      interactions: [],
    })
  })

  it('forces a reset when a cursor comes from a restarted bridge process', async () => {
    const first = new PendingInteractionBridge()
    first.watch('session-1')
    const firstPending = first.handleApproval(approvalEvent(), async () => 'unavailable')
    const old = first.snapshot('session-1')
    const oldEvents = first.eventsSince(0, 'session-1', old.incarnation)
    expect(oldEvents.events).toHaveLength(1)
    first.close(first.pending()[0]?.id ?? '', 'cancelled')
    await expect(firstPending).resolves.toBe('cancelled')

    const restarted = new PendingInteractionBridge()
    restarted.watch('session-1')
    const restartedPending = restarted.handleApproval(
      approvalEvent({ toolName: 'new-tool' }),
      async () => 'unavailable',
    )
    const stale = restarted.eventsSince(oldEvents.cursor, 'session-1', old.incarnation)
    expect(stale).toMatchObject({
      reset: true,
      incarnation: restarted.incarnation,
      events: [{ type: 'opened', interaction: { toolName: 'new-tool' } }],
      interactions: [{ status: 'pending', toolName: 'new-tool' }],
    })
    expect(
      restarted.eventsSince(oldEvents.cursor, 'session-1', restarted.incarnation),
    ).toMatchObject({ reset: false, events: [] })
    restarted.close(restarted.pending()[0]?.id ?? '', 'cancelled')
    await expect(restartedPending).resolves.toBe('cancelled')
  })

  it('closes a timed question at its deadline without an external abort', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const settled = bridge
      .handleQuestion(
        {
          agent: { id: 'session-1' },
          questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'yes' }] }],
          timeout: { id: 'deadline-2', remainingMs: 15 },
        },
        async () => ({ answers: [] }),
      )
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
    const interaction = firstPending(bridge, 'session-1')
    expect(interaction.expiresAt).toBeTypeOf('number')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(bridge.get(interaction.id)).toMatchObject({
      status: 'closed',
      closedReason: 'timed-out',
    })
    const result = await settled
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.error)).toMatch(/timed out/)
  })

  it('keeps an idempotent receipt for a retried decision request id', async () => {
    const bridge = new PendingInteractionBridge()
    bridge.watch('session-1')
    const pending = bridge.handleApproval(approvalEvent(), async () => 'unavailable')
    const interaction = firstPending(bridge)
    const first = bridge.decide(interaction.id, 'allowed-once', 'remote-owner', 'decision-1')
    await expect(pending).resolves.toBe('allowed-once')
    expect(bridge.decide(interaction.id, 'allowed-once', 'remote-owner', 'decision-1')).toEqual(
      first,
    )
    expect(() => bridge.decide(interaction.id, 'rejected', 'remote-owner', 'decision-1')).toThrow(
      /already used for another decision/,
    )
  })

  it('does not claim a question once aborted or after dispose', async () => {
    const bridge = new PendingInteractionBridge()
    const release = bridge.watch('session-1')
    release()
    const next = vi.fn(async () => ({ answers: [] }))
    await expect(
      bridge.handleQuestion({ agent: { id: 'session-1' }, questions: [] }, next),
    ).resolves.toEqual({ answers: [] })
    expect(next).toHaveBeenCalledOnce()

    bridge.watch('session-1')
    const pending = bridge.handleApproval(approvalEvent(), async () => 'unavailable')
    bridge.dispose()
    await expect(pending).resolves.toBe('unavailable')
    expect(bridge.pending()).toEqual([])
  })
})
