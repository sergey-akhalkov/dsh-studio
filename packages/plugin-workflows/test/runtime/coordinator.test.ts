import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type CoordinatorOptions, RuntimeCoordinator } from '../../src/host/runtime/coordinator.ts'
import { RuntimeJournal } from '../../src/host/runtime/journal.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('RuntimeCoordinator', () => {
  it('submits compact events synchronously and persists/applies them in the background', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const seen: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 7),
      onEvent: (event) => {
        seen.push(event.eventId)
      },
    })
    const result = coordinator.submitObservation(
      'tool/requested',
      { tool: 'read' },
      { sessionId: 's1' },
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.receipt.status).toBe('submitted')
      expect(result.receipt.durable).toBe(false)
    }
    await coordinator.flush()
    expect(seen).toHaveLength(1)
    expect(coordinator.metrics().persistedEvents).toBe(1)
    expect(coordinator.intake.pendingForPersistence()).toHaveLength(0)
    await coordinator.dispose()
  })

  it('keeps deliveries idempotent by event id across retries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 8),
      onEvent: () => {},
    })
    const first = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const retry = coordinator.submit({
      eventId: first.receipt.eventId,
      workspaceId: 'ws',
      sessionId: 's1',
      kind: 'owner/milestone',
      payload: { kind: 'recovery' },
    })
    expect(retry.ok).toBe(true)
    await coordinator.flush()
    expect(coordinator.metrics().persistedEvents).toBe(1)
    await coordinator.dispose()
  })

  it('retries a failed durable append without another handler event', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 9),
      onEvent: () => {},
    })
    const original = coordinator.journal.append.bind(coordinator.journal)
    let failures = 1
    vi.spyOn(coordinator.journal, 'append').mockImplementation(async (event) => {
      if (failures > 0) {
        failures -= 1
        throw new Error('journal temporarily busy')
      }
      return original(event)
    })
    const submitted = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    expect(submitted.ok).toBe(true)
    for (
      let attempt = 0;
      attempt < 100 && coordinator.metrics().persistedEvents < 1;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(coordinator.metrics().persistedEvents).toBe(1)
    expect(coordinator.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    await coordinator.dispose()
  })

  it('never accepts a later event past a failed first append', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const seen: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 10),
      onEvent: (event) => {
        seen.push(event.eventId)
      },
    })
    const original = coordinator.journal.append.bind(coordinator.journal)
    let failures = 1
    vi.spyOn(coordinator.journal, 'append').mockImplementation(async (event) => {
      if (failures > 0) {
        failures -= 1
        throw new Error('journal temporarily busy')
      }
      return original(event)
    })
    const first = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    const second = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(coordinator.metrics().persistedEvents).toBe(0)
    for (
      let attempt = 0;
      attempt < 200 && coordinator.metrics().persistedEvents < 2;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await coordinator.flush()
    expect(seen).toEqual([first.receipt.eventId, second.receipt.eventId])
    expect(coordinator.metrics().persistedEvents).toBe(2)
    await coordinator.dispose()
  })

  it('retries a failed background apply and clears its poison only after success', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    let calls = 0
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 10),
      onEvent: () => {
        calls += 1
        if (calls === 1) throw new Error('temporary apply failure')
      },
    })
    const submitted = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    const isPoisoned = (): boolean => {
      const workspace = coordinator
        .metrics()
        .projection.workspaces.find((entry) => entry.workspaceId === 'ws')
      return (workspace?.poisonedEventIds ?? []).includes(submitted.receipt.eventId)
    }
    for (let attempt = 0; attempt < 100 && (calls < 2 || isPoisoned()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(calls).toBe(2)
    expect(isPoisoned()).toBe(false)
    await coordinator.dispose()
  })

  it('replays a persisted-but-unapplied event after a worker restart exactly once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const areaDir = join(dir, 'runtime')
    const key = Buffer.alloc(32, 11)
    const journal = new RuntimeJournal(areaDir, key)
    await journal.open()
    const appended = await journal.append({
      v: 1,
      eventId: 'evt-before-crash',
      producerId: 'host-crash',
      producerEpoch: 1,
      sequence: 1,
      workspaceId: 'ws',
      sessionId: 's1',
      kind: 'owner/milestone',
      observedAt: 10,
      payload: { kind: 'recovery' },
    })
    expect(appended.status).toBe('accepted')
    const seen: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir,
      workspaceId: 'ws',
      ownerId: 'host-crash',
      hmacKey: key,
      onEvent: (event) => {
        seen.push(event.eventId)
      },
    })
    await coordinator.start()
    await coordinator.scheduler.drain()
    expect(seen).toEqual(['evt-before-crash'])
    await coordinator.dispose()

    const secondSeen: string[] = []
    const restarted = new RuntimeCoordinator({
      areaDir,
      workspaceId: 'ws',
      ownerId: 'host-crash',
      hmacKey: key,
      onEvent: (event) => {
        secondSeen.push(event.eventId)
      },
    })
    await restarted.start()
    await restarted.scheduler.drain()
    expect(secondSeen).toEqual([])
    await restarted.dispose()
  })

  it('waits a later event behind a failed earlier apply and never advances watermarks past the gap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    let failFirst = true
    const seen: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 12),
      onEvent: (event) => {
        if (event.eventId === 'evt-1' && failFirst) throw new Error('earlier apply failed')
        seen.push(event.eventId)
      },
    })
    expect(
      coordinator.submit({
        eventId: 'evt-1',
        workspaceId: 'ws',
        sessionId: 's1',
        kind: 'owner/milestone',
        payload: { kind: 'recovery' },
      }).ok,
    ).toBe(true)
    expect(
      coordinator.submit({
        eventId: 'evt-2',
        workspaceId: 'ws',
        sessionId: 's1',
        kind: 'owner/milestone',
        payload: { kind: 'recovery' },
      }).ok,
    ).toBe(true)
    await coordinator.flush()
    expect(seen).toEqual([])
    expect(coordinator.journal.watermarks()['ws::s1']).toEqual({
      observedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(coordinator.intake.watermarks('ws::s1')).toMatchObject({
      persistedSequence: 2,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(coordinator.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    failFirst = false
    for (
      let attempt = 0;
      attempt < 100 && coordinator.journal.watermarks()['ws::s1']?.settledSequence !== 2;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(seen).toEqual(['evt-1', 'evt-2'])
    expect(coordinator.journal.watermarks()['ws::s1']).toEqual({
      observedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 2,
      settledSequence: 2,
    })
    await coordinator.dispose()
  })

  it('replays the failed earlier event first after restart and applies the later event once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const areaDir = join(dir, 'runtime')
    const key = Buffer.alloc(32, 13)
    const blocked: string[] = []
    const first = new RuntimeCoordinator({
      areaDir,
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: key,
      onEvent: (event) => {
        if (event.eventId === 'evt-earlier') throw new Error('earlier apply failed')
        blocked.push(event.eventId)
      },
    })
    for (const eventId of ['evt-earlier', 'evt-later']) {
      expect(
        first.submit({
          eventId,
          workspaceId: 'ws',
          sessionId: 's1',
          kind: 'owner/milestone',
          payload: { kind: 'recovery' },
        }).ok,
      ).toBe(true)
    }
    await first.flush()
    expect(blocked).toEqual([])
    expect(first.journal.watermarks()['ws::s1']?.appliedSequence).toBe(0)
    await first.dispose()

    const replayed: string[] = []
    const second = new RuntimeCoordinator({
      areaDir,
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: key,
      onEvent: (event) => {
        replayed.push(event.eventId)
      },
    })
    await second.start()
    await second.scheduler.drain()
    expect(replayed).toEqual(['evt-earlier', 'evt-later'])
    expect(second.journal.watermarks()['ws::s1']).toMatchObject({
      appliedSequence: 2,
      settledSequence: 2,
    })
    await second.dispose()

    const thirdSeen: string[] = []
    const third = new RuntimeCoordinator({
      areaDir,
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: key,
      onEvent: (event) => {
        thirdSeen.push(event.eventId)
      },
    })
    await third.start()
    await third.scheduler.drain()
    expect(thirdSeen).toEqual([])
    await third.dispose()
  })

  it('fails closed without an event reducer and never reports applied or settled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 14),
    } as unknown as CoordinatorOptions)
    const submitted = coordinator.submitObservation(
      'owner/milestone',
      { kind: 'recovery' },
      { sessionId: 's1' },
    )
    expect(submitted.ok).toBe(true)
    await coordinator.flush()
    expect(coordinator.journal.watermarks()['ws::s1']).toEqual({
      observedSequence: 1,
      persistedSequence: 1,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(coordinator.intake.watermarks('ws::s1')).toMatchObject({
      observedSequence: 1,
      persistedSequence: 1,
      appliedSequence: 0,
      settledSequence: 0,
    })
    const metrics = coordinator.metrics()
    expect(metrics.failedEvents).toBeGreaterThanOrEqual(1)
    const workspace = metrics.projection.workspaces.find((entry) => entry.workspaceId === 'ws')
    if (submitted.ok) {
      expect(workspace?.poisonedEventIds ?? []).toContain(submitted.receipt.eventId)
    }
    await coordinator.dispose()
  })

  it('keeps per-area order when one producer interleaves sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-coordinator-'))
    dirs.push(dir)
    const seen: string[] = []
    const coordinator = new RuntimeCoordinator({
      areaDir: join(dir, 'runtime'),
      workspaceId: 'ws',
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 15),
      onEvent: (event) => {
        seen.push(`${event.sessionId ?? ''}:${String(event.sequence)}`)
      },
    })
    for (const sessionId of ['s1', 's2', 's1']) {
      expect(
        coordinator.submitObservation('owner/milestone', { kind: 'recovery' }, { sessionId }).ok,
      ).toBe(true)
    }
    await coordinator.flush()
    expect(seen.indexOf('s1:1')).toBeGreaterThanOrEqual(0)
    expect(seen.indexOf('s1:3')).toBeGreaterThan(seen.indexOf('s1:1'))
    expect(seen).toContain('s2:2')
    expect(coordinator.journal.watermarks()['ws::s1']).toMatchObject({
      appliedSequence: 3,
      settledSequence: 3,
    })
    expect(coordinator.journal.watermarks()['ws::s2']).toMatchObject({
      appliedSequence: 2,
      settledSequence: 2,
    })
    await coordinator.dispose()
  })
})
