import {
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { openLocalSession as openSessionThroughWorkspace } from './interaction.js'
import type { Translate } from './locale.js'
import { isLocalRowSelected, isRemoteRowSelected, targetFromSession } from './selection.js'
import { clearRemoteReturn, type HostRuntime, localSelection, remoteSelection } from './state.js'
import { buildCatalogTree } from './tree.js'
import {
  type CatalogSession,
  type CatalogWorkspace,
  type LayoutService,
  type LocalWorkspaceSnapshot,
  type LocalWorkspacesService,
  REMOTE_PANEL_ID,
  type RemoteCatalog,
  type SessionsService,
  type UiWorkspaceLike,
} from './types.js'
import {
  type LocalDragSource,
  type LocalDropTarget,
  localDropAction,
  nextRenameValue,
  nextTreeFocusIndex,
} from './workspace-actions.js'

export interface ClientServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
  readonly workspaces?: LocalWorkspacesService
  readonly sessions?: SessionsService
}

const EMPTY_LOCAL: LocalWorkspaceSnapshot = {
  items: [],
  pinnedSessionIds: [],
  archivedSessionIds: [],
}

interface RenameState {
  readonly kind: 'workspace' | 'session'
  readonly id: string
  readonly workspaceId?: string
  readonly currentTitle: string
}

