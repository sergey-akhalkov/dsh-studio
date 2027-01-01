import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquireOwner, OwnershipError } from '../../lib/ownership.js'

describe('openspec issues local coordinator ownership', () => {
  it('allows one live coordinator and advances the epoch on reacquisition', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const first = acquireOwner(dir, { ownerId: 'first' })
    expect(first.epoch).toBe(1)
    expect(() => acquireOwner(dir, { ownerId: 'second' })).toThrow(OwnershipError)
    first.assertCurrent()
    const old = first
    first.release()
    expect(() => old.assertCurrent()).toThrow(/stale|released/)
    const second = acquireOwner(dir, { ownerId: 'second' })
    expect(second.epoch).toBe(2)
    expect(() => old.assertCurrent()).toThrow(/stale|released/)
    second.release()
  })

  it('takes over a dead owner lock only after proving the process is gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const lock = join(dir, 'owner.lock')
    writeFileSync(
      lock,
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    expect(() =>
      acquireOwner(dir, { ownerId: 'live-check', pid: 100, isAlive: () => true }),
    ).toThrow(/coordinator/i)
    const leased = acquireOwner(dir, {
      ownerId: 'replacement',
      pid: 101,
      isAlive: (pid) => pid !== 424242,
    })
    expect(leased.epoch).toBe(5)
    leased.release()
  })

  it('rejects an async continuation after unload or replacement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const lease = acquireOwner(dir, { ownerId: 'first' })
    let committed = false
    const work = (async () => {
      await new Promise((r) => setTimeout(r, 10))
      await lease.guard(() => {
        committed = true
      })
    })()
    lease.release()
    await expect(work).rejects.toThrow(/stale|released|owner/)
    expect(committed).toBe(false)
  })
})
