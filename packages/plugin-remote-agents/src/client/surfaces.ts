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
  ctx.inject(['slots', 'layout', 'uiWorkspace', 'workspaces'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const services: WorkspaceServices = {
      layout,
      uiWorkspace: service<UiWorkspaceLike>(scope, 'uiWorkspace'),
      workspaces: service<LocalWorkspacesService>(scope, 'workspaces'),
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
  ctx.inject(['slots', 'layout'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const Panel = () => components.remotePanel({ layout })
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
    for (const definition of definitions) {
      scope.effect(() => activities.register(definition), `remote agents activity ${definition.id}`)
    }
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