interface ContextMenuState {
  readonly x: number
  readonly y: number
  readonly kind: 'workspace' | 'session'
  readonly id: string
  readonly workspaceId?: string
  readonly title: string
  readonly pinned: boolean
  readonly archived: boolean
  readonly trigger: HTMLElement | null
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
        data-ra-nav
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
                    data-ra-nav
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
                          data-ra-nav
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
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const [dragging, setDragging] = useState<LocalDragSource | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const renameTriggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (menu === null) return
    menuRef.current?.querySelector<HTMLElement>('button[role="menuitem"]')?.focus()
    const close = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node) === true) return
      const trigger = menu.trigger
      setMenu(null)
      if (trigger?.isConnected === true) trigger.focus()
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const trigger = menu.trigger
      setMenu(null)
      if (trigger?.isConnected === true) trigger.focus()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', key)
    }
  }, [menu])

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
      await host.refresh()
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

  const openLocalSession = (sessionId: string): void => {
    openSessionThroughWorkspace(services, sessionId)
  }

  const beginRename = (next: RenameState, trigger?: HTMLElement | null): void => {
    renameTriggerRef.current = trigger ?? null
    setMenu(null)
    setRenaming(next)
    setRenameDraft(next.currentTitle)
  }

  const cancelRename = (): void => {
    const finishing = renaming
    const trigger = renameTriggerRef.current
    renameTriggerRef.current = null
    setRenaming(null)
    setRenameDraft('')
    requestAnimationFrame(() => {
      if (trigger?.isConnected === true) {
        trigger.focus()
        return
      }
      if (finishing === null) return
      const selector =
        finishing.kind === 'workspace'
          ? `[data-ra-workspace-focus="${finishing.id}"]`
          : `[data-ra-session-focus="${finishing.id}"]`
      document.querySelector<HTMLElement>(selector)?.focus()
    })
  }

  const saveRename = async (): Promise<void> => {
    const active = renaming
    if (active === null) return
    const title = nextRenameValue(active.currentTitle, renameDraft)
    if (title === null) {
      cancelRename()
      return
    }
    await run(async () => {
      if (active.kind === 'workspace') {
        if (services.workspaces?.rename === undefined) {
          throw new Error(t('Unsupported local Workspaces action'))
        }
        await services.workspaces.rename(active.id, title)
      } else {
        const sessions = services.sessions
        if (sessions === undefined) {
          throw new Error(t('Unsupported local Workspaces action'))
        }
        const result = await sessions.using(
          active.id,
          { source: 'workspaceOperation' },
          (reference) => reference.binding.session.rename(title),
        )
        if (!result?.ok) throw new Error(result?.error?.message ?? t('Rename failed'))
      }
      cancelRename()
    })
  }

  const deleteLocalWorkspace = (workspaceId: string, title: string): void => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Delete workspace "{title}"?', { title }))
    ) {
      return
    }
    void run(() => services.workspaces?.delete?.(workspaceId))
  }

  const togglePin = (sessionId: string, pinnedNow: boolean): Promise<void> =>
    run(() =>
      pinnedNow
        ? services.uiWorkspace?.unpinSession?.(sessionId)
        : services.uiWorkspace?.pinSession?.(sessionId),
    )

  const toggleArchive = (sessionId: string, archivedNow: boolean): Promise<void> =>
    run(() =>
      archivedNow
        ? services.uiWorkspace?.unarchiveSession?.(sessionId)
        : services.uiWorkspace?.archiveSession?.(sessionId),
    )

  const openMenuAt = (
    x: number,
    y: number,
    data: Omit<ContextMenuState, 'x' | 'y' | 'trigger'>,
    trigger: HTMLElement,
  ): void => {
    const maxX = typeof window === 'undefined' ? x : Math.max(8, window.innerWidth - 220)
    const maxY = typeof window === 'undefined' ? y : Math.max(8, window.innerHeight - 240)
    setMenu({ ...data, x: Math.min(x, maxX), y: Math.min(y, maxY), trigger })
  }

  const openContextMenu = (
    event: ReactMouseEvent,
    data: Omit<ContextMenuState, 'x' | 'y' | 'trigger'>,
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    const current = event.currentTarget as HTMLElement
    const trigger =
      current.matches('[data-ra-nav]') === true
        ? current
        : (current.querySelector<HTMLElement>('[data-ra-nav]') ?? current)
    openMenuAt(event.clientX, event.clientY, data, trigger)
  }

  const openKeyboardMenu = (
    event: ReactKeyboardEvent<HTMLElement>,
    data: Omit<ContextMenuState, 'x' | 'y' | 'trigger'>,
  ): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    openMenuAt(rect.left, rect.bottom, data, event.currentTarget)
  }

  const dismissMenu = (restoreFocus = false): void => {
    const trigger = menu?.trigger
    setMenu(null)
    if (restoreFocus && trigger?.isConnected === true) {
      requestAnimationFrame(() => trigger.focus())
    }
  }

  const menuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissMenu(true)
      return
    }
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('button[role="menuitem"]') ?? [],
    )
    const current = buttons.indexOf(event.target as HTMLElement)
    if (current < 0) return
    const next = nextTreeFocusIndex(current, buttons.length, event.key)
    if (next === null || next === current) return
    event.preventDefault()
    buttons[next]?.focus()
  }

  const startDrag = (
    event: ReactDragEvent<HTMLDivElement>,
    source: LocalDragSource,
    blockedSelector: string,
  ): void => {
    event.stopPropagation()
    if ((event.target as HTMLElement).closest(blockedSelector) !== null) {
      event.preventDefault()
      return
    }
    setDragging(source)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', source.id)
  }

  const dropLocal = (event: ReactDragEvent, target: LocalDropTarget): void => {
    event.preventDefault()
    event.stopPropagation()
    const action = localDropAction(dragging, target)
    setDragging(null)
    if (action === null) return
    void run(async () => {
      if (action.kind === 'workspace') {
        if (services.workspaces?.insertBefore === undefined) {
          throw new Error(t('Unsupported local Workspaces action'))
        }
        await services.workspaces.insertBefore(action.workspaceId, action.beforeWorkspaceId)
      } else {
        if (services.workspaces?.insertSessionBefore === undefined) {
          throw new Error(t('Unsupported local Workspaces action'))
        }
        await services.workspaces.insertSessionBefore(
          action.workspaceId,
          action.sessionId,
          action.beforeSessionId,
        )
      }
    })
  }

  const treeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null
    if (target === null || !target.matches('[data-ra-nav]')) return
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const expanded = target.getAttribute('aria-expanded')
      if (
        (event.key === 'ArrowRight' && expanded === 'false') ||
        (event.key === 'ArrowLeft' && expanded === 'true')
      ) {
        event.preventDefault()
        target.click()
      }
      return
    }
    if (scrollRef.current === null) return
    const nodes = Array.from(
      scrollRef.current.querySelectorAll<HTMLElement>('[data-ra-nav]'),
    ).filter((node) => node.getClientRects().length > 0)
    const current = nodes.indexOf(target)
    if (current < 0) return
    const next = nextTreeFocusIndex(current, nodes.length, event.key)
    if (next === null || next === current) return
    event.preventDefault()
    nodes[next]?.focus()
  }

  const renameForm = (label: string): ReactNode => (
    <form
      className="ra-rename-form"
      onSubmit={(event) => {
        event.preventDefault()
        void saveRename()
      }}
    >
      <input
        className="ra-rename-input"
        ref={(node) => {
          if (node === null || node.dataset.raFocused === 'true') return
          node.dataset.raFocused = 'true'
          node.focus()
          node.select()
        }}
        aria-label={label}
        value={renameDraft}
        onChange={(event) => setRenameDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            cancelRename()
          }
        }}
      />
      <button
        type="submit"
        className="ra-icon-btn"
        title={t('Save name')}
        aria-label={t('Save name')}
      >
        ✓
      </button>
      <button
        type="button"
        className="ra-icon-btn"
        title={t('Cancel')}
        aria-label={t('Cancel')}
        onClick={cancelRename}
      >
        ×
      </button>
    </form>
  )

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
      {/* biome-ignore lint/a11y/noStaticElementInteractions: roving keyboard focus moves among the nested tree row buttons */}
      <div className="ra-ws-scroll" ref={scrollRef} onKeyDown={treeKeyDown}>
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
                        data-ra-nav
                        onClick={() => openLocalSession(sessionId)}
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
                  const membership = new Map(
                    workspace.sessionIds.map((sessionId, index) => [sessionId, index]),
                  )
                  const rows = localSessions
                    .filter(
                      (session) => session.workspaceId === workspace.id && matches(session.title),
                    )
                    .sort(
                      (left, right) =>
                        (membership.get(left.sessionId) ?? Number.MAX_SAFE_INTEGER) -
                        (membership.get(right.sessionId) ?? Number.MAX_SAFE_INTEGER),
                    )
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: the row container carries drag, drop and context-menu handling for its nested controls
                    <div
                      key={workspace.id}
                      className="ra-local-ws"
                      draggable
                      onDragStart={(event) =>
                        startDrag(event, { kind: 'workspace', id: workspace.id }, 'button')
                      }
                      onDragOver={(event) => {
                        if (dragging === null) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                      }}
                      onDrop={(event) =>
                        dropLocal(event, {
                          kind: 'workspace',
                          id: workspace.id,
                          workspaceId: workspace.id,
                        })
                      }
                      onDragEnd={() => setDragging(null)}
                      onContextMenu={(event) =>
                        openContextMenu(event, {
                          kind: 'workspace',
                          id: workspace.id,
                          title: workspace.title,
                          pinned: false,
                          archived: false,
                        })
                      }
                    >
                      <div className="ra-folder-row" title={workspace.path}>
                        <button
                          type="button"
                          className="ra-icon-btn"
                          data-ra-nav
                          data-ra-workspace-focus={workspace.id}
                          aria-label={t('Toggle workspace {title}', { title: workspace.title })}
                          aria-expanded={!workspaceCollapsed}
                          onClick={() => toggle(setCollapsedWorkspaces, key)}
                          onKeyDown={(event) => {
                            if (event.key === 'F2') {
                              event.preventDefault()
                              event.stopPropagation()
                              beginRename(
                                {
                                  kind: 'workspace',
                                  id: workspace.id,
                                  currentTitle: workspace.title,
                                },
                                event.currentTarget,
                              )
                              return
                            }
                            openKeyboardMenu(event, {
                              kind: 'workspace',
                              id: workspace.id,
                              title: workspace.title,
                              pinned: false,
                              archived: false,
                            })
                          }}
                        >
                          {workspaceCollapsed ? '▸' : '▾'}
                        </button>
                        <span className="ra-folder-icon" aria-hidden="true">
                          ▭
                        </span>
                        {renaming?.kind === 'workspace' && renaming.id === workspace.id ? (
                          renameForm(t('Workspace name'))
                        ) : (
                          <span className="ra-folder-title">{workspace.title}</span>
                        )}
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
                            onClick={() => deleteLocalWorkspace(workspace.id, workspace.title)}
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
                            // biome-ignore lint/a11y/noStaticElementInteractions: the row container carries drag, drop and context-menu handling for its nested controls
                            <div
                              key={row.sessionId}
                              className={`ra-session-row local${selectedLocal ? ' selected' : ''}`}
                              draggable={!isArchived}
                              onDragStart={(event) =>
                                startDrag(
                                  event,
                                  { kind: 'session', id: row.sessionId },
                                  '.ra-row-actions',
                                )
                              }
                              onDragOver={(event) => {
                                if (dragging?.kind !== 'session') return
                                event.preventDefault()
                                event.dataTransfer.dropEffect = 'move'
                              }}
                              onDrop={(event) =>
                                dropLocal(event, {
                                  kind: 'session',
                                  id: row.sessionId,
                                  workspaceId: workspace.id,
                                })
                              }
                              onDragEnd={() => setDragging(null)}
                              onContextMenu={(event) =>
                                openContextMenu(event, {
                                  kind: 'session',
                                  id: row.sessionId,
                                  workspaceId: workspace.id,
                                  title: row.title,
                                  pinned: isPinned,
                                  archived: isArchived,
                                })
                              }
                            >
                              {renaming?.kind === 'session' && renaming.id === row.sessionId ? (
                                <div className="ra-session-open">
                                  {renameForm(t('Session name'))}
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="ra-session-open"
                                  data-ra-nav
                                  data-ra-session-focus={row.sessionId}
                                  aria-current={selectedLocal ? 'true' : undefined}
                                  onClick={() => openLocalSession(row.sessionId)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'F2') {
                                      event.preventDefault()
                                      beginRename(
                                        {
                                          kind: 'session',
                                          id: row.sessionId,
                                          workspaceId: workspace.id,
                                          currentTitle: row.title,
                                        },
                                        event.currentTarget,
                                      )
                                      return
                                    }
                                    openKeyboardMenu(event, {
                                      kind: 'session',
                                      id: row.sessionId,
                                      workspaceId: workspace.id,
                                      title: row.title,
                                      pinned: isPinned,
                                      archived: isArchived,
                                    })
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
                              )}
                              <span className="ra-row-actions">
                                {isArchived ? (
                                  <button
                                    type="button"
                                    className="ra-icon-btn"
                                    title={t('Unarchive session')}
                                    aria-label={t('Unarchive {title}', { title: row.title })}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      void toggleArchive(row.sessionId, true)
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
                                        void togglePin(row.sessionId, isPinned)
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
                                        void toggleArchive(row.sessionId, false)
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
      {menu === null ? null : (
        <div
          ref={menuRef}
          className="ra-menu"
          role="menu"
          aria-label={t('Action menu')}
          style={{ left: menu.x, top: menu.y }}
          onKeyDown={menuKeyDown}
        >
          {menu.kind === 'workspace' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const workspaceId = menu.id
                  dismissMenu(true)
                  services.uiWorkspace?.startSession?.(workspaceId)
                }}
              >
                {t('New Session')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  beginRename(
                    {
                      kind: 'workspace',
                      id: menu.id,
                      currentTitle: menu.title,
                    },
                    menu.trigger,
                  )
                }
              >
                {t('Rename')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const workspaceId = menu.id
                  dismissMenu(true)
                  services.uiWorkspace?.editProject?.(workspaceId)
                }}
              >
                {t('Edit workspace')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const workspaceId = menu.id
                  const title = menu.title
                  dismissMenu()
                  deleteLocalWorkspace(workspaceId, title)
                }}
              >
                {t('Delete')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const sessionId = menu.id
                  dismissMenu(true)
                  openLocalSession(sessionId)
                }}
              >
                {t('Open')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  beginRename(
                    {
                      kind: 'session',
                      id: menu.id,
                      ...(menu.workspaceId === undefined ? {} : { workspaceId: menu.workspaceId }),
                      currentTitle: menu.title,
                    },
                    menu.trigger,
                  )
                }
              >
                {t('Rename')}
              </button>
              {menu.archived ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const sessionId = menu.id
                    dismissMenu(true)
                    void toggleArchive(sessionId, true)
                  }}
                >
                  {t('Unarchive session')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const sessionId = menu.id
                      const pinnedNow = menu.pinned
                      dismissMenu(true)
                      void togglePin(sessionId, pinnedNow)
                    }}
                  >
                    {menu.pinned ? t('Unpin session') : t('Pin session')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const sessionId = menu.id
                      dismissMenu(true)
                      void toggleArchive(sessionId, false)
                    }}
                  >
                    {t('Archive session')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
