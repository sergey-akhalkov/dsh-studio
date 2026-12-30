// @ts-nocheck
// biome-ignore-all lint/suspicious/noExplicitAny: loose service shapes cross the client slot boundary
/**
 * Wires the adapted stock Workspaces browser into `sidebar.workspaces` while
 * remote-agents is configured and the installed DSH meets the minimum version with a matching contract.
 */

import type { Translate } from '../locale.js'
import type { HostRuntime } from '../state.js'
import { Store } from '../state.js'
import { AdaptedWorkspaceBrowser } from './adapted-browser.tsx'
import { createNativeWorkspacesController, nativeWorkspacesStatus } from './controller.js'
import { browserOrderStorage, createPresentationOrderStore } from './presentation-order.js'
import type { NativeWorkspacesRuntime, RemotePcView } from './runtime.ts'
import { createWorkspaceShortcutControls } from './stock/shortcuts.ts'
import { createWorkspaceViewStore } from './stock/stores.ts'
import { createRemoteExpansionStore } from './workspace-expansion.js'
import { remoteWorkspaceDisplayTitle, splitRemoteWorkspaces } from './workspace-view.js'

export { remoteWorkspaceDisplayTitle, splitRemoteWorkspaces } from './workspace-view.js'

function pcRole(
  nodeId: string,
  host: HostRuntime,
  peer: { readonly roles?: { readonly voter?: boolean; readonly worker?: boolean } },
): string | undefined {
  const state = host.state.getSnapshot()
  const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId
  if (leaderId === nodeId) return 'leader'
  if (peer.roles?.worker === true) return 'worker'
  if (peer.roles?.voter === true) return 'voter'
  return undefined
}

export function computeRemotePcs(host: HostRuntime): readonly RemotePcView[] {
  const snapshot = host.catalog.getSnapshot()
  return snapshot.peers.map((peer) => ({
    nodeId: peer.nodeId,
    label: peer.catalog?.hostName?.trim() || peer.label || peer.nodeId,
    reachable: peer.reachable === true,
    lastContact: peer.lastContact,
    role: pcRole(peer.nodeId, host, peer),
  }))
}

export function createNativeWorkspacesRuntime(options: {
  readonly host: HostRuntime
  readonly workspaces: any
  readonly t: Translate
}): {
  readonly runtime: NativeWorkspacesRuntime
  readonly syncPcs: () => void
  readonly pcSource: Store<readonly RemotePcView[]>
} {
  const { host, workspaces, t } = options
  const pcSource = new Store<readonly RemotePcView[]>([])
  const syncPcs = (): void => {
    pcSource.set(computeRemotePcs(host))
  }
  syncPcs()
  const orderStore = createPresentationOrderStore(browserOrderStorage())
  const remoteExpansion = createRemoteExpansionStore(browserOrderStorage())
  const runtime: NativeWorkspacesRuntime = {
    t,
    pcSource,
    orderStore,
    remoteExpansion,
    splitWorkspaces: (items) => splitRemoteWorkspaces(items),
    displayTitle: remoteWorkspaceDisplayTitle,
    isRemoteWorkspaceId: (workspaceId) =>
      typeof workspaceId === 'string' && workspaceId.startsWith('rw-'),
    reorderRemoteSession: async (workspaceId, sessionId, beforeSessionId) => {
      if (typeof workspaces.insertSessionBefore !== 'function') return
      return await workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    },
    notifyArchivedNotOpenable: () => {
      console.warn('[remote-agents] archived session is not openable')
    },
  }
  return { runtime, syncPcs, pcSource }
}

