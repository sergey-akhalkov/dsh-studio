import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { createContinuousExecutionManager } from '../../src/host/execution/manager.ts'
import type { ScopeResolver } from '../../src/host/execution/scope.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function resolver(): ScopeResolver {
  return {
    activeChanges: () => ['alpha'],
    readChange: () => ({
      tasks: [
        { id: 'task-1', text: 'Alpha one' },
        { id: 'task-2', text: 'Alpha two' },
      ],
      paths: ['packages/alpha/'],
    }),
  }
}

const CONFIG = { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 } as const
const AUTH = HostAuth.fromKey('a'.repeat(64))

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-execution-manager-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('continuous execution manager adapter', () => {
  it('persists authenticated intake and restores it for another manager instance', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => first.dispose())
    const intake = await first.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const caller = { sessionId: 'session-owner', workspace: dir, repositoryId: dir }
    const status = await first.status(caller, { executionId: intake.executionId })
    expect(status.ok).toBe(true)
    const projection = await first.projection(dir)
    expect(projection.executions.items.some((item) => item.executionId === intake.executionId)).toBe(
      true,
    )
    const refusal = await first.completionRefusal({
      workspace: dir,
      sessionId: 'session-owner',
      turn: 1,
      checkpointId: 'checkpoint-1-abcdefgh',
      callId: 'call-1',
      outcome: 'done',
      arguments: { outcome: 'done', next: 'finish' },
      legacyAutomation: false,
    })
    expect(refusal).toContain('managed completion refused')
    await first.dispose()

    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => second.dispose())
    const restored = await second.status(caller, { executionId: intake.executionId })
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.state).toBe('planning')
    expect(restored.outcomes.map((outcome) => outcome.id)).toEqual(['alpha'])
  })

  it('refuses to restore a tampered persisted state', async () => {
    const dir = await workspace()
    const first = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => first.dispose())
    const intake = await first.recordOwnerEvent({
      eventId: 'event-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-owner',
      originTurn: 1,
      workspaceId: dir,
      repositoryId: dir,
      text: 'implement alpha',
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    await first.dispose()
    const { readFile, writeFile } = await import('node:fs/promises')
    const file = join(dir, '.dsh', 'workflows', 'execution', 'workflows-state.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as { state: { generation: number } }
    stored.state.generation += 1
    await writeFile(file, JSON.stringify(stored), 'utf8')

    const second = createContinuousExecutionManager({
      config: CONFIG,
      resolver: resolver(),
      auth: async () => AUTH,
    })
    cleanups.push(() => second.dispose())
    const restored = await second.status(
      { sessionId: 'session-owner', workspace: dir, repositoryId: dir },
      { executionId: intake.executionId },
    )
    expect(restored.ok).toBe(false)
    if (!restored.ok) expect(restored.error.code).toBe('EXECUTION_NOT_FOUND')
  })
})
