export type RemoteSectionId = 'environment' | 'subagents' | 'waiting' | 'relation'

export const DEFAULT_REMOTE_SECTIONS: readonly RemoteSectionId[] = [
  'environment',
  'subagents',
  'waiting',
  'relation',
]

const SECTION_ORDER_KEY = 'dsh-studio.remote-agents.section-order'

export function normalizeSectionOrder(value: unknown): RemoteSectionId[] {
  const known = new Set<string>(DEFAULT_REMOTE_SECTIONS)
  const result: RemoteSectionId[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && known.has(item)) {
        const id = item as RemoteSectionId
        if (!result.includes(id)) result.push(id)
      }
    }
  }
  for (const id of DEFAULT_REMOTE_SECTIONS) {
    if (!result.includes(id)) result.push(id)
  }
  return result
}

export function visibleSectionIds(
  order: readonly RemoteSectionId[],
  visible: { readonly waiting: boolean; readonly relation: boolean },
): RemoteSectionId[] {
  return normalizeSectionOrder(order).filter(
    (id) =>
      id === 'environment' ||
      id === 'subagents' ||
      (id === 'waiting' && visible.waiting) ||
      (id === 'relation' && visible.relation),
  )
}

export function moveSectionAmong(
  order: readonly RemoteSectionId[],
  id: RemoteSectionId,
  direction: -1 | 1,
  visible: readonly RemoteSectionId[],
): RemoteSectionId[] {
  const next = normalizeSectionOrder(order)
  const from = next.indexOf(id)
  if (from < 0) return next
  let target = from + direction
  while (target >= 0 && target < next.length) {
    const candidate = next[target]
    if (candidate === undefined || visible.includes(candidate)) break
    target += direction
  }
  if (target < 0 || target >= next.length) return next
  const moved = next[from]
  const crossed = next[target]
  if (moved === undefined || crossed === undefined) return next
  next[from] = crossed
  next[target] = moved
  return next
}

export function readSectionOrder(): RemoteSectionId[] {
  try {
    if (typeof window === 'undefined') return [...DEFAULT_REMOTE_SECTIONS]
    const raw = window.localStorage.getItem(SECTION_ORDER_KEY)
    return normalizeSectionOrder(raw === null ? null : JSON.parse(raw))
  } catch {
    return [...DEFAULT_REMOTE_SECTIONS]
  }
}

export function writeSectionOrder(order: readonly RemoteSectionId[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SECTION_ORDER_KEY, JSON.stringify(normalizeSectionOrder(order)))
    }
  } catch {
    // Storage can be unavailable in hardened hosts; the in-memory order still applies.
  }
}
