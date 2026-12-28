/** Remote-agents Client: Workspaces-first remote PCs, remote session view and settings. */
import { createActivityDefinitions } from './activities.js'
import { RemoteSessionPanel } from './session.js'
import { RemoteSettings } from './settings.js'
import { createHostRuntime, workspacesFlag } from './state.js'
import { CLIENT_CSS } from './styles.js'
import {
  type ClientContext,
  type ClientScope,
  type LayoutService,
  REMOTE_PANEL_ID,
  type SessionPanelActivitiesService,
  type SlotsService,
  type UiWorkspaceLike,
} from './types.js'
import { type ClientServices, WorkspacesPanel } from './workspaces.js'

export const name = '@dsh-studio/plugin-remote-agents'

function service<T>(scope: ClientScope, name: string): T | undefined {
  try {
    return scope.get(name) as T | undefined
  } catch {
    return undefined
  }
}

function installStyles(ctx: ClientContext): void {
  if (typeof document === 'undefined') return
  ctx.effect(() => {
    const existing = document.getElementById('dsh-studio-remote-agents-style')
    if (existing !== null) return () => undefined
    const style = document.createElement('style')
    style.id = 'dsh-studio-remote-agents-style'
    style.textContent = CLIENT_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'remote agents styles')
}

export function apply(ctx: ClientContext): void {
  installStyles(ctx)
  const host = createHostRuntime()
  host.start()
  ctx.effect(
    () => () => {
      host.stop()
    },
    'remote agents host polling',
  )

  // Workspaces override: feature-flagged, configured-only, with native fallback on release.
  ctx.inject(['slots', 'layout', 'uiWorkspace', 'workspaces'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const services: ClientServices = {
      layout,
      uiWorkspace: service<UiWorkspaceLike>(scope, 'uiWorkspace'),
      workspaces: service(scope, 'workspaces'),
    }
    const WorkspacesComponent = (props: {
      readonly collapsed: boolean
      readonly wide: boolean
      readonly expandSidebar: () => void
    }) => (
      <WorkspacesPanel
        host={host}
        services={services}
        collapsed={props.collapsed}
        wide={props.wide}
        expandSidebar={props.expandSidebar}
      />
    )
    let release: (() => void) | undefined
    const sync = (): void => {
      const wanted = workspacesFlag.getSnapshot() && host.state.getSnapshot().configured
      if (wanted && release === undefined) {
        release = slots.inject('sidebar.workspaces', () =>
          slots.register(
            { name: 'sidebar.workspaces', priority: -100 },
            WorkspacesComponent as (props: never) => unknown,
          ),
        )
      } else if (!wanted && release !== undefined) {
        const dispose = release
        release = undefined
        dispose()
      }
    }
    scope.effect(() => {
      const offFlag = workspacesFlag.subscribe(sync)
      const offState = host.state.subscribe(sync)
      sync()
      return () => {
        offFlag()
        offState()
        const dispose = release
        release = undefined
        dispose?.()
      }
    }, 'remote agents workspaces override')
  })

  // One keyed main panel; per-address state lives in the plugin store.
  ctx.inject(['slots', 'layout'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    const layout = service<LayoutService>(scope, 'layout')
    if (slots === undefined || layout === undefined) return
    const Panel = () => <RemoteSessionPanel host={host} services={{ layout }} />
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
    const definitions = createActivityDefinitions({ layout, uiWorkspace }, host)
    for (const definition of definitions) {
      scope.effect(() => activities.register(definition), `remote agents activity ${definition.id}`)
    }
  })

  // Admin/settings page.
  ctx.inject(['slots'], (scope) => {
    const slots = service<SlotsService>(scope, 'slots')
    if (slots === undefined) return
    const SettingsComponent = () => <RemoteSettings host={host} />
    scope.effect(
      () =>
        slots.inject('settings.section', () =>
          slots.register(
            {
              name: 'settings.section',
              id: 'remote-agents',
              order: 210,
              label: () => 'Remote agents',
            },
            SettingsComponent as (props: never) => unknown,
          ),
        ),
      'remote agents settings section',
    )
  })
}
