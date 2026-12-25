import { describe, expect, it } from 'vitest'
import { reviewDisposition } from '../src/host/review.ts'
import { FINDINGS_REPAIR_GUIDANCE } from '../src/host/review-guidance.ts'

describe('repair handoff contract', () => {
  it('keeps FINDINGS in needs_repair and guides P1 conformance repair', () => {
    expect(
      reviewDisposition({
        settled: { verdict: 'FINDINGS', record: { verdict: 'FINDINGS' } },
      }),
    ).toBe('needs_repair')
    expect(
      reviewDisposition({
        settled: {
          verdict: 'ERROR',
          record: { verdict: 'ERROR', failureClass: 'invalid-output' },
        },
      }),
    ).toBe('review_error')
    expect(FINDINGS_REPAIR_GUIDANCE).toContain('at either severity')
    expect(FINDINGS_REPAIR_GUIDANCE).toContain('including P1 conformance gaps')
    expect(FINDINGS_REPAIR_GUIDANCE).toContain('defer only non-blocking P1 observations')
  })
})
