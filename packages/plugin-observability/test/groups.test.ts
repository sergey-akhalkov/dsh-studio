import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import {
  buildFailureGroups,
  classifyFailures,
  FAILURE_TRACE_LIMIT,
  failureOwner,
} from '../src/host/groups.ts'
import { extractRecords, type TraceRecord } from '../src/host/records.ts'
import { configuredArgumentFields, parseRows, type Row } from '../src/host/rows.ts'

const NOW = new Date(2026, 9, 31, 12, 30).getTime()
const MINUTE = 60_000

let seq = 0

function event(type: string, data: Record<string, unknown>, time: number): SessionEvent {
  seq += 1
  return { type, seq, time, data } as unknown as SessionEvent
}

function call(callId: string, name: string, time: number, arguments_: string = '{}'): SessionEvent {
  return event('tool/call', { turn: 1, step: 1, callId, name, arguments: arguments_ }, time)
}

function failed(
  callId: string,
  time: number,
  options: {
    readonly name?: string
    readonly code?: string
    readonly text?: string
  } = {},
): SessionEvent {
  return event(
    'tool/result',
    {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        id: `m-${callId}`,
        content: options.text === undefined ? [] : [{ type: 'text', text: options.text }],
        source: { kind: 'tool', callId },
        toolCallId: callId,
        isError: true,
      },
      error: { name: options.name ?? 'ToolError', code: options.code ?? 'E_X' },
    },
    time,
  )
}

function completed(turn: number, time: number): SessionEvent {
  return event('turn/end', { turn, reason: { kind: 'completed' } }, time)
}

function recordSet(
  configured: readonly Row[],
  perSession: Record<string, SessionEvent[]>,
): TraceRecord[] {
  const fields = configuredArgumentFields(configured)
  return Object.entries(perSession).flatMap(([sessionId, events]) =>
    extractRecords(sessionId, events, 0, fields),
  )
}

function groupsOf(records: readonly TraceRecord[], configured: readonly Row[]) {
  const classified = classifyFailures(records, configured, () => true)
  return {
    classified,
    ...buildFailureGroups(classified, records),
  }
}

const workflows = parseRows({
  rows: [{ id: 'workflows', label: 'Workflows', kind: 'signal', match: [{ tool: 'workflows' }] }],
})

