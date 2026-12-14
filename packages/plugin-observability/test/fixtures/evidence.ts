import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {
  SessionEventRecord,
  SessionLogSnapshot,
  SessionRecord,
} from '@deepseek-ai/dsh-session-query'
import type { SessionQueryService } from '../../src/host/reader.ts'

/** The fixture clock: one scheduled UTC occurrence, 03:00 on 2026-12-14. */
export const INSTANT = Date.UTC(2026, 11, 14, 3, 0, 0)

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

/** The main project root every project fixture records. */
export const PROJECT = '/work/project'

let seq = 0

function event(type: string, data: Record<string, unknown>, time: number): SessionEvent {
  seq += 1
  return { type, seq, time, data } as unknown as SessionEvent
}

export function human(time: number, kind = 'user'): SessionEvent {
  return event('user/message', { role: 'user', content: [], source: { kind } }, time)
}

export function step(turn: number, at: number, duration = MINUTE): SessionEvent[] {
  return [
    event('step/start', { turn, step: 1 }, at),
    event('step/end', { turn, step: 1 }, at + duration),
  ]
}

export function call(callId: string, name: string, at: number, turn = 1): SessionEvent {
  return event('tool/call', { turn, step: 1, callId, name, arguments: '{}' }, at)
}

export function result(callId: string, at: number, turn = 1): SessionEvent {
  return event(
    'tool/result',
    { turn, step: 1, message: { role: 'tool', content: [], source: { kind: 'tool', callId } } },
    at,
  )
}

export function closer(kind: string, at: number, turn = 1): SessionEvent {
  return event('turn/end', { turn, reason: { kind } }, at)
}

/** One assistant message carrying recorded usage for the given step. */
export function assistantMessage(
  at: number,
  total: number,
  turn = 1,
  stepNumber = 1,
): SessionEvent {
  return event(
    'assistant/message',
    {
      turn,
      step: stepNumber,
      content: [],
      usage: {
        inputTokens: total,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: total,
      },
    },
    at,
  )
}

/** One synthetic session: its listing header and the event log it owns. */
export interface FixtureSession {
  readonly id: string
  readonly cwd: string | undefined
  readonly parent?: string
  readonly createdAt: number
  readonly events: readonly SessionEvent[]
  /** The fork seed's copied prefix length; those events belong to the parent. */
  readonly inheritedEventCount?: number
}

export interface SessionOptions {
  readonly parent?: string
  readonly cwd?: string | undefined
  readonly createdAt?: number
  readonly inheritedEventCount?: number
}

export function session(
  id: string,
  events: readonly SessionEvent[],
  options: SessionOptions = {},
): FixtureSession {
  return {
    id,
    cwd: 'cwd' in options ? options.cwd : PROJECT,
    createdAt: options.createdAt ?? INSTANT - DAY,
    events,
    ...(options.parent === undefined ? {} : { parent: options.parent }),
    ...(options.inheritedEventCount === undefined
      ? {}
      : { inheritedEventCount: options.inheritedEventCount }),
  }
}

function recordOf(fixture: FixtureSession): SessionRecord {
  return {
    header: {
      version: 4,
      id: fixture.id as unknown as SessionId,
      createdAt: fixture.createdAt,
      ...(fixture.cwd === undefined ? {} : { cwd: fixture.cwd }),
      ...(fixture.parent === undefined
        ? {}
        : { parentSession: fixture.parent as unknown as SessionId }),
      isSeeded: fixture.parent !== undefined,
    },
    live: false,
    persisted: true,
  } as SessionRecord
}

function snapshotOf(fixture: FixtureSession): SessionLogSnapshot {
  return {
    session: recordOf(fixture).header,
    inheritedEventCount: (fixture.inheritedEventCount ??
      0) as SessionLogSnapshot['inheritedEventCount'],
    events: [...fixture.events],
  } as unknown as SessionLogSnapshot
}

/** An in-memory session query that records which populations were opened. */
export class FixtureQuery implements SessionQueryService {
  /** Sessions whose event index was opened, in call order. */
  readonly eventsReads: string[] = []
  readonly snapshotReads: string[] = []
  private readonly fixtures: ReadonlyMap<string, FixtureSession>

  constructor(fixtures: readonly FixtureSession[]) {
    this.fixtures = new Map(fixtures.map((fixture) => [fixture.id, fixture]))
  }

  async listSessions(): Promise<SessionRecord[]> {
    return [...this.fixtures.values()].map(recordOf)
  }

  async listEvents(sessionId: SessionId): Promise<SessionEventRecord[]> {
    const id = String(sessionId)
    this.eventsReads.push(id)
    const fixture = this.fixtures.get(id)
    return (fixture?.events ?? []).map((value) => ({
      sessionId,
      seq: value.seq,
      type: value.type,
      time: value.time,
      surface: 'log-only',
    })) as unknown as SessionEventRecord[]
  }

  async readSession(sessionId: SessionId): Promise<SessionLogSnapshot> {
    const id = String(sessionId)
    this.snapshotReads.push(id)
    const fixture = this.fixtures.get(id)
    if (fixture === undefined) throw new Error(`missing session ${id}`)
    return snapshotOf(fixture)
  }
}

/** The nested-tool fixture: a tool call inside a step, sharing its interval. */
export function nestedToolSession(at: number): FixtureSession {
  return session('nested', [
    human(at),
    ...step(1, at, 10 * MINUTE),
    call('read-1', 'read', at + 2 * MINUTE),
    result('read-1', at + 5 * MINUTE),
    closer('completed', at + 12 * MINUTE),
  ])
}

/** The parallel-children fixture: two concurrent children inside one parent episode. */
export function parallelChildren(at: number): FixtureSession[] {
  const parent = session('parent', [
    human(at),
    call('delegate-1', 'delegate', at),
    ...step(1, at, 30 * MINUTE),
    result('delegate-1', at + 30 * MINUTE),
    closer('completed', at + 30 * MINUTE),
  ])
  const first = session(
    'child-a',
    [...step(1, at + 5 * MINUTE, 10 * MINUTE), closer('completed', at + 15 * MINUTE)],
    { parent: 'parent' },
  )
  const second = session(
    'child-b',
    [...step(1, at + 8 * MINUTE, 10 * MINUTE), closer('completed', at + 18 * MINUTE)],
    { parent: 'parent' },
  )
  return [parent, first, second]
}

/** The midnight fixture: one step from 23:50 to 00:10 local time. */
export function midnightSession(): { readonly query: FixtureQuery; readonly midnight: number } {
  const midnight = new Date(2026, 11, 13, 0, 0, 0, 0).getTime()
  return {
    query: new FixtureQuery([
      session('midnight', [
        human(midnight - 10 * MINUTE),
        ...step(1, midnight - 10 * MINUTE, 20 * MINUTE),
        closer('completed', midnight + 10 * MINUTE),
      ]),
    ]),
    midnight,
  }
}

/** The unlinked-child fixture: a child whose recorded parent is not in the corpus. */
export function unlinkedChild(at: number): FixtureQuery {
  const owner = session('owner', [human(at), ...step(1, at), closer('completed', at + 2 * MINUTE)])
  const orphan = session(
    'orphan',
    [...step(2, at + 10 * MINUTE), closer('completed', at + 11 * MINUTE, 2)],
    { parent: 'missing' },
  )
  return new FixtureQuery([owner, orphan])
}

/** The empty-sample fixture: a project session whose work predates every window. */
export function emptySample(): FixtureQuery {
  return new FixtureQuery([
    session('old', [human(INSTANT - 10 * DAY), ...step(1, INSTANT - 10 * DAY)]),
  ])
}
