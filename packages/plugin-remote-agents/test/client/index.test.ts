import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translateEn } from '../../src/client/locale.js'
import { workspacesFlag } from '../../src/client/state.js'
import { name, registerClientSurfaces } from '../../src/client/surfaces.js'

afterEach(() => {
  workspacesFlag.set(false)
  vi.unstubAllGlobals()
})

describe('remote-agents Client bundle', () => {
  it('declares the package identity and registers its slot surfaces with flag fallback', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      name: string
      dsh: { client: { platform: string; immediately: boolean; external: unknown[] } }
    }
    expect(name).toBe(manifest.name)
    expect(manifest.dsh.client).toMatchObject({
      platform: 'web',
      immediately: true,
      external: [],
    })
    const registrations: Record<string, unknown>[] = []
    const disposed: Record<string, unknown>[] = []
    const activities: { id: string; order?: number; title: () => string }[] = []
    const slots = {
      inject: vi.fn((_name: string, callback: () => unknown) => {
        const dispose = callback()
        return () => {
          if (typeof dispose === 'function') (dispose as () => void)()
        }
      }),
      register: vi.fn((options: Record<string, unknown>) => {
        registrations.push(options)
        return () => {
          disposed.push(options)
        }
      }),
    }
    const services: Record<string, unknown> = {
      slots,
      layout: {
        selectPanel: vi.fn(),
        panelInfo: {
          getSnapshot: () => ({ activePanelId: null }),
          subscribe: () => () => undefined,
        },
      },
      uiWorkspace: {
        openSession: vi.fn(),
        startSession: vi.fn(),
        editProject: vi.fn(),
        pickDirectory: vi.fn(async () => null),
      },
      workspaces: {
        list: {
          getSnapshot: () => ({ items: [], pinnedSessionIds: [], archivedSessionIds: [] }),
          subscribe: () => () => undefined,
        },
      },
      sessionPanelActivities: {
        register: vi.fn((activity: { id: string; order?: number; title: () => string }) => {
          activities.push(activity)
          return () => undefined
        }),
      },
    }
    const disposers: (() => void)[] = []
    const snapshot = {
      loaded: true,
      configured: true,
      localNodeId: 'pc-a',
      cluster: { nodeId: 'pc-a', leaderId: 'pc-a' },
    }
    const host = {
      state: {
        getSnapshot: () => snapshot,
        subscribe: () => () => undefined,
      },
      catalog: {
        getSnapshot: () => ({ loaded: true, peers: [] }),
        subscribe: () => () => undefined,
      },
      refresh: async () => undefined,
      start: () => undefined,
      stop: () => undefined,
    }
    const ctx = {
      get: (serviceName: string) => services[serviceName],
      inject: (_deps: readonly string[], callback: (scope: never) => void) =>
        callback(ctx as never),
      effect: (callback: () => unknown) => {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose as () => void)
        return () => undefined
      },
    }
    workspacesFlag.set(true)
    registerClientSurfaces(ctx as never, host as never, translateEn, {
      workspaces: () => null,
      remotePanel: () => null,
      settings: () => null,
    })
    try {
      expect(registrations).toEqual(
        expect.arrayContaining([
          { name: 'main', key: 'remote-agents-session' },
          {
            name: 'settings.section',
            id: 'remote-agents',
            order: 210,
            label: expect.any(Function),
          },
          { name: 'sidebar.workspaces', priority: -100 },
        ]),
      )
      expect(activities.map((activity) => [activity.id, activity.order, activity.title()])).toEqual(
        [
          ['remote-agents', 210, 'Remote subordinary agents'],
          ['remote-agents-lead', 211, 'Lead agent'],
        ],
      )
      workspacesFlag.set(false)
      expect(disposed).toEqual(
        expect.arrayContaining([{ name: 'sidebar.workspaces', priority: -100 }]),
      )
    } finally {
      for (const dispose of disposers.reverse()) dispose()
    }
  })
})
