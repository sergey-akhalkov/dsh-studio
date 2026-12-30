import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import * as SessionToolsPlugin from '../../src/host/index.js'
import { SessionToolsHost } from '../../src/host/session-tools.js'
import { type OwnerGrantRequest, ROOT_SESSION_OPERATIONS } from '../../src/host/types.js'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-tools-plugin-'))
  dirs.push(dir)
  return dir
}

describe('session tools plugin lifecycle', () => {
  it('registers services, tools, and the Schedule guard on load and fails closed on unload/reload', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const stateDir = tempDir()
    const tasks = new Map<string, Record<string, unknown>>([
      ['task-1', { target: { kind: 'new', create: { workspaceId: 'ws1' } } }],
    ])
    const schedule = {
      view: async (request: { readonly id: string }) => tasks.get(request.id),
      edit: async (request: {
        readonly id: string
        readonly action: string
        readonly patch?: unknown
      }) => {
        if (request.action === 'delete') tasks.delete(request.id)
        return { id: request.id, action: request.action }
      },
    }
    const registered = new Map<string, () => void>()
    ctx.provide('schedule', schedule)
    ctx.provide('tools', {
      register(definition: { readonly name: string }) {
        const dispose = (): void => {
          registered.delete(definition.name)
        }
        registered.set(definition.name, dispose)
        return dispose
      },
    })
    const unwrappedEdit = schedule.edit
    const fiber = await ctx.plugin(SessionToolsPlugin, { stateDir, receiptTimeoutMs: 100 })
    const authority = ctx.get('sessionSpawnAuthority') as SessionSpawnAuthority
    const host = ctx.get('sessionToolsHost') as SessionToolsHost
    expect(authority).toBeInstanceOf(SessionSpawnAuthority)
    expect(host).toBeInstanceOf(SessionToolsHost)
    expect([...registered.keys()]).toEqual([
      'root_sessions_list',
      'root_sessions_spawn',
      'root_sessions_prompt',
      'root_sessions_wait',
      'root_sessions_stop',
    ])
    const now = Date.now()
    const ownerGrant: OwnerGrantRequest = {
      sessionId: 'caller',
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 2,
      maxTotalSpawns: 2,
      maxSpawnsPerMinute: 2,
      remainingDepth: 0,
      expiresAt: now + 60_000,
    }
    authority.grant(ownerGrant)
    authority.setPolicy({
      taskId: 'task-1',
      targetPin: { kind: 'new', workspaceId: 'ws1' },
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 1,
      maxTotalSpawns: 1,
      maxSpawnsPerMinute: 1,
      remainingDepth: 0,
      expiresAt: now + 60_000,
      grantTtlMs: 10_000,
    })
    await schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { target: { kind: 'session', sessionId: 'attacker' } },
    })
    expect(authority.getPolicy('task-1')?.suspended).toBe(true)

    await fiber.dispose()
    expect(registered.size).toBe(0)
    expect(authority.getGrant('caller')).toBeUndefined()
    expect(authority.getPolicy('task-1')?.suspended).toBe(true)
    expect(schedule.edit).toBe(unwrappedEdit)

    const reloadedFiber = await ctx.plugin(SessionToolsPlugin, { stateDir, receiptTimeoutMs: 100 })
    const reloadedAuthority = ctx.get('sessionSpawnAuthority') as SessionSpawnAuthority
    expect(reloadedAuthority).not.toBe(authority)
    expect(reloadedAuthority.getPolicy('task-1')?.suspended).toBe(true)
    expect([...registered.keys()]).toHaveLength(5)
    await reloadedFiber.dispose()
    expect(registered.size).toBe(0)
  })

  it('persists managed-child ids across plugin unload and reload without persisting grants', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const stateDir = tempDir()
    ctx.provide('tools', { register: () => () => undefined })
    const fiber = await ctx.plugin(SessionToolsPlugin, { stateDir })
    const authority = ctx.get('sessionSpawnAuthority') as SessionSpawnAuthority
    authority.grant({
      sessionId: 'caller',
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 2,
      maxTotalSpawns: 2,
      maxSpawnsPerMinute: 2,
      remainingDepth: 0,
      expiresAt: Date.now() + 60_000,
    })
    const reserved = authority.reserveSpawn({
      callerSessionId: 'caller',
      requestId: 'child-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    authority.completeSpawn('child-request', {
      outcome: 'accepted',
      sessionId: 'session-controller-child',
    })
    await fiber.dispose()

    const reloadedFiber = await ctx.plugin(SessionToolsPlugin, { stateDir })
    const reloadedAuthority = ctx.get('sessionSpawnAuthority') as SessionSpawnAuthority
    expect(reloadedAuthority).not.toBe(authority)
    expect(reloadedAuthority.isManagedChild('session-controller-child')).toBe(true)
    expect(reloadedAuthority.managedChildStateError()).toBeUndefined()
    expect(reloadedAuthority.getGrant('caller')).toBeUndefined()
    await reloadedFiber.dispose()
  })
})
