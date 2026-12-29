/**
 * Per-Desktop presentation order for remote PC groups anchored in gaps between
 * stable local Workspace ids. Local workspaces keep the Host order; PC groups
 * are the only thing this model moves, and it never mutates a Host registry.
 */
export const PC_ORDER_STORAGE_KEY = 'dsh.remoteAgents.workspacePcOrder.v1'

export interface PcGroupOrderEntry {
  readonly nodeId: string
  readonly afterWorkspaceId?: string
  readonly beforeWorkspaceId?: string
  readonly index: number
}

export interface PresentationOrderState {
  readonly version: 1
  readonly groups: readonly PcGroupOrderEntry[]
}

export type TopLevelItem =
  | { readonly kind: 'local'; readonly workspaceId: string }
  | { readonly kind: 'pc'; readonly nodeId: string }

export type RelativeTarget =
  | { readonly kind: 'before'; readonly item: TopLevelItem }
  | { readonly kind: 'after'; readonly item: TopLevelItem }

export interface OrderStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function emptyPresentationOrder(): PresentationOrderState {
  return { version: 1, groups: [] }
}

export function parsePresentationOrder(raw: unknown): PresentationOrderState {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return emptyPresentationOrder()
    }
  }
  if (typeof value !== 'object' || value === null) return emptyPresentationOrder()
  const record = value as { readonly groups?: unknown }
  if (!Array.isArray(record.groups)) return emptyPresentationOrder()
  const seen = new Set<string>()
  const groups: PcGroupOrderEntry[] = []
  for (const item of record.groups) {
    if (typeof item !== 'object' || item === null) continue
    const entry = item as Record<string, unknown>
    if (typeof entry.nodeId !== 'string' || entry.nodeId === '' || seen.has(entry.nodeId)) continue
    if (typeof entry.index !== 'number' || !Number.isFinite(entry.index)) continue
    const after =
      typeof entry.afterWorkspaceId === 'string' && entry.afterWorkspaceId !== ''
        ? entry.afterWorkspaceId
        : undefined
    const before =
      typeof entry.beforeWorkspaceId === 'string' && entry.beforeWorkspaceId !== ''
        ? entry.beforeWorkspaceId
        : undefined
    seen.add(entry.nodeId)
    groups.push({
      nodeId: entry.nodeId,
      ...(after === undefined ? {} : { afterWorkspaceId: after }),
      ...(before === undefined ? {} : { beforeWorkspaceId: before }),
      index: entry.index,
    })
  }
  return { version: 1, groups }
}

/**
 * Resolve stored PC group anchors against the current local Workspace order.
 * A surviving `afterWorkspaceId` anchors the gap after that Workspace (so a
 * reordered local keeps its PC group next to it); a deleted `afterWorkspaceId`
 * falls back to its surviving `beforeWorkspaceId`; with neither surviving, the
 * start gap is used. PCs without a stored entry default to the start gap.
 */
export function orderTopLevel(
  localWorkspaceIds: readonly string[],
  pcNodeIds: readonly string[],
  entries: readonly PcGroupOrderEntry[],
): TopLevelItem[] {
  const locals = [...localWorkspaceIds]
  const position = new Map(locals.map((id, i) => [id, i]))
  const gaps: { nodeId: string; index: number }[][] = Array.from(
    { length: locals.length + 1 },
    () => [],
  )
  const present = new Set(pcNodeIds)
  const stored = new Map<string, PcGroupOrderEntry>()
  for (const entry of entries) {
    if (present.has(entry.nodeId) && !stored.has(entry.nodeId)) stored.set(entry.nodeId, entry)
  }
  for (const nodeId of pcNodeIds) {
    const entry = stored.get(nodeId)
    if (entry === undefined) {
      gaps[0]!.push({ nodeId, index: Number.MAX_SAFE_INTEGER })
      continue
    }
    const after =
      entry.afterWorkspaceId === undefined ? -1 : (position.get(entry.afterWorkspaceId) ?? -1)
    const before =
      entry.beforeWorkspaceId === undefined ? -1 : (position.get(entry.beforeWorkspaceId) ?? -1)
    const gap = after >= 0 ? after + 1 : before >= 0 ? before : 0
    gaps[gap]!.push({ nodeId, index: entry.index })
  }
  const sequence: TopLevelItem[] = []
  for (let gap = 0; gap <= locals.length; gap += 1) {
    const sorted = [...gaps[gap]!].sort(
      (a, b) => a.index - b.index || a.nodeId.localeCompare(b.nodeId),
    )
    for (const pc of sorted) sequence.push({ kind: 'pc', nodeId: pc.nodeId })
    if (gap < locals.length) sequence.push({ kind: 'local', workspaceId: locals[gap]! })
  }
  return sequence
}

