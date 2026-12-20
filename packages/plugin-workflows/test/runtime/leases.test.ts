import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeLease } from '../../src/host/runtime/contracts.ts'
import { LeaseBusyError, LeaseFenceError, LeaseManager } from '../../src/host/runtime/leases.ts'

const directories: string[] = []

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-leases-'))
  directories.push(directory)
  return directory
}

async function mustAcquire(manager: LeaseManager, expectedEpoch?: number): Promise<RuntimeLease> {
  const lease = await manager.acquire(expectedEpoch)
  if (lease === undefined) throw new Error('expected lease acquisition')
  return lease
}

async function mustRenew(manager: LeaseManager, lease: RuntimeLease): Promise<RuntimeLease> {
  const renewed = await manager.renew(lease)
  if (renewed === undefined) throw new Error('expected lease renewal')
  return renewed
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

describe('RuntimeLease manager', () => {
  it('grants a single owner, renews, fences and releases it', async () => {
    let clock = 1000
    let revision = 'rev-1'
    const directory = await tempDir()
    const owner = new LeaseManager(directory, 'owner-a', {
      ttlMs: 100,
      now: () => clock,
      fence: () => revision,
    })
    const other = new LeaseManager(directory, 'owner-b', {
      ttlMs: 100,
      now: () => clock,
    })

    expect(await owner.read()).toBeUndefined()
    const lease = await mustAcquire(owner)
    expect(lease).toEqual({
      ownerId: 'owner-a',
      epoch: 1,
      expiresAt: 1100,
      storeRevision: 'rev-1',
    })
    expect(await owner.read()).toEqual(lease)
    expect(await owner.acquire()).toEqual(lease)
    expect(await other.acquire()).toBeUndefined()
    expect(await other.read()).toEqual(lease)
    expect(await owner.isCurrent(lease)).toBe(true)
    expect(await other.isCurrent(lease)).toBe(false)
    expect(await owner.verifyFence(lease)).toBe(true)

    clock = 1020
    revision = 'rev-2'
    expect(await owner.isCurrent(lease)).toBe(false)
    expect(await owner.verifyFence(lease)).toBe(false)
    let mutated = false
    await expect(
      owner.withFence(lease, () => {
        mutated = true
      }),
    ).rejects.toThrow(LeaseFenceError)
    expect(mutated).toBe(false)

    const renewed = await mustRenew(owner, lease)
    expect(renewed).toEqual({
      ownerId: 'owner-a',
      epoch: 1,
      expiresAt: 1120,
      storeRevision: 'rev-2',
    })
    expect(await owner.isCurrent(lease)).toBe(false)
    expect(await owner.isCurrent(renewed)).toBe(true)
    expect(await owner.verifyFence(renewed)).toBe(true)
    expect(await owner.withFence(renewed, (current) => current.epoch)).toBe(1)
    expect(await owner.renew(lease)).toBeUndefined()
    expect(await owner.release(lease)).toBe(false)
    await expect(owner.withFence(lease, () => 'stale handle')).rejects.toThrow(LeaseFenceError)
    expect(await owner.release(renewed)).toBe(true)
    expect(await owner.read()).toBeUndefined()
    expect(await owner.release(renewed)).toBe(false)
  })

  it('takes over an expired lease with a new epoch and rejects the stale owner', async () => {
    let clock = 1000
    const directory = await tempDir()
    const stale = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => clock })
    const current = new LeaseManager(directory, 'owner-b', { ttlMs: 100, now: () => clock })
    const leaseA = await mustAcquire(stale)
    expect(leaseA.epoch).toBe(1)

    expect(await current.release(leaseA)).toBe(false)
    expect(await current.renew(leaseA)).toBeUndefined()

    clock = 1100
    expect(await stale.isCurrent(leaseA)).toBe(false)
    const leaseB = await mustAcquire(current)
    expect(leaseB).toEqual({
      ownerId: 'owner-b',
      epoch: 2,
      expiresAt: 1200,
      storeRevision: '',
    })
    expect(await current.read()).toEqual(leaseB)

    expect(await stale.renew(leaseA)).toBeUndefined()
    expect(await stale.renew({ ...leaseA, epoch: 99 })).toBeUndefined()
    expect(await stale.release(leaseA)).toBe(false)
    expect(await stale.release({ ...leaseA, epoch: 99 })).toBe(false)
    expect(await current.read()).toEqual(leaseB)
    expect(await stale.isCurrent(leaseA)).toBe(false)
    expect(await stale.verifyFence(leaseA)).toBe(false)
    let mutated = false
    await expect(
      stale.withFence(leaseA, () => {
        mutated = true
      }),
    ).rejects.toThrow(LeaseFenceError)
    expect(mutated).toBe(false)

    expect(await current.verifyFence(leaseB)).toBe(true)
    expect(await current.withFence(leaseB, (lease) => lease.ownerId)).toBe('owner-b')
    clock = 1150
    const renewed = await mustRenew(current, leaseB)
    expect(renewed).toEqual({
      ownerId: 'owner-b',
      epoch: 2,
      expiresAt: 1250,
      storeRevision: '',
    })
    expect(await current.isCurrent(leaseB)).toBe(false)
    expect(await current.isCurrent(renewed)).toBe(true)
    expect(await current.release(renewed)).toBe(true)
    expect(await current.read()).toBeUndefined()
    expect(await current.release(leaseB)).toBe(false)
  })

  it('keeps the lock held by withFence across lease expiry', async () => {
    let clock = 1000
    const directory = await tempDir()
    const owner = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => clock })
    const successor = new LeaseManager(directory, 'owner-b', {
      ttlMs: 100,
      now: () => clock,
    })
    const lease = await mustAcquire(owner)
    let enter: (() => void) | undefined
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    let finish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const running = owner.withFence(lease, async () => {
      enter?.()
      await gate
      return 'committed'
    })
    await entered
    clock = 5000
    expect(await successor.acquire()).toBeUndefined()
    expect(await successor.read()).toEqual(lease)
    finish?.()
    expect(await running).toBe('committed')
    const taken = await mustAcquire(successor)
    expect(taken.epoch).toBe(2)
    expect(taken.ownerId).toBe('owner-b')
  })

  it('keeps epochs monotonic across expiry, release, corruption and expectedEpoch', async () => {
    let clock = 1000
    const directory = await tempDir()
    const first = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => clock })
    const second = new LeaseManager(directory, 'owner-b', { ttlMs: 100, now: () => clock })
    const third = new LeaseManager(directory, 'owner-c', { ttlMs: 100, now: () => clock })
    const fourth = new LeaseManager(directory, 'owner-d', { ttlMs: 100, now: () => clock })

    expect((await mustAcquire(first)).epoch).toBe(1)
    clock = 1100
    const leaseB = await mustAcquire(second)
    expect(leaseB.epoch).toBe(2)
    expect(await second.release(leaseB)).toBe(true)

    expect(await third.acquire(1)).toBeUndefined()
    const leaseC = await mustAcquire(third, 2)
    expect(leaseC.epoch).toBe(3)
    expect(await third.acquire(2)).toBeUndefined()

    await writeFile(join(directory, 'lease.json'), '{corrupt')
    expect(await third.read()).toBeUndefined()
    expect(await third.isCurrent(leaseC)).toBe(false)
    expect(await fourth.acquire(3)).toEqual({
      ownerId: 'owner-d',
      epoch: 4,
      expiresAt: 1200,
      storeRevision: '',
    })

    const leaseD = await fourth.read()
    if (leaseD === undefined) throw new Error('expected stored lease')
    expect(await fourth.release(leaseD)).toBe(true)
    expect(await fourth.acquire(3)).toBeUndefined()
    expect((await mustAcquire(fourth, 4)).epoch).toBe(5)
  })

  it('yields one winner when managers acquire concurrently', async () => {
    const clock = 1000
    for (let round = 0; round < 3; round += 1) {
      const directory = await tempDir()
      const managers = ['owner-1', 'owner-2', 'owner-3', 'owner-4'].map(
        (ownerId) => new LeaseManager(directory, ownerId, { ttlMs: 100, now: () => clock }),
      )
      const results = await Promise.all(managers.map((manager) => manager.acquire()))
      const winners = results.filter((lease): lease is RuntimeLease => lease !== undefined)
      expect(winners).toHaveLength(1)
      const winner = winners[0]
      if (winner === undefined) throw new Error('expected a winner')
      expect(winner.epoch).toBe(1)
      expect(await managers[0]?.read()).toEqual(winner)
    }
  })

  it('reads missing, malformed, or tampered lease files as undefined', async () => {
    const directory = await tempDir()
    const manager = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => 1000 })
    expect(await manager.read()).toBeUndefined()
    const lease = await mustAcquire(manager)
    const leasePath = join(directory, 'lease.json')

    const raw = JSON.parse(await readFile(leasePath, 'utf8')) as {
      v: number
      lease: RuntimeLease
      checksum: string
    }
    await writeFile(
      leasePath,
      JSON.stringify({ ...raw, lease: { ...raw.lease, ownerId: 'mallory' } }),
    )
    expect(await manager.read()).toBeUndefined()
    expect(await manager.isCurrent(lease)).toBe(false)

    await writeFile(leasePath, JSON.stringify({ v: 1, lease: raw.lease, checksum: 'deadbeef' }))
    expect(await manager.read()).toBeUndefined()

    await writeFile(leasePath, 'not json')
    expect(await manager.read()).toBeUndefined()
    expect(await manager.verifyFence(lease)).toBe(false)

    await rm(leasePath)
    expect(await manager.read()).toBeUndefined()
    await expect(manager.withFence(lease, () => 'nope')).rejects.toThrow(LeaseFenceError)
  })

  it('fences a lease file that lags behind the epoch counter', async () => {
    const clock = 1000
    const directory = await tempDir()
    const owner = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => clock })
    const other = new LeaseManager(directory, 'owner-b', { ttlMs: 100, now: () => clock })
    const lease = await mustAcquire(owner)
    const newerEpoch = {
      v: 1,
      epoch: lease.epoch + 1,
      checksum: createHash('sha256')
        .update(`epoch:${String(lease.epoch + 1)}`)
        .digest('hex'),
    }
    await writeFile(join(directory, 'epoch.json'), JSON.stringify(newerEpoch))

    expect(await owner.isCurrent(lease)).toBe(false)
    expect(await owner.verifyFence(lease)).toBe(false)
    expect(await owner.renew(lease)).toBeUndefined()
    expect(await owner.release(lease)).toBe(false)
    await expect(owner.withFence(lease, () => 'stale')).rejects.toThrow(LeaseFenceError)

    const taken = await mustAcquire(owner)
    expect(taken.epoch).toBe(lease.epoch + 2)
    expect(await owner.verifyFence(taken)).toBe(true)
    expect(await other.acquire()).toBeUndefined()
    expect(await owner.release(taken)).toBe(true)
  })

  it('reports a busy internal lock as retryable and succeeds on retry', async () => {
    const directory = await tempDir()
    expect(() => new LeaseManager(directory, 'owner-a', { ttlMs: 1000, lockWaitMs: -1 })).toThrow(
      'lockWaitMs must be non-negative',
    )
    const holder = new LeaseManager(directory, 'owner-a', {
      ttlMs: 1000,
      now: () => 1000,
      lockWaitMs: 15,
    })
    const contender = new LeaseManager(directory, 'owner-a', {
      ttlMs: 1000,
      now: () => 1000,
      lockWaitMs: 15,
    })
    const lease = await mustAcquire(holder)
    const outcome = await holder.withFence(lease, async () => {
      const failure = await contender
        .withFence(lease, () => 'too early')
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(failure).toBeInstanceOf(LeaseBusyError)
      expect((failure as LeaseBusyError).retryable).toBe(true)
      return 'holder-committed'
    })
    expect(outcome).toBe('holder-committed')
    expect(await contender.withFence(lease, (current) => current.ownerId)).toBe('owner-a')
  })

  it('never reclaims a live owner lock because of age or lease expiry', async () => {
    let clock = 1000
    const directory = await tempDir()
    const holder = new LeaseManager(directory, 'owner-a', { ttlMs: 100, now: () => clock })
    const sameOwner = new LeaseManager(directory, 'owner-a', {
      ttlMs: 100,
      now: () => clock,
      lockWaitMs: 20,
    })
    const successor = new LeaseManager(directory, 'owner-b', { ttlMs: 100, now: () => clock })
    const lease = await mustAcquire(holder)
    let enter: (() => void) | undefined
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    let finish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const running = holder.withFence(lease, async () => {
      enter?.()
      await gate
      return 'holder-committed'
    })
    await entered

    const lockDir = join(directory, 'lease.lock')
    const ownerFile = (await readdir(lockDir)).find((entry) => /^owner\..+\.json$/u.test(entry))
    if (ownerFile === undefined) throw new Error('expected lock owner file')
    const old = new Date(Date.now() - 600_000)
    await utimes(join(lockDir, ownerFile), old, old)
    await utimes(lockDir, old, old)
    clock = 5000

    expect(await successor.acquire()).toBeUndefined()
    expect(await successor.read()).toEqual(lease)
    expect(await readdir(lockDir)).toContain(ownerFile)
    let mutated = false
    const busy = await sameOwner
      .withFence(lease, () => {
        mutated = true
        return 'double'
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(busy).toBeInstanceOf(LeaseBusyError)
    expect(mutated).toBe(false)
    expect(await readdir(lockDir)).toContain(ownerFile)

    finish?.()
    expect(await running).toBe('holder-committed')
    await expect(readdir(lockDir)).rejects.toMatchObject({ code: 'ENOENT' })
    const taken = await mustAcquire(successor)
    expect(taken.epoch).toBe(2)
  })
})
