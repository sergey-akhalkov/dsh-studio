import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import {
  type ChildSpawnPolicy,
  type OwnerAutomationPolicyRequest,
  type OwnerGrantRequest,
  ROOT_SESSION_OPERATIONS,
} from '../../src/host/types.js'

const dirs: string[] = []

function tempState(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-tools-authority-'))
  dirs.push(dir)
  return join(dir, 'policies.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function limits(overrides: Partial<OwnerGrantRequest> = {}): OwnerGrantRequest {
  return {
    sessionId: 's1',
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 3,
    maxSpawnsPerMinute: 3,
    remainingDepth: 1,
    expiresAt: 10_000,
    campaign: 'campaign-1',
    ...overrides,
  }
}

function policy(
  overrides: Partial<OwnerAutomationPolicyRequest> = {},
): OwnerAutomationPolicyRequest {
  return {
    taskId: 'task-1',
    targetPin: { kind: 'new', workspaceId: 'ws1', agentPreset: 'standard' },
    operations: ['spawn', 'prompt', 'wait', 'stop'],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 2,
    maxTotalSpawns: 5,
    maxSpawnsPerMinute: 2,
    remainingDepth: 0,
    expiresAt: 200_000,
    grantTtlMs: 30_000,
    ...overrides,
  }
}

describe('SessionSpawnAuthority', () => {
  it('issues and revokes owner grants, records lineage, and refuses missing authority', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    const grant = authority.grant(limits())
    expect(grant).toMatchObject({
      sessionId: 's1',
      source: 'owner',
      campaign: 'campaign-1',
      totalSpawns: 0,
      revoked: false,
    })
    const reserved = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'req-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(reserved.kind).toBe('reserved')
    if (reserved.kind !== 'reserved') return
    expect(reserved.reservation.sessionId).toMatch(/^session-ts-/)
    const accepted = authority.completeSpawn('req-1', { outcome: 'accepted' })
    expect(accepted).toMatchObject({
      requestId: 'req-1',
      sessionId: reserved.reservation.sessionId,
      outcome: 'accepted',
      lineage: {
        parentSessionId: 's1',
        workspaceId: 'ws1',
        campaign: 'campaign-1',
      },
    })
    expect(authority.lineageOf(reserved.reservation.sessionId)).toMatchObject({
      parentSessionId: 's1',
    })
    expect(authority.lineageChildren('s1')).toHaveLength(1)
    expect(authority.revoke('s1')).toBe(true)
    expect(authority.revoke('s1')).toBe(false)
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'req-2',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-revoked' }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's2',
        requestId: 'req-3',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
        grant: limits({ sessionId: 's2' }),
      } as never),
    ).toThrowError(expect.objectContaining({ code: 'grant-required' }))
  })

  it('requires owner-issued active grants, scope, operation, and expiry', () => {
    let now = 1_000
    const authority = new SessionSpawnAuthority({ now: () => now })
    authority.grant(limits({ expiresAt: 2_000 }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'bad-workspace',
        nodeId: 'local',
        workspaceId: 'ws2',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'target-not-allowed' }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'bad-node',
        nodeId: 'pc-b',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'target-not-allowed' }))
    now = 2_000
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'expired',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-expired' }))
  })

  it('reduces child depth, expiry, scope, operations, and quotas and stops at depth zero', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    const childPolicy: ChildSpawnPolicy = {
      operations: ['spawn'],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 1,
      maxTotalSpawns: 2,
      maxSpawnsPerMinute: 2,
      remainingDepth: 0,
      expiresAt: 9_000,
    }
    const parent = authority.grant(limits({ remainingDepth: 1, childPolicy }))
    expect(parent.childPolicy?.remainingDepth).toBe(0)
    const first = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'chain-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (first.kind !== 'reserved') throw new Error('expected reservation')
    const childOutcome = authority.completeSpawn('chain-1', { outcome: 'accepted' })
    const childId = first.reservation.sessionId
    expect(childOutcome.childCanSpawn).toBe(true)
    const childGrant = authority.getGrant(childId)
    expect(childGrant).toMatchObject({
      source: 'child',
      remainingDepth: 0,
      expiresAt: 9_000,
      operations: ['spawn'],
      parentSessionId: 's1',
    })
    const second = authority.reserveSpawn({
      callerSessionId: childId,
      requestId: 'chain-2',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (second.kind !== 'reserved') throw new Error('expected reservation')
    const grandchild = authority.completeSpawn('chain-2', { outcome: 'accepted' })
    expect(grandchild.childCanSpawn).toBe(false)
    expect(authority.getGrant(second.reservation.sessionId)).toBeUndefined()
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: second.reservation.sessionId,
        requestId: 'chain-3',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-required' }))
    expect(() => authority.grant(limits({ remainingDepth: 0, childPolicy }))).toThrowError(
      expect.objectContaining({ code: 'invalid-request' }),
    )
    expect(() =>
      authority.grant(
        limits({
          remainingDepth: 1,
          childPolicy: { ...childPolicy, remainingDepth: 1 },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    expect(() =>
      authority.grant(
        limits({
          remainingDepth: 1,
          expiresAt: 5_000,
          childPolicy: { ...childPolicy, expiresAt: 9_000 },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    expect(() =>
      authority.grant(
        limits({
          remainingDepth: 1,
          allowedWorkspaceIds: ['ws1'],
          childPolicy: { ...childPolicy, allowedWorkspaceIds: ['ws2'] },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    expect(() =>
      authority.grant(
        limits({
          remainingDepth: 1,
          operations: ['spawn'],
          childPolicy: { ...childPolicy, operations: ['prompt'] },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    expect(() =>
      authority.grant(
        limits({
          remainingDepth: 1,
          maxTotalSpawns: 1,
          childPolicy: { ...childPolicy, maxTotalSpawns: 2 },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
  })

  it('enforces active, total, and rate quotas and idempotent unknown reservations', () => {
    let now = 1_000
    const authority = new SessionSpawnAuthority({ now: () => now })
    authority.grant(limits({ maxActiveChildren: 1, maxTotalSpawns: 2, maxSpawnsPerMinute: 1 }))
    const first = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'quota-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(first.kind).toBe('reserved')
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'quota-active',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 1,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'quota-rate',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
    const unknown = authority.completeSpawn('quota-1', { outcome: 'unknown' })
    expect(unknown.outcome).toBe('unknown')
    expect(authority.getGrant('s1')).toMatchObject({ totalSpawns: 1, reservedSpawns: 1 })
    const replay = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'quota-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(replay).toEqual({ kind: 'replay', outcome: unknown })
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'quota-after-unknown',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
    now = 61_001
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'quota-1',
        nodeId: 'local',
        workspaceId: 'ws2',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'request-id-conflict' }))
    const secondAuthority = new SessionSpawnAuthority({ now: () => 1_000 })
    secondAuthority.grant(
      limits({ maxActiveChildren: 3, maxTotalSpawns: 1, maxSpawnsPerMinute: 5 }),
    )
    secondAuthority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'total-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    secondAuthority.completeSpawn('total-1', { outcome: 'accepted' })
    expect(() =>
      secondAuthority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'total-2',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
  })

  it('rolls back quota on definite refusal and keeps unknown reservations', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    authority.grant(limits({ maxActiveChildren: 1, maxTotalSpawns: 1 }))
    authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'refused-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    authority.completeSpawn('refused-1', {
      outcome: 'refused',
      code: 'create-refused',
      message: 'no',
    })
    expect(authority.getGrant('s1')).toMatchObject({ totalSpawns: 0 })
    const retry = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'refused-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(retry).toMatchObject({ kind: 'replay', outcome: { outcome: 'refused' } })
    const next = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'allowed-2',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(next.kind).toBe('reserved')
  })

  it('enforces finite limits and isolates deterministic ids by caller and host namespace', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    for (const field of [
      'expiresAt',
      'maxSpawnsPerMinute',
      'allowedNodeIds',
      'allowedWorkspaceIds',
    ]) {
      const request = { ...limits() } as Record<string, unknown>
      delete request[field]
      expect(() => authority.grant(request as never)).toThrowError(
        expect.objectContaining({ code: 'invalid-request' }),
      )
    }
    const first = new SessionSpawnAuthority({ now: () => 1_000 })
    const second = new SessionSpawnAuthority({ now: () => 1_000 })
    first.grant(limits({ sessionId: 'caller-a', profileId: 'profile-1', instanceId: 'instance-1' }))
    second.grant(
      limits({ sessionId: 'caller-b', profileId: 'profile-1', instanceId: 'instance-1' }),
    )
    const a = first.reserveSpawn({
      callerSessionId: 'caller-a',
      requestId: 'shared-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    const b = second.reserveSpawn({
      callerSessionId: 'caller-b',
      requestId: 'shared-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (a.kind !== 'reserved' || b.kind !== 'reserved') throw new Error('expected reservations')
    expect(a.reservation.sessionId).not.toBe(b.reservation.sessionId)
    expect(a.reservation.sessionId).toMatch(/^session-ts-[0-9a-f]{24}$/)
    const replayAuthority = new SessionSpawnAuthority({ now: () => 2_000 })
    replayAuthority.grant(
      limits({ sessionId: 'caller-a', profileId: 'profile-1', instanceId: 'instance-1' }),
    )
    const replay = replayAuthority.reserveSpawn({
      callerSessionId: 'caller-a',
      requestId: 'shared-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (replay.kind !== 'reserved') throw new Error('expected reservation')
    expect(replay.reservation.sessionId).toBe(a.reservation.sessionId)
  })

  it('enforces rate limits independently from active and total quotas', () => {
    let now = 1_000
    const authority = new SessionSpawnAuthority({ now: () => now })
    authority.grant(
      limits({
        maxActiveChildren: 5,
        maxTotalSpawns: 5,
        maxSpawnsPerMinute: 1,
        expiresAt: 100_000,
      }),
    )
    authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'rate-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'rate-2',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
    now = 61_001
    expect(
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'rate-2',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }).kind,
    ).toBe('reserved')
  })

  it('counts accepted lineage children even when the caller supplies a stale active count', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    authority.grant(
      limits({
        maxActiveChildren: 2,
        maxTotalSpawns: 5,
        maxSpawnsPerMinute: 5,
        expiresAt: 100_000,
      }),
    )
    const activeIds: string[] = []
    for (const requestId of ['child-a', 'child-b']) {
      const reserved = authority.reserveSpawn({
        callerSessionId: 's1',
        requestId,
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      })
      if (reserved.kind !== 'reserved') throw new Error('expected reservation')
      authority.completeSpawn(requestId, { outcome: 'accepted' })
      activeIds.push(reserved.reservation.sessionId)
    }
    authority.syncActiveChildren('s1', activeIds)
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'child-c',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 1,
      }),
    ).toThrowError(expect.objectContaining({ code: 'quota-exhausted' }))
  })

  it('persists policies, suspends them on startup, and requires an active guard', () => {
    const statePath = tempState()
    let now = 1_000
    const authority = new SessionSpawnAuthority({ statePath, now: () => now })
    expect(() => authority.setPolicy(policy())).toThrowError(
      expect.objectContaining({ code: 'schedule-guard-unavailable' }),
    )
    authority.setGuardActive(true)
    expect(() =>
      authority.setPolicy(
        policy({
          taskId: 'task-session',
          targetPin: {
            kind: 'session',
            workspaceId: 'ws1',
          } as never,
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    const saved = authority.setPolicy(policy())
    expect(saved).toMatchObject({ suspended: false, approvedAt: 1_000 })
    expect(readFileSync(statePath, 'utf8')).toContain('task-1')
    expect(() => authority.approvePolicy('missing')).toThrowError(
      expect.objectContaining({ code: 'policy-not-found' }),
    )
    authority.suspendPolicy('task-1', 'test')
    expect(authority.getPolicy('task-1')).toMatchObject({ suspended: true })
    const active = authority.approvePolicy('task-1')
    expect(active).toMatchObject({ suspended: false, approvedAt: 1_000 })
    const restored = new SessionSpawnAuthority({ statePath, now: () => 2_000 })
    expect(restored.getGrant('s1')).toBeUndefined()
    expect(() =>
      restored.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'after-restart',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-required' }))
    expect(restored.getPolicy('task-1')).toMatchObject({
      suspended: true,
      approvedAt: 1_000,
    })
    expect(() => restored.approvePolicy('task-1')).toThrowError(
      expect.objectContaining({ code: 'schedule-guard-unavailable' }),
    )
    restored.setGuardActive(true)
    expect(restored.approvePolicy('task-1')).toMatchObject({
      suspended: false,
      approvedAt: 2_000,
    })
    now = 2_000
    const second = new SessionSpawnAuthority({ statePath, now: () => 3_000 })
    expect(second.getPolicy('task-1')?.suspended).toBe(true)
  })

  it('fails closed on corrupt policy state without overwriting it', () => {
    const statePath = tempState()
    writeFileSync(statePath, '{not-json', 'utf8')
    const authority = new SessionSpawnAuthority({ statePath, now: () => 1_000 })
    expect(authority.getPolicy('task-1')).toBeUndefined()
    authority.setGuardActive(true)
    expect(() => authority.setPolicy(policy())).toThrowError(
      expect.objectContaining({ code: 'policy-state-corrupt' }),
    )
    expect(readFileSync(statePath, 'utf8')).toBe('{not-json')
  })

  it('binds automation grants to the approved policy occurrence and replaces old occurrences', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    authority.setGuardActive(true)
    authority.setPolicy(policy())
    const first = authority.attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'session-auto',
      occurrenceKey: 'msg-1',
    })
    expect(first).toMatchObject({
      sessionId: 'session-auto',
      source: 'automation',
      taskId: 'task-1',
      campaign: 'schedule:task-1',
      occurrenceKey: 'msg-1',
      expiresAt: 31_000,
    })
    authority.reserveSpawn({
      callerSessionId: 'session-auto',
      requestId: 'auto-spawn-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    const second = authority.attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'session-auto',
      occurrenceKey: 'msg-2',
    })
    expect(second).toMatchObject({ occurrenceKey: 'msg-2', totalSpawns: 0 })
    authority.suspendPolicy('task-1', 'retarget')
    expect(
      authority.attachAutomationGrant({
        taskId: 'task-1',
        sessionId: 'session-auto',
        occurrenceKey: 'msg-3',
      }),
    ).toBeUndefined()
  })

  it('clamps automation child policy to the occurrence grant and revokes automation lineage on guard loss', () => {
    let now = 1_000
    const authority = new SessionSpawnAuthority({ now: () => now })
    authority.setGuardActive(true)
    const childPolicy: ChildSpawnPolicy = {
      operations: ['spawn'],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 1,
      maxTotalSpawns: 2,
      maxSpawnsPerMinute: 1,
      remainingDepth: 0,
      expiresAt: 50_000,
    }
    authority.setPolicy(
      policy({
        remainingDepth: 1,
        grantTtlMs: 100,
        expiresAt: 100_000,
        childPolicy,
      }),
    )
    const parent = authority.attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'session-auto',
      occurrenceKey: 'msg-1',
    })
    expect(parent).toMatchObject({ expiresAt: 1_100 })
    expect(parent?.childPolicy?.expiresAt).toBe(1_100)
    const reserved = authority.reserveSpawn({
      callerSessionId: 'session-auto',
      requestId: 'auto-child-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    authority.completeSpawn('auto-child-1', { outcome: 'accepted' })
    const childId = reserved.reservation.sessionId
    expect(authority.getGrant(childId)?.expiresAt).toBe(1_100)
    now = 1_200
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: childId,
        requestId: 'auto-grandchild-1',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-expired' }))

    now = 1_000
    authority.setPolicy(
      policy({
        remainingDepth: 1,
        grantTtlMs: 10_000,
        expiresAt: 100_000,
        childPolicy: { ...childPolicy, expiresAt: 50_000 },
      }),
    )
    authority.attachAutomationGrant({
      taskId: 'task-1',
      sessionId: 'session-auto-2',
      occurrenceKey: 'msg-2',
    })
    const second = authority.reserveSpawn({
      callerSessionId: 'session-auto-2',
      requestId: 'auto-child-2',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (second.kind !== 'reserved') throw new Error('expected reservation')
    authority.completeSpawn('auto-child-2', { outcome: 'accepted' })
    const child2 = second.reservation.sessionId
    expect(authority.getGrant(child2)).toBeDefined()
    authority.setGuardActive(false)
    expect(authority.getGrant('session-auto-2')?.revoked).toBe(true)
    expect(authority.getGrant(child2)?.revoked).toBe(true)
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 'session-auto-2',
        requestId: 'auto-child-3',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'grant-revoked' }))
  })

  it('namespaces Automation session ids by the trusted Host profile and instance', () => {
    const first = new SessionSpawnAuthority({
      now: () => 1_000,
      profileId: 'profile-a',
      instanceId: 'instance-a',
    })
    const second = new SessionSpawnAuthority({
      now: () => 1_000,
      profileId: 'profile-b',
      instanceId: 'instance-a',
    })
    const reserve = (authority: SessionSpawnAuthority) => {
      authority.setGuardActive(true)
      authority.setPolicy(policy())
      authority.attachAutomationGrant({
        taskId: 'task-1',
        sessionId: 'automation-session',
        occurrenceKey: 'msg-1',
      })
      const result = authority.reserveSpawn({
        callerSessionId: 'automation-session',
        requestId: 'same-request',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      })
      if (result.kind !== 'reserved') throw new Error('expected reservation')
      return result.reservation.sessionId
    }
    expect(reserve(first)).not.toBe(reserve(second))
  })
})

describe('SessionSpawnAuthority managed-child provenance', () => {
  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'session-tools-provenance-'))
    dirs.push(dir)
    return dir
  }

  function stored(path: string): {
    children: string[]
    pending: { requestId: string; reservationSessionId: string }[]
  } {
    return JSON.parse(readFileSync(path, 'utf8')) as {
      children: string[]
      pending: { requestId: string; reservationSessionId: string }[]
    }
  }

  it('persists the intent before creation, records the actual returned id, and survives dispose', () => {
    const path = join(tempDir(), 'managed-children.json')
    const authority = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    authority.grant(limits({ expiresAt: 100_000 }))
    const reserved = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'req-1',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    expect(stored(path).pending).toEqual([
      expect.objectContaining({
        requestId: 'req-1',
        reservationSessionId: reserved.reservation.sessionId,
      }),
    ])
    expect(stored(path).children).toEqual([])
    const accepted = authority.completeSpawn('req-1', {
      outcome: 'accepted',
      sessionId: 'session-controller-actual',
    })
    expect(accepted).toMatchObject({
      outcome: 'accepted',
      sessionId: 'session-controller-actual',
    })
    expect(stored(path).children).toEqual(['session-controller-actual'])
    expect(stored(path).pending).toEqual([])
    authority.dispose()

    const restarted = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(restarted.isManagedChild('session-controller-actual')).toBe(true)
    expect(restarted.isManagedChild(`session-ts-${'a'.repeat(24)}`)).toBe(true)
    expect(restarted.isManagedChild('session-ordinary')).toBe(false)
    expect(restarted.managedChildStateError()).toBeUndefined()
    expect(restarted.getGrant('s1')).toBeUndefined()
  })

  it('aborts reservation without consuming quota when the pending intent cannot be persisted', () => {
    const dir = tempDir()
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x', 'utf8')
    const authority = new SessionSpawnAuthority({
      now: () => 1_000,
      managedChildrenPath: join(blocker, 'managed-children.json'),
    })
    authority.grant(limits({ expiresAt: 100_000, maxTotalSpawns: 1 }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'req-fail',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'managed-child-state-persist-failed' }))
    expect(authority.getGrant('s1')?.totalSpawns).toBe(0)
    expect(authority.managedChildStateError()).toBe('managed-child-state-persist-failed')
  })

  it('keeps the child in memory and fail-closed after completion persistence fails', () => {
    const dir = tempDir()
    const stateDir = join(dir, 'state')
    const path = join(stateDir, 'managed-children.json')
    const authority = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    authority.grant(limits({ expiresAt: 100_000 }))
    const reserved = authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'req-write-fail',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    const pendingContent = readFileSync(path, 'utf8')
    rmSync(stateDir, { recursive: true, force: true })
    writeFileSync(stateDir, 'blocker', 'utf8')
    const accepted = authority.completeSpawn('req-write-fail', {
      outcome: 'accepted',
      sessionId: 'session-actual-write-fail',
    })
    expect(accepted).toMatchObject({
      outcome: 'accepted',
      sessionId: 'session-actual-write-fail',
    })
    expect(authority.isManagedChild('session-actual-write-fail')).toBe(true)
    expect(authority.managedChildStateError()).toBe('managed-child-state-persist-failed')

    rmSync(stateDir, { recursive: true, force: true })
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(path, pendingContent, 'utf8')
    const restarted = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(restarted.managedChildStateError()).toBe('managed-child-state-pending')
    expect(restarted.isManagedChild('session-actual-write-fail')).toBe(false)
  })

  it('keeps the pending intent and fails closed on unknown spawn outcomes', () => {
    const path = join(tempDir(), 'managed-children.json')
    const authority = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    authority.grant(limits({ expiresAt: 100_000 }))
    authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'req-unknown',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    const outcome = authority.completeSpawn('req-unknown', { outcome: 'unknown' })
    expect(outcome).toMatchObject({ outcome: 'unknown' })
    expect(authority.managedChildStateError()).toBe('managed-child-state-uncertain')
    expect(stored(path).pending).toHaveLength(1)
    const restarted = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(restarted.managedChildStateError()).toBe('managed-child-state-pending')
    expect(stored(path).pending).toHaveLength(1)
  })

  it('removes the pending intent on definite refusal', () => {
    const path = join(tempDir(), 'managed-children.json')
    const authority = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    authority.grant(limits({ expiresAt: 100_000 }))
    authority.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'req-refused',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    authority.completeSpawn('req-refused', { outcome: 'refused', code: 'invalid-request' })
    expect(stored(path).pending).toEqual([])
    const restarted = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(restarted.managedChildStateError()).toBeUndefined()
  })

  it('fails closed on a corrupt record without overwriting it', () => {
    const path = join(tempDir(), 'managed-children.json')
    writeFileSync(path, '{not-json', 'utf8')
    const authority = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(authority.managedChildStateError()).toBe('managed-child-state-corrupt')
    expect(authority.isManagedChild(`session-ts-${'d'.repeat(24)}`)).toBe(true)
    authority.grant(limits({ expiresAt: 100_000, maxTotalSpawns: 1 }))
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'req-corrupt',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(expect.objectContaining({ code: 'managed-child-state-persist-failed' }))
    expect(authority.getGrant('s1')?.totalSpawns).toBe(0)
    expect(readFileSync(path, 'utf8')).toBe('{not-json')
  })

  it('keeps a startup pending intent while allowing an already-granted spawn to record its child', () => {
    const path = join(tempDir(), 'managed-children.json')
    const first = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    first.grant(limits({ expiresAt: 100_000 }))
    first.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'old-interrupted',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    const restarted = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(restarted.managedChildStateError()).toBe('managed-child-state-pending')
    restarted.grant(limits({ expiresAt: 100_000 }))
    const next = restarted.reserveSpawn({
      callerSessionId: 's1',
      requestId: 'new-request',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (next.kind !== 'reserved') throw new Error('expected reservation')
    restarted.completeSpawn('new-request', {
      outcome: 'accepted',
      sessionId: 'session-new-actual',
    })
    expect(restarted.managedChildStateError()).toBe('managed-child-state-pending')
    expect(stored(path).pending.map((intent) => intent.requestId)).toEqual(['old-interrupted'])
    expect(stored(path).children).toContain('session-new-actual')
    const after = new SessionSpawnAuthority({ now: () => 1_000, managedChildrenPath: path })
    expect(after.managedChildStateError()).toBe('managed-child-state-pending')
    expect(after.isManagedChild('session-new-actual')).toBe(true)
  })

  it('makes dispose terminal for every grant-creation and reactivation entry', () => {
    const authority = new SessionSpawnAuthority({ now: () => 1_000 })
    authority.setGuardActive(true)
    authority.setPolicy(policy())
    authority.approvePolicy('task-1')
    authority.dispose()
    expect(authority.isDisposed()).toBe(true)
    const disposed = expect.objectContaining({ code: 'session-service-unavailable' })
    expect(() => authority.grant(limits())).toThrowError(disposed)
    expect(() => authority.revoke('s1')).toThrowError(disposed)
    expect(() =>
      authority.reserveSpawn({
        callerSessionId: 's1',
        requestId: 'after-dispose',
        nodeId: 'local',
        workspaceId: 'ws1',
        activeChildren: 0,
      }),
    ).toThrowError(disposed)
    expect(() => authority.completeSpawn('after-dispose', { outcome: 'refused' })).toThrowError(
      disposed,
    )
    expect(() => authority.setGuardActive(true)).toThrowError(disposed)
    expect(() => authority.setPolicy(policy())).toThrowError(disposed)
    expect(() => authority.approvePolicy('task-1')).toThrowError(disposed)
    expect(() => authority.suspendPolicy('task-1')).toThrowError(disposed)
    expect(() => authority.clearPolicy('task-1')).toThrowError(disposed)
    expect(() =>
      authority.attachAutomationGrant({
        taskId: 'task-1',
        sessionId: 'automation-session',
        occurrenceKey: 'msg-1',
      }),
    ).toThrowError(disposed)
    expect(authority.getGrant('automation-session')).toBeUndefined()
  })
})
