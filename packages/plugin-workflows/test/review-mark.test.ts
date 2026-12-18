import { describe, expect, it } from 'vitest'
import {
  markEntry,
  openReviewEntries,
  reviewMarkView,
  sameEntries,
  sessionEntries,
} from '../src/client/review-mark-view.ts'
import { type LiveReviewEntry, REVIEW_DIAGNOSTIC_INTERVALS } from '../src/client/review-store.ts'

/**
 * The session-row review mark: a running review names its unit and attempt, a
 * waiting one keeps the spinner off, and an unchanged batch never re-renders.
 */

const COPY: Record<string, string> = {
  'mark.live': 'Review running',
  'mark.waiting': 'Waiting for review',
  'mark.running': 'running',
  'mark.attempt': 'attempt',
  'mark.waitingTooltip': 'Waiting for the live review run',
}

const t = (key: string): string => COPY[key] ?? key

function entry(overrides: Partial<LiveReviewEntry> = {}): LiveReviewEntry {
  return {
    session: 'session-a',
    change: 'show-review-status',
    definition: 'task-review',
    unit: 'tasks',
    label: '1. Lane',
    state: 'live',
    attempt: 1,
    since: '2026-11-19T10:00:00.000Z',
    ...overrides,
  }
}

describe('session review mark', () => {
  it('names a running review unit and its attempt', () => {
    expect(
      reviewMarkView(entry({ definition: 'spec-review', unit: 'spec', attempt: 2 }), t),
    ).toEqual({
      label: 'Review running: spec',
      tooltip: 'spec-review running - attempt 2',
      waiting: false,
    })
  })

  it('treats a starting review like a running one', () => {
    expect(reviewMarkView(entry({ state: 'starting', attempt: 1 }), t).waiting).toBe(false)
  })

  it('keeps the spinner off for a waiting review', () => {
    expect(reviewMarkView(entry({ state: 'waiting' }), t)).toEqual({
      label: 'Waiting for review: tasks',
      tooltip: 'Waiting for the live review run',
      waiting: true,
    })
  })

  it('suppresses a re-render for an unchanged batch', () => {
    expect(sameEntries([entry()], [entry()])).toBe(true)
    expect(sameEntries([entry()], [entry({ attempt: 2 })])).toBe(false)
    expect(sameEntries([entry()], [])).toBe(false)
    expect(sameEntries([], [entry()])).toBe(false)
  })

  it('ends the live mark for an expired entry and compares its expiry fields', () => {
    const expired = entry({ expired: true, ageMs: 2000, expiryReason: 'no active executor' })
    expect(openReviewEntries([expired])).toEqual([])
    expect(markEntry([expired])).toBeUndefined()
    expect(sameEntries([entry()], [expired])).toBe(false)
    expect(sameEntries([expired], [{ ...expired }])).toBe(true)
  })

  it('refreshes a settled row when diagnostics appear and when they are withdrawn', () => {
    const settled = {
      ...entry(),
      state: 'settled' as const,
      title: 'Task review',
      verdict: 'PASS' as const,
      findings: 0,
      classes: [],
      settledAt: '2026-11-19T10:01:00.000Z',
    }
    const measured = {
      ...settled,
      reviewMode: 'live' as const,
      fallbackReason: 'unmerged-index' as const,
      durations: { postVerdictCompletion: 6_000, totalCycle: 7_000 },
    }
    expect(sameEntries([settled], [measured])).toBe(false)
    expect(sameEntries([measured], [settled])).toBe(false)
    expect(sameEntries([measured], [{ ...measured }])).toBe(true)
    expect(sameEntries([settled], [{ ...settled, reviewMode: 'snapshot' as const }])).toBe(false)
    expect(sameEntries([settled], [{ ...settled, reviewMode: 'live' as const }])).toBe(false)
    expect(
      sameEntries([settled], [{ ...settled, reviewMode: 'live', fallbackReason: 'tree' }]),
    ).toBe(false)
    for (const interval of REVIEW_DIAGNOSTIC_INTERVALS) {
      expect(
        sameEntries(
          [settled],
          [{ ...settled, reviewMode: 'live', durations: { [interval]: 1, totalCycle: 7_000 } }],
        ),
        interval,
      ).toBe(false)
    }
  })

  it('scopes a retained batch to its session, so a switch never shows the old count', () => {
    const state = { session: 'session-a', entries: [entry()] }
    expect(sessionEntries(state, 'session-a')).toEqual([entry()])
    // Switching to a session whose next read failed shows nothing, never A's batch.
    expect(sessionEntries(state, 'session-b')).toEqual([])
    expect(sessionEntries(state, undefined)).toEqual([])
    expect(sessionEntries(undefined, 'session-a')).toEqual([])
  })

  it('keeps a settled-only session sidebar-free', () => {
    const settled = {
      ...entry(),
      state: 'settled',
      title: 'Task review',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      settledAt: '2026-11-19T10:01:00.000Z',
    } as const
    expect(openReviewEntries([settled])).toEqual([])
    // The header feed still sees it; only the live sidebar mark filters it out.
    expect(openReviewEntries([entry(), settled])).toEqual([entry()])
  })

  it('leaves an idle session mark-free for a waiting review', () => {
    expect(markEntry([entry({ state: 'waiting' })])).toBeUndefined()
    const running = entry({ state: 'live', runId: 'run-live' })
    expect(markEntry([entry({ state: 'waiting' }), running])).toBe(running)
    expect(markEntry([entry({ state: 'starting' })])?.state).toBe('starting')
  })
})