describe('failure grouping', () => {
  it('groups one error identity across two sessions and keeps the newest occurrence', () => {
    const records = recordSet(workflows, {
      'session-a': [call('a1', 'workflows', NOW - 10 * MINUTE), failed('a1', NOW - 9 * MINUTE)],
      'session-b': [
        event('turn/start', { turn: 1 }, NOW - 5 * MINUTE),
        call('b1', 'workflows', NOW - 4 * MINUTE),
        failed('b1', NOW - 3 * MINUTE),
        completed(1, NOW - 2 * MINUTE),
      ],
    })
    const { groups, totals } = groupsOf(records, workflows)
    expect(groups).toHaveLength(1)
    const group = groups[0]
    expect(group?.ownerId).toBe('workflows')
    expect(group?.ownerLabel).toBe('Workflows')
    expect(group?.events).toBe(2)
    expect(group?.sessions).toBe(2)
    expect(group?.recovered).toBe(1)
    expect(group?.latest.sessionId).toBe('session-b')
    expect(group?.latest.sessionTitle).toBeUndefined()
    expect(group?.sessionList.map((session) => session.sessionId)).toEqual([
      'session-b',
      'session-a',
    ])
    expect(totals).toEqual({
      groups: 1,
      sessions: 2,
      fullyRecovered: 0,
      unownedEvents: 0,
      unownedUnrecoveredEvents: 0,
      ownedSessions: 2,
      ownedEvents: 2,
    })
  })

  it('keeps distinct error identities, turn failures, and cuts apart without owners', () => {
    const records = recordSet(workflows, {
      'session-a': [
        call('a1', 'workflows', NOW - 10 * MINUTE),
        failed('a1', NOW - 9 * MINUTE, { code: 'E_ONE' }),
        call('a2', 'workflows', NOW - 8 * MINUTE),
        failed('a2', NOW - 7 * MINUTE, { code: 'E_TWO' }),
        event(
          'turn/end',
          {
            turn: 1,
            reason: { kind: 'error', error: { message: 'provider failed', code: 'E_LLM' } },
          },
          NOW - 6 * MINUTE,
        ),
        event('turn/end', { turn: 2, reason: { kind: 'max-tokens' } }, NOW - 5 * MINUTE),
      ],
    })
    const { groups, totals } = groupsOf(records, workflows)
    expect(groups).toHaveLength(4)
    expect(groups.every((group) => group.ownerId === undefined)).toBe(false)
    expect(groups.filter((group) => group.severity === 'tool failure')).toHaveLength(2)
    expect(groups.filter((group) => group.severity === 'turn failure')).toHaveLength(1)
    expect(groups.filter((group) => group.severity === 'turn cut')).toHaveLength(1)
    expect(
      groups
        .filter((group) => group.severity !== 'tool failure')
        .every((g) => g.ownerId === undefined),
    ).toBe(true)
    expect(totals.groups).toBe(4)
  })

  it('attributes an argument-scoped row only to the matching call', () => {
    const configured = parseRows({
      rows: [
        {
          id: 'workflows',
          label: 'Workflows',
          kind: 'signal',
          match: [{ tool: 'workflows', argument: { field: 'action', value: 'close' } }],
        },
      ],
    })
    const records = recordSet(configured, {
      'session-a': [
        call('a1', 'workflows', NOW - 6 * MINUTE, '{"action":"close"}'),
        failed('a1', NOW - 5 * MINUTE),
        call('a2', 'workflows', NOW - 4 * MINUTE, '{"action":"review"}'),
        failed('a2', NOW - 3 * MINUTE),
      ],
    })
    const { groups, totals } = groupsOf(records, configured)
    expect(groups).toHaveLength(2)
    expect(groups.filter((group) => group.ownerId === 'workflows')).toHaveLength(1)
    expect(totals.unownedEvents).toBe(1)
  })

  it('lets the first matching configured row own the failure exactly once', () => {
    const configured = parseRows({
      rows: [
        { id: 'winner', label: 'Winner', kind: 'signal', match: [{ tool: 'edit' }] },
        { id: 'second', label: 'Second', kind: 'signal', match: [{ tool: 'edit' }] },
      ],
    })
    const records = recordSet(configured, {
      'session-a': [call('a1', 'edit', NOW - 3 * MINUTE), failed('a1', NOW - 2 * MINUTE)],
    })
    const { groups } = groupsOf(records, configured)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.ownerId).toBe('winner')
    const toolFailure = records.find(
      (record) => record.eventType === 'tool/result' && record.failed === true,
    )
    expect(toolFailure && failureOwner(toolFailure, configured)?.id).toBe('winner')
  })

  it('gives a turn failure and a cut no plugin owner', () => {
    const records = recordSet(workflows, {
      'session-a': [
        event('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'E_LLM' } } }, NOW),
        event('turn/end', { turn: 2, reason: { kind: 'interrupted' } }, NOW + 1),
      ],
    })
    for (const record of records) {
      expect(failureOwner(record, workflows)).toBeUndefined()
    }
    const { classified } = groupsOf(records, workflows)
    expect(classified.map((failure) => failure.severity)).toEqual(['turn failure', 'turn cut'])
    expect(classified.every((failure) => failure.ownerId === undefined)).toBe(true)
  })

  it('bounds the trace to eight events and never crosses a session boundary', () => {
    const sessionEvents: SessionEvent[] = []
    for (let index = 0; index < 12; index += 1) {
      sessionEvents.push(
        event('step/start', { turn: 1, step: index + 1 }, NOW - (20 - index) * MINUTE),
      )
    }
    sessionEvents.push(call('a1', 'workflows', NOW - 5 * MINUTE))
    sessionEvents.push(failed('a1', NOW - 4 * MINUTE, { text: 'the failure message' }))
    const records = recordSet(workflows, {
      'session-a': sessionEvents,
      'session-b': [
        call('b1', 'workflows', NOW - 3 * MINUTE),
        failed('b1', NOW - 2 * MINUTE, { code: 'E_BOUNDARY' }),
      ],
    })
    const { groups } = groupsOf(records, workflows)
    expect(groups).toHaveLength(2)
    const longTrace = groups.find((group) => group.latest.sessionId === 'session-a')
    expect(longTrace?.latest.trace).toHaveLength(FAILURE_TRACE_LIMIT)
    expect(longTrace?.latest.trace.some((entry) => entry.failed === true)).toBe(true)
    const boundary = groups.find((group) => group.latest.sessionId === 'session-b')
    // The failure's session holds two records; none of session-a's steps merge in.
    expect(boundary?.latest.trace).toHaveLength(2)
    expect(boundary?.latest.trace.map((entry) => entry.eventType)).toEqual([
      'tool/call',
      'tool/result',
    ])
    expect(boundary?.latest.trace.some((entry) => entry.eventType === 'step/start')).toBe(false)
    // The trace repeats metadata only; the message lives on the occurrence, not in it.
    expect(longTrace?.latest.message).toBe('the failure message')
    expect(JSON.stringify(longTrace?.latest.trace)).not.toContain('the failure message')
  })

  it('keeps tools without a recorded error identity apart', () => {
    const bare = (callId: string, time: number): SessionEvent =>
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            id: `m-${callId}`,
            content: [],
            source: { kind: 'tool', callId },
            toolCallId: callId,
            isError: true,
          },
        },
        time,
      )
    const records = recordSet(workflows, {
      'session-a': [
        call('r1', 'read', NOW - 6 * MINUTE),
        bare('r1', NOW - 5 * MINUTE),
        call('e1', 'edit', NOW - 4 * MINUTE),
        bare('e1', NOW - 3 * MINUTE),
      ],
    })
    const { groups } = groupsOf(records, workflows)
    expect(groups).toHaveLength(2)
    expect(groups.map((group) => group.latest.tool).sort()).toEqual(['edit', 'read'])
    expect(groups.every((group) => group.events === 1)).toBe(true)
  })

  it('marks the selected cut event even after a tool failure', () => {
    const records = recordSet(workflows, {
      'session-a': [
        call('a1', 'edit', NOW - 5 * MINUTE),
        failed('a1', NOW - 4 * MINUTE, { text: 'the tool failed' }),
        event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } }, NOW - 3 * MINUTE),
      ],
    })
    const { groups } = groupsOf(records, workflows)
    const cut = groups.find((group) => group.severity === 'turn cut')
    expect(cut?.latest.turnEnd).toBe('max-tokens')
    const trace = cut?.latest.trace ?? []
    const cutEvent = trace.find((entry) => entry.eventType === 'turn/end')
    expect(cutEvent?.failed).toBe(true)
    expect(cutEvent?.outcome).toBe('failed')
    // The earlier tool failure belongs to another group: it is not the selected
    // marker here, but its recorded outcome stays failed.
    const toolFailure = trace.find((entry) => entry.eventType === 'tool/result')
    expect(toolFailure?.failed).toBeUndefined()
    expect(toolFailure?.outcome).toBe('failed')
    expect(trace.filter((entry) => entry.failed === true)).toHaveLength(1)
  })

  it('reports whole-window unowned and owned totals with cuts kept apart', () => {
    const records = recordSet(workflows, {
      'session-a': [
        call('a1', 'edit', NOW - 6 * MINUTE),
        failed('a1', NOW - 5 * MINUTE),
        call('w1', 'workflows', NOW - 4 * MINUTE),
        failed('w1', NOW - 3 * MINUTE),
        event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } }, NOW - 2 * MINUTE),
      ],
      'session-b': [call('w2', 'workflows', NOW - MINUTE), failed('w2', NOW - 30_000)],
    })
    const { totals } = groupsOf(records, workflows)
    expect(totals.groups).toBe(3)
    // The cut is a group but never an unowned error.
    expect(totals.unownedEvents).toBe(1)
    expect(totals.unownedUnrecoveredEvents).toBe(1)
    expect(totals.ownedEvents).toBe(2)
    expect(totals.ownedSessions).toBe(2)
  })

  it('keeps the occurrence strip bounded and ordered', () => {
    const count = 70
    const events: SessionEvent[] = [event('turn/start', { turn: 1 }, NOW - 80 * MINUTE)]
    for (let index = 0; index < count; index += 1) {
      const callId = `c${String(index)}`
      const time = NOW - (70 - index) * 1000
      events.push(call(callId, 'workflows', time))
      events.push(failed(callId, time + 1))
    }
    const records = recordSet(workflows, { 'session-a': events })
    const { groups } = groupsOf(records, workflows)
    const group = groups[0]
    expect(group?.events).toBe(count)
    expect(group?.recent).toHaveLength(60)
    expect(group?.recent[0]).toBeLessThan(group?.recent[59] ?? 0)
  })
})

describe('failure group bounds', () => {
  it('keeps whole-window totals when the rendered list is bounded', () => {
    const records = recordSet(workflows, {
      'session-a': [
        call('a1', 'workflows', NOW - 6 * MINUTE),
        failed('a1', NOW - 5 * MINUTE, { code: 'E_ONE' }),
        call('a2', 'workflows', NOW - 4 * MINUTE),
        failed('a2', NOW - 3 * MINUTE, { code: 'E_TWO' }),
        call('a3', 'workflows', NOW - 2 * MINUTE),
        failed('a3', NOW - MINUTE, { code: 'E_THREE' }),
      ],
    })
    const classified = classifyFailures(records, workflows, () => true)
    const { groups, totals } = buildFailureGroups(classified, records, { limit: 1 })
    expect(groups).toHaveLength(1)
    expect(totals.groups).toBe(3)
  })
})
