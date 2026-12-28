import { sameRemoteTarget } from './state.js'
import {
  type CatalogSession,
  REMOTE_PANEL_ID,
  type RemoteCatalog,
  type RemoteTarget,
  type SessionOpenResult,
} from './types.js'

export function targetFromSession(
  row: CatalogSession,
  catalog?: Pick<RemoteCatalog, 'clusterId' | 'profileId' | 'instanceId'> | null,
): RemoteTarget {
  return {
    nodeId: row.nodeId,
    sessionId: row.sessionId,
    title: row.title,
    ...(row.role === undefined ? {} : { role: row.role }),
    ...(row.leadSessionId === undefined ? {} : { leadSessionId: row.leadSessionId }),
    ...(row.taskId === undefined ? {} : { taskId: row.taskId }),
    ...(row.workspaceId === undefined ? {} : { workspaceId: row.workspaceId }),
    ...((row.clusterId ?? catalog?.clusterId) === undefined
      ? {}
      : { clusterId: row.clusterId ?? catalog?.clusterId }),
    ...((row.profileId ?? catalog?.profileId) === undefined
      ? {}
      : { profileId: row.profileId ?? catalog?.profileId }),
    ...((row.instanceId ?? catalog?.instanceId) === undefined
      ? {}
      : { instanceId: row.instanceId ?? catalog?.instanceId }),
  }
}

export function isRemoteRowSelected(
  activePanel: string | null,
  selected: RemoteTarget | null,
  row: CatalogSession,
  catalog?: Pick<RemoteCatalog, 'clusterId' | 'profileId' | 'instanceId'> | null,
): boolean {
  if (activePanel !== REMOTE_PANEL_ID) return false
  return sameRemoteTarget(selected, targetFromSession(row, catalog))
}

export function isLocalRowSelected(
  activePanel: string | null,
  localSelected: string | null,
  sessionId: string,
): boolean {
  return activePanel === null && localSelected === sessionId
}

export function resultMatchesTarget(
  target: Pick<RemoteTarget, 'nodeId' | 'clusterId' | 'profileId' | 'instanceId'>,
  result: Pick<SessionOpenResult, 'nodeId' | 'clusterId' | 'profileId' | 'instanceId'>,
): boolean {
  return (
    result.nodeId === target.nodeId &&
    (target.clusterId === undefined || result.clusterId === target.clusterId) &&
    (target.profileId === undefined || result.profileId === target.profileId) &&
    (target.instanceId === undefined || result.instanceId === target.instanceId)
  )
}
