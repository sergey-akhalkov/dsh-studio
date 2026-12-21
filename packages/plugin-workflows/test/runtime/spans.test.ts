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

  it('subtracts next() time from own work while preserving sync and async results', async () => {
    let now = 100
    const recorder = new HandlerLatencyRecorder({ now: () => now })
    const syncResult = recorder.measureWithNext(
      'tools/execute',
      () => {
        now += 3
        return 'next-sync'
      },
      (next) => {
        now += 2
        const value = next()
        now += 4
        return value
      },
    )
    expect(syncResult).toBe('next-sync')
    const asyncResult = await recorder.measureWithNext(
      'tools/pre-execute',
      async () => {
        now += 25
        return 'next-async'
      },
      async (next) => {
        now += 1
        const value = await next()
        now += 2
        return value
      },
    )
    expect(asyncResult).toBe('next-async')
    const [syncSpan, asyncSpan] = recorder.spans()
    expect(syncSpan).toMatchObject({
      handler: 'tools/execute',
      ownWorkMs: 6,
      excludedNextMs: 3,
      budgetMs: 10,
      exceeded: false,
    })
    expect(asyncSpan).toMatchObject({
      handler: 'tools/pre-execute',
      ownWorkMs: 3,
      excludedNextMs: 25,
      budgetMs: 10,
      exceeded: false,
    })
  })

  it('records explicitly marked guard suspension separately from own work and next', async () => {
    let now = 100
    const recorder = new HandlerLatencyRecorder({ now: () => now })
    const result = await recorder.measureWithNext(
      'tools/pre-execute',
      async () => {
        now += 5
        return 'next'
      },
      async (next) => {
        now += 2
        await recorder.excludeWait(async () => {
          now += 40
        })
        now += 3
        return await next()
      },
    )
    expect(result).toBe('next')
    expect(recorder.spans()[0]).toMatchObject({
      handler: 'tools/pre-execute',
      ownWorkMs: 5,
      excludedNextMs: 5,
      excludedGuardMs: 40,
      exceeded: false,
    })
  })

  it('still charges resumed work after guard suspension to the handler budget', async () => {
    let now = 100
    const recorder = new HandlerLatencyRecorder({ now: () => now })
    await recorder.measureWithNext(
      'tools/pre-execute',
      async () => {
        now += 20
        return 'next'
      },
      async (next) => {
        now += 1
        await recorder.excludeWait(async () => {
          now += 100
        })
        now += 11
        const value = await next()
        now += 3
        return value
      },
    )
    expect(recorder.spans()[0]).toMatchObject({
      handler: 'tools/pre-execute',
      ownWorkMs: 15,
      excludedNextMs: 20,
      excludedGuardMs: 100,
      exceeded: true,
    })
  })

  it('records exceeding async work, rejects unchanged, and contains throwing listeners', async () => {
    let now = 500
    const recorder = new HandlerLatencyRecorder({ now: () => now })
    recorder.subscribe(() => {
      throw new Error('metrics listener exploded')
    })
    const value = await recorder.measureAsync('workflows.mutation', async () => {
      now += 21
      return 'accepted'
    })
    expect(value).toBe('accepted')
    await expect(
      recorder.measureAsync('workflows.status', async () => {
        now += 16
        throw new Error('status failed')
      }),
    ).rejects.toThrow('status failed')
    expect(() =>
      recorder.measureWithNext(
        'tools/execute',
        () => 'unused',
        () => {
          throw new Error('sync handler failed')
        },
      ),
    ).toThrow('sync handler failed')
    const spans = recorder.spans()
    expect(spans.find((span) => span.handler === 'workflows.mutation')).toMatchObject({
      ownWorkMs: 21,
      exceeded: true,
    })
    expect(spans.find((span) => span.handler === 'workflows.status')).toMatchObject({
      ownWorkMs: 16,
      exceeded: true,
    })
    expect(spans.find((span) => span.handler === 'tools/execute')).toMatchObject({
      ownWorkMs: 0,
      excludedNextMs: 0,
      exceeded: false,
    })
  })
})
