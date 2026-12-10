/**
 * The Session-ID lookup shared by the Host and the Client halves. Identity is
 * the Session ID alone: titles are display text, never an identity source, so
 * an ordinary root and a coordinator may share the same title.
 *
 * This module is browser-safe: no Node imports, no DSH imports, no I/O.
 */

/** Read-only Host route the Client polls for the current coordinator Session IDs. */
export const COORDINATOR_SESSIONS_PATH = '/api/coordinator/sessions'

/** Most Session IDs one batch read may name. */
export const MAX_LOOKUP_SESSIONS = 100

/** Exact title of coordinator `number` for a workspace display label. */
export function coordinatorTitle(workspaceLabel: string, number: number): string {
  return `Coordinator · ${workspaceLabel} · #${number}`
}

/** The batch read URL for the given Session IDs, deduplicated and bounded. */
export function coordinatorSessionsUrl(sessionIds: Iterable<string>): string {
  const ids: string[] = []
  for (const id of new Set(sessionIds)) {
    if (id === '') continue
    ids.push(id)
    if (ids.length === MAX_LOOKUP_SESSIONS) break
  }
  return `${COORDINATOR_SESSIONS_PATH}?sessions=${ids.map(encodeURIComponent).join(',')}`
}

/** The requested Session IDs the Host reports as current coordinators, in request order. */
export function coordinatorIdsFor(
  requested: Iterable<string>,
  coordinators: Iterable<string>,
): string[] {
  const known = new Set(coordinators)
  const matched: string[] = []
  for (const id of new Set(requested)) {
    if (id !== '' && known.has(id)) matched.push(id)
  }
  return matched
}

/** Whether one row's Session is a current coordinator; an absent row ID never matches. */
export function isCoordinatorId(
  coordinators: ReadonlySet<string>,
  sessionId: string | undefined,
): boolean {
  return sessionId !== undefined && coordinators.has(sessionId)
}

/** Decode the route's untrusted body; a malformed body reads as no coordinators. */
export function decodeCoordinatorIds(body: unknown): string[] {
  if (typeof body !== 'object' || body === null) return []
  const value = (body as { coordinators?: unknown }).coordinators
  if (!Array.isArray(value)) return []
  return value
    .filter((id): id is string => typeof id === 'string' && id !== '')
    .slice(0, MAX_LOOKUP_SESSIONS)
}
