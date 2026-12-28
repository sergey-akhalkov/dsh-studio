import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import type { Translate } from './locale.js'
import { isLocalRowSelected, isRemoteRowSelected, targetFromSession } from './selection.js'
import { clearRemoteReturn, type HostRuntime, localSelection, remoteSelection } from './state.js'
import { buildCatalogTree, byActivity } from './tree.js'
import {
  type CatalogSession,
  type CatalogWorkspace,
  type LayoutService,
  type LocalWorkspaceSnapshot,
  type LocalWorkspacesService,
  REMOTE_PANEL_ID,
  type RemoteCatalog,
  type UiWorkspaceLike,
} from './types.js'

export interface ClientServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
  readonly workspaces?: LocalWorkspacesService
}

const EMPTY_LOCAL: LocalWorkspaceSnapshot = {
  items: [],
  pinnedSessionIds: [],
  archivedSessionIds: [],
}

function formatContact(lastContact: number | null, t: Translate): string {
  if (lastContact === null) return t('no contact yet')
  try {
    return new Date(lastContact).toLocaleString()
  } catch {
    return new Date(lastContact).toISOString()
  }
}

function sessionPill(
  row: CatalogSession,
  t: Translate,
  reachable = true,
  checking = false,
): { readonly label: string; readonly tone: string } {
  if (checking) return { label: t('Checking…'), tone: 'checking' }
  if (!reachable) return { label: t('Offline'), tone: 'offline' }
  if (row.attention) return { label: t('Needs you'), tone: 'attention' }
  if (row.running) return { label: t('Running'), tone: 'running' }
  if (row.archived) return { label: t('Archived'), tone: 'done' }
  return { label: t('Done'), tone: 'done' }
}

export function useActivePanel(layout: LayoutService | undefined): string | null {
  const [active, setActive] = useState<string | null>(
    () => layout?.panelInfo?.getSnapshot().activePanelId ?? null,
  )
  useEffect(() => {
    const info = layout?.panelInfo
    if (info === undefined) return
    setActive(info.getSnapshot().activePanelId)
    return info.subscribe(() => setActive(info.getSnapshot().activePanelId))
  }, [layout])
  return active
}

