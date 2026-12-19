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

  it('derives a distinct runtime journal key from the host key', () => {
    const raw = Buffer.alloc(32, 3)
    const auth = HostAuth.fromKey(raw)
    const derived = auth.runtimeJournalKey()
    expect(derived.length).toBeGreaterThanOrEqual(32)
    expect(derived.equals(raw)).toBe(false)
    expect(derived.equals(auth.runtimeJournalKey())).toBe(true)
  })
})
