import { describe, expect, it } from 'vitest'
import {
  createRefreshGate,
  decisionRequestId,
  decisionValueKey,
  isComposerReadOnly,
  memberConfigurePayload,
  openLocalSession,
  shouldClearDraftAfterSend,
  stopControlVisible,
} from '../../src/client/interaction.js'
import { draftKey, drafts, localSelection } from '../../src/client/state.js'

describe('remote interaction state', () => {
  it('derives a stable decision request id for retrying the same interaction and answer', () => {
    const first = decisionRequestId('interaction-1', { answers: [{ id: 'q', selected: ['yes'] }] })
    const retry = decisionRequestId('interaction-1', { answers: [{ id: 'q', selected: ['yes'] }] })
    expect(retry).toBe(first)
    expect(decisionRequestId('interaction-1', 'rejected')).not.toBe(first)
    expect(decisionRequestId('interaction-2', 'rejected')).not.toBe(
      decisionRequestId('interaction-1', 'rejected'),
    )
    expect(decisionValueKey('rejected')).toBe('rejected')
  })

  it('keeps the composer read-only offline or when the remote Host cannot prompt', () => {
    expect(isComposerReadOnly(true, true)).toBe(true)
    expect(isComposerReadOnly(false, false)).toBe(true)
    expect(isComposerReadOnly(false, undefined)).toBe(true)
    expect(isComposerReadOnly(false, true)).toBe(false)
  })

  it('preserves a draft per remote address outside the local session store', () => {
    const key = draftKey('pc-b', 'session-1')
    drafts.set(key, 'my unsent draft')
    expect(drafts.get(key)).toBe('my unsent draft')
    expect(draftKey('pc-a', 'session-1')).not.toBe(key)
    drafts.delete(key)
  })

  it('does not start a second refresh while a slow response is still in flight', () => {
    const gate = createRefreshGate()
    expect(gate.tryBegin(false, false)).toBe(true)
    expect(gate.tryBegin(false, false)).toBe(false)
    expect(gate.tryBegin(false, true)).toBe(false)
    gate.finish()
    expect(gate.tryBegin(false, false)).toBe(true)
    gate.finish()
    expect(gate.tryBegin(true, false)).toBe(false)
    expect(gate.tryBegin(true, true)).toBe(true)
    gate.finish()
  })

  it('clears a sent draft only when the stored draft still matches the sent text', () => {
    expect(shouldClearDraftAfterSend('hello', 'hello')).toBe(true)
    expect(shouldClearDraftAfterSend('newer draft', 'hello')).toBe(false)
    expect(shouldClearDraftAfterSend(undefined, 'hello')).toBe(false)
  })

  it('notifies a remounted address view when the shared draft is cleared after acceptance', () => {
    const key = draftKey('node-a', 'session-1')
    drafts.set(key, 'first message')
    // The first view starts a send; the second view mounts for the same address while it is pending.
    const secondView = { value: drafts.get(key) ?? '' }
    const unsubscribe = drafts.subscribe(key, () => {
      secondView.value = drafts.get(key) ?? ''
    })
    // Acceptance for the old send clears the shared draft; a newer draft is never overwritten.
    expect(shouldClearDraftAfterSend(drafts.get(key), 'first message')).toBe(true)
    drafts.delete(key)
    expect(secondView.value).toBe('')
    drafts.set(key, 'newer draft')
    expect(shouldClearDraftAfterSend(drafts.get(key), 'first message')).toBe(false)
    expect(secondView.value).toBe('newer draft')
    unsubscribe()
    drafts.delete(key)
  })

  it('shows Stop only for a running, initialized, online session with stop capability', () => {
    const base = { initialized: true, running: true, offline: false, canStop: true }
    expect(stopControlVisible(base)).toBe(true)
    expect(stopControlVisible({ ...base, canStop: false })).toBe(false)
    expect(stopControlVisible({ ...base, canStop: undefined })).toBe(false)
    expect(stopControlVisible({ ...base, initialized: false })).toBe(false)
    expect(stopControlVisible({ ...base, offline: true })).toBe(false)
    expect(stopControlVisible({ ...base, running: false })).toBe(false)
  })

  it('syncs local selection with every local session open path', () => {
    const opened: string[] = []
    localSelection.set(null)
    openLocalSession({ uiWorkspace: { openSession: (id) => opened.push(id) } }, 'session-b')
    expect(opened).toEqual(['session-b'])
    expect(localSelection.getSnapshot()).toBe('session-b')
    localSelection.set(null)
  })

  it('configures an additional member without creating a second owner bootstrap', () => {
    const payload = memberConfigurePayload('worker')
    expect(payload).toEqual({ action: 'configure', role: 'worker' })
    expect('bootstrapOwner' in payload).toBe(false)
  })
})