/** Canonicalize a top-level sequence into stable gap anchors for every present PC. */
export function entriesFromTopLevel(
  sequence: readonly TopLevelItem[],
  localWorkspaceIds: readonly string[],
): PcGroupOrderEntry[] {
  const locals = [...localWorkspaceIds]
  const entries: PcGroupOrderEntry[] = []
  const indices = new Map<number, number>()
  let gap = 0
  for (const item of sequence) {
    if (item.kind === 'local') {
      const at = locals.indexOf(item.workspaceId)
      gap = at === -1 ? gap : at + 1
      continue
    }
    const index = indices.get(gap) ?? 0
    indices.set(gap, index + 1)
    entries.push({
      nodeId: item.nodeId,
      ...(gap > 0 ? { afterWorkspaceId: locals[gap - 1]! } : {}),
      ...(gap < locals.length ? { beforeWorkspaceId: locals[gap]! } : {}),
      index,
    })
  }
  return entries
}

function sameItem(a: TopLevelItem, b: TopLevelItem): boolean {
  return (
    a.kind === b.kind &&
    (a.kind === 'local'
      ? a.workspaceId === (b as { workspaceId: string }).workspaceId
      : a.nodeId === (b as { nodeId: string }).nodeId)
  )
}

/** Move one PC group before/after a top-level item; any cross-boundary move is presentation-only. */
export function movePcTo(
  entries: readonly PcGroupOrderEntry[],
  localWorkspaceIds: readonly string[],
  pcNodeIds: readonly string[],
  nodeId: string,
  target: RelativeTarget,
): PcGroupOrderEntry[] {
  if (!pcNodeIds.includes(nodeId)) return [...entries]
  const sequence = orderTopLevel(localWorkspaceIds, pcNodeIds, entries)
  const sourceIndex = sequence.findIndex((item) => item.kind === 'pc' && item.nodeId === nodeId)
  if (sourceIndex === -1) return [...entries]
  const moving = sequence[sourceIndex]!
  const remaining = sequence.filter((_, index) => index !== sourceIndex)
  const targetIndex = remaining.findIndex((item) => sameItem(item, target.item))
  if (targetIndex === -1) {
    if (target.item.kind === 'pc' && target.item.nodeId === nodeId) return [...entries]
    return [...entries]
  }
  const insertAt = target.kind === 'before' ? targetIndex : targetIndex + 1
  remaining.splice(insertAt, 0, moving)
  return entriesFromTopLevel(remaining, localWorkspaceIds)
}

/** Keyboard reorder: move a PC group one top-level step up or down. */
export function movePcByStep(
  entries: readonly PcGroupOrderEntry[],
  localWorkspaceIds: readonly string[],
  pcNodeIds: readonly string[],
  nodeId: string,
  delta: -1 | 1,
): PcGroupOrderEntry[] {
  if (!pcNodeIds.includes(nodeId)) return [...entries]
  const sequence = orderTopLevel(localWorkspaceIds, pcNodeIds, entries)
  const sourceIndex = sequence.findIndex((item) => item.kind === 'pc' && item.nodeId === nodeId)
  const targetIndex = sourceIndex + delta
  if (sourceIndex === -1 || targetIndex < 0 || targetIndex >= sequence.length) return [...entries]
  const next = [...sequence]
  const [moving] = next.splice(sourceIndex, 1)
  next.splice(targetIndex, 0, moving!)
  return entriesFromTopLevel(next, localWorkspaceIds)
}

