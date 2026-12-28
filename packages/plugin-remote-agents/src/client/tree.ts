import type { CatalogSession, CatalogWorkspace, RemoteCatalog } from './types.js'

export interface CatalogTreeWorkspace {
  readonly key: string
  readonly workspace: CatalogWorkspace
  readonly sessions: readonly CatalogSession[]
}

function matches(value: string, query: string): boolean {
  return query.trim() === '' || value.toLowerCase().includes(query.trim().toLowerCase())
}

export function byActivity(left: CatalogSession, right: CatalogSession): number {
  const rank = (row: CatalogSession) => (row.attention ? 0 : row.running ? 1 : row.archived ? 3 : 2)
  return rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
}

export function buildCatalogTree(
  catalog: RemoteCatalog | undefined,
  query: string,
  keyPrefix: string,
): readonly CatalogTreeWorkspace[] {
  const sessions = catalog?.sessions ?? []
  const rows: CatalogTreeWorkspace[] = []
  for (const workspace of catalog?.workspaces ?? []) {
    const workspaceMatches = matches(workspace.title, query)
    const matchingSessions = sessions
      .filter((session) => session.workspaceId === workspace.id && matches(session.title, query))
      .sort(byActivity)
    if (query.trim() !== '' && !workspaceMatches && matchingSessions.length === 0) continue
    rows.push({
      key: `${keyPrefix}:${workspace.id}`,
      workspace,
      sessions: matchingSessions,
    })
  }
  return rows
}
