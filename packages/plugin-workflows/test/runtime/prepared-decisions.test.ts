import { describe, expect, it } from 'vitest'
import { PreparedDecisionCache } from '../../src/host/handlers/prepared-decisions.ts'
import { Config } from '../../src/host/index.ts'

describe('prepared decision publication', () => {
  it('reports behind, preparing, ready, stale and behind across generations', () => {
    const cache = new PreparedDecisionCache<string>()
    const revision = { generation: 2, revision: 'rev-1' }
    expect(cache.lookup('close', revision)).toEqual({ status: 'behind' })
    expect(cache.begin('close', revision)).toBe(true)
    expect(cache.begin('close', revision)).toBe(false)
    expect(cache.lookup('close', revision)).toEqual({ status: 'preparing' })
    expect(cache.publish('close', revision, 'steer-1')).toBe(true)
    expect(cache.lookup('close', revision)).toEqual({ status: 'ready', value: 'steer-1' })
    cache.finish('close')
    expect(cache.lookup('close', { ...revision, revision: 'rev-2' })).toEqual({ status: 'stale' })
    expect(cache.lookup('close', { ...revision, generation: 3 })).toEqual({ status: 'behind' })
    expect(cache.lookup('close', { ...revision, generation: 1 })).toEqual({ status: 'stale' })
  })

  it('rejects an older generation publication and allows a reprepare after a stale lookup', () => {
    const cache = new PreparedDecisionCache<string>()
    const older = { generation: 1, revision: 'rev-1' }
    const newer = { generation: 2, revision: 'rev-2' }
    expect(cache.begin('pre', older)).toBe(true)
    cache.finish('pre')
    expect(cache.publish('pre', older, 'old')).toBe(true)
    expect(cache.publish('pre', newer, 'new')).toBe(true)
    expect(cache.publish('pre', older, 'stale-write')).toBe(false)
    expect(cache.lookup('pre', newer)).toEqual({ status: 'ready', value: 'new' })
    cache.delete('pre')
    expect(cache.lookup('pre', newer)).toEqual({ status: 'behind' })
  })

  it('bounds retained prepared decisions', () => {
    const cache = new PreparedDecisionCache<number>()
    for (let index = 0; index < 300; index += 1) {
      cache.publish(`key-${String(index)}`, { generation: 1, revision: 'rev' }, index)
    }
    expect(cache.lookup('key-0', { generation: 1, revision: 'rev' })).toEqual({ status: 'behind' })
    expect(cache.lookup('key-299', { generation: 1, revision: 'rev' })).toEqual({
      status: 'ready',
      value: 299,
    })
  })
})

describe('zeroLatencyPreparedHandlers feature flag', () => {
  it('defaults on and accepts an explicit rollback value', () => {
    expect(Config({}).zeroLatencyPreparedHandlers).toBe(true)
    expect(Config({ zeroLatencyPreparedHandlers: false }).zeroLatencyPreparedHandlers).toBe(false)
  })
})
