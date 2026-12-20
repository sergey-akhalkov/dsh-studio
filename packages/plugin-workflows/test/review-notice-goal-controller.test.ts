import { describe, expect, it } from 'vitest'
import { deliverReviewNotice } from '../src/host/review-notice.ts'

type ControllerState = 'absent' | 'READY' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | undefined

function harness(status: 'idle' | 'running', state: ControllerState) {
  const followups: unknown[] = []
  const steers: unknown[] = []
  const notifications: Array<{ sessionId: string; event: Record<string, unknown> }> = []
  const controller =
    state === undefined
      ? undefined
      : {
          status: () => ({ state }),
          notify: async (sessionId: string, event: Record<string, unknown>) => {
            notifications.push({ sessionId, event })
          },
        }
  const agent: Record<string, unknown> = {
    id: 'session-1',
    status,
    ctx: {
      fiber: { state: 2 },
      get(name: string): unknown {
        if (name === 'agents') {
          return { get: (id: string) => (id === agent.id ? agent : undefined) }
        }
        if (name === 'goalController') return controller
        return undefined
      },
    },
    followup: (message: unknown) => {
      followups.push(message)
    },
    steer: (message: unknown) => {
      steers.push(message)
    },
  }
  const notice = {
    id: 'notice-1',
    role: 'user',
    content: [{ type: 'text', text: 'Task review for alpha passed.' }],
    source: { kind: 'workflows-review-notice' },
  }
  return { agent: agent as never, notice: notice as never, followups, steers, notifications }
}

describe('review notice goal-controller routing', () => {
  it('routes an idle controlled goal notice to the controller instead of waking the lead', () => {
    const h = harness('idle', 'READY')
    expect(deliverReviewNotice(h.agent, h.notice, 'child-1')).toBe(true)
    expect(h.followups).toHaveLength(0)
    expect(h.steers).toHaveLength(0)
    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0]?.sessionId).toBe('session-1')
    expect(h.notifications[0]?.event.kind).toBe('worker-event')
    expect(String(h.notifications[0]?.event.detail)).toContain('review notice for child child-1')
  })

  it('suppresses notice delivery for paused or completed goals', () => {
    for (const state of ['PAUSED', 'COMPLETED'] as const) {
      const h = harness('idle', state)
      expect(deliverReviewNotice(h.agent, h.notice, 'child-1')).toBe(false)
      expect(h.followups).toHaveLength(0)
      expect(h.steers).toHaveLength(0)
      expect(h.notifications).toHaveLength(0)
    }
  })

  it('preserves legacy notice delivery for absent and non-goal sessions', () => {
    for (const state of ['absent', undefined] as const) {
      const h = harness('idle', state)
      expect(deliverReviewNotice(h.agent, h.notice, 'child-1')).toBe(true)
      expect(h.followups).toEqual([h.notice])
      expect(h.notifications).toHaveLength(0)
    }
  })

  it('keeps steering a running turn regardless of the controller state', () => {
    const h = harness('running', 'RUNNING')
    expect(deliverReviewNotice(h.agent, h.notice, 'child-1')).toBe(true)
    expect(h.steers).toEqual([h.notice])
    expect(h.followups).toHaveLength(0)
    expect(h.notifications).toHaveLength(0)
  })
})
