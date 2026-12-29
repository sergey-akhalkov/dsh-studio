import { createActivityDefinitions } from './activities.js'
import type { Translate } from './locale.js'
import type { HostRuntime } from './state.js'
import { workspacesFlag } from './state.js'
import {
  type ClientContext,
  type ClientScope,
  type LayoutService,
  REMOTE_PANEL_ID,
  type SessionPanelActivitiesService,
  type SlotsService,
  type UiWorkspaceLike,
} from './types.js'

export const name = '@dsh-studio/plugin-remote-agents'

export interface IndicatorServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
}

export interface PanelServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
}

export interface SurfaceComponents {
  readonly pcIndicator: (nodeId: string, services: IndicatorServices) => unknown
  readonly remotePanel: (services: PanelServices) => unknown
  readonly settings: () => unknown
}

function service<T>(scope: ClientScope, name: string): T | undefined {
  try {
    return scope.get(name) as T | undefined
  } catch {
    return undefined
  }
}

export function registerClientSurfaces(
  ctx: ClientContext,
  host: HostRuntime,
  t: Translate,
  components: SurfaceComponents,
): void {
  // Status lamps for paired PCs in the native Workspaces header; the native tree stays untouched.
  ctx.inject(['slots', 'layout', 'uiWorkspace'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const uiWorkspace = service<UiWorkspaceLike>(scope, 'uiWorkspace')
    const services: IndicatorServices = { layout, uiWorkspace }
    const disposers = new Map<string, () => void>()
    const sync = (): void => {
      const wanted = workspacesFlag.getSnapshot() && host.state.getSnapshot().configured
      const peers = wanted ? host.catalog.getSnapshot().peers : []
      const wantedIds = new Set(peers.map((peer) => peer.nodeId))
      for (const [nodeId, dispose] of [...disposers]) {
        if (wantedIds.has(nodeId)) continue
        dispose()
        disposers.delete(nodeId)
      }
      for (const peer of peers) {
        if (disposers.has(peer.nodeId)) continue
        const nodeId = peer.nodeId
        const dispose = slots.inject('sidebar.workspaces.header.action', () =>
          slots.register(
            { name: 'sidebar.workspaces.header.action', id: `remote-agents.pc.${nodeId}` },
            (() => components.pcIndicator(nodeId, services)) as (props: never) => unknown,
          ),
        )
        disposers.set(nodeId, dispose)
      }
    }
    scope.effect(() => {
      const offFlag = workspacesFlag.subscribe(sync)
      const offState = host.state.subscribe(sync)
      const offCatalog = host.catalog.subscribe(sync)
      sync()
      return () => {
        offFlag()
        offState()
        offCatalog()
        for (const dispose of disposers.values()) dispose()
        disposers.clear()
      }
    }, 'remote agents workspace indicators')
  })

  // One keyed main panel; per-address state lives in the plugin store.
  ctx.inject(['slots', 'layout', 'uiWorkspace'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const uiWorkspace = service<UiWorkspaceLike>(scope, 'uiWorkspace')
    const Panel = () => components.remotePanel({ layout, uiWorkspace })
    scope.effect(
      () =>
        slots.inject('main', () =>
          slots.register(
            { name: 'main', key: REMOTE_PANEL_ID },
            Panel as (props: never) => unknown,
          ),
        ),
      'remote agents main panel',
    )
  })

  // Native local lead/helper relation sections through two activity sources.
  ctx.inject(['sessionPanelActivities', 'slots', 'layout', 'uiWorkspace'], (scope) => {
    const activities = service<SessionPanelActivitiesService>(scope, 'sessionPanelActivities')
    if (activities === undefined) return
    const layout = service<LayoutService>(scope, 'layout')
    const uiWorkspace = service<UiWorkspaceLike>(scope, 'uiWorkspace')
    const definitions = createActivityDefinitions({ layout, uiWorkspace }, host, t)
    let registered = false
    let disposers: (() => void)[] = []
    const disposeActivities = (): void => {
      for (const dispose of disposers.splice(0)) dispose()
      registered = false
    }
    const sync = (): void => {
      const configured = host.state.getSnapshot().configured
      if (configured && !registered) {
        registered = true
        disposers = definitions.map((definition) => activities.register(definition))
      } else if (!configured && registered) {
        disposeActivities()
      }
    }
    scope.effect(() => {
      const off = host.state.subscribe(sync)
      sync()
      return () => {
        off()
        disposeActivities()
      }
    }, 'remote agents activities')
  })

  // Admin/settings page.
  ctx.inject(['slots'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    if (slots === undefined) return
    const SettingsComponent = () => components.settings()
    scope.effect(
      () =>
        slots.inject('settings.section', () =>
          slots.register(
            {
              name: 'settings.section',
              id: 'remote-agents',
              order: 210,
              label: () => t('Remote agents'),
            },
            SettingsComponent as (props: never) => unknown,
          ),
        ),
      'remote agents settings section',
    )
  })
}
