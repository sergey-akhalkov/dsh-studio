import { createActivityDefinitions } from './activities.js'
import type { Translate } from './locale.js'
import { createWorkspacesOverride } from './override.js'
import type { HostRuntime } from './state.js'
import { workspacesFlag } from './state.js'
import {
  type ClientContext,
  type ClientScope,
  type LayoutService,
  type LocalWorkspacesService,
  REMOTE_PANEL_ID,
  type SessionPanelActivitiesService,
  type SessionsService,
  type SlotsService,
  type UiWorkspaceLike,
} from './types.js'

export const name = '@dsh-studio/plugin-remote-agents'

export interface WorkspaceComponentProps {
  readonly collapsed: boolean
  readonly wide: boolean
  readonly expandSidebar: () => void
}

export interface WorkspaceServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
  readonly workspaces?: LocalWorkspacesService
  readonly sessions?: SessionsService
}

export interface PanelServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
}

export interface SurfaceComponents {
  readonly workspaces: (
    props: WorkspaceComponentProps,
    services: WorkspaceServices,
    onFailure: () => void,
  ) => unknown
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
  // Workspaces override: feature-flagged, configured-only, with native fallback on release.
  ctx.inject(['slots', 'layout', 'uiWorkspace', 'workspaces', 'sessions'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const services: WorkspaceServices = {
      layout,
      uiWorkspace: service<UiWorkspaceLike>(scope, 'uiWorkspace'),
      workspaces: service<LocalWorkspacesService>(scope, 'workspaces'),
      sessions: service<SessionsService>(scope, 'sessions'),
    }
    let failOverride = (): void => undefined
    const WorkspacesComponent = (props: WorkspaceComponentProps) =>
      components.workspaces(props, services, () => failOverride())
    const controller = createWorkspacesOverride({
      slots,
      component: WorkspacesComponent as (props: never) => unknown,
      wanted: () => workspacesFlag.getSnapshot() && host.state.getSnapshot().configured,
    })
    failOverride = () => controller.fail()
    scope.effect(() => {
      const sync = (): void => controller.sync()
      const offFlag = workspacesFlag.subscribe(sync)
      const offState = host.state.subscribe(sync)
      sync()
      return () => {
        offFlag()
        offState()
        controller.dispose()
      }
    }, 'remote agents workspaces override')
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
