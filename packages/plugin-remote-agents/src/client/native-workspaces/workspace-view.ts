const TITLE_PREFIX = '☁ '

export function remoteWorkspaceDisplayTitle(item: {
  readonly title: string
  readonly remote?: { readonly hostName?: string }
}): string {
  const hostName = item.remote?.hostName
  if (hostName === undefined) return item.title
  let title = item.title
  if (title.startsWith(TITLE_PREFIX)) title = title.slice(TITLE_PREFIX.length)
  const suffix = ` · ${hostName}`
  if (title.endsWith(suffix)) title = title.slice(0, -suffix.length)
  return title || item.title
}

export function splitRemoteWorkspaces<T extends { readonly remote?: { readonly nodeId?: string } }>(
  items: readonly T[],
): { readonly local: T[]; readonly remoteByPc: Map<string, T[]> } {
  const local: T[] = []
  const remoteByPc = new Map<string, T[]>()
  for (const item of items) {
    const nodeId = item.remote?.nodeId
    if (typeof nodeId === 'string' && nodeId !== '') {
      const list = remoteByPc.get(nodeId)
      if (list === undefined) remoteByPc.set(nodeId, [item])
      else list.push(item)
    } else {
      local.push(item)
    }
  }
  return { local, remoteByPc }
}

/**
 * View-store account keys to retain: the browser buckets plus every workspace
 * identity, local and remote. Dropping remote ids prunes their persisted
 * expansion and makes remote Workspaces fall back to expanded.
 */
export function workspaceViewAccountKeys<T extends { readonly workspaceId: string }>(
  storedWorkspaces: readonly T[],
  bucketKeys: readonly string[],
): string[] {
  return [...bucketKeys, ...storedWorkspaces.map((workspace) => workspace.workspaceId)]
}
