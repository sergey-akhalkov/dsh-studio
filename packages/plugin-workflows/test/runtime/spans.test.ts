import { describe, expect, it } from 'vitest'
import { HandlerLatencyRecorder } from '../../src/host/runtime/spans.ts'

describe('HandlerLatencyRecorder', () => {
  it('measures only own synchronous work and flags hard-ceiling breaches', () => {
    let now = 100
    const recorder = new HandlerLatencyRecorder({ now: () => now, capacity: 2 })
    const seen: string[] = []
    recorder.subscribe((span) => seen.push(`${span.handler}:${String(span.exceeded)}`))
    const value = recorder.measure('agent/pre-step', () => {
      now = 101.5
      return 42
    })
    expect(value).toBe(42)
    recorder.record('agent/turn-stopping', 15.1)
    recorder.record('tools/result', 20)
    expect(recorder.spans()).toHaveLength(2)
    expect(recorder.exceededCount()).toBe(2)
    expect(recorder.spans()[0]?.handler).toBe('agent/turn-stopping')
    expect(recorder.spans()[0]?.exceeded).toBe(true)
    expect(seen).toEqual(['agent/pre-step:false', 'agent/turn-stopping:true', 'tools/result:true'])
  })
})
