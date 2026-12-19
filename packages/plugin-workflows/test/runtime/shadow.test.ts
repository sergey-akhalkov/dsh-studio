import { describe, expect, it } from 'vitest'
import {
  compareShadowOutcomes,
  ShadowComparisonRecorder,
  type ShadowOutcome,
} from '../../src/host/runtime/shadow.ts'

const base: ShadowOutcome = {
  triggers: { 'definition:task-review': 'matched' },
  decisions: { 'gate:verify': 'ALLOW' },
  obligations: ['review:1', 'retro:1'],
}

describe('shadow differential observation', () => {
  it('treats reordered keys and duplicate obligations as parity', () => {
    const comparison = compareShadowOutcomes('evt-1', base, {
      triggers: { 'definition:task-review': 'matched' },
      decisions: { 'gate:verify': 'ALLOW' },
      obligations: ['retro:1', 'review:1', 'review:1'],
    })
    expect(comparison.equal).toBe(true)
    expect(comparison.differences).toEqual([])
  })

  it('reports trigger, decision and obligation differences without side effects', () => {
    const effects = 0
    const recorder = new ShadowComparisonRecorder({ capacity: 2 })
    recorder.observe('evt-1', base, base)
    const mismatch = recorder.observe('evt-2', base, {
      triggers: { 'definition:task-review': 'suppressed' },
      decisions: { 'gate:verify': 'PENDING' },
      obligations: ['review:1'],
    })
    expect(mismatch.equal).toBe(false)
    expect(mismatch.differences.map((entry) => `${entry.section}:${entry.key}`)).toEqual([
      'triggers:definition:task-review',
      'decisions:gate:verify',
      'obligations:retro:1',
    ])
    recorder.observe('evt-3', base, base)
    recorder.observe('evt-4', base, base)
    const report = recorder.report()
    expect(report.compared).toBe(2)
    expect(report.equal).toBe(2)
    expect(report.mismatched).toBe(0)
    expect(report.parity).toBe(1)
    expect(effects).toBe(0)
  })
})
