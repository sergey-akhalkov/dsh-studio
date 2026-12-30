import { describe, expect, it } from 'vitest'
import {
  buildTiming,
  isExpectedOccurrence,
  nextOccurrence,
  occurrencesUpTo,
  scheduleRevision,
} from '../../src/host/schedule-rule.ts'

function iso(date: Date): string {
  return date.toISOString()
}

describe('Dependencies schedule rule', () => {
  it('builds weekly, biweekly, and monthly Schedule timing at Monday 09:00 local', () => {
    const weekly = buildTiming('weekly', 'Europe/Moscow', '2027-01-04T06:00:00.000Z')
    expect(weekly).toEqual({
      kind: 'weekly',
      weekly: { weekdays: [1], time: '09:00:00', time_zone: 'Europe/Moscow' },
    })

    const biweekly = buildTiming('biweekly', 'Europe/Moscow', '2027-01-04T06:00:00.000Z')
    expect(biweekly).toEqual({
      kind: 'rrule',
      rrule: 'DTSTART;TZID=Europe/Moscow:20270104T090000\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO',
    })

    const monthly = buildTiming('monthly', 'UTC', '2027-01-04T09:00:00.000Z')
    expect(monthly).toEqual({
      kind: 'rrule',
      rrule: 'DTSTART;TZID=UTC:20270104T090000\nRRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1',
    })
  })

  it('computes the first future Monday 09:00 occurrence', () => {
    const after = new Date('2026-12-30T10:00:00.000Z')
    expect(iso(nextOccurrence('weekly', 'UTC', undefined, after))).toBe('2027-01-04T09:00:00.000Z')
    expect(iso(nextOccurrence('weekly', 'Europe/Moscow', undefined, after))).toBe(
      '2027-01-04T06:00:00.000Z',
    )
    expect(iso(nextOccurrence('weekly', 'Asia/Tokyo', undefined, after))).toBe(
      '2027-01-04T00:00:00.000Z',
    )
    expect(
      iso(nextOccurrence('weekly', 'UTC', undefined, new Date('2027-01-04T08:59:59.000Z'))),
    ).toBe('2027-01-04T09:00:00.000Z')
    expect(
      iso(nextOccurrence('weekly', 'UTC', undefined, new Date('2027-01-04T09:00:00.000Z'))),
    ).toBe('2027-01-11T09:00:00.000Z')
  })

  it('computes anchored biweekly and weekly occurrences', () => {
    const anchor = '2026-12-28T09:00:00.000Z'
    expect(
      iso(nextOccurrence('biweekly', 'UTC', anchor, new Date('2027-01-02T00:00:00.000Z'))),
    ).toBe('2027-01-11T09:00:00.000Z')
    expect(iso(nextOccurrence('weekly', 'UTC', anchor, new Date('2027-01-02T00:00:00.000Z')))).toBe(
      '2027-01-04T09:00:00.000Z',
    )
    expect(
      iso(nextOccurrence('biweekly', 'UTC', anchor, new Date('2027-01-11T09:00:00.000Z'))),
    ).toBe('2027-01-25T09:00:00.000Z')
  })

  it('computes monthly first-Monday occurrences and handles month rollover', () => {
    expect(
      iso(nextOccurrence('monthly', 'UTC', undefined, new Date('2027-01-05T10:00:00.000Z'))),
    ).toBe('2027-02-01T09:00:00.000Z')
    expect(
      iso(nextOccurrence('monthly', 'UTC', undefined, new Date('2027-01-04T08:00:00.000Z'))),
    ).toBe('2027-01-04T09:00:00.000Z')

    const anchor = '2026-12-07T09:00:00.000Z'
    expect(
      iso(nextOccurrence('monthly', 'UTC', anchor, new Date('2026-12-07T09:00:00.000Z'))),
    ).toBe('2027-01-04T09:00:00.000Z')
    expect(
      iso(nextOccurrence('monthly', 'UTC', anchor, new Date('2027-01-04T09:00:00.000Z'))),
    ).toBe('2027-02-01T09:00:00.000Z')
  })

  it('keeps Monday 09:00 local across a DST transition', () => {
    const anchor = '2026-03-02T08:00:00.000Z'
    const occurrences = occurrencesUpTo(
      'weekly',
      'Europe/Berlin',
      anchor,
      new Date('2026-04-06T12:00:00.000Z'),
    ).map(iso)
    expect(occurrences).toEqual([
      '2026-03-02T08:00:00.000Z',
      '2026-03-09T08:00:00.000Z',
      '2026-03-16T08:00:00.000Z',
      '2026-03-23T08:00:00.000Z',
      '2026-03-30T07:00:00.000Z',
      '2026-04-06T07:00:00.000Z',
    ])
    expect(
      isExpectedOccurrence('weekly', 'Europe/Berlin', anchor, '2026-03-30T07:00:00.000Z'),
    ).toBe(true)
    expect(
      isExpectedOccurrence('weekly', 'Europe/Berlin', anchor, '2026-03-30T08:00:00.000Z'),
    ).toBe(false)
  })

  it('keeps monthly first Monday 09:00 local across a DST transition', () => {
    const anchor = '2026-03-02T14:00:00.000Z'
    const occurrences = occurrencesUpTo(
      'monthly',
      'America/New_York',
      anchor,
      new Date('2026-04-30T00:00:00.000Z'),
    ).map(iso)
    expect(occurrences).toEqual(['2026-03-02T14:00:00.000Z', '2026-04-06T13:00:00.000Z'])
    expect(
      isExpectedOccurrence('monthly', 'America/New_York', anchor, '2026-04-06T13:00:00.000Z'),
    ).toBe(true)
    expect(
      isExpectedOccurrence('monthly', 'America/New_York', anchor, '2026-04-06T14:00:00.000Z'),
    ).toBe(false)
  })

  it('only returns the latest bounded occurrences up to now and never before anchor', () => {
    expect(
      occurrencesUpTo(
        'weekly',
        'UTC',
        '2026-12-28T09:00:00.000Z',
        new Date('2026-12-28T08:59:59.000Z'),
      ),
    ).toEqual([])
    const anchor = '2026-01-05T09:00:00.000Z'
    const occurrences = occurrencesUpTo(
      'weekly',
      'UTC',
      anchor,
      new Date('2026-12-31T00:00:00.000Z'),
    )
    expect(occurrences).toHaveLength(32)
    expect(occurrences.every((date) => date.getTime() >= Date.parse(anchor))).toBe(true)
    expect(
      occurrences.every((date) => date.getTime() <= Date.parse('2026-12-31T00:00:00.000Z')),
    ).toBe(true)
    expect(iso(occurrences[occurrences.length - 1] as Date)).toBe('2026-12-28T09:00:00.000Z')
  })

  it('validates expected occurrences against frequency parity and first Monday', () => {
    expect(
      isExpectedOccurrence('weekly', 'UTC', '2026-12-28T09:00:00.000Z', '2027-01-04T09:00:00.000Z'),
    ).toBe(true)
    expect(
      isExpectedOccurrence('weekly', 'UTC', '2026-12-28T09:00:00.000Z', '2027-01-04T10:00:00.000Z'),
    ).toBe(false)
    expect(
      isExpectedOccurrence('weekly', 'UTC', '2026-12-28T09:00:00.000Z', '2027-01-05T09:00:00.000Z'),
    ).toBe(false)
    expect(
      isExpectedOccurrence(
        'biweekly',
        'UTC',
        '2026-12-28T09:00:00.000Z',
        '2027-01-04T09:00:00.000Z',
      ),
    ).toBe(false)
    expect(
      isExpectedOccurrence(
        'biweekly',
        'UTC',
        '2026-12-28T09:00:00.000Z',
        '2027-01-11T09:00:00.000Z',
      ),
    ).toBe(true)
    expect(
      isExpectedOccurrence(
        'monthly',
        'UTC',
        '2026-12-07T09:00:00.000Z',
        '2027-01-11T09:00:00.000Z',
      ),
    ).toBe(false)
    expect(
      isExpectedOccurrence(
        'monthly',
        'UTC',
        '2026-12-07T09:00:00.000Z',
        '2027-01-04T09:00:00.000Z',
      ),
    ).toBe(true)
    expect(
      isExpectedOccurrence('weekly', 'UTC', '2026-12-28T09:00:00.000Z', '2026-12-21T09:00:00.000Z'),
    ).toBe(false)
    expect(isExpectedOccurrence('weekly', 'UTC', '2026-12-28T09:00:00.000Z', 'not-a-date')).toBe(
      false,
    )
  })

  it('derives a stable schedule revision from frequency, time zone, and anchor', () => {
    const base = scheduleRevision('weekly', 'UTC', '2027-01-04T09:00:00.000Z')
    expect(base).toBe(scheduleRevision('weekly', 'UTC', '2027-01-04T09:00:00.000Z'))
    expect(base).not.toBe(scheduleRevision('biweekly', 'UTC', '2027-01-04T09:00:00.000Z'))
    expect(base).not.toBe(scheduleRevision('weekly', 'Europe/Moscow', '2027-01-04T09:00:00.000Z'))
    expect(base).not.toBe(scheduleRevision('weekly', 'UTC', '2027-01-11T09:00:00.000Z'))
  })
})
