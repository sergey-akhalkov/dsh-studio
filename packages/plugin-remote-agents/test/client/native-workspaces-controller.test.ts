import { describe, expect, it, vi } from 'vitest'
import {
  createNativeWorkspacesController,
  NativeWorkspacesStatusStore,
} from '../../src/client/native-workspaces/controller.js'
import {
  remoteWorkspaceDisplayTitle,
  splitRemoteWorkspaces,
  workspaceViewAccountKeys,
} from '../../src/client/native-workspaces/workspace-view.js'

const observable = (snapshot: unknown = []) => ({
  getSnapshot: () => snapshot,
  subscribe: () => () => undefined,
})
const compatibleProbe = () => ({
  slots: {
    inject: () => undefined,
    register: () => undefined,
    entries: () => [],
    subscribe: () => () => undefined,
  },
  workspaces: {
    list: observable({
      items: [
        { workspaceId: 'w', defaultEnvironmentId: 'e', path: '/p', title: 't', sessionIds: [] },
      ],
      pinnedSessionIds: [],
      archivedSessionIds: [],
    }),
    environments: observable([]),
    checkResources: () => true,
  },
  sessions: {
    list: observable({}),
    searchStream: () => undefined,
    searchResultLimit: 20,
    using: () => undefined,
  },
  uiWorkspace: { openSession: () => undefined, startSession: () => undefined },
  shortcuts: { catalog: observable([]) },
  contextMenus: { opener: observable(null) },
  remote: { $host: observable({ home: '' }) },
})

function setup(configured: boolean) {
  const registered: { options: Record<string, unknown>; component: unknown }[] = []
  const released: string[] = []
  const slots = {
    inject: vi.fn((name: string, callback: () => unknown) => {
      const dispose = callback() as () => void
      return () => {
        released.push(name)
        dispose()
      }
    }),
    register: vi.fn((options: Record<string, unknown>, component: unknown) => {
      registered.push({ options, component })
      return () => {
        released.push(`registration:${String(options.name)}`)
      }
    }),
  }
  const probe = compatibleProbe()
  const host = { state: { getSnapshot: () => ({ configured }) } }
  const status = new NativeWorkspacesStatusStore()
  const component = () => null
  const controller = createNativeWorkspacesController({
    slots: slots as never,
    component,
    registerOptions: { name: 'sidebar.workspaces', priority: -100 },
    host,
    probe: () => probe,
    version: () => '0.4.0-rc.2',
    status,
  })
  return { registered, released, slots, host, controller, status, component }
}

