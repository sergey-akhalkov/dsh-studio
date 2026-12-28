import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureFocusRestorer } from '../../src/client/focus.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('owner ceremony focus restoration', () => {
  it('restores focus to the initiating control after the UI updates', () => {
    vi.useFakeTimers()
    const focus = vi.fn()
    const target = { focus, isConnected: true }
    vi.stubGlobal('document', { activeElement: target })
    const restore = captureFocusRestorer()
    restore()
    expect(focus).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('does not focus a control removed while the ceremony was running', () => {
    vi.useFakeTimers()
    const focus = vi.fn()
    const target = { focus, isConnected: true }
    vi.stubGlobal('document', { activeElement: target })
    const restore = captureFocusRestorer()
    target.isConnected = false
    restore()
    vi.advanceTimersByTime(0)
    expect(focus).not.toHaveBeenCalled()
  })
})