export function buildBrowserInjected(options: {
  readonly services: any
  readonly ctx: any
  readonly workspaceActionRequest: Store<unknown>
  readonly shortcutControls: ReturnType<typeof createWorkspaceShortcutControls>
}): Record<string, unknown> {
  const { services, ctx, workspaceActionRequest, shortcutControls } = options
  const { slots, workspaces, sessions, uiWorkspace, shortcuts, contextMenus, remote } = services
  const directoryFlow = {
    getSnapshot: () =>
      (slots.entries('sidebar.workspaces.directoryFlow') as readonly unknown[]).length > 0,
    subscribe: (listener: () => void) =>
      slots.subscribe('sidebar.workspaces.directoryFlow', listener),
  }
  const headerActionCount = {
    getSnapshot: () =>
      (slots.entries('sidebar.workspaces.header.action') as readonly unknown[]).length,
    subscribe: (listener: () => void) =>
      slots.subscribe('sidebar.workspaces.header.action', listener),
  }
  const hostInfo = {
    getSnapshot: () => remote.$host,
    subscribe: (listener: () => void) =>
      typeof ctx.on === 'function' ? ctx.on('connection/reset', listener) : () => undefined,
  }
  return {
    settleWorkspaceAction: () => {
      workspaceActionRequest.set(null)
    },
    startSession: (workspaceId, options) => uiWorkspace.startSession(workspaceId, options),
    open: (sessionId) => uiWorkspace.openSession(sessionId),
    searchSessions: (request, signal) => sessions.searchStream(request, signal),
    searchResultLimit: sessions.searchResultLimit,
    requestSessionRename: shortcutControls.rename,
    notifyArchivedNotOpenable: () => {
      console.warn('[remote-agents] archived session is not openable')
    },
    deleteWorkspace: async (workspaceId) => {
      await workspaces.delete(workspaceId)
    },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    unarchiveSession: async (sessionId) => {
      await workspaces.unarchiveSession(sessionId)
    },
    createWorkspace: (input) => workspaces.create(input),
    requestSearch: shortcutControls.search,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: shortcutControls.directoryBusy,
    hooks: {
      workspaceActionRequest,
      contextMenuOpener: contextMenus.opener,
      directoryFlow,
      hostInfo,
      headerActionCount,
      searchRetryMs: { getSnapshot: () => undefined, subscribe: () => () => undefined },
      searchRetryMaxMs: { getSnapshot: () => undefined, subscribe: () => () => undefined },
      workspaceShortcuts: shortcutControls.state,
      shortcuts: shortcuts.catalog,
    },
  }
}

/**
 * Install the adapted native Workspaces registration in the given injected
 * scope. Returns the controller plus a dispose function for the scope effect.
 */
export function installNativeWorkspacesAdapter(options: {
  readonly ctx: any
  readonly scope: any
  readonly host: HostRuntime
  readonly t: Translate
}):
  | {
      readonly controller: ReturnType<typeof createNativeWorkspacesController>
      readonly dispose: () => void
    }
  | undefined {
  const { ctx, scope, host, t } = options
  const get = (name: string): any => {
    try {
      return scope.get(name)
    } catch {
      return undefined
    }
  }
  const slots = get('slots')
  const uiWorkspace = get('uiWorkspace')
  const workspaces = get('workspaces')
  const sessions = get('sessions')
  const shortcuts = get('shortcuts')
  const contextMenus = get('contextMenus')
  const remote = get('remote')
  if (
    slots === undefined ||
    uiWorkspace === undefined ||
    workspaces === undefined ||
    sessions === undefined ||
    shortcuts === undefined ||
    contextMenus === undefined ||
    remote === undefined
  ) {
    return undefined
  }
  const viewStore = createWorkspaceViewStore()
  const shortcutControls = createWorkspaceShortcutControls()
  const workspaceActionRequest = new Store<unknown>(null)
  const { runtime, syncPcs } = createNativeWorkspacesRuntime({ host, workspaces, t })
  const services = { slots, uiWorkspace, workspaces, sessions, shortcuts, contextMenus, remote }
  const browserInjected = buildBrowserInjected({
    services,
    ctx,
    workspaceActionRequest,
    shortcutControls,
  })
  const component = (props: any) => <AdaptedWorkspaceBrowser {...props} native={runtime} />
  const probe = () => services
  // Reuse the stock occupant's own injected controls/store so rename, search,
  // add, archive notices and global shortcuts stay wired to the same state.
  const registerOptions = (): Record<string, unknown> | undefined => {
    const entries = typeof slots.entries === 'function' ? slots.entries('sidebar.workspaces') : []
    const stockEntry = entries.find(
      (entry: any) => (entry?.options?.priority ?? 0) === 0 && typeof entry?.inject === 'function',
    )
    if (stockEntry === undefined) return undefined
    return {
      name: 'sidebar.workspaces',
      priority: -100,
      locale: 'workspace',
      inject: stockEntry.inject,
      store: stockEntry.store,
    }
  }
  const childrenSource = (): Readonly<Record<string, unknown>> | undefined => {
    const entries = typeof slots.entries === 'function' ? slots.entries('sidebar.workspaces') : []
    return entries.find(
      (entry: any) => (entry?.options?.priority ?? 0) === 0 && typeof entry?.inject === 'function',
    )?.children
  }
  const controller = createNativeWorkspacesController({
    slots,
    component,
    registerOptions,
    childrenSource,
    host,
    probe,
    status: nativeWorkspacesStatus,
  })
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    offHost()
    offCatalog()
    offSlots()
    controller.dispose()
  }
  const offHost = host.state.subscribe(() => {
    controller.sync()
  })
  const offCatalog = host.catalog.subscribe(() => {
    syncPcs()
  })
  const offSlots =
    typeof slots.subscribe === 'function'
      ? slots.subscribe('sidebar.workspaces', () => controller.sync())
      : () => undefined
  scope.effect(
    () => () => {
      dispose()
    },
    'remote agents native workspaces adapter',
  )
  controller.sync()
  return { controller, dispose }
}
