import { describe, expect, it } from 'vitest'
import {
  createRefreshGate,
  decisionRequestId,
  decisionValueKey,
  isComposerReadOnly,
  shouldClearDraftAfterSend,
} from '../../src/client/interaction.js'
import { draftKey, drafts } from '../../src/client/state.js'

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
})
