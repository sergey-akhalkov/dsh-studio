/**
 * Per-Desktop expansion of remote Workspaces, independent from the stock view
 * store because its retain step prunes identities while a remote catalog is
 * reloading.
 */
export const REMOTE_EXPANSION_STORAGE_KEY = 'dsh.remoteAgents.workspaceExpansion.v1'

export interface ExpansionStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export type RemoteExpansionState = Readonly<Record<string, boolean>>

export interface RemoteExpansionStore {
  getSnapshot(): RemoteExpansionState
  subscribe(listener: () => void): () => void
  set(workspaceId: string, expanded: boolean): void
  seed(entries: RemoteExpansionState): void
}

const EMPTY: RemoteExpansionState = {}

export function parseRemoteExpansion(raw: unknown): RemoteExpansionState {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return EMPTY
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return EMPTY
  const state: Record<string, boolean> = {}
  for (const [workspaceId, expanded] of Object.entries(value)) {
    if (workspaceId !== '' && typeof expanded === 'boolean') state[workspaceId] = expanded
  }
  return state
}

export function createRemoteExpansionStore(
  storage: ExpansionStorage | undefined,
  key = REMOTE_EXPANSION_STORAGE_KEY,
): RemoteExpansionStore {
  let state: RemoteExpansionState = EMPTY
  try {
    const raw = storage?.getItem(key) ?? null
    if (raw !== null) state = parseRemoteExpansion(raw)
  } catch {
    state = EMPTY
  }
  const listeners = new Set<() => void>()
  const publish = (next: RemoteExpansionState): void => {
    state = next
    try {
      storage?.setItem(key, JSON.stringify(state))
    } catch {
      // A hardened host without storage keeps the in-memory expansion.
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
    set: (workspaceId, expanded) => {
      if (state[workspaceId] === expanded) return
      publish({ ...state, [workspaceId]: expanded })
    },
    seed: (entries) => {
      const missing = Object.entries(entries).filter(
        ([workspaceId, expanded]) =>
          workspaceId !== '' && typeof expanded === 'boolean' && !Object.hasOwn(state, workspaceId),
      )
      if (missing.length === 0) return
      publish({ ...state, ...Object.fromEntries(missing) })
    },
  }
}
