import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeCoordinator } from '../../src/host/runtime/coordinator.ts'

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
})
