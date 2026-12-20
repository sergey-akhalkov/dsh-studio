import { describe, expect, it } from 'vitest'
import { SingleFlight } from '../../src/host/runtime/singleflight.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('SingleFlight', () => {
  it('joins concurrent consumers on one flight and evicts failures', async () => {
    const flight = new SingleFlight()
    const gate = deferred<number>()
    let calls = 0
    const work = async (): Promise<number> => {
      calls += 1
      return gate.promise
    }
    const first = flight.run('history:rev1', work)
    const second = flight.run('history:rev1', work)
    expect(flight.pending()).toBe(1)
    expect(flight.joinCount()).toBe(1)
    gate.resolve(7)
    expect(await Promise.all([first, second])).toEqual([7, 7])
    expect(calls).toBe(1)
    expect(flight.pending()).toBe(0)
    expect(flight.completedCount()).toBe(1)

    await expect(
      flight.run('history:rev2', async () => {
        throw new Error('bad revision')
      }),
    ).rejects.toThrow('bad revision')
    expect(flight.has('history:rev2')).toBe(false)
    expect(await flight.run('history:rev2', async () => 9)).toBe(9)
  })

  it('cancels only the shared worked flight being cancelled', async () => {
    const flight = new SingleFlight()
    let signal: AbortSignal | undefined
    const pending = flight.run('snapshot:key', async (incoming) => {
      signal = incoming
      await new Promise((resolve) => setTimeout(resolve, 30))
      return 'done'
    })
    await Promise.resolve()
    expect(flight.cancel('snapshot:key')).toBe(true)
    expect(signal?.aborted).toBe(true)
    expect(flight.cancel('missing')).toBe(false)
    expect(await pending).toBe('done')
  })
})
