/** Remote-agents Client: Workspaces-first remote PCs, remote session view and settings. */
import { type LocaleFace, registerLocale } from './locale.js'
import { RemoteSessionPanel } from './session.js'
import { RemoteSettings } from './settings.js'
import { createHostRuntime } from './state.js'
import { CLIENT_CSS } from './styles.js'
import { name, registerClientSurfaces } from './surfaces.js'
import type { ClientContext } from './types.js'
import { RemotePcIndicator } from './workspace-indicator.js'

export { name }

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
    pcIndicator: (nodeId, services) => (
      <RemotePcIndicator host={host} nodeId={nodeId} services={services} t={t} />
    ),
    remotePanel: (services) => <RemoteSessionPanel host={host} services={services} t={t} />,
    settings: () => <RemoteSettings host={host} t={t} />,
  })
}
