import {
  coordinatorSessionsUrl,
  decodeCoordinatorIds,
  MAX_LOOKUP_SESSIONS,
} from '../host/session-lookup.ts'

/**
 * One shared poll for the Session rows' coordinator identity. Every mounted
 * sidebar row names its Session ID and one poll reads bounded batches of at
 * most 100 IDs, so opening many rows never multiplies polling timers. A failed
 * read keeps the last known state.
 */

/** Coordinator identity changes only when a manager is created or retired. */
export const LOOKUP_POLL_MS = 10_000

export interface CoordinatorLookup {
  /** Subscribe one row; the callback fires when this Session's identity changes. */
  subscribe(sessionId: string, listener: () => void): () => void
  /** Whether this row's Session is a current coordinator. */
  isCoordinator(sessionId: string | undefined): boolean
  dispose(): void
}

export interface CoordinatorLookupOptions {
  /** The read seam; production calls the Host route and returns its JSON body. */
  readonly fetch?: (url: string) => Promise<unknown>
  readonly intervalMs?: number
  readonly setInterval?: (callback: () => void, ms: number) => unknown
  readonly clearInterval?: (handle: unknown) => void
}

async function defaultFetch(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`the coordinator lookup failed (${String(response.status)})`)
  return (await response.json()) as unknown
}

export function createCoordinatorLookup(options: CoordinatorLookupOptions = {}): CoordinatorLookup {
  const listeners = new Map<string, Set<() => void>>()
  const coordinatorIds = new Set<string>()
  const read = options.fetch ?? defaultFetch
  const intervalMs = options.intervalMs ?? LOOKUP_POLL_MS
  const setTimer =
    options.setInterval ?? ((callback, ms) => globalThis.setInterval(callback, ms) as unknown)
  const clearTimer =
    options.clearInterval ??
    ((handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>))
  let inFlight = false
  let scheduled = false
  let disposed = false

  const publish = (next: ReadonlySet<string>): void => {
    const changed = [...listeners.keys()].filter(
      (sessionId) => coordinatorIds.has(sessionId) !== next.has(sessionId),
    )
    coordinatorIds.clear()
    for (const sessionId of next) coordinatorIds.add(sessionId)
    for (const sessionId of changed) {
      for (const listener of listeners.get(sessionId) ?? []) listener()
    }
  }

  const poll = async (): Promise<void> => {
    scheduled = false
    if (disposed || inFlight) return
    const sessions = [...listeners.keys()]
    if (sessions.length === 0) return
    inFlight = true
    try {
      const next = new Set<string>()
      for (let index = 0; index < sessions.length; index += MAX_LOOKUP_SESSIONS) {
        const body = await read(
          coordinatorSessionsUrl(sessions.slice(index, index + MAX_LOOKUP_SESSIONS)),
        )
        for (const id of decodeCoordinatorIds(body)) next.add(id)
      }
      if (disposed) return
      publish(next)
    } catch {
      // A failed read keeps the last known identity: the mark never blinks off.
    } finally {
      inFlight = false
    }
  }

  const schedule = (): void => {
    if (disposed || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      void poll()
    })
  }

  const timer = setTimer(() => {
    void poll()
  }, intervalMs)

  return {
    subscribe(sessionId, listener) {
      if (disposed) return () => undefined
      const existing = listeners.get(sessionId) ?? new Set<() => void>()
      existing.add(listener)
      listeners.set(sessionId, existing)
      schedule()
      return () => {
        existing.delete(listener)
        if (existing.size === 0) listeners.delete(sessionId)
      }
    },
    isCoordinator(sessionId) {
      return sessionId !== undefined && coordinatorIds.has(sessionId)
    },
    dispose() {
      disposed = true
      listeners.clear()
      coordinatorIds.clear()
      clearTimer(timer)
    },
  }
}
