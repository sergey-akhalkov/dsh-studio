import { describe, expect, it } from 'vitest'
import {
  COORDINATOR_SESSIONS_PATH,
  coordinatorIdsFor,
  coordinatorSessionsUrl,
  coordinatorTitle,
  decodeCoordinatorIds,
  isCoordinatorId,
  MAX_LOOKUP_SESSIONS,
} from '../src/host/session-lookup.ts'
import fixture from './fixtures/session-rows.json' with { type: 'json' }

/**
 * The frozen Session-ID lookup contract: Host route response and Client row
 * match agree, and identity never comes from a display title.
 */
describe('Session-ID coordinator lookup', () => {
  it('builds the exact coordinator title without an emoji prefix', () => {
    const title = coordinatorTitle('repo', 3)
    expect(title).toBe('Coordinator · repo · #3')
    expect(title.startsWith('Coordinator · ')).toBe(true)
    expect(/\p{Extended_Pictographic}/u.test(title)).toBe(false)
  })

  it('identifies the coordinator row by Session ID, not by its shared title', () => {
    const rows = fixture.rows
    const ordinary = rows.find((row) => row.id === 'ordinary-session')
    const coordinator = rows.find((row) => row.id === 'coordinator-session')
    expect(ordinary?.title).toBe(coordinator?.title)
    expect(
      coordinatorIdsFor(
        rows.map((row) => row.id),
        fixture.coordinators,
      ),
    ).toEqual(['coordinator-session'])
    const known = new Set(fixture.coordinators)
    expect(isCoordinatorId(known, ordinary?.id)).toBe(false)
    expect(isCoordinatorId(known, coordinator?.id)).toBe(true)
    expect(isCoordinatorId(known, undefined)).toBe(false)
  })

  it('batches, deduplicates, bounds, and encodes the read URL', () => {
    expect(coordinatorSessionsUrl(['a', 'a', '', 'b c'])).toBe(
      `${COORDINATOR_SESSIONS_PATH}?sessions=a,b%20c`,
    )
    const many = Array.from({ length: MAX_LOOKUP_SESSIONS + 5 }, (_, index) => `s${String(index)}`)
    const url = coordinatorSessionsUrl(many)
    expect(url.slice(url.indexOf('sessions=') + 'sessions='.length).split(',')).toHaveLength(
      MAX_LOOKUP_SESSIONS,
    )
  })

  it('decodes only a non-empty string coordinator list', () => {
    expect(decodeCoordinatorIds({ coordinators: ['a', '', 7, 'b'] })).toEqual(['a', 'b'])
    expect(decodeCoordinatorIds({ coordinators: 'a' })).toEqual([])
    expect(decodeCoordinatorIds(null)).toEqual([])
    expect(decodeCoordinatorIds({})).toEqual([])
  })
})
