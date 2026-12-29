import { createActivityDefinitions } from './activities.js'
import type { Translate } from './locale.js'
import { installRemoteSessionBridge, type RemoteSessionBridge } from './remote-session-bridge.js'
import type { HostRuntime } from './state.js'
import { Store, workspacesFlag } from './state.js'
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
  readonly bridge: Store<RemoteSessionBridge | null>
}

export interface PanelServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
  readonly bridge: Store<RemoteSessionBridge | null>
}

export interface SurfaceComponents {
  readonly groups: (services: IndicatorServices) => unknown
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
  const bridge = new Store<RemoteSessionBridge | null>(null)
  ctx.inject(['sessions'], (scope) => {
    const instance = installRemoteSessionBridge(scope, host)
    if (instance === null) return
    bridge.set(instance)
    scope.effect(
      () => () => {
        if (bridge.getSnapshot() === instance) bridge.set(null)
      },
      'remote agents native session bridge holder',
    )
  })

  // Creates the injected remote-PC group area above the untouched native Workspaces tree.
  ctx.inject(['slots', 'layout', 'uiWorkspace'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const uiWorkspace = service<UiWorkspaceLike>(scope, 'uiWorkspace')
    const services: IndicatorServices = { layout, uiWorkspace, bridge }
    let release: (() => void) | undefined
    const sync = (): void => {
      const wanted = workspacesFlag.getSnapshot() && host.state.getSnapshot().configured
      if (wanted && release === undefined) {
        release = slots.inject('sidebar.workspaces.header.action', () =>
          slots.register(
            { name: 'sidebar.workspaces.header.action', id: 'remote-agents.groups' },
            (() => components.groups(services)) as (props: never) => unknown,
          ),
        )
      } else if (!wanted && release !== undefined) {
        release()
        release = undefined
      }
    }
    scope.effect(() => {
      const offFlag = workspacesFlag.subscribe(sync)
      const offState = host.state.subscribe(sync)
      sync()
      return () => {
        offFlag()
        offState()
        release?.()
        release = undefined
      }
    }, 'remote agents workspace groups')
  })

  // One keyed main panel; per-address state lives in the plugin store.
  ctx.inject(['slots', 'layout', 'uiWorkspace'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const uiWorkspace = service<UiWorkspaceLike>(scope, 'uiWorkspace')
    const Panel = () => components.remotePanel({ layout, uiWorkspace, bridge })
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
