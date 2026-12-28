/**
 * Host session access for the bound lead session and its remote views.
 *
 * Reads live session events when the session is loaded, falls back to the
 * session-query log for a cold stored session, and delivers prompts through
 * the session controller with a durable flush. Events are reduced to the
 * small `LeadSessionEvent` wire shape; no session transcript is replicated.
 */
import type { LeadSessionEvent, LeadSessionHost } from './lead.js'

/** Maximum events returned by one open or stream read. */
export const MAX_LEAD_SESSION_EVENTS = 200

interface SessionEventLike {
  readonly type?: unknown
  readonly seq?: unknown
  readonly time?: unknown
  readonly data?: unknown
}

interface LiveSessionLike {
  snapshotEvents(): readonly SessionEventLike[]
}

export interface LeadSessionHostSurfaces {
  readonly sessions?: {
    get(sessionId: string): unknown
    flush?(session: unknown): Promise<boolean>
  }
  readonly controller?: {
    prompt(
      request: {
        readonly requestId: string
        readonly sessionId: string
        readonly mode: 'queue'
        readonly content: readonly { readonly type: 'text'; readonly text: string }[]
      },
      signal: AbortSignal,
    ): Promise<unknown>
  }
  readonly sessionQuery?: {
    readSession(sessionId: string): Promise<{ readonly events?: readonly SessionEventLike[] }>
  }
}

function toLeadEvents(events: readonly SessionEventLike[]): LeadSessionEvent[] {
  const result: LeadSessionEvent[] = []
  for (const event of events) {
    if (typeof event !== 'object' || event === null) continue
    if (typeof event.seq !== 'number' || !Number.isFinite(event.seq)) continue
    result.push({
      seq: event.seq,
      kind: typeof event.type === 'string' ? event.type : 'event',
      payload: event.data,
    })
  }
  return result.sort((left, right) => left.seq - right.seq)
}

function liveSessionOf(value: unknown): LiveSessionLike | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'snapshotEvents' in value &&
    typeof (value as { snapshotEvents?: unknown }).snapshotEvents === 'function'
  ) {
    return value as LiveSessionLike
  }
  return undefined
}

/** Build the Host lead-session adapter over the narrow DSH session services. */
export function createLeadSessionHost(surfaces: LeadSessionHostSurfaces): LeadSessionHost {
  async function readEvents(sessionId: string): Promise<LeadSessionEvent[]> {
    const live = liveSessionOf(surfaces.sessions?.get(sessionId))
    if (live !== undefined) return toLeadEvents(live.snapshotEvents())
    if (surfaces.sessionQuery === undefined) {
      throw new Error('the session is not loaded on this machine')
    }
    const snapshot = await surfaces.sessionQuery.readSession(sessionId)
    return toLeadEvents(snapshot.events ?? [])
  }

  return {
    async open(sessionId) {
      const events = await readEvents(sessionId)
      return {
        history: events.slice(-MAX_LEAD_SESSION_EVENTS),
        pendingQuestions: [],
        pendingApprovals: [],
      }
    },
    async stream(sessionId, cursor = 0) {
      const events = (await readEvents(sessionId)).filter((event) => event.seq > cursor)
      const page = events.slice(0, MAX_LEAD_SESSION_EVENTS)
      const last = page.at(-1)
      return { events: page, cursor: last?.seq ?? cursor }
    },
    async prompt(sessionId, text, requestId) {
      if (surfaces.controller === undefined || surfaces.sessions === undefined) {
        return {
          delivered: false,
          requestId,
          outcome: 'the session service is not ready',
        }
      }
      try {
        await surfaces.controller.prompt(
          {
            requestId,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text }],
          },
          AbortSignal.timeout(170_000),
        )
      } catch (error) {
        return {
          delivered: false,
          requestId,
          outcome: error instanceof Error ? error.message : 'prompt delivery failed',
        }
      }
      const session = surfaces.sessions.get(sessionId)
      if (session === undefined) {
        return { delivered: false, requestId, outcome: 'the session is not live after delivery' }
      }
      if (surfaces.sessions.flush !== undefined) {
        let flushed = false
        try {
          flushed = await surfaces.sessions.flush(session)
        } catch {
          flushed = false
        }
        if (!flushed) {
          return { delivered: false, requestId, outcome: 'the session flush did not commit' }
        }
      }
      return { delivered: true, requestId }
    },
  }
}
