import { describe, expect, it } from 'vitest'
import { Journal } from '../../src/host/journal.ts'

describe('design-return journal regressions', () => {
  it('restores the fitting tool subject after shrinking with all evaluations retained', () => {
    const journal = new Journal()
    const triggers = Array.from({ length: 42 }, (_, index) => ({
      id: `definition:workflow-${String(index)}-${'x'.repeat(17)}`,
      matched: false,
      reason: 'event-mismatch',
    }))
    const { record } = journal.record({
      at: 1_762_500_000_000,
      session: '00000000-0000-4000-8000-000000000000',
      turn: 2,
      kind: 'tools/result',
      subject: 'read',
      callId: 'call-00000000-0000-4000-8000-000000000001',
      ok: true,
      summary: 'read ok; output omitted',
      bytes: 12,
      truncated: false,
      triggers,
    })
    expect(record.subject).toBe('read')
    expect(record.summary).toBe('')
    expect(record.triggers).toHaveLength(42)
    expect(Buffer.byteLength(JSON.stringify(record), 'utf8')).toBeLessThanOrEqual(4096)
  })

  it('preserves repeated shared evaluation objects through redaction and aggregation', () => {
    const journal = new Journal()
    const shared = { id: 'definition:retro', matched: true, reason: 'would-fire' }
    const triggers = [
      ...Array.from({ length: 5 }, () => shared),
      { id: 'definition:retro', matched: false, reason: 'filter-mismatch' },
      { id: 'definition:retro', matched: false, reason: 'filter-mismatch' },
      ...Array.from({ length: 35 }, (_, index) => ({
        id: `definition:flow-${String(index)}-${'x'.repeat(48)}`,
        matched: false,
        reason: 'event-mismatch',
      })),
    ]
    const { record } = journal.record({
      at: 1,
      session: 's1',
      kind: 'fs.change',
      subject: 'x',
      summary: 'x',
      bytes: 1,
      truncated: false,
      triggers,
    })
    const retro = (record.triggers ?? []).filter(
      (entry) => typeof entry === 'object' && entry.id === 'definition:retro',
    ) as Array<{ id: string; matched: boolean; reason: string; count?: number }>
    expect(
      retro.some((entry) => entry.matched && entry.reason === 'would-fire' && entry.count === 5),
    ).toBe(true)
    expect(retro.some((entry) => !entry.matched && entry.reason === 'filter-mismatch')).toBe(true)
  })
})
