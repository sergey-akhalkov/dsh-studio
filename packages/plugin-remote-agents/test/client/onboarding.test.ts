import { describe, expect, it, vi } from 'vitest'
import {
  joinApprovePayload,
  joinConfirmPayload,
  joinDenyPayload,
  joinPollPayload,
  joinPresentation,
  joinProgressVisible,
  joinRequestPayload,
  joinRetryMode,
  joinScanPayload,
  LanJoinClient,
} from '../../src/client/onboarding.js'
import type { JoinState, JoinTarget } from '../../src/client/types.js'

const TARGET: JoinTarget = {
  nodeId: 'pc-a',
  label: 'Studio PC',
  host: '192.168.1.20',
  port: 47825,
  joinPort: 47826,
  publicKey: 'public-key',
  seenAt: 10,
}

function joinState(patch: Partial<JoinState>): JoinState {
  return {
    active: true,
    stage: 'requested',
    scanning: false,
    ...patch,
  }
}

describe('console-free LAN join Client flow', () => {
  it('builds primary onboarding payloads without pasted JSON, node id, endpoint or PSK', () => {
    expect(joinScanPayload()).toEqual({ action: 'join.scan' })
    expect(joinRequestPayload(TARGET.nodeId)).toEqual({
      action: 'join.request',
      targetNodeId: 'pc-a',
    })
    expect(joinConfirmPayload()).toEqual({ action: 'join.confirm' })
    expect(joinConfirmPayload('ABCD-1234')).toEqual({
      action: 'join.confirm',
      code: 'ABCD-1234',
    })
    expect(joinPollPayload()).toEqual({ action: 'join.poll' })
    expect(joinApprovePayload('inv-1', 'ABCD-1234', { proofId: 'p1' })).toEqual({
      action: 'pair.approve',
      invitationId: 'inv-1',
      code: 'ABCD-1234',
      proof: { proofId: 'p1' },
    })
    expect(joinDenyPayload('inv-1')).toEqual({ action: 'pair.deny', invitationId: 'inv-1' })

    for (const payload of [
      joinScanPayload(),
      joinRequestPayload(TARGET.nodeId),
      joinConfirmPayload('ABCD-1234'),
      joinPollPayload(),
      joinApprovePayload('inv-1', 'ABCD-1234', { proofId: 'p1' }),
      joinDenyPayload('inv-1'),
    ]) {
      const json = JSON.stringify(payload)
      expect(payload).not.toHaveProperty('invitation')
      expect(payload).not.toHaveProperty('endpoint')
      expect(payload).not.toHaveProperty('psk')
      expect(payload).not.toHaveProperty('nodeId')
      expect(payload).not.toHaveProperty('peers')
      expect(json).not.toMatch(/PRIVATE KEY|BEGIN|PSK|invitationJson/i)
    }
  })

  it('covers waiting, syncing, success, denial, expiry and retry through the Host API', async () => {
    const responses: Record<string, unknown>[] = [
      { join: joinState({ stage: 'scanning', scanning: true }) },
      {
        join: joinState({
          stage: 'requested',
          target: TARGET,
          code: 'ABCD-1234',
          invitationId: 'inv-1',
        }),
      },
      { join: joinState({ stage: 'awaiting-approval', target: TARGET, invitationId: 'inv-1' }) },
      { join: joinState({ stage: 'syncing', target: TARGET, invitationId: 'inv-1' }) },
      { join: joinState({ stage: 'joined', target: TARGET, invitationId: 'inv-1' }) },
      {
        join: joinState({
          stage: 'denied',
          target: TARGET,
          error: { code: 'pairing-denied', message: 'join request was denied' },
        }),
      },
      {
        join: joinState({
          stage: 'expired',
          target: TARGET,
          error: { code: 'invitation-expired', message: 'join request has expired' },
        }),
      },
      {
        join: joinState({
          stage: 'error',
          target: TARGET,
          error: { code: 'transport', message: 'join request could not be sent' },
        }),
      },
      {
        join: joinState({
          stage: 'requested',
          target: TARGET,
          code: 'WXYZ-5678',
          invitationId: 'inv-2',
        }),
      },
    ]
    const calls: Record<string, unknown>[] = []
    const call = vi.fn(async (payload: Record<string, unknown>) => {
      calls.push(payload)
      const next = responses.shift()
      if (next === undefined) throw new Error('unexpected call')
      return next
    })
    const client = new LanJoinClient(call)

    expect(joinPresentation(await client.scan())).toMatchObject({
      state: 'scanning',
      retry: false,
      polling: false,
    })
    const requested = await client.requestToJoin(TARGET.nodeId)
    expect(requested).toMatchObject({ stage: 'requested', code: 'ABCD-1234' })
    expect(joinPresentation(requested)).toEqual({
      state: 'confirm-code',
      retry: false,
      polling: false,
    })
    const waiting = await client.confirmCode('ABCD-1234')
    expect(joinPresentation(waiting)).toEqual({
      state: 'waiting-approval',
      retry: false,
      polling: true,
    })
    const syncing = await client.poll()
    expect(joinPresentation(syncing)).toEqual({
      state: 'syncing',
      retry: false,
      polling: true,
    })
    const success = await client.poll()
    expect(joinPresentation(success)).toEqual({
      state: 'success',
      retry: false,
      polling: false,
    })

    const denied = await client.poll()
    expect(joinPresentation(denied)).toEqual({ state: 'denied', retry: true, polling: false })
    const expired = await client.poll()
    expect(joinPresentation(expired)).toEqual({ state: 'expired', retry: true, polling: false })
    const failed = await client.poll()
    expect(joinPresentation(failed)).toEqual({ state: 'error', retry: true, polling: false })
    const retried = await client.requestToJoin(TARGET.nodeId)
    expect(joinPresentation(retried)).toMatchObject({ state: 'confirm-code', retry: false })

    expect(calls[0]).toEqual({ action: 'join.scan' })
    expect(calls[1]).toEqual({ action: 'join.request', targetNodeId: 'pc-a' })
    expect(calls[2]).toEqual({ action: 'join.confirm', code: 'ABCD-1234' })
    expect(calls.filter((entry) => entry.action === 'join.poll')).toHaveLength(5)
    expect(JSON.stringify(calls)).not.toMatch(/invitationJson|endpoint|psk|BEGIN/)
  })

  it('uses the owner-approval payload and denies/observes unresolved states explicitly', async () => {
    const call = vi.fn(async (payload: Record<string, unknown>) => {
      if (payload.action === 'pair.approve') {
        return { join: joinState({ stage: 'joined', invitationId: 'inv-1' }) }
      }
      return { ok: true, join: joinState({ stage: 'idle', active: false }) }
    })
    const client = new LanJoinClient(call)
    await expect(client.approve('inv-1', 'ABCD-1234', { proofId: 'p1' })).resolves.toMatchObject({
      stage: 'joined',
    })
    expect(call).toHaveBeenCalledWith({
      action: 'pair.approve',
      invitationId: 'inv-1',
      code: 'ABCD-1234',
      proof: { proofId: 'p1' },
    })
    await expect(client.deny('inv-1')).resolves.toBeUndefined()
    expect(call).toHaveBeenLastCalledWith({ action: 'pair.deny', invitationId: 'inv-1' })
    expect(joinPresentation(undefined)).toEqual({ state: 'idle', retry: false, polling: false })
    expect(joinPresentation(joinState({ stage: 'joined' }))).toEqual({
      state: 'success',
      retry: false,
      polling: false,
    })
    expect(joinProgressVisible(joinState({ stage: 'syncing' }))).toBe(true)
    expect(joinProgressVisible(joinState({ stage: 'joined' }))).toBe(false)
    expect(joinProgressVisible(joinState({ stage: 'scanning' }))).toBe(false)
    expect(joinProgressVisible(undefined)).toBe(false)
    expect(
      joinRetryMode(joinState({ stage: 'error', error: { code: 'transport', message: 'x' } })),
    ).toBe('poll')
    expect(
      joinRetryMode(joinState({ stage: 'error', error: { code: 'not-trusted', message: 'x' } })),
    ).toBe('new-request')
    expect(
      joinRetryMode(joinState({ stage: 'denied', error: { code: 'node-revoked', message: 'x' } })),
    ).toBe('none')
    expect(joinRetryMode(joinState({ stage: 'expired' }))).toBe('new-request')
  })
})
