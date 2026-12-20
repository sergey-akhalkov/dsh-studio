import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { HostRuntimeBridge } from '../../src/host/runtime/host-bridge.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('HostRuntimeBridge', () => {
  it('maps workspaces lazily, submits synchronously and flushes in the background coordinator', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-bridge-'))
    dirs.push(dir)
    const workspaceA = join(dir, 'a')
    const workspaceB = join(dir, 'b')
    const bridge = new HostRuntimeBridge({
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 5),
      runtimeRoot: (workspace) => join(workspace, '.runtime'),
      coordinator: { projections: { maxDecisionsPerWorkspace: 8 } },
      onEvent: () => {},
    })
    expect(bridge.projection(workspaceA)).toBeUndefined()
    const result = bridge.submit(workspaceA, {
      kind: 'tool/requested',
      sessionId: 's1',
      payload: { tool: 'read' },
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.receipt.durable).toBe(false)
    expect(bridge.forWorkspace(workspaceA)).toBe(bridge.forWorkspace(workspaceA))
    expect(bridge.forWorkspace(workspaceA)).not.toBe(bridge.forWorkspace(workspaceB))
    await bridge.forWorkspace(workspaceA).flush()
    expect(bridge.pendingForPersistence(workspaceA)).toHaveLength(0)
    expect(bridge.projection(workspaceA)?.workspaceId).toBe(workspaceA)
    await bridge.dispose()
  })

  it('fails closed when no event reducer is wired instead of reporting rules applied', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workflows-bridge-'))
    dirs.push(dir)
    const workspace = join(dir, 'a')
    const bridge = new HostRuntimeBridge({
      ownerId: 'host-test',
      hmacKey: Buffer.alloc(32, 6),
      runtimeRoot: (root) => join(root, '.runtime'),
    })
    const submitted = bridge.submit(workspace, {
      kind: 'tool/requested',
      sessionId: 's1',
      payload: { tool: 'read' },
    })
    expect(submitted.ok).toBe(true)
    const coordinator = bridge.forWorkspace(workspace)
    await coordinator.flush()
    const area = `${workspace}::s1`
    expect(coordinator.journal.watermarks()[area]).toEqual({
      observedSequence: 1,
      persistedSequence: 1,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(coordinator.intake.watermarks(area)).toMatchObject({
      persistedSequence: 1,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(coordinator.metrics().failedEvents).toBeGreaterThanOrEqual(1)
    await bridge.dispose()
  })

  it('derives a distinct runtime journal key from the host key', () => {
    const raw = Buffer.alloc(32, 3)
    const auth = HostAuth.fromKey(raw)
    const derived = auth.runtimeJournalKey()
    expect(derived.length).toBeGreaterThanOrEqual(32)
    expect(derived.equals(raw)).toBe(false)
    expect(derived.equals(auth.runtimeJournalKey())).toBe(true)
  })
})
