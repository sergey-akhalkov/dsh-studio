import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { type HostRuntime, localSelection, remoteSelection } from './state.js'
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

function formatContact(lastContact: number | null): string {
  if (lastContact === null) return 'no contact yet'
  try {
    return new Date(lastContact).toLocaleString()
  } catch {
    return new Date(lastContact).toISOString()
  }
}

function sessionPill(
  row: CatalogSession,
  reachable = true,
): { readonly label: string; readonly tone: string } {
  if (!reachable) return { label: 'Offline', tone: 'offline' }
  if (row.attention) return { label: 'Needs you', tone: 'attention' }
  if (row.running) return { label: 'Running', tone: 'running' }
  if (row.archived) return { label: 'Archived', tone: 'done' }
  return { label: 'Done', tone: 'done' }
}

function byActivity(left: CatalogSession, right: CatalogSession): number {
  const rank = (row: CatalogSession) => (row.attention ? 0 : row.running ? 1 : row.archived ? 3 : 2)
  return rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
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
}): ReactNode {
  const { peer, services, query } = props
  const catalog = peer.catalog
  const matches = (value: string) =>
    query.trim() === '' || value.toLowerCase().includes(query.trim().toLowerCase())
  const workspaces: readonly CatalogWorkspace[] = (catalog?.workspaces ?? []).filter(
    (workspace) =>
      matches(workspace.title) ||
      (catalog?.sessions ?? []).some(
        (session) => session.workspaceId === workspace.id && matches(session.title),
      ),
  )
  const sessions = catalog?.sessions ?? []
  const collapsed = props.collapsedPcs.has(peer.nodeId)
  const lastContact = formatContact(peer.lastContact)
  return (
    <div className="ra-pc" data-ra-pc={peer.nodeId}>
      <button
        type="button"
        className="ra-pc-head"
        aria-expanded={!collapsed}
        onClick={() => props.togglePc(peer.nodeId)}
        title={`${peer.reachable ? 'Online' : 'Offline'} · last contact ${lastContact}`}
      >
        <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        <span
          className={`ra-dot ${peer.reachable ? 'online' : 'offline'}`}
          role="img"
          aria-label={peer.reachable ? 'online' : 'offline'}
        />
        <span className="ra-pc-name">{peer.label || peer.nodeId}</span>
        {peer.nodeId === props.leaderId ? <span className="ra-badge">leader</span> : null}
      </button>
      {collapsed ? null : (
        <section aria-label={`${peer.label} workspaces`}>
          {catalog === undefined || catalog.workspaces.length === 0 ? (
            <div className="ra-empty">
              {peer.reachable
                ? 'No workspaces reported'
                : catalog === undefined
                  ? `PC offline · last contact ${lastContact}`
                  : `Offline · last known tree · ${lastContact}`}
            </div>
          ) : (
            workspaces.map((workspace) => {
              const key = `${peer.nodeId}:${workspace.id}`
              const workspaceCollapsed = props.collapsedWorkspaces.has(key)
              const rows = sessions
                .filter((session) => session.workspaceId === workspace.id && matches(session.title))
                .sort(byActivity)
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
                    <div className="ra-empty">No sessions</div>
                  ) : (
                    rows.map((row) => {
                      const pill = sessionPill(row, peer.reachable)
                      const selected =
                        props.activePanel === REMOTE_PANEL_ID &&
                        props.selected?.nodeId === row.nodeId &&
                        props.selected.sessionId === row.sessionId
                      return (
                        <button
                          key={row.sessionId}
                          type="button"
                          className={`ra-session-row${selected ? ' selected' : ''}${
                            peer.reachable ? '' : ' offline'
                          }`}
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => {
                            remoteSelection.set({
                              nodeId: row.nodeId,
                              sessionId: row.sessionId,
                              title: row.title,
                              ...(row.role === undefined ? {} : { role: row.role }),
                              ...(row.leadSessionId === undefined
                                ? {}
                                : { leadSessionId: row.leadSessionId }),
                              ...(row.taskId === undefined ? {} : { taskId: row.taskId }),
                            })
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
}): ReactNode {
  const { host, services } = props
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
          title="Expand Workspaces"
          aria-label="Expand Workspaces"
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
      setNotice(error instanceof Error ? error.message : 'local Workspaces action failed')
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
        <span className="ra-ws-title">Workspaces</span>
        <div className="ra-ws-actions">
          <button
            type="button"
            className="ra-icon-btn"
            title="New Session"
            aria-label="New Session"
            onClick={() => services.uiWorkspace?.startSession?.()}
          >
            ＋
          </button>
          <button
            type="button"
            className="ra-icon-btn"
            title="Add workspace"
            aria-label="Add workspace"
            onClick={() => void run(addWorkspace)}
          >
            ＋▭
          </button>
        </div>
      </div>
      <input
        className="ra-search"
        type="search"
        placeholder="Search workspaces and sessions"
        aria-label="Search workspaces and sessions"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {notice === null ? null : <div className="ra-error">{notice}</div>}
      {state.error === undefined ? null : (
        <div className="ra-error">
          Remote Agents: {state.error} · local Workspaces unavailable in the override
        </div>
      )}
      <div className="ra-ws-scroll">
        <div className="ra-section">
          {catalog.loaded && state.configured ? (
            catalog.peers.length === 0 ? (
              <div className="ra-empty">No paired PCs yet</div>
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
                />
              ))
            )
          ) : (
            <div className="ra-empty">
              {state.configured ? 'Loading PCs…' : 'Remote Agents is not configured'}
            </div>
          )}
        </div>
        <div className="ra-section">
          <div className="ra-section-head">
            <span>Local</span>
            {localCatalog === undefined ? <span className="ra-muted">native</span> : null}
          </div>
          {localWorkspaces.length === 0
            ? (localSnapshot.items.length > 0 ? localSnapshot.items : []).map((workspace) => {
                const rows = localSnapshot.items.filter(
                  (item) => item.workspaceId === workspace.workspaceId,
                )
                void rows
                return null
              })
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
                          aria-label={`Toggle workspace ${workspace.title}`}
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
                            title="New Session in this workspace"
                            aria-label={`New Session in ${workspace.title}`}
                            onClick={() => services.uiWorkspace?.startSession?.(workspace.id)}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            className="ra-icon-btn"
                            title="Edit workspace"
                            aria-label={`Edit workspace ${workspace.title}`}
                            onClick={() => services.uiWorkspace?.editProject?.(workspace.id)}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="ra-icon-btn"
                            title="Delete workspace"
                            aria-label={`Delete workspace ${workspace.title}`}
                            onClick={() => {
                              if (
                                typeof window !== 'undefined' &&
                                !window.confirm(`Delete workspace "${workspace.title}"?`)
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
                        <div className="ra-empty">No sessions</div>
                      ) : (
                        rows.map((row) => {
                          const isPinned = pinned.has(row.sessionId)
                          const isArchived = archived.has(row.sessionId) || row.archived
                          const selectedLocal =
                            activePanel === null && localSelected === row.sessionId
                          const pill = sessionPill(row)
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
                                    <span>Local</span>
                                  </span>
                                </span>
                              </button>
                              <span className="ra-row-actions">
                                {isArchived ? (
                                  <button
                                    type="button"
                                    className="ra-icon-btn"
                                    title="Unarchive session"
                                    aria-label={`Unarchive ${row.title}`}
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
                                      title={isPinned ? 'Unpin session' : 'Pin session'}
                                      aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${row.title}`}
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
                                      title="Archive session"
                                      aria-label={`Archive ${row.title}`}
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
