import { describe, expect, it, vi } from 'vitest'
import { createWorkspacesOverride } from '../../src/client/override.js'

function harness() {
  let wanted = false
  const registrations: { options: Record<string, unknown>; component: unknown }[] = []
  const disposed: Record<string, unknown>[] = []
  const slots = {
    inject: vi.fn((_name: string, callback: () => unknown) => {
      const dispose = callback()
      return () => {
        if (typeof dispose === 'function') (dispose as () => void)()
      }
    }),
    register: vi.fn((options: Record<string, unknown>, component: unknown) => {
      registrations.push({ options, component })
      return () => {
        disposed.push(options)
      }
    }),
  }
  const controller = createWorkspacesOverride({
    slots: slots as never,
    component: (() => null) as never,
    wanted: () => wanted,
  })
  return {
    controller,
    registrations,
    disposed,
    slots,
    setWanted(value: boolean) {
      wanted = value
    },
  }
}

describe('Workspaces override lifecycle', () => {
  it('registers the exact lower-priority slot only while wanted', () => {
    const h = harness()
    h.controller.sync()
    expect(h.registrations).toEqual([])
    expect(h.slots.inject).not.toHaveBeenCalled()
    h.setWanted(true)
    h.controller.sync()
    h.controller.sync()
    expect(h.slots.inject).toHaveBeenCalledWith('sidebar.workspaces', expect.any(Function))
    expect(h.registrations).toHaveLength(1)
    expect(h.registrations[0]?.options).toEqual({
      name: 'sidebar.workspaces',
      priority: -100,
    })
  })

  it('releases on render failure and retries only after the flag becomes unwanted and wanted again', () => {
    const h = harness()
    h.setWanted(true)
    h.controller.sync()
    expect(h.registrations).toHaveLength(1)
    h.controller.fail()
    expect(h.disposed).toEqual([{ name: 'sidebar.workspaces', priority: -100 }])
    h.controller.sync()
    expect(h.registrations).toHaveLength(1)
    h.setWanted(false)
    h.controller.sync()
    h.setWanted(true)
    h.controller.sync()
    expect(h.registrations).toHaveLength(2)
  })

  it('stops releasing and re-registering after unload', () => {
    const h = harness()
    h.setWanted(true)
    h.controller.sync()
    h.controller.dispose()
    expect(h.disposed).toHaveLength(1)
    h.controller.sync()
    h.setWanted(false)
    h.controller.sync()
    h.setWanted(true)
    h.controller.sync()
    expect(h.registrations).toHaveLength(1)
  })
})
