import { describe, expect, it } from 'vitest'
import { WindowsNativeLocator } from '../src/host/locator.js'

describe.skipIf(process.platform !== 'win32')('Windows locator package', () => {
  it('returns bounded identity and client-geometry records from the packaged read-only helper', async () => {
    const windows = await new WindowsNativeLocator().listWindows()
    expect(Array.isArray(windows)).toBe(true)
    expect(windows.length).toBeLessThan(5000)
    for (const window of windows) {
      expect(typeof window.hwnd).toBe('string')
      expect(typeof window.title).toBe('string')
      expect(typeof window.className).toBe('string')
      expect(Number.isInteger(window.processId)).toBe(true)
      expect(typeof window.executablePath).toBe('string')
      expect(Number.isFinite(window.clientX)).toBe(true)
      expect(Number.isFinite(window.clientY)).toBe(true)
      expect(Number.isFinite(window.clientWidth)).toBe(true)
      expect(Number.isFinite(window.clientHeight)).toBe(true)
      expect(typeof window.visible).toBe('boolean')
      expect(typeof window.minimized).toBe('boolean')
    }
  })
})
