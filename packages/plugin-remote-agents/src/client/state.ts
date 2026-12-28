import { fetchCatalog, fetchHostState } from './api.js'
import {
  type CatalogSnapshot,
  type HistoryEvent,
  type HostState,
  PREFERRED_OWNER_KEY,
  type RemoteTarget,
  type SessionOpenResult,
  WORKSPACES_FLAG_KEY,
} from './types.js'

export class Store<T> {
  private value: T
  private readonly listeners = new Set<() => void>()

  constructor(initial: T) {
    this.value = initial
  }

  readonly getSnapshot = (): T => this.value

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  set(next: T): void {
    if (Object.is(this.value, next)) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}

function readStorage(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable in hardened hosts; the in-memory flag still applies.
  }
}

function persistentBoolean(key: string): Store<boolean> {
  const store = new Store(readStorage(key) === '1')
  const originalSet = store.set.bind(store)
  store.set = (next: boolean): void => {
    writeStorage(key, next ? '1' : '0')
    originalSet(next)
  }
  return store
}

export const workspacesFlag = persistentBoolean(WORKSPACES_FLAG_KEY)

export const preferredOwnerCredential = new Store<string>(readStorage(PREFERRED_OWNER_KEY) ?? '')
export function setPreferredOwnerCredential(credentialId: string): void {
  writeStorage(PREFERRED_OWNER_KEY, credentialId)
  preferredOwnerCredential.set(credentialId)
}

export const remoteSelection = new Store<RemoteTarget | null>(null)
export const localSelection = new Store<string | null>(null)
export const remoteReturnStack = new Store<readonly RemoteTarget[]>([])

class DraftStore {
  private readonly values = new Map<string, string>()
  private readonly listeners = new Map<string, Set<() => void>>()

  get(key: string): string | undefined {
    return this.values.get(key)
  }

  set(key: string, value: string): void {
    if (this.values.get(key) === value) return
    this.values.set(key, value)
    this.notify(key)
  }

  delete(key: string): void {
    if (!this.values.delete(key)) return
    this.notify(key)
  }