describe('native Workspaces adapter registration', () => {
  it('registers the adapted browser into sidebar.workspaces at shadow priority while configured', () => {
    const ctx = setup(true)
    ctx.controller.sync()
    expect(ctx.registered).toEqual([
      { options: { name: 'sidebar.workspaces', priority: -100 }, component: ctx.component },
    ])
    expect(ctx.status.getSnapshot()).toMatchObject({ state: 'active', reasons: [] })
    // Repeated sync keeps a single registration.
    ctx.controller.sync()
    expect(ctx.registered).toHaveLength(1)
  })

  it('releases the registration on disable and unload so the stock occupant returns', () => {
    const ctx = setup(true)
    ctx.controller.sync()
    ctx.host.state.getSnapshot = () => ({ configured: false })
    ctx.controller.sync()
    expect(ctx.released).toEqual(['sidebar.workspaces', 'registration:sidebar.workspaces'])
    expect(ctx.status.getSnapshot()).toMatchObject({ state: 'inactive', reasons: [] })
    ctx.host.state.getSnapshot = () => ({ configured: true })
    ctx.controller.sync()
    expect(ctx.registered).toHaveLength(2)
    ctx.controller.dispose()
    expect(ctx.released.filter((item) => item.startsWith('registration:'))).toHaveLength(2)
    expect(ctx.status.getSnapshot().state).toBe('inactive')
  })

  it('keeps borrowed stock child slots declared across adapter release and re-registration', () => {
    const stockChildren = {
      'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
    }
    const declared = new Set(Object.keys(stockChildren))
    const entries: {
      options: { priority?: number; [key: string]: unknown }
      component?: unknown
      inject?: () => void
      store?: unknown
      children?: Record<string, unknown>
    }[] = []
    const stock = {
      options: { priority: 0 },
      inject: () => undefined,
      store: {},
      children: stockChildren,
    }
    entries.push(stock)
    const slots = {
      inject: vi.fn((_name: string, callback: () => unknown) => {
        const dispose = callback() as () => void
        return dispose
      }),
      register: vi.fn((options: Record<string, unknown>) => {
        const entry: (typeof entries)[number] = {
          options: options as { priority?: number },
          component: () => null,
        }
        entries.push(entry)
        return () => {
          // Mirrors SlotCore.releaseEntry: releasing an entry collapses the
          // child slots named by the children table attached to it.
          for (const key of Object.keys(entry.children ?? {})) declared.delete(key)
          entries.splice(entries.indexOf(entry), 1)
        }
      }),
      entries: () => entries,
    }
    const host = { state: { getSnapshot: () => ({ configured: true }) } }
    const controller = createNativeWorkspacesController({
      slots: slots as never,
      component: () => null,
      registerOptions: { name: 'sidebar.workspaces', priority: -100 },
      childrenSource: () => stock.children,
      host,
      probe: () => compatibleProbe(),
      version: () => '0.4.0-rc.2',
    })
    controller.sync()
    expect(entries.some((entry) => entry.options.priority === -100)).toBe(true)
    expect(declared.has('sidebar.workspaces.session.row.action')).toBe(true)

    host.state.getSnapshot = () => ({ configured: false })
    controller.sync()
    expect(declared.has('sidebar.workspaces.session.row.action')).toBe(true)
    host.state.getSnapshot = () => ({ configured: true })
    controller.sync()
    controller.dispose()
    expect(declared.has('sidebar.workspaces.session.row.action')).toBe(true)
  })

  it('never registers on an older or incompatible DSH version and reports the explicit state', () => {
    const ctx = setup(true)
    ;(ctx.controller as unknown as { sync(): void }).sync()
    // Rebuild with a mismatched version provider.
    const mismatched = setup(true)
    const controller = createNativeWorkspacesController({
      slots: mismatched.slots as never,
      component: mismatched.component,
      registerOptions: { name: 'sidebar.workspaces', priority: -100 },
      host: mismatched.host,
      probe: () => compatibleProbe(),
      version: () => '0.4.0-rc.1',
      status: mismatched.status,
    })
    controller.sync()
    expect(mismatched.registered).toEqual([])
    expect(mismatched.status.getSnapshot()).toMatchObject({
      state: 'incompatible',
      version: '0.4.0-rc.1',
    })
    expect(mismatched.status.getSnapshot().reasons).toContain('dsh-version:0.4.0-rc.1')
  })

  it('reports an explicit error and does not keep a registration when the slot refuses', () => {
    const status = new NativeWorkspacesStatusStore()
    const controller = createNativeWorkspacesController({
      slots: {
        inject: () => {
          throw new Error('slot unavailable')
        },
        register: () => () => undefined,
      },
      component: () => null,
      registerOptions: { name: 'sidebar.workspaces' },
      host: { state: { getSnapshot: () => ({ configured: true }) } },
      probe: () => compatibleProbe(),
      version: () => '0.4.0-rc.2',
      status,
    })
    controller.sync()
    expect(status.getSnapshot()).toMatchObject({ state: 'error', reasons: ['slot unavailable'] })
  })
})

describe('remote Workspace split and title', () => {
  it('separates local and remote Workspace rows and strips the bridge title cue', () => {
    const items = [
      { workspaceId: 'local', title: 'Local' },
      {
        workspaceId: 'rw-pc-a-1',
        title: '☁ Repo · PC A',
        remote: { nodeId: 'pc-a', hostName: 'PC A' },
      },
      {
        workspaceId: 'rw-pc-b-1',
        title: '☁ Other · PC B',
        remote: { nodeId: 'pc-b', hostName: 'PC B' },
      },
    ]
    const split = splitRemoteWorkspaces(items)
    expect(split.local.map((item) => item.workspaceId)).toEqual(['local'])
    expect([...split.remoteByPc.keys()]).toEqual(['pc-a', 'pc-b'])
    expect(remoteWorkspaceDisplayTitle(items[1]!)).toBe('Repo')
    expect(remoteWorkspaceDisplayTitle({ title: 'Local' })).toBe('Local')
  })

  it('retains remote workspace ids so persisted expansion survives view refreshes', () => {
    const items = [
      { workspaceId: 'local' },
      { workspaceId: 'rw-pc-a-1', remote: { nodeId: 'pc-a' } },
    ]
    expect(workspaceViewAccountKeys(items, ['__ungrouped__', '__flat_session_order__'])).toEqual([
      '__ungrouped__',
      '__flat_session_order__',
      'local',
      'rw-pc-a-1',
    ])
  })
})
