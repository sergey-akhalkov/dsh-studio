import { describe, expect, it } from 'vitest'
import {
  type ProtectedAuthorizationResult,
  type ProtectedAuthorizeInput,
  type ProtectedBinding,
  type ProtectedEvidence,
  ProtectedExecutor,
} from '../../src/host/protected-execution.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function binding(overrides: Partial<ProtectedBinding> = {}): ProtectedBinding {
  return {
    workspace: 'workspace-a',
    session: 'session-1',
    turn: 'turn-1',
    generation: 1,
    callId: 'call-1',
    owner: 'owner-a',
    head: 'a'.repeat(40),
    inputDigest: 'digest-1',
    operation: 'archive',
    operationFingerprint: 'op-1',
    ...overrides,
  }
}

function fresh(current: ProtectedBinding): ProtectedEvidence {
  return { ok: true, binding: { ...current } }
}

function harness() {
  let clock = 1_000
  let token = 0
  const executor = new ProtectedExecutor({
    now: () => clock,
    idFactory: () => {
      token += 1
      return `auth-${token}`
    },
    ttlMs: 100,
  })
  return {
    executor,
    at: (value: number) => {
      clock = value
    },
    advance: (milliseconds: number) => {
      clock += milliseconds
    },
  }
}

function authorize(
  executor: ProtectedExecutor,
  input: ProtectedAuthorizeInput,
): Extract<ProtectedAuthorizationResult, { ok: true }> {
  const result = executor.authorize(input)
  if (!result.ok) throw new Error(`expected authorization: ${result.reason}`)
  return result
}

