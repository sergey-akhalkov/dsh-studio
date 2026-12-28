import { afterEach, describe, expect, it, vi } from 'vitest'
import { openOwnerPage } from '../../src/client/browser.js'

const t = (key: string) => key

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('owner page browser opening', () => {
  it('reports a missing browser instead of waiting for verification', () => {
    expect(() => openOwnerPage('http://localhost:47823/', t)).toThrow(
      'system browser is not available',
    )
  })

  it('accepts the Desktop bridge that opens the system browser externally and denies the popup', () => {
    vi.stubGlobal('window', { open: vi.fn(() => null) })
    vi.stubGlobal('dshDesktop', { protocolVersion: 1 })
    expect(() => openOwnerPage('http://localhost:47823/', t)).not.toThrow()
  })

  it('treats a blocked popup as missing browser and detaches the opener on success', () => {
    vi.stubGlobal('window', { open: vi.fn(() => null) })
    expect(() => openOwnerPage('http://localhost:47823/', t)).toThrow(
      'the system browser could not open the owner verification page',
    )
    const opened = { opener: {} as unknown }
    const open = vi.fn(() => opened)
    vi.stubGlobal('window', { open })
    openOwnerPage('http://localhost:47823/?request=1', t)
    expect(open).toHaveBeenCalledWith('http://localhost:47823/?request=1', '_blank')
    expect(opened.opener).toBeNull()
  })
})
