import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Translate } from './locale.js'
import { targetFromSession } from './selection.js'
import { clearRemoteReturn, type HostRuntime, remoteSelection } from './state.js'
import { buildCatalogTree } from './tree.js'
import { type CatalogSession, type LayoutService, REMOTE_PANEL_ID } from './types.js'

export interface IndicatorServices {
  readonly layout?: LayoutService
}

const ICON_PATHS = {
  check: 'm5 12.5 4.4 4.5L19 6.8',
  chevron: 'm5 9.5 7 7 7-7',
  folder: 'M3 7.2a2 2 0 0 1 2-2h4.7l1.8 2h7.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7.2Z',
  monitor: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm5 14h8M12 16v4',
} as const

function RgIcon(props: {
  readonly name: keyof typeof ICON_PATHS
  readonly className?: string
  readonly size?: number
}): ReactNode {
  const fill = props.name === 'folder'
  return (
    <svg
      className={props.className}
      width={props.size ?? 13}
      height={props.size ?? 13}
      viewBox="0 0 24 24"
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[props.name]} />
    </svg>
  )
}

function relativeTime(updatedAt: number | undefined): string {
  if (updatedAt === undefined) return ''
  const age = Date.now() - updatedAt
  if (age < 60_000) return 'now'
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m`
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h`
  return `${Math.floor(age / 86_400_000)}d`
}

function contactText(lastContact: number | null, t: Translate): string {
  if (lastContact === null) return t('no contact yet')
  try {
    return new Date(lastContact).toLocaleString()
  } catch {
    return new Date(lastContact).toISOString()
  }
}

function sessionStatus(
  row: CatalogSession,
  reachable: boolean,
  checking: boolean,
  t: Translate,
): string {
  if (checking) return t('Checking…')
  if (!reachable) return t('Offline')
  if (row.attention) return t('Needs you')
  if (row.running) return t('Running')
  if (row.archived) return t('Archived')
  return t('Done')
}

function SessionState(props: {
  readonly row: CatalogSession
  readonly reachable: boolean
  readonly checking: boolean
}): ReactNode {
  const { row, reachable, checking } = props
  if (checking || (!reachable && row.attention)) {
    return (
      <span className="ra-rg-state">
        <span className="ra-rg-attn" />
      </span>
    )
  }
  if (!reachable || row.archived) {
    return (
      <span className="ra-rg-state">
        <span className="ra-rg-canceled" />
      </span>
    )
  }
  if (row.attention) {
    return (
      <span className="ra-rg-state">
        <span className="ra-rg-attn" />
      </span>
    )
  }
  if (row.running) {
    return (
      <span className="ra-rg-state">
        <span className="ra-rg-spinner" />
      </span>
    )
  }
  return (
    <span className="ra-rg-state">
      <span className="ra-rg-check">
        <RgIcon name="check" size={8} />
      </span>
    </span>
  )
}

