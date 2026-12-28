/** Remote-agents Client: Workspaces-first remote PCs, remote session view and settings. */
import { Component, type ReactNode } from 'react'
import { type LocaleFace, registerLocale } from './locale.js'
import { RemoteSessionPanel } from './session.js'
import { RemoteSettings } from './settings.js'
import { createHostRuntime } from './state.js'
import { CLIENT_CSS } from './styles.js'
import { name, registerClientSurfaces } from './surfaces.js'
import type { ClientContext } from './types.js'
import { WorkspacesPanel } from './workspaces.js'

export { name }

export class WorkspacesRenderBoundary extends Component<
  { readonly onFailure: () => void; readonly children?: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override componentDidCatch(): void {
    this.props.onFailure()
  }

  override render(): ReactNode {
    return this.state.failed ? null : (this.props.children ?? null)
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
  const t = registerLocale(ctx, ctx.get('locale') as LocaleFace | undefined)
  const host = createHostRuntime()
  host.start()
  ctx.effect(
    () => () => {
      host.stop()
    },
    'remote agents host polling',
  )
  registerClientSurfaces(ctx, host, t, {
    workspaces: (props, services, onFailure) => (
      <WorkspacesRenderBoundary onFailure={onFailure}>
        <WorkspacesPanel
          host={host}
          services={services}
          t={t}
          collapsed={props.collapsed}
          wide={props.wide}
          expandSidebar={props.expandSidebar}
        />
      </WorkspacesRenderBoundary>
    ),
    remotePanel: (services) => <RemoteSessionPanel host={host} services={services} t={t} />,
    settings: () => <RemoteSettings host={host} t={t} />,
  })
}
