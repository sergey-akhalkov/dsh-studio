import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RuntimeLease } from '../../src/host/runtime/contracts.ts'
import { LeaseBusyError, LeaseManager } from '../../src/host/runtime/leases.ts'
import {
  bundleRuntimeChild,
  type ChildHandle,
  spawnRuntimeChild,
  stopRuntimeChildren,
} from './multiprocess-harness.ts'

let bundleDir = ''
let childBundle = ''
const directories: string[] = []

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-multiprocess-'))
  directories.push(directory)
  return directory
}

function start(role: string, args: Record<string, unknown>): ChildHandle {
  return spawnRuntimeChild(childBundle, role, args)
}

beforeAll(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), 'workflows-multiprocess-bundle-'))
  childBundle = await bundleRuntimeChild(bundleDir)
})

afterEach(async () => {
  await stopRuntimeChildren()
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

afterAll(async () => {
  await stopRuntimeChildren()
  if (bundleDir !== '') await rm(bundleDir, { recursive: true, force: true })
})

describe('multi-process lease ownership', () => {
  it('elects exactly one owner per round across 2-4 OS processes without double execution', async () => {
    for (const processCount of [2, 3, 4]) {
      const directory = await tempDir()
      const leaseDir = join(directory, 'leases')
      const markerFile = join(directory, 'reviewers.log')
      const rounds = 4
      const children = Array.from({ length: processCount }, (_, index) =>
        start('contend', {
          leaseDir,
          ownerId: `owner-${String(index + 1)}`,
          markerFile,
          ttlMs: 10_000,
        }),
      )
      const ready = await Promise.all(
        children.map((child) => child.waitFor((message) => message.type === 'ready')),
      )
      expect(new Set(ready.map((message) => message.pid)).size).toBe(processCount)
      const expectedExecutions: string[] = []
      for (let round = 1; round <= rounds; round += 1) {
        for (const child of children) child.send({ type: 'round', round })
        const results = await Promise.all(
          children.map((child) =>
            child.waitFor((message) => message.type === 'result' && message.round === round),
          ),
        )
        const winners = results.filter((message) => message.won === true)
        expect(winners).toHaveLength(1)
        expect(results.filter((message) => message.won === false)).toHaveLength(processCount - 1)
        const winner = winners[0]
        if (winner === undefined) throw new Error('expected a lease winner')
        expect(winner.epoch).toBe(round)
        expect(winner.committed).toBe(true)
        const winnerChild = children.find((_, index) => results[index] === winner)
        if (winnerChild === undefined) throw new Error('expected winner child handle')
        winnerChild.send({ type: 'release', round })
        const released = await winnerChild.waitFor(
          (message) => message.type === 'released' && message.round === round,
        )
        expect(released.released).toBe(true)
        expectedExecutions.push(
          `${String(round)}:${String(winner.ownerId)}:${String(winner.epoch)}`,
        )
      }
      const log = (await readFile(markerFile, 'utf8')).trim().split('\n')
      expect(log).toHaveLength(rounds)
      expect([...log].sort()).toEqual([...expectedExecutions].sort())
      await stopRuntimeChildren()
    }
  })

  it('fences a paused owner after a successor process takes over the expired lease', async () => {
    const directory = await tempDir()
    const leaseDir = join(directory, 'leases')
    const markerFile = join(directory, 'reviewers.log')
    const resumeFile = join(directory, 'resume')
    const paused = start('paused', {
      leaseDir,
      ownerId: 'owner-paused',
      resumeFile,
      markerFile,
      ttlMs: 250,
    })
    const acquired = await paused.waitFor((message) => message.type === 'acquired')
    const lease = acquired.lease as RuntimeLease
    expect(lease).toMatchObject({ ownerId: 'owner-paused', epoch: 1 })

    const successor = start('successor', {
      leaseDir,
      ownerId: 'owner-successor',
      markerFile,
      ttlMs: 5000,
    })
    const committed = await successor.waitFor((message) => message.type === 'successor-committed')
    const successorLease = committed.lease as RuntimeLease
    expect(successorLease).toMatchObject({ ownerId: 'owner-successor', epoch: 2 })
    expect(
      await successor.waitFor((message) => message.type === 'successor-released'),
    ).toMatchObject({ released: true })

    await writeFile(resumeFile, '', 'utf8')
    const resumed = await paused.waitFor((message) => message.type === 'resumed')
    expect(resumed.verify).toBe(false)
    expect(resumed.current).toBe(false)
    expect(resumed.renewed).toBeNull()
    expect(resumed.fenceErrorName).toBe('LeaseFenceError')
    expect(resumed.fenceIsLeaseFenceError).toBe(true)
    expect(resumed.mutated).toBe(false)
    expect(resumed.released).toBe(false)
    const log = (await readFile(markerFile, 'utf8')).trim().split('\n')
    expect(log).toEqual(['committed:owner-successor:2'])
  })

  it('reports a busy lease lock as retryable and retries off-host without blocking contenders', async () => {
    const directory = await tempDir()
    const leaseDir = join(directory, 'leases')
    const markerFile = join(directory, 'execution.log')
    const holder = start('lock-holder', {
      leaseDir,
      ownerId: 'owner-a',
      markerFile,
      ttlMs: 10_000,
    })
    await holder.waitFor((message) => message.type === 'lock-held')

    const contender = start('busy-contender', {
      leaseDir,
      ownerId: 'owner-a',
      markerFile,
      ttlMs: 10_000,
      lockWaitMs: 25,
      maxAttempts: 60,
    })
    const busy = await contender.waitFor((message) => message.type === 'lock-busy')
    expect(busy.retryable).toBe(true)
    expect(typeof busy.elapsedMs).toBe('number')
    expect(busy.elapsedMs as number).toBeLessThan(2000)

    holder.send({ type: 'release-lock' })
    await holder.waitFor((message) => message.type === 'lock-released')
    const probe = start('acquire-probe', {
      leaseDir,
      ownerId: 'owner-b',
      ttlMs: 10_000,
    })
    const probeFirst = await probe.waitFor((message) => message.type === 'probe-first')
    expect(probeFirst.acquired).toBe(false)
    expect(probeFirst.elapsedMs as number).toBeLessThan(2000)

    const done = await contender.waitFor((message) => message.type === 'contender-done')
    expect(done.busyCount as number).toBeGreaterThanOrEqual(1)
    expect(done.result).toBe('contender-committed')
    holder.send({ type: 'release-lease' })
    expect(await holder.waitFor((message) => message.type === 'done')).toMatchObject({
      released: true,
    })

    probe.send({ type: 'retry-acquire' })
    const probeSecond = await probe.waitFor((message) => message.type === 'probe-second')
    expect(probeSecond.acquired).toBe(true)
    expect(probeSecond.lease as RuntimeLease).toMatchObject({ ownerId: 'owner-b', epoch: 2 })

    const log = (await readFile(markerFile, 'utf8')).trim().split('\n')
    expect(log).toEqual(['holder:owner-a:1', 'contender:owner-a:1'])
  })

  it('does not let a second process write or delete the lock of a live owner with an expired lease', async () => {
    const directory = await tempDir()
    const leaseDir = join(directory, 'leases')
    const markerFile = join(directory, 'execution.log')
    const holder = start('lock-holder', {
      leaseDir,
      ownerId: 'owner-a',
      markerFile,
      ttlMs: 150,
    })
    const held = await holder.waitFor((message) => message.type === 'lock-held')
    const heldLease = held.lease as RuntimeLease
    const lockDir = join(leaseDir, 'lease.lock')
    const ownerFile = (await readdir(lockDir)).find((entry) => /^owner\..+\.json$/u.test(entry))
    if (ownerFile === undefined) throw new Error('expected lock owner file')
    const old = new Date(Date.now() - 600_000)
    await utimes(join(lockDir, ownerFile), old, old)
    await utimes(lockDir, old, old)

    const waitMs = Math.max(0, heldLease.expiresAt - Date.now()) + 100
    await new Promise((resolve) => setTimeout(resolve, waitMs))
    const successor = new LeaseManager(leaseDir, 'owner-b', { ttlMs: 1000 })
    const sameOwner = new LeaseManager(leaseDir, 'owner-a', { ttlMs: 1000, lockWaitMs: 30 })

    expect(await successor.acquire()).toBeUndefined()
    expect(await successor.read()).toEqual(heldLease)
    expect(await readdir(lockDir)).toContain(ownerFile)
    let mutated = false
    const busy = await sameOwner
      .withFence(heldLease, () => {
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

    holder.send({ type: 'release-lock' })
    await holder.waitFor((message) => message.type === 'lock-released')
    holder.send({ type: 'release-lease' })
    expect(await holder.waitFor((message) => message.type === 'done')).toMatchObject({
      released: true,
    })
    const log = (await readFile(markerFile, 'utf8')).trim().split('\n')
    expect(log).toEqual(['holder:owner-a:1'])
    expect(await successor.acquire()).toMatchObject({ ownerId: 'owner-b', epoch: 2 })
  })
})