describe('ProtectedExecutor', () => {
  it('executes a valid one-time authorization only with exact fresh evidence', async () => {
    const { executor } = harness()
    const expected = binding()
    const grant = authorize(executor, { binding: expected })
    expect(grant).toEqual({
      ok: true,
      status: 'queued',
      authorizationId: 'auth-1',
      expiresAt: 1_100,
    })

    let executions = 0
    const result = await executor.execute({
      authorizationId: grant.authorizationId,
      binding: expected,
      revalidate: (current) => fresh(current),
      operation: async (current) => {
        executions += 1
        expect(current).toEqual(expected)
        return 'archived'
      },
    })
    expect(result).toEqual({ ok: true, value: 'archived' })
    expect(executions).toBe(1)
  })

  it('rejects replay and lets only one concurrent contender win', async () => {
    const { executor } = harness()
    const expected = binding()
    const grant = authorize(executor, { binding: expected })
    const gate = deferred<ProtectedEvidence>()
    let executions = 0
    const operation = (): string => {
      executions += 1
      return 'done'
    }

    const first = executor.execute({
      authorizationId: grant.authorizationId,
      binding: expected,
      revalidate: () => gate.promise,
      operation,
    })
    const contender = await executor.execute({
      authorizationId: grant.authorizationId,
      binding: expected,
      revalidate: (current) => fresh(current),
      operation,
    })
    if (contender.ok) throw new Error('expected the concurrent contender to be refused')
    expect(contender.status).toBe('DENY')
    expect(executions).toBe(0)

    gate.resolve(fresh(expected))
    expect(await first).toEqual({ ok: true, value: 'done' })
    expect(executions).toBe(1)

    const replay = await executor.execute({
      authorizationId: grant.authorizationId,
      binding: expected,
      revalidate: (current) => fresh(current),
      operation,
    })
    expect(replay.ok).toBe(false)
    expect(executions).toBe(1)
  })

  it('rejects changed inputs, HEAD, session, owner or generation in the request', async () => {
    const { executor } = harness()
    const changes: Partial<ProtectedBinding>[] = [
      { inputDigest: 'digest-2' },
      { head: 'b'.repeat(40) },
      { session: 'session-2' },
      { owner: 'owner-b' },
      { generation: 2 },
      { turn: 'turn-2' },
      { callId: 'call-2' },
      { workspace: 'workspace-b' },
      { operationFingerprint: 'op-2' },
      { operation: 'managed-merge' },
    ]
    for (const change of changes) {
      const expected = binding()
      const grant = authorize(executor, { binding: expected })
      let executions = 0
      const result = await executor.execute({
        authorizationId: grant.authorizationId,
        binding: binding(change),
        revalidate: (current) => fresh(current),
        operation: () => {
          executions += 1
        },
      })
      if (result.ok) throw new Error('expected the changed request to be refused')
      expect(result.status).toBe('DENY')
      expect(executions).toBe(0)
      const burned = await executor.execute({
        authorizationId: grant.authorizationId,
        binding: expected,
        revalidate: (current) => fresh(current),
        operation: () => {
          executions += 1
        },
      })
      expect(burned.ok).toBe(false)
      expect(executions).toBe(0)
    }
  })

  it('rejects changed inputs, HEAD, session or owner in fresh revalidation evidence', async () => {
    const { executor } = harness()
    const changes: Partial<ProtectedBinding>[] = [
      { inputDigest: 'digest-2' },
      { head: 'b'.repeat(40) },
      { session: 'session-2' },
      { owner: 'owner-b' },
      { generation: 2 },
    ]
    for (const change of changes) {
      const expected = binding()
      const grant = authorize(executor, { binding: expected })
      let executions = 0
      const result = await executor.execute({
        authorizationId: grant.authorizationId,
        binding: expected,
        revalidate: () => fresh(binding(change)),
        operation: () => {
          executions += 1
        },
      })
      if (result.ok) throw new Error('expected changed evidence to be refused')
      expect(result.status).toBe('DENY')
      expect(result.reason).toContain('changed')
      expect(executions).toBe(0)
    }
  })

  it('revokes on stop, cancel, external activity and owner generation change', async () => {
    const { executor } = harness()
    const stopped = binding()
    authorize(executor, { binding: stopped })
    expect(executor.revoke({ session: stopped.session, turn: stopped.turn }, 'user stop')).toBe(1)
    let executions = 0
    const afterStop = await executor.execute({
      authorizationId: 'auth-1',
      binding: stopped,
      revalidate: (current) => fresh(current),
      operation: () => {
        executions += 1
      },
    })
    expect(afterStop.ok).toBe(false)
    expect(executions).toBe(0)

    const cancelled = binding({ callId: 'call-2' })
    const cancelGrant = authorize(executor, { binding: cancelled })
    const gate = deferred<ProtectedEvidence>()
    const inFlight = executor.execute({
      authorizationId: cancelGrant.authorizationId,
      binding: cancelled,
      revalidate: () => gate.promise,
      operation: () => {
        executions += 1
      },
    })
    expect(executor.revoke({ callId: cancelled.callId }, 'cancelled')).toBe(1)
    gate.resolve(fresh(cancelled))
    const afterCancel = await inFlight
    expect(afterCancel.ok).toBe(false)
    expect(executions).toBe(0)

    const firstWorkspace = binding({ workspace: 'workspace-a', callId: 'call-3' })
    const otherWorkspace = binding({ workspace: 'workspace-b', callId: 'call-4' })
    const firstGrant = authorize(executor, { binding: firstWorkspace })
    const otherGrant = authorize(executor, { binding: otherWorkspace })
    expect(executor.revoke({ workspace: 'workspace-a' }, 'external write')).toBe(1)
    const afterExternal = await executor.execute({
      authorizationId: firstGrant.authorizationId,
      binding: firstWorkspace,
      revalidate: (current) => fresh(current),
      operation: () => {
        executions += 1
      },
    })
    expect(afterExternal.ok).toBe(false)
    const stillValid = await executor.execute({
      authorizationId: otherGrant.authorizationId,
      binding: otherWorkspace,
      revalidate: (current) => fresh(current),
      operation: () => ++executions,
    })
    expect(stillValid).toEqual({ ok: true, value: 1 })

    const staleGeneration = binding({ callId: 'call-5', owner: 'owner-c', generation: 3 })
    const staleGrant = authorize(executor, { binding: staleGeneration })
    expect(executor.revoke({ owner: 'owner-c', generation: 3 }, 'owner replaced')).toBe(1)
    const afterOwner = await executor.execute({
      authorizationId: staleGrant.authorizationId,
      binding: staleGeneration,
      revalidate: (current) => fresh(current),
      operation: () => {
        executions += 1
      },
    })
    expect(afterOwner.ok).toBe(false)
    expect(executions).toBe(1)
  })

  it('dispose revokes pending and in-flight authorizations and refuses future work', async () => {
    const { executor } = harness()
    const pending = binding({ callId: 'call-1' })
    const running = binding({ callId: 'call-2' })
    const pendingGrant = authorize(executor, { binding: pending })
    const runningGrant = authorize(executor, { binding: running })
    const gate = deferred<ProtectedEvidence>()
    let executions = 0
    const inFlight = executor.execute({
      authorizationId: runningGrant.authorizationId,
      binding: running,
      revalidate: () => gate.promise,
      operation: () => {
        executions += 1
      },
    })
    executor.dispose('host unloaded')
    gate.resolve(fresh(running))
    const afterDispose = await inFlight
    expect(afterDispose.ok).toBe(false)
    expect(executions).toBe(0)
    const pendingResult = await executor.execute({
      authorizationId: pendingGrant.authorizationId,
      binding: pending,
      revalidate: (current) => fresh(current),
      operation: () => {
        executions += 1
      },
    })
    expect(pendingResult.ok).toBe(false)
    expect(executor.authorize({ binding: binding() })).toEqual({
      ok: false,
      status: 'DENY',
      reason: 'host unloaded',
    })
    expect(executions).toBe(0)
  })

  it('fails closed without executing on missing, malformed or refused evidence', async () => {
    const { executor } = harness()
    const expected = binding()
    const cases: {
      readonly name: string
      readonly revalidate: () => ProtectedEvidence | Promise<ProtectedEvidence>
      readonly status: 'PENDING' | 'DENY'
    }[] = [
      {
        name: 'pending evidence',
        revalidate: () => ({ ok: false, status: 'PENDING', reason: 'store revision pending' }),
        status: 'PENDING',
      },
      {
        name: 'stale evidence',
        revalidate: () => ({ ok: false, status: 'DENY', reason: 'lease epoch is stale' }),
        status: 'DENY',
      },
      {
        name: 'thrown revalidation',
        revalidate: () => {
          throw new Error('git unavailable')
        },
        status: 'DENY',
      },
      {
        name: 'missing evidence',
        revalidate: () => undefined as unknown as ProtectedEvidence,
        status: 'DENY',
      },
      {
        name: 'evidence without binding',
        revalidate: () => ({ ok: true }) as unknown as ProtectedEvidence,
        status: 'DENY',
      },
      {
        name: 'incomplete evidence binding',
        revalidate: () => ({ ok: true, binding: binding({ head: '' }) }),
        status: 'DENY',
      },
    ]
    for (const entry of cases) {
      const grant = authorize(executor, { binding: expected })
      let executions = 0
      const result = await executor.execute({
        authorizationId: grant.authorizationId,
        binding: expected,
        revalidate: entry.revalidate,
        operation: () => {
          executions += 1
        },
      })
      if (result.ok) throw new Error(`expected ${entry.name} to be refused`)
      expect(result.status, entry.name).toBe(entry.status)
      expect(executions, entry.name).toBe(0)
      const replay = await executor.execute({
        authorizationId: grant.authorizationId,
        binding: expected,
        revalidate: (current) => fresh(current),
        operation: () => {
          executions += 1
        },
      })
      expect(replay.ok, entry.name).toBe(false)
      expect(executions, entry.name).toBe(0)
    }

    const missingGrant = authorize(executor, { binding: expected })
    let executions = 0
    const missingRevalidate = await executor.execute({
      authorizationId: missingGrant.authorizationId,
      binding: expected,
      revalidate: undefined as unknown as () => ProtectedEvidence,
      operation: () => {
        executions += 1
      },
    })
    expect(missingRevalidate.ok).toBe(false)
    expect(executions).toBe(0)
    const unknown = await executor.execute({
      authorizationId: 'auth-missing',
      binding: expected,
      revalidate: (current) => fresh(current),
      operation: () => {
        executions += 1
      },
    })
    expect(unknown.ok).toBe(false)
    expect(executions).toBe(0)
  })

  it('expires against the fake clock, clamps to the prepared deadline and rejects bad input', async () => {
    const { executor, advance, at } = harness()
    const expected = binding()
    const clamped = authorize(executor, { binding: expected, expiresAt: 1_050 })
    expect(clamped.expiresAt).toBe(1_050)
    const ceiling = authorize(executor, { binding: expected, expiresAt: 5_000 })
    expect(ceiling.expiresAt).toBe(1_100)

    expect(executor.authorize({ binding: expected, expiresAt: 1_000 })).toEqual({
      ok: false,
      status: 'DENY',
      reason: 'the protected authorization deadline is not in the future',
    })
    expect(executor.authorize({ binding: binding({ workspace: '' }) }).ok).toBe(false)
    expect(executor.authorize({ binding: binding({ generation: -1 }) }).ok).toBe(false)

    let executions = 0
    advance(49)
    expect(
      await executor.execute({
        authorizationId: clamped.authorizationId,
        binding: expected,
        revalidate: (current) => fresh(current),
        operation: () => ++executions,
      }),
    ).toEqual({ ok: true, value: 1 })
    advance(51)
    const expired = await executor.execute({
      authorizationId: ceiling.authorizationId,
      binding: expected,
      revalidate: (current) => fresh(current),
      operation: () => ++executions,
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.reason).toContain('expired')
    expect(executions).toBe(1)

    at(2_000)
    const runningGrant = authorize(executor, { binding: expected, expiresAt: 2_050 })
    const gate = deferred<ProtectedEvidence>()
    const inFlight = executor.execute({
      authorizationId: runningGrant.authorizationId,
      binding: expected,
      revalidate: () => gate.promise,
      operation: () => ++executions,
    })
    at(2_050)
    gate.resolve(fresh(expected))
    const staleBeforeCommit = await inFlight
    expect(staleBeforeCommit.ok).toBe(false)
    if (!staleBeforeCommit.ok) expect(staleBeforeCommit.reason).toContain('expired')
    expect(executions).toBe(1)
  })
})
