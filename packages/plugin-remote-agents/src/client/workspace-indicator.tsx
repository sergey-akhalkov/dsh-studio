import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Translate } from './locale.js'
import { targetFromSession } from './selection.js'
import { clearRemoteReturn, type HostRuntime, remoteSelection } from './state.js'
import { buildCatalogTree } from './tree.js'
import { type CatalogSession, type LayoutService, REMOTE_PANEL_ID } from './types.js'

export interface IndicatorServices {
  readonly layout?: LayoutService
}

function contactText(lastContact: number | null, t: Translate): string {
  if (lastContact === null) return t('no contact yet')
  try {
    return new Date(lastContact).toLocaleString()
  } catch {
    return new Date(lastContact).toISOString()
  }
}

function sessionTone(row: CatalogSession, reachable: boolean, checking: boolean): string {
  if (checking) return 'checking'
  if (!reachable) return 'offline'
  if (row.attention) return 'attention'
  if (row.running) return 'online'
  return 'done'
}

/**
 * One status lamp per paired PC in the native Workspaces header. It opens a
 * compact remote-session list without replacing the native Workspaces tree.
 */
export function RemotePcIndicator(props: {
  readonly host: HostRuntime
  readonly nodeId: string
  readonly services: IndicatorServices
  readonly t: Translate
}) {
  const { host, nodeId, services, t } = props
  const state = useSyncExternalStore(host.state.subscribe, host.state.getSnapshot)
  const catalog = useSyncExternalStore(host.catalog.subscribe, host.catalog.getSnapshot)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ readonly left: number; readonly top: number } | null>(
    null,
  )
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const peer = catalog.peers.find((item) => item.nodeId === nodeId)

  useEffect(() => {
    if (!state.configured) setOpen(false)
  }, [state.configured])

  useEffect(() => {
    if (!open) return
    const place = (): void => {
      const rect = buttonRef.current?.getBoundingClientRect()
      if (rect === undefined) return
      const width = 300
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top: rect.bottom + 6,
      })
    }
    place()
    const close = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (
        buttonRef.current?.contains(target) === true ||
        popoverRef.current?.contains(target) === true
      )
        return
      setOpen(false)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  if (peer === undefined) return null
  const checking = catalog.checking === true || peer.checking === true
  const attention =
    peer.reachable &&
    [...(peer.catalog?.sessions ?? []), ...(peer.catalog?.subagents ?? [])].some(
      (row) => row.attention,
    )
  const tone = checking
    ? 'checking'
    : !peer.reachable
      ? 'offline'
      : attention
        ? 'attention'
        : 'online'
  const status = checking ? t('Checking') : peer.reachable ? t('Online') : t('Offline')
  const label = peer.label || peer.nodeId
  const title = t('{label}: {status}', { label, status })
  const lastContact = contactText(peer.lastContact, t)
  const tree = buildCatalogTree(peer.catalog, '', peer.nodeId)

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="ra-ws-indicator"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={title}
        title={title}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`ra-dot ${tone}`} aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={popoverRef}
          className="ra-ws-popover"
          role="dialog"
          aria-label={title}
          style={
            position === null
              ? { visibility: 'hidden' }
              : { left: position.left, top: position.top }
          }
        >
          <div className="ra-ws-popover-head">
            <span className={`ra-dot ${tone}`} aria-hidden="true" />
            <span className="ra-ws-popover-name">{label}</span>
            <span className="ra-ws-popover-status">{status}</span>
          </div>
          <div className="ra-ws-popover-node">
            {peer.nodeId} · {t('{status} · last contact {time}', { status, time: lastContact })}
          </div>
          {tree.length === 0 ? (
            <div className="ra-empty">
              {checking
                ? t('Checking…')
                : peer.reachable
                  ? t('No workspaces reported')
                  : t('PC offline · last contact {time}', { time: lastContact })}
            </div>
          ) : (
            tree.map(({ key, workspace, sessions }) => (
              <section key={key} className="ra-ws-popover-folder">
                <div className="ra-ws-popover-folder-title" title={workspace.path}>
                  <span aria-hidden="true">▭</span> {workspace.title}
                </div>
                {sessions.length === 0 ? (
                  <div className="ra-empty">{t('No sessions')}</div>
                ) : (
                  sessions.map((row) => (
                    <button
                      key={row.sessionId}
                      type="button"
                      className="ra-ws-popover-session"
                      title={row.title}
                      onClick={() => {
                        clearRemoteReturn()
                        remoteSelection.set(targetFromSession(row, peer.catalog))
                        services.layout?.selectPanel(REMOTE_PANEL_ID)
                        setOpen(false)
                      }}
                    >
                      <span
                        className={`ra-dot ${sessionTone(row, peer.reachable, checking)}`}
                        aria-hidden="true"
                      />
                      <span className="ra-ws-popover-title">{row.title}</span>
                    </button>
                  ))
                )}
              </section>
            ))
          )}
        </div>
      ) : null}
    </>
  )
}
