export function nextTreeFocusIndex(current: number, total: number, key: string): number | null {
  if (total <= 0) return null
  if (key === 'ArrowDown') return Math.min(total - 1, current + 1)
  if (key === 'ArrowUp') return Math.max(0, current - 1)
  if (key === 'Home') return 0
  if (key === 'End') return total - 1
  return null
}

export function nextRenameValue(currentTitle: string, draft: string): string | null {
  const title = draft.trim()
  if (title === '' || title === currentTitle) return null
  return title
}

export interface LocalDragSource {
  readonly kind: 'workspace' | 'session'
  readonly id: string
}

export interface LocalDropTarget {
  readonly kind: 'workspace' | 'session'
  readonly id: string
  readonly workspaceId: string
}

export type LocalDropAction =
  | {
      readonly kind: 'workspace'
      readonly workspaceId: string
      readonly beforeWorkspaceId: string
    }
  | {
      readonly kind: 'session'
      readonly workspaceId: string
      readonly sessionId: string
      readonly beforeSessionId?: string
    }

export function localDropAction(
  drag: LocalDragSource | null,
  target: LocalDropTarget,
): LocalDropAction | null {
  if (drag === null || drag.id === target.id) return null
  if (drag.kind === 'workspace') {
    if (target.kind !== 'workspace') return null
    return { kind: 'workspace', workspaceId: drag.id, beforeWorkspaceId: target.id }
  }
  return {
    kind: 'session',
    workspaceId: target.workspaceId,
    sessionId: drag.id,
    ...(target.kind === 'session' ? { beforeSessionId: target.id } : {}),
  }
}
