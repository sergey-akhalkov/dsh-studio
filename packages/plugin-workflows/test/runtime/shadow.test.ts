import { describe, expect, it } from 'vitest'
import {
  compareShadowOutcomes,
  normalizeShadowOutcome,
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

  it('keeps the recorder bounded for invalid capacities and freezes normalized comparisons', () => {
    const zero = new ShadowComparisonRecorder({ capacity: 0 })
    zero.observe('evt-1', base, base)
    zero.observe('evt-2', base, base)
    expect(zero.report().compared).toBe(1)

    const outcome = normalizeShadowOutcome(base)
    expect(Object.isFrozen(outcome)).toBe(true)
    expect(Object.isFrozen(outcome.triggers)).toBe(true)
    expect(Object.isFrozen(outcome.decisions)).toBe(true)
    expect(Object.isFrozen(outcome.obligations)).toBe(true)
    const comparison = compareShadowOutcomes('evt-3', base, base)
    expect(Object.isFrozen(comparison)).toBe(true)
    expect(Object.isFrozen(comparison.differences)).toBe(true)
    expect(Object.isFrozen(comparison.legacy)).toBe(true)
    expect(Object.isFrozen(comparison.runtime)).toBe(true)

    const fallback = new ShadowComparisonRecorder({ capacity: Number.NaN })
    for (let index = 0; index < 300; index += 1) fallback.observe(`evt-${index}`, base, base)
    expect(fallback.report().compared).toBe(256)
  })
})