function useSidebarListArea(): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const locate = (): HTMLElement | null =>
      [...document.querySelectorAll<HTMLElement>('[data-sidebar-list-area]')].find(
        (element) => element.getClientRects().length > 0,
      ) ?? null
    setTarget(locate())
    const observer = new MutationObserver(() => {
      const next = locate()
      if (next !== null) setTarget((current) => (current === next ? current : next))
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  return target
}

/**
 * Remote PC groups inserted above the native Workspaces tree, matching the
 * approved mockup. The plugin owns only this injected node; the native
 * ui-workspace tree below (Local) stays mounted and unchanged.
 */
export function RemoteWorkspaceGroups(props: {
  readonly host: HostRuntime
  readonly services: IndicatorServices
  readonly t: Translate
}): ReactNode {
  const { host, services, t } = props
  const state = useSyncExternalStore(host.state.subscribe, host.state.getSnapshot)
  const catalog = useSyncExternalStore(host.catalog.subscribe, host.catalog.getSnapshot)
  const selected = useSyncExternalStore(remoteSelection.subscribe, remoteSelection.getSnapshot)
  const target = useSidebarListArea()
  const [mount, setMount] = useState<HTMLElement | null>(null)
  const [collapsedPcs, setCollapsedPcs] = useState<ReadonlySet<string>>(new Set())
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    if (target === null || !state.configured) return
    const element = document.createElement('div')
    element.className = 'ra-rg-root'
    element.setAttribute('data-ra-sidebar-groups', '')
    const ensureFirst = (): void => {
      if (!element.isConnected) target.insertBefore(element, target.firstChild)
      else if (target.firstElementChild !== element) target.insertBefore(element, target.firstChild)
    }
    ensureFirst()
    setMount(element)
    const observer = new MutationObserver(ensureFirst)
    observer.observe(target, { childList: true })
    return () => {
      observer.disconnect()
      element.remove()
      setMount(null)
    }
  }, [target, state.configured])

  if (mount === null || !state.configured) return null
  const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId ?? null
  const toggle = (
    setter: (updater: (previous: ReadonlySet<string>) => ReadonlySet<string>) => void,
    value: string,
  ): void => {
    setter((previous) => {
      const next = new Set(previous)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }
  const content = (
    <div className="ra-rg">
      {catalog.loaded && catalog.peers.length === 0 ? null : catalog.peers.length === 0 ? (
        <div className="ra-rg-empty">{state.configured ? t('Loading PCs…') : null}</div>
      ) : (
        catalog.peers.map((peer) => {
          // Routine background refresh is invisible; only an explicit peer-side check is shown.
          const checking = peer.checking === true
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
          const label = peer.catalog?.hostName?.trim() || peer.label || peer.nodeId
          const lastContact = contactText(peer.lastContact, t)
          const collapsed = collapsedPcs.has(peer.nodeId)
          const tree = buildCatalogTree(peer.catalog, '', peer.nodeId)
          const role =
            peer.nodeId === leaderId
              ? t('leader')
              : peer.roles?.worker
                ? t('worker')
                : peer.roles?.voter
                  ? t('voter')
                  : ''
          return (
            <div
              key={peer.nodeId}
              className={`ra-rg-pc${peer.reachable ? '' : ' offline'}`}
              data-ra-pc={peer.nodeId}
            >
              <button
                type="button"
                className={`ra-rg-pc-head${peer.reachable ? '' : ' offline'}`}
                aria-expanded={!collapsed}
                title={t('{label}: {status} · last contact {time}', {
                  label,
                  status,
                  time: lastContact,
                })}
                onClick={() => {
                  toggle(setCollapsedPcs, peer.nodeId)
                }}
              >
                <RgIcon name="chevron" className="ra-rg-chev" size={12} />
                <RgIcon name="monitor" className="ra-rg-pc-icon" size={14} />
                <span className="ra-rg-pc-name">{label}</span>
                {role === '' ? null : <span className="ra-rg-role">{role}</span>}
                <span className="ra-rg-pc-status">
                  <span className={`ra-rg-dot ${tone}`} aria-hidden="true" />
                  {status.toLowerCase()}
                </span>
              </button>
              {collapsed ? null : tree.length === 0 ? (
                <div className="ra-rg-empty">
                  {checking
                    ? t('Checking…')
                    : peer.reachable
                      ? t('No workspaces reported')
                      : t('PC offline · last contact {time}', { time: lastContact })}
                </div>
              ) : (
                tree.map(({ key, workspace, sessions }) => {
                  const workspaceCollapsed = collapsedWorkspaces.has(key)
                  return (
                    <div key={key} className="ra-rg-workspace">
                      <button
                        type="button"
                        className="ra-rg-ws-row"
                        aria-expanded={!workspaceCollapsed}
                        title={workspace.path}
                        onClick={() => toggle(setCollapsedWorkspaces, key)}
                      >
                        <RgIcon name="chevron" className="ra-rg-chev" size={12} />
                        <RgIcon name="folder" className="ra-rg-folder" size={14} />
                        <span className="ra-rg-ws-name">{workspace.title}</span>
                        <span className="ra-rg-count">{sessions.length}</span>
                      </button>
                      {workspaceCollapsed
                        ? null
                        : sessions.map((row) => {
                            const isSelected =
                              selected?.nodeId === row.nodeId &&
                              selected.sessionId === row.sessionId
                            return (
                              <button
                                key={row.sessionId}
                                type="button"
                                className={`ra-rg-sess-row${peer.reachable ? '' : ' offline'}${
                                  isSelected ? ' selected' : ''
                                }`}
                                title={`${row.title} · ${sessionStatus(row, peer.reachable, checking, t)}`}
                                onClick={() => {
                                  clearRemoteReturn()
                                  remoteSelection.set(targetFromSession(row, peer.catalog))
                                  services.layout?.selectPanel(REMOTE_PANEL_ID)
                                }}
                              >
                                <SessionState
                                  row={row}
                                  reachable={peer.reachable}
                                  checking={checking}
                                />
                                <span className="ra-rg-sess-title">{row.title}</span>
                                <span className="ra-rg-sess-time">
                                  {relativeTime(row.updatedAt)}
                                </span>
                              </button>
                            )
                          })}
                    </div>
                  )
                })
              )}
            </div>
          )
        })
      )}
      {catalog.peers.length > 0 ? (
        <>
          <div className="ra-rg-local-head">{t('Local')}</div>
          <div className="ra-rg-local-spacer" />
        </>
      ) : null}
    </div>
  )
  return createPortal(content, mount)
}