  subscribe(key: string, listener: () => void): () => void {
    let listeners = this.listeners.get(key)
    if (listeners === undefined) {
      listeners = new Set()
      this.listeners.set(key, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.listeners.delete(key)
    }
  }

  private notify(key: string): void {
    for (const listener of [...(this.listeners.get(key) ?? [])]) listener()
  }
}

export const drafts = new DraftStore()
export function remoteAddressKey(address: {
  readonly clusterId?: string
  readonly nodeId: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly sessionId: string
}): string {
  return [
    address.clusterId ?? '',
    address.nodeId,
    address.profileId ?? '',
    address.instanceId ?? '',
    address.sessionId,
  ]
    .map((part) => encodeURIComponent(part))
    .join('\u0000')
}
export function draftKey(
  nodeId: string,
  sessionId: string,
  address?: Pick<RemoteTarget, 'clusterId' | 'profileId' | 'instanceId'>,
): string {
  return remoteAddressKey({ nodeId, sessionId, ...address })
}
export function clearRemoteReturn(): void {
  if (remoteReturnStack.getSnapshot().length > 0) remoteReturnStack.set([])
}
export function pushRemoteReturn(target: RemoteTarget): void {
  remoteReturnStack.set([...remoteReturnStack.getSnapshot(), target])
}
export function popRemoteReturn(): RemoteTarget | null {
  const stack = remoteReturnStack.getSnapshot()
  const previous = stack.at(-1)
  if (previous === undefined) return null
  remoteReturnStack.set(stack.slice(0, -1))
  return previous
}
const offlineSessions = new Set<string>()
export function markSessionOffline(key: string): void {
  offlineSessions.add(key)
}
export function clearSessionOffline(key: string): void {
  offlineSessions.delete(key)
}
export function isSessionOffline(key: string): boolean {
  return offlineSessions.has(key)
}
const pendingPrompts = new Map<string, { readonly text: string; readonly requestId: string }>()
const pendingStops = new Map<string, string>()

export function promptCommandId(key: string, text: string): string {
  const existing = pendingPrompts.get(key)
  if (existing?.text === text) return existing.requestId
  const requestId = globalThis.crypto.randomUUID()
  pendingPrompts.set(key, { text, requestId })
  return requestId
}

export function settlePromptCommand(key: string, requestId: string, outcome: string): void {
  if (outcome !== 'accepted' && outcome !== 'refused') return
  if (pendingPrompts.get(key)?.requestId === requestId) pendingPrompts.delete(key)
}

export function stopCommandId(key: string): string {
  const existing = pendingStops.get(key)
  if (existing !== undefined) return existing
  const requestId = globalThis.crypto.randomUUID()
  pendingStops.set(key, requestId)
  return requestId
}

export function settleStopCommand(key: string, requestId: string, outcome: string): void {
  if (outcome !== 'accepted' && outcome !== 'refused') return
  if (pendingStops.get(key) === requestId) pendingStops.delete(key)
}

export interface LatestRequestGuard {
  begin(): number
  isCurrent(request: number): boolean
  invalidate(): void
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let current = 0
  return {
    begin: () => ++current,
    isCurrent: (request) => request === current,
    invalidate: () => {
      current += 1
    },
  }
}

export function mergeHistory(
  previous: readonly HistoryEvent[],
  next: SessionOpenResult,
  append: boolean,
): readonly HistoryEvent[] {
  if (!append || next.reset) return next.history
  const lastSeq = previous.at(-1)?.seq ?? -1
  const fresh = next.history.filter((event) => event.seq > lastSeq)
  return fresh.length === 0 ? previous : [...previous, ...fresh]
}

export function prependHistory(
  previous: readonly HistoryEvent[],
  page: readonly HistoryEvent[],
): readonly HistoryEvent[] {
  const firstSeq = previous[0]?.seq
  if (firstSeq === undefined) return previous
  const older = page.filter((event) => event.seq < firstSeq)
  return older.length === 0 ? previous : [...older, ...previous]
}

export function nextHistoryState(
  previous: SessionOpenResult | null,
  next: SessionOpenResult,
  append: boolean,
): { readonly result: SessionOpenResult; readonly hasOlder: boolean } {
  const freshBaseline = !append || next.reset
  const hasOlder = freshBaseline ? next.hasOlder === true : previous?.hasOlder === true
  if (hasOlder) return { result: { ...next, hasOlder: true }, hasOlder: true }
  const { hasOlder: _hasOlder, ...rest } = next
  return { result: rest, hasOlder: false }
}

export function canApplyOlderPage(
  mounted: boolean,
  requestIsCurrent: boolean,
  baselineFirstSeq: number,
  currentFirstSeq: number | undefined,
): boolean {
  return mounted && requestIsCurrent && currentFirstSeq === baselineFirstSeq
}

export function shouldClearOlderLoading(mounted: boolean, requestIsCurrent: boolean): boolean {
  return mounted && requestIsCurrent
}

export interface SessionCacheEntry {
  readonly result: Awaited<ReturnType<typeof import('./api.js').fetchSession>>
  readonly history: readonly import('./types.js').HistoryEvent[]
}
export const sessionCache = new Map<string, SessionCacheEntry>()

export interface HostRuntime {
  readonly state: Store<HostState>
  readonly catalog: Store<CatalogSnapshot>
  refresh(): Promise<void>
  start(): void
  stop(): void
}

export function createHostRuntime(): HostRuntime {
  const state = new Store<HostState>({ loaded: false, configured: false })
  const catalog = new Store<CatalogSnapshot>({ loaded: false, peers: [] })
  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false

  const refresh = async (): Promise<void> => {
    if (inFlight) return
    inFlight = true
    try {
      let nextState: HostState
      try {
        nextState = await fetchHostState()
      } catch (error) {
        const previous = state.getSnapshot()
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code: unknown }).code)
            : 'network'
        const unavailable = code === 'http-404' || code === 'invalid-response'
        nextState = {
          ...previous,
          loaded: true,
          configured: unavailable ? false : previous.configured,
          error: error instanceof Error ? error.message : 'Remote Agents is unavailable',
        }
      }
      state.set(nextState)
      if (!nextState.configured) {
        catalog.set({ loaded: true, checking: false, peers: [] })
        return
      }
      const beforeCatalog = catalog.getSnapshot()
      catalog.set({ ...beforeCatalog, checking: true })
      try {
        const result = await fetchCatalog()
        catalog.set({
          loaded: true,
          checking: false,
          ...(result.local === undefined ? {} : { local: result.local }),
          peers: result.peers,
        })
      } catch (error) {
        const previous = catalog.getSnapshot()
        const message = error instanceof Error ? error.message : 'catalog failed'
        catalog.set({
          ...previous,
          loaded: true,
          checking: false,
          error: message,
          peers: previous.peers.map((peer) => ({
            ...peer,
            reachable: false,
            stale: true,
            checking: false,
            error: peer.error ?? { code: 'catalog-unavailable', message },
          })),
        })
      }
    } finally {
      inFlight = false
    }
  }

  return {
    state,
    catalog,
    refresh,
    start() {
      if (timer !== undefined) return
      void refresh()
      timer = setInterval(() => void refresh(), 3500)
    },
    stop() {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
  }
}

export function sameRemoteTarget(left: RemoteTarget | null, right: RemoteTarget | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.nodeId === right.nodeId &&
    left.sessionId === right.sessionId &&
    left.clusterId === right.clusterId &&
    left.profileId === right.profileId &&
    left.instanceId === right.instanceId
  )
}
