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
    expect(bridge.get(interaction.id)).toMatchObject({ status: 'closed' })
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
    expect(() => bridge.decide(interaction.id, { answers: [] }, 'local-owner-ui')).not.toThrow()
    await expect(pending).resolves.toEqual({ answers: [] })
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