/** Move a PC group into the gap before/after a local Workspace id. */
export function movePcToLocal(
  entries: readonly PcGroupOrderEntry[],
  localWorkspaceIds: readonly string[],
  pcNodeIds: readonly string[],
  nodeId: string,
  localWorkspaceId: string,
  side: 'before' | 'after',
): PcGroupOrderEntry[] {
  return movePcTo(entries, localWorkspaceIds, pcNodeIds, nodeId, {
    kind: side,
    item: { kind: 'local', workspaceId: localWorkspaceId },
  })
}

export interface PresentationOrderStore {
  getSnapshot(): PresentationOrderState
  subscribe(listener: () => void): () => void
  entries(): readonly PcGroupOrderEntry[]
  moveTo(
    localWorkspaceIds: readonly string[],
    pcNodeIds: readonly string[],
    nodeId: string,
    target: RelativeTarget,
  ): void
  moveToLocal(
    localWorkspaceIds: readonly string[],
    pcNodeIds: readonly string[],
    nodeId: string,
    localWorkspaceId: string,
    side: 'before' | 'after',
  ): void
  moveByStep(
    localWorkspaceIds: readonly string[],
    pcNodeIds: readonly string[],
    nodeId: string,
    delta: -1 | 1,
  ): void
  replace(groups: readonly PcGroupOrderEntry[]): void
  reset(): void
}

export interface BoundaryDropTarget {
  readonly kind: 'pc' | 'local'
  readonly id: string
  readonly half: 'before' | 'after'
}

export type WorkspaceDragEndDecision =
  | { readonly kind: 'boundary'; readonly target: BoundaryDropTarget }
  | {
      readonly kind: 'host'
      readonly target: { readonly id: string; readonly half: 'before' | 'after' }
    }
  | { readonly kind: 'none' }

/**
 * Pick the single target a workspace drag ends on: a live PC/local boundary
 * target always wins over a stale Host target; a host target is used only when
 * no boundary target is active.
 */
export function resolveWorkspaceDragEnd(
  boundary: BoundaryDropTarget | null,
  over: { readonly id: string; readonly half: 'before' | 'after' } | null,
): WorkspaceDragEndDecision {
  if (boundary !== null) return { kind: 'boundary', target: boundary }
  if (over !== null) return { kind: 'host', target: over }
  return { kind: 'none' }
}

export function memoryOrderStorage(
  initial?: string,
): OrderStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  if (initial !== undefined) data.set(PC_ORDER_STORAGE_KEY, initial)
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

export function browserOrderStorage(): OrderStorage | undefined {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return undefined
    return window.localStorage
  } catch {
    return undefined
  }
}

export function createPresentationOrderStore(
  storage: OrderStorage | undefined,
  key = PC_ORDER_STORAGE_KEY,
): PresentationOrderStore {
  let state = emptyPresentationOrder()
  try {
    const raw = storage?.getItem(key) ?? null
    if (raw !== null) state = parsePresentationOrder(raw)
  } catch {
    state = emptyPresentationOrder()
  }
  const listeners = new Set<() => void>()
  const publish = (groups: readonly PcGroupOrderEntry[]): void => {
    state = { version: 1, groups }
    try {
      storage?.setItem(key, JSON.stringify(state))
    } catch {
      // A hardened host without storage keeps the in-memory presentation order.
    }
    for (const listener of [...listeners]) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    entries: () => state.groups,
    moveTo: (localWorkspaceIds, pcNodeIds, nodeId, target) => {
      publish(movePcTo(state.groups, localWorkspaceIds, pcNodeIds, nodeId, target))
    },
    moveToLocal: (localWorkspaceIds, pcNodeIds, nodeId, localWorkspaceId, side) => {
      publish(
        movePcToLocal(state.groups, localWorkspaceIds, pcNodeIds, nodeId, localWorkspaceId, side),
      )
    },
    moveByStep: (localWorkspaceIds, pcNodeIds, nodeId, delta) => {
      publish(movePcByStep(state.groups, localWorkspaceIds, pcNodeIds, nodeId, delta))
    },
    replace: (groups) => {
      publish(groups)
    },
    reset: () => {
      publish([])
    },
  }
}
