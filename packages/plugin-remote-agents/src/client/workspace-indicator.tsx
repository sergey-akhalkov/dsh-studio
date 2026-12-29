import {
  IconFolderCloseRegular,
  IconFolderOpenRegular,
  IconTriangleRightFillRegular,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Translate } from './locale.js'
import type { RemoteSessionBridge } from './remote-session-bridge.js'
import { targetFromSession } from './selection.js'
import {
  clearRemoteReturn,
  type HostRuntime,
  remoteSelection,
  type Store,
  sameRemoteTarget,
} from './state.js'
import { buildCatalogTree } from './tree.js'
import {
  type CatalogSession,
  type LayoutService,
  REMOTE_PANEL_ID,
  type RemoteTarget,
  type UiWorkspaceLike,
} from './types.js'

export interface IndicatorServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
  readonly bridge: Store<RemoteSessionBridge | null>
}

const noopSubscribe = (): (() => void) => () => {}
const noTarget = (): RemoteTarget | null => null

const ICON_PATHS = {
  chevron: 'm5 9.5 7 7 7-7',
  monitor: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm5 14h8M12 16v4',
} as const

function RgIcon(props: {
  readonly name: keyof typeof ICON_PATHS
  readonly className?: string
  readonly size?: number
}): ReactNode {
  return (
    <svg
      className={props.className}
      width={props.size ?? 13}
      height={props.size ?? 13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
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

function SessionState(props: {
  readonly row: CatalogSession
  readonly reachable: boolean
}): ReactNode {
  const { row, reachable } = props
  if (row.archived) return <span className="ra-rg-slot" />
  if (row.attention) {
    return (
      <span className="ra-rg-slot">
        <StateDot state="warning" />
      </span>
    )
  }
  if (reachable && row.running) {
    return (
      <span className="ra-rg-slot">
        <StateDot state="ongoing" />
      </span>
    )
  }
  return <span className="ra-rg-slot" />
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
  const bridge = useSyncExternalStore(services.bridge.subscribe, services.bridge.getSnapshot)
  const activeRemote = useSyncExternalStore(
    bridge?.active.subscribe ?? noopSubscribe,
    bridge?.active.getSnapshot ?? noTarget,
  )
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
          const attention =
            peer.reachable &&
            [...(peer.catalog?.sessions ?? []), ...(peer.catalog?.subagents ?? [])].some(
              (row) => row.attention,
            )
          const tone = !peer.reachable ? 'offline' : attention ? 'attention' : 'online'
          const status = peer.reachable ? t('Online') : t('Offline')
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
                peer.reachable ? (
                  <div className="ra-rg-empty">{t('No workspaces reported')}</div>
                ) : null
              ) : (
                tree.map(({ key, workspace, sessions }) => {
                  const workspaceCollapsed = collapsedWorkspaces.has(key)
                  const folderActive = sessions.some(
                    (row) =>
                      activeRemote !== null &&
                      sameRemoteTarget(activeRemote, targetFromSession(row, peer.catalog)),
                  )
                  return (
                    <div key={key} className="ra-rg-workspace">
                      <button
                        type="button"
                        className="ra-rg-ws-row"
                        aria-expanded={!workspaceCollapsed}
                        title={workspace.path}
                        onClick={() => toggle(setCollapsedWorkspaces, key)}
                      >
                        <span className={`ra-rg-slot ra-rg-folder${folderActive ? ' active' : ''}`}>
                          {workspaceCollapsed ? (
                            <IconFolderCloseRegular size={16} />
                          ) : (
                            <IconFolderOpenRegular size={16} />
                          )}
                        </span>
                        <span className="ra-rg-slot ra-rg-chev">
                          <IconTriangleRightFillRegular
                            className={`ra-rg-arrow${workspaceCollapsed ? '' : ' open'}`}
                            size={14}
                          />
                        </span>
                        <span className="ra-rg-ws-name">{workspace.title}</span>
                      </button>
                      {workspaceCollapsed
                        ? null
                        : sessions.map((row) => {
                            const target = targetFromSession(row, peer.catalog)
                            const isSelected =
                              bridge !== null && activeRemote !== null
                                ? sameRemoteTarget(activeRemote, target)
                                : bridge === null &&
                                  selected?.nodeId === row.nodeId &&
                                  selected.sessionId === row.sessionId
                            return (
                              <button
                                key={row.sessionId}
                                type="button"
                                className={`ra-rg-sess-row${peer.reachable ? '' : ' offline'}${
                                  isSelected ? ' selected' : ''
                                }`}
                                title={row.title}
                                onClick={() => {
                                  clearRemoteReturn()
                                  remoteSelection.set(target)
                                  if (
                                    bridge !== null &&
                                    services.uiWorkspace?.openSession !== undefined
                                  ) {
                                    bridge.markActive(target)
                                    services.uiWorkspace.openSession(bridge.openTarget(target))
                                  } else {
                                    services.layout?.selectPanel(REMOTE_PANEL_ID)
                                  }
                                }}
                              >
                                <SessionState row={row} reachable={peer.reachable} />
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
    </div>
  )
  return createPortal(content, mount)
}