function RemotePcGroup(props: {
  readonly host: HostRuntime
  readonly services: ClientServices
  readonly peer: HostRuntime['catalog']['getSnapshot'] extends never
    ? never
    : {
        readonly nodeId: string
        readonly label: string
        readonly reachable: boolean
        readonly lastContact: number | null
        readonly stale?: boolean
        readonly checking?: boolean
        readonly catalog?: RemoteCatalog
        readonly roles?: { readonly voter?: boolean; readonly worker?: boolean }
        readonly error?: { readonly code: string; readonly message: string }
      }
  readonly leaderId: string | null | undefined
  readonly activePanel: string | null
  readonly selected: { readonly nodeId: string; readonly sessionId: string } | null
  readonly query: string
  readonly collapsedPcs: ReadonlySet<string>
  readonly togglePc: (nodeId: string) => void
  readonly collapsedWorkspaces: ReadonlySet<string>
  readonly toggleWorkspace: (key: string) => void
  readonly checking: boolean
  readonly t: Translate
}): ReactNode {
  const { peer, services, query, t } = props
  const checking = props.checking || peer.checking === true
  const catalog = peer.catalog
  const tree = buildCatalogTree(catalog, query, peer.nodeId)
  const collapsed = props.collapsedPcs.has(peer.nodeId)
  const lastContact = formatContact(peer.lastContact, t)
  return (
    <div className="ra-pc" data-ra-pc={peer.nodeId}>
      <button
        type="button"
        className="ra-pc-head"
        aria-expanded={!collapsed}
        onClick={() => props.togglePc(peer.nodeId)}
        title={t('{status} · last contact {time}', {
          status: checking ? t('Checking') : peer.reachable ? t('Online') : t('Offline'),
          time: lastContact,
        })}
      >
        <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        <span
          className={`ra-dot ${checking ? 'checking' : peer.reachable ? 'online' : 'offline'}`}
          role="img"
          aria-label={t(checking ? 'checking' : peer.reachable ? 'online' : 'offline')}
        />
        <span className="ra-pc-name">{peer.label || peer.nodeId}</span>
        {peer.nodeId === props.leaderId ? <span className="ra-badge">{t('leader')}</span> : null}
      </button>
      {collapsed ? null : (
        <section aria-label={t('{label} workspaces', { label: peer.label || peer.nodeId })}>
          {peer.error === undefined ? null : (
            <div className="ra-error" role="status">
              {t('{node}: {message}', { node: peer.nodeId, message: peer.error.message })}
            </div>
          )}
          {catalog === undefined || catalog.workspaces.length === 0 ? (
            <div className="ra-empty">
              {checking
                ? t('Checking…')
                : peer.reachable
                  ? t('No workspaces reported')
                  : catalog === undefined
                    ? t('PC offline · last contact {time}', { time: lastContact })
                    : t('Offline · last known tree · {time}', { time: lastContact })}
            </div>
          ) : (
            tree.map(({ key, workspace, sessions: rows }) => {
              const workspaceCollapsed = props.collapsedWorkspaces.has(key)
              return (
                <div key={workspace.id} className="ra-pc-workspace">
                  <button
                    type="button"
                    className="ra-folder-row"
                    aria-expanded={!workspaceCollapsed}
                    onClick={() => props.toggleWorkspace(key)}
                    title={workspace.path}
                  >
                    <span aria-hidden="true">{workspaceCollapsed ? '▸' : '▾'}</span>
                    <span className="ra-folder-icon" aria-hidden="true">
                      ▭
                    </span>
                    <span className="ra-folder-title">{workspace.title}</span>
                  </button>
                  {workspaceCollapsed ? null : rows.length === 0 ? (
                    <div className="ra-empty">{t('No sessions')}</div>
                  ) : (
                    rows.map((row) => {
                      const pill = sessionPill(row, t, peer.reachable, checking)
                      const selected = isRemoteRowSelected(
                        props.activePanel,
                        props.selected,
                        row,
                        catalog,
                      )
                      return (
                        <button
                          key={row.sessionId}
                          type="button"
                          className={`ra-session-row${selected ? ' selected' : ''}${
                            peer.reachable ? '' : ' offline'
                          }`}
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => {
                            clearRemoteReturn()
                            remoteSelection.set(targetFromSession(row, catalog))
                            services.layout?.selectPanel(REMOTE_PANEL_ID)
                          }}
                        >
                          <span className="ra-session-main">
                            <span className="ra-session-title">{row.title}</span>
                            <span className="ra-session-meta">
                              <span className={`ra-pill ${pill.tone}`}>{pill.label}</span>
                              <span>{peer.label || row.nodeId}</span>
                            </span>
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              )
            })
          )}
        </section>
      )}
    </div>
  )
}

export function WorkspacesPanel(props: {
  readonly host: HostRuntime
  readonly services: ClientServices
  readonly collapsed: boolean
  readonly wide: boolean
  readonly expandSidebar: () => void
  readonly t: Translate
}): ReactNode {
  const { host, services, t } = props
  const state = useSyncExternalStore(host.state.subscribe, host.state.getSnapshot)
  const catalog = useSyncExternalStore(host.catalog.subscribe, host.catalog.getSnapshot)
  const selected = useSyncExternalStore(remoteSelection.subscribe, remoteSelection.getSnapshot)
  const localSelected = useSyncExternalStore(localSelection.subscribe, localSelection.getSnapshot)
  const activePanel = useActivePanel(services.layout)
  const workspaceList = services.workspaces?.list
  const localSnapshot = useSyncExternalStore(
    workspaceList === undefined
      ? () => () => undefined
      : (listener) => workspaceList.subscribe(listener),
    workspaceList === undefined ? () => EMPTY_LOCAL : () => workspaceList.getSnapshot(),
  )
  const [query, setQuery] = useState('')
  const [collapsedPcs, setCollapsedPcs] = useState<ReadonlySet<string>>(new Set())
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState<string | null>(null)

  if (props.collapsed) {
    return (
      <div className="ra-ws ra-ws-collapsed">
        <button
          type="button"
          className="ra-icon-btn"
          title={t('Expand Workspaces')}
          aria-label={t('Expand Workspaces')}
          onClick={props.expandSidebar}
        >
          ▤
        </button>
      </div>
    )
  }

  const matches = (value: string) =>
    query.trim() === '' || value.toLowerCase().includes(query.trim().toLowerCase())
  const toggle = (setter: typeof setCollapsedPcs, value: string) => {
    setter((previous) => {
      const next = new Set(previous)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }

  const localCatalog = catalog.local
  const localWorkspaces: readonly CatalogWorkspace[] = localCatalog?.workspaces ?? []
  const localSessions: readonly CatalogSession[] = localCatalog?.sessions ?? []
  const pinned = new Set(localSnapshot.pinnedSessionIds)
  const archived = new Set(localSnapshot.archivedSessionIds)
  const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId ?? null

  const run = async (action: () => Promise<unknown> | unknown): Promise<void> => {
    try {
      setNotice(null)
      await action()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('local Workspaces action failed'))
    }
  }

  const addWorkspace = async (): Promise<void> => {
    const pick = services.uiWorkspace?.pickDirectory
    const create = services.workspaces?.create
    if (pick === undefined || create === undefined) return
    const path = await pick.call(services.uiWorkspace)
    if (path === null || path === '') return
    await create.call(services.workspaces, { path })
  }

  return (
    <div className="ra-ws">
      <div className="ra-ws-head">
        <span className="ra-ws-title">{t('Workspaces')}</span>
        <div className="ra-ws-actions">
          <button
            type="button"
            className="ra-icon-btn"
            title={t('New Session')}
            aria-label={t('New Session')}
            onClick={() => services.uiWorkspace?.startSession?.()}
          >
            ＋
          </button>
          <button
            type="button"
            className="ra-icon-btn"
            title={t('Add workspace')}
            aria-label={t('Add workspace')}
            onClick={() => void run(addWorkspace)}
          >
            ＋▭
          </button>
        </div>
      </div>
      <input
        className="ra-search"
        type="search"
        placeholder={t('Search workspaces and sessions')}
        aria-label={t('Search workspaces and sessions')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {notice === null ? null : <div className="ra-error">{notice}</div>}
      {state.error === undefined ? null : (
        <div className="ra-error">
          {t('Remote Agents: {error} · local Workspaces unavailable in the override', {
            error: state.error,
          })}
        </div>
      )}
      {catalog.error === undefined ? null : (
        <div className="ra-error" role="alert">
          {t('Catalog refresh failed: {error}', { error: catalog.error })}
        </div>
      )}
      <div className="ra-ws-scroll">
        <div className="ra-section">
          {catalog.loaded && state.configured ? (
            catalog.peers.length === 0 ? (
              <div className="ra-empty">{t('No paired PCs yet')}</div>
            ) : (
              catalog.peers.map((peer) => (
                <RemotePcGroup
                  key={peer.nodeId}
                  host={host}
                  services={services}
                  peer={peer}
                  leaderId={leaderId}
                  activePanel={activePanel}
                  selected={selected}
                  query={query}
                  collapsedPcs={collapsedPcs}
                  togglePc={(nodeId) => toggle(setCollapsedPcs, nodeId)}
                  collapsedWorkspaces={collapsedWorkspaces}
                  toggleWorkspace={(key) => toggle(setCollapsedWorkspaces, key)}
                  checking={catalog.checking === true}
                  t={t}
                />
              ))
            )
          ) : (
            <div className="ra-empty">
              {state.configured ? t('Loading PCs…') : t('Remote Agents is not configured')}
            </div>
          )}
        </div>
        <div className="ra-section">
          <div className="ra-section-head">
            <span>{t('Local')}</span>
            {localCatalog === undefined ? <span className="ra-muted">{t('native')}</span> : null}
          </div>
          {localWorkspaces.length === 0
            ? localSnapshot.items
                .filter((workspace) => matches(workspace.title))
                .map((workspace) => (
                  <div key={workspace.workspaceId} className="ra-local-ws">
                    <div className="ra-folder-row" title={workspace.path}>
                      <span className="ra-folder-icon" aria-hidden="true">
                        ▭
                      </span>
                      <span className="ra-folder-title">{workspace.title}</span>
                    </div>
                    {workspace.sessionIds.map((sessionId) => (
                      <button
                        key={sessionId}
                        type="button"
                        className="ra-session-row local"
                        onClick={() => {
                          localSelection.set(sessionId)
                          services.uiWorkspace?.openSession(sessionId)
                        }}
                      >
                        {sessionId}
                      </button>
                    ))}
                  </div>
                ))
            : localWorkspaces
                .filter(
                  (workspace) =>
                    matches(workspace.title) ||
                    localSessions.some(
                      (session) => session.workspaceId === workspace.id && matches(session.title),
                    ),
                )
                .map((workspace) => {
                  const key = `local:${workspace.id}`
                  const workspaceCollapsed = collapsedWorkspaces.has(key)
                  const rows = localSessions
                    .filter(
                      (session) => session.workspaceId === workspace.id && matches(session.title),
                    )
                    .sort(byActivity)
                  return (
                    <div key={workspace.id} className="ra-local-ws">
                      <div className="ra-folder-row" title={workspace.path}>
                        <button
                          type="button"
                          className="ra-icon-btn"
                          aria-label={t('Toggle workspace {title}', { title: workspace.title })}
                          aria-expanded={!workspaceCollapsed}
                          onClick={() => toggle(setCollapsedWorkspaces, key)}
                        >
                          {workspaceCollapsed ? '▸' : '▾'}
                        </button>
                        <span className="ra-folder-icon" aria-hidden="true">
                          ▭
                        </span>
                        <span className="ra-folder-title">{workspace.title}</span>
                        <span className="ra-row-actions">
                          <button
                            type="button"
                            className="ra-icon-btn"
                            title={t('New Session in this workspace')}
                            aria-label={t('New Session in {title}', { title: workspace.title })}
                            onClick={() => services.uiWorkspace?.startSession?.(workspace.id)}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            className="ra-icon-btn"
                            title={t('Edit workspace')}
                            aria-label={t('Edit workspace {title}', { title: workspace.title })}
                            onClick={() => services.uiWorkspace?.editProject?.(workspace.id)}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="ra-icon-btn"
                            title={t('Delete workspace')}
                            aria-label={t('Delete workspace')}
                            onClick={() => {
                              if (
                                typeof window !== 'undefined' &&
                                !window.confirm(
                                  t('Delete workspace "{title}"?', { title: workspace.title }),
                                )
                              )
                                return
                              void run(() => services.workspaces?.delete?.(workspace.id))
                            }}
                          >
                            ×
                          </button>
                        </span>
                      </div>
                      {workspaceCollapsed ? null : rows.length === 0 ? (
                        <div className="ra-empty">{t('No sessions')}</div>
                      ) : (
                        rows.map((row) => {
                          const isPinned = pinned.has(row.sessionId)
                          const isArchived = archived.has(row.sessionId) || row.archived
                          const selectedLocal = isLocalRowSelected(
                            activePanel,
                            localSelected,
                            row.sessionId,
                          )
                          const pill = sessionPill(row, t)
                          return (
                            <div
                              key={row.sessionId}
                              className={`ra-session-row local${selectedLocal ? ' selected' : ''}`}
                            >
                              <button
                                type="button"
                                className="ra-session-open"
                                aria-current={selectedLocal ? 'true' : undefined}
                                onClick={() => {
                                  localSelection.set(row.sessionId)
                                  services.uiWorkspace?.openSession(row.sessionId)
                                }}
                              >
                                <span className="ra-session-main">
                                  <span className="ra-session-title">{row.title}</span>
                                  <span className="ra-session-meta">
                                    <span className={`ra-pill ${pill.tone}`}>{pill.label}</span>
                                    <span>{t('Local')}</span>
                                  </span>
                                </span>
                              </button>
                              <span className="ra-row-actions">
                                {isArchived ? (
                                  <button
                                    type="button"
                                    className="ra-icon-btn"
                                    title={t('Unarchive session')}
                                    aria-label={t('Unarchive {title}', { title: row.title })}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      void run(() =>
                                        services.uiWorkspace?.unarchiveSession?.(row.sessionId),
                                      )
                                    }}
                                  >
                                    ↥
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="ra-icon-btn"
                                      title={isPinned ? t('Unpin session') : t('Pin session')}
                                      aria-label={
                                        isPinned
                                          ? t('Unpin {title}', { title: row.title })
                                          : t('Pin {title}', { title: row.title })
                                      }
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        void run(() =>
                                          isPinned
                                            ? services.uiWorkspace?.unpinSession?.(row.sessionId)
                                            : services.uiWorkspace?.pinSession?.(row.sessionId),
                                        )
                                      }}
                                    >
                                      {isPinned ? '★' : '☆'}
                                    </button>
                                    <button
                                      type="button"
                                      className="ra-icon-btn"
                                      title={t('Archive session')}
                                      aria-label={t('Archive {title}', { title: row.title })}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        void run(() =>
                                          services.uiWorkspace?.archiveSession?.(row.sessionId),
                                        )
                                      }}
                                    >
                                      ▣
                                    </button>
                                  </>
                                )}
                              </span>
                            </div>
                          )
                        })
                      )}
                    </div>
                  )
                })}
        </div>
      </div>
    </div>
  )
}
