import { fetchRelations } from './api.js'
import { openLocalSession } from './interaction.js'
import { type Translate, translateEn } from './locale.js'
import { decodeRemoteSessionId, encodeRemoteSessionId } from './remote-session-bridge.js'
import { clearRemoteReturn, type HostRuntime, remoteAddressKey, remoteSelection } from './state.js'
import { type LayoutService, REMOTE_PANEL_ID, type UiWorkspaceLike } from './types.js'

interface ActivityRow {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly workspaceId?: string
  readonly sessionId: string
  readonly title: string
  readonly role?: 'lead' | 'helper'
  readonly leadSessionId?: string
  readonly taskId?: string
  readonly status: 'active' | 'completed' | 'archived'
  readonly running: boolean
  readonly attention: boolean
  readonly attentionCount: number
  readonly updatedAt?: number
}

interface ActivityItem {
  readonly id: string
  readonly status: string
  readonly text: string
  readonly time?: number | string | null
  readonly action: { readonly kind: 'goto'; readonly onClick: () => void }
  readonly details: {
    readonly description: readonly string[]
  }
}

interface ActivitySnapshotSource {
  getSnapshot(): readonly ActivityItem[]
  subscribe(listener: () => void): () => void
}

export interface ActivityServices {
  readonly layout?: LayoutService
  readonly uiWorkspace?: UiWorkspaceLike
}

function itemStatus(row: ActivityRow): string {
  if (row.attention) return 'attention'
  if (row.running) return 'running'
  if (row.status === 'archived') return 'canceled'
  return 'done'
}

function buildSource(
  kind: 'lead' | 'helper',
  services: ActivityServices,
  host: HostRuntime,
  t: Translate,
): (sessionId: string) => ActivitySnapshotSource {
  const sources = new Map<string, ActivitySnapshotSource>()
  return (sessionId) => {
    const existing = sources.get(sessionId)
    if (existing !== undefined) return existing
    let snapshot: readonly ActivityItem[] = []
    let signature = ''
    let timer: ReturnType<typeof setInterval> | undefined
    const listeners = new Set<() => void>()
    let inFlight = false
    const clearRows = (): void => {
      if (snapshot.length === 0) return
      signature = '[]'
      snapshot = []
      for (const listener of [...listeners]) listener()
    }

    const load = async (): Promise<void> => {
      if (inFlight) return
      inFlight = true
      try {
        const hostState = host.state.getSnapshot()
        if (!hostState.configured || hostState.error !== undefined) {
          clearRows()
          return
        }
        const decoded = decodeRemoteSessionId(sessionId)
        const result = await fetchRelations(decoded?.sessionId ?? sessionId, {
          ...(decoded === null ? {} : { nodeId: decoded.nodeId }),
        })
        const rows =
          (result.kind === 'lead' && kind === 'lead') ||
          (result.kind === 'helper' && kind === 'helper')
            ? (result.rows as readonly ActivityRow[])
            : []
        const next = rows.map((row): ActivityItem => {
          let onClick = (): void => undefined
          onClick = () => {
            const localNodeId = host.state.getSnapshot().localNodeId
            if (row.nodeId === localNodeId) {
              remoteSelection.set(null)
              clearRemoteReturn()
              services.layout?.selectPanel(null)
              openLocalSession(services, row.sessionId)
              return
            }
            clearRemoteReturn()
            const target = {
              nodeId: row.nodeId,
              sessionId: row.sessionId,
              title: row.title,
              ...(row.clusterId === undefined ? {} : { clusterId: row.clusterId }),
              ...(row.profileId === undefined ? {} : { profileId: row.profileId }),
              ...(row.instanceId === undefined ? {} : { instanceId: row.instanceId }),
              ...(row.workspaceId === undefined ? {} : { workspaceId: row.workspaceId }),
              ...(row.role === undefined ? {} : { role: row.role }),
              ...(row.leadSessionId === undefined ? {} : { leadSessionId: row.leadSessionId }),
              ...(row.taskId === undefined ? {} : { taskId: row.taskId }),
            }
            remoteSelection.set(target)
            if (services.uiWorkspace?.openSession !== undefined) {
              services.uiWorkspace.openSession(
                encodeRemoteSessionId({ nodeId: row.nodeId, sessionId: row.sessionId }),
              )
            } else {
              services.layout?.selectPanel(REMOTE_PANEL_ID)
            }
          }
          return {
            id: remoteAddressKey(row),
            status: itemStatus(row),
            text: `${row.title} · ${row.nodeId}`,
            ...(row.updatedAt === undefined ? {} : { time: row.updatedAt }),
            action: { kind: 'goto' as const, onClick },
            details: {
              description: [
                t('PC: {node}', { node: row.nodeId }),
                ...(row.taskId === undefined ? [] : [t('Task: {task}', { task: row.taskId })]),
                ...(row.attention ? [t('Waiting for owner approval or answer')] : []),
              ],
            },
          }
        })
        const nextSignature = JSON.stringify([
          next.map((item) => [
            item.id,
            item.status,
            item.text,
            item.time,
            item.details.description,
          ]),
          rows.map((row) => [
            row.role ?? '',
            row.leadSessionId ?? '',
            row.taskId ?? '',
            row.workspaceId ?? '',
          ]),
        ])
        if (nextSignature !== signature) {
          signature = nextSignature
          snapshot = next
          for (const listener of [...listeners]) listener()
        }
      } catch {
        clearRows()
      } finally {
        inFlight = false
      }
    }

    const source: ActivitySnapshotSource = {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        if (timer === undefined) {
          void load()
          timer = setInterval(() => void load(), 5000)
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0 && timer !== undefined) {
            clearInterval(timer)
            timer = undefined
          }
        }
      },
    }
    sources.set(sessionId, source)
    return source
  }
}

export function createActivityDefinitions(
  services: ActivityServices,
  host: HostRuntime,
  t: Translate = translateEn,
) {
  const leadSource = buildSource('lead', services, host, t)
  const helperSource = buildSource('helper', services, host, t)
  return [
    {
      id: 'remote-agents',
      order: 210,
      title: () => t('Remote subordinary agents'),
      observe: (sessionId: string) => leadSource(sessionId),
    },
    {
      id: 'remote-agents-lead',
      order: 211,
      title: () => t('Lead agent'),
      observe: (sessionId: string) => helperSource(sessionId),
    },
  ] as const
}
