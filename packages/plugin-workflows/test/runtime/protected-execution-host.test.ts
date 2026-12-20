import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import type { ProtectedBinding } from '../../src/host/protected-execution.ts'
import {
  PREPARED_RETRY_FALLBACK,
  PREPARED_RETRY_REASON,
  type ProtectedAuthority,
  ProtectedExecutionHost,
  type ProtectedHostRefusal,
  type ProtectedPrepareInput,
  type ProtectedPrepareResult,
  type ProtectedStoreBody,
  signProtectedStore,
} from '../../src/host/protected-execution-host.ts'
import type {
  DecisionBoundaries,
  DefinitionsState,
  PreparedDecision,
  ProtectedOperation,
  RuntimeLease,
} from '../../src/host/runtime/contracts.ts'
import { LeaseManager } from '../../src/host/runtime/leases.ts'
import type { RequiredProducerFrontier } from '../../src/host/runtime/projection-exchange.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'

const WORKSPACE = 'workspace-a'
const SCOPE = 'scope-1'
const OWNER = 'owner-a'
const AUTH = HostAuth.fromKey('protected-host-test-key-0123456789')
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const SHA_D = 'd'.repeat(40)
const DEFAULT_REQUIRED_FRONTIERS: readonly RequiredProducerFrontier[] = [
  { producerId: 'host-a', producerEpoch: 1, sequence: 4 },
]

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

function gate(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function expectPrepared(
  result: ProtectedPrepareResult,
): asserts result is Extract<ProtectedPrepareResult, { ok: true }> {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(`expected prepared authorization: ${result.reason}`)
}

function expectRefusal(
  result: unknown,
  status: 'PENDING' | 'DENY',
  code: ProtectedHostRefusal['code'],
  retryable: boolean,
): asserts result is ProtectedHostRefusal {
  expect(result).toMatchObject({ ok: false, status, code, retryable })
  const refusal = result as ProtectedHostRefusal
  expect(refusal.reason.length).toBeGreaterThan(0)
  expect(refusal.reason.length).toBeLessThanOrEqual(300)
}

function defaultBody(): ProtectedStoreBody {
  return {
    workspace: WORKSPACE,
    storeRevision: 'store-1',
    changeRevision: 'change-1',
    evidenceRevision: 'evidence-1',
    ownerFrontier: 1,
    evaluatedThrough: 7,
    head: SHA_A,
    inputDigest: 'digest-1',
    frontiers: [{ producerId: 'host-a', producerEpoch: 1, sequence: 5 }],
    refs: {
      'refs/heads/feature': SHA_B,
      'refs/heads/main': SHA_C,
    },
  }
}

interface HostState {
  readonly clock: { value: number }
  body: ProtectedStoreBody
  worker: 'ready' | 'degraded'
  read: () =>
    | ReturnType<typeof signProtectedStore>
    | undefined
    | Promise<ReturnType<typeof signProtectedStore> | undefined>
}

interface SetupOptions {
  readonly operation?: ProtectedOperation
  readonly fingerprint?: string
  readonly body?: Partial<ProtectedStoreBody>
  readonly definitionsState?: DefinitionsState
  readonly ttlMs?: number
  readonly canDefer?: (operation: ProtectedOperation) => boolean
}

async function setup(options: SetupOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-protected-host-'))
  directories.push(directory)
  const operation = options.operation ?? 'archive'
  const fingerprint = options.fingerprint ?? `op-${operation}`
  const state: HostState = {
    clock: { value: 1000 },
    body: { ...defaultBody(), ...(options.body ?? {}) },
    worker: 'ready',
    read: () => signProtectedStore(state.body, AUTH),
  }
  const projections = new ProjectionStore()
  const requiredFrontiers = DEFAULT_REQUIRED_FRONTIERS
  let seeded: { boundaries: DecisionBoundaries; decision: PreparedDecision } | undefined
  let tokens = 0

  const reseed = (seed: { definitionsState?: DefinitionsState } = {}): DecisionBoundaries => {
    const definitionsState = seed.definitionsState ?? { state: 'ready', revision: 'defs-1' }
    const workspaceGeneration = projections.snapshot(WORKSPACE).generation + 1
    const boundaries: DecisionBoundaries = {
      runtimeEpoch: 1,
      workspaceGeneration,
      definitionsRevision: definitionsState.revision,
      storeRevision: state.body.storeRevision,
      changeRevision: state.body.changeRevision,
      evidenceRevision: state.body.evidenceRevision,
      ownerFrontier: state.body.ownerFrontier,
      evaluatedThrough: state.body.evaluatedThrough,
    }
    const decision: PreparedDecision = {
      scopeId: SCOPE,
      operation,
      verdict: 'ALLOW',
      reason: 'fresh protected decision',
      boundaries,
      operationFingerprint: fingerprint,
      expiresAt: 10_000,
      authorizationId: 'decision-auth-1',
    }
    projections.applyDelta({
      workspaceId: WORKSPACE,
      runtimeEpoch: boundaries.runtimeEpoch,
      generation: workspaceGeneration,
      evaluatedThrough: boundaries.evaluatedThrough,
      definitionsRevision: definitionsState.revision,
      storeRevision: boundaries.storeRevision,
      definitionsState,
      decisions:
        definitionsState.state === 'ready' || definitionsState.state === 'empty' ? [decision] : [],
    })
    seeded = { boundaries, decision }
    return boundaries
  }

  reseed(
    options.definitionsState === undefined ? {} : { definitionsState: options.definitionsState },
  )
  const leases = new LeaseManager(directory, OWNER, {
    ttlMs: 1000,
    now: () => state.clock.value,
    lockWaitMs: 60,
    fence: () => state.body.storeRevision,
  })
  const lease = await leases.acquire()
  if (lease === undefined) throw new Error('test lease acquisition failed')
  const host = new ProtectedExecutionHost({
    projections,
    leases,
    auth: AUTH,
    readStore: () => state.read(),
    now: () => state.clock.value,
    idFactory: () => `auth-${++tokens}`,
    ttlMs: options.ttlMs ?? 5000,
    workerHealth: () => state.worker,
    ...(options.canDefer === undefined ? {} : { canDefer: options.canDefer }),
  })

  const makeBinding = (overrides: Partial<ProtectedBinding> = {}): ProtectedBinding => ({
    workspace: WORKSPACE,
    session: 'session-1',
    turn: 'turn-1',
    generation: 1,
    callId: 'call-1',
    owner: OWNER,
    head: state.body.head,
    inputDigest: state.body.inputDigest,
    operation,
    operationFingerprint: fingerprint,
    ...overrides,
  })

  const authority = (overrides: Partial<ProtectedAuthority> = {}): ProtectedAuthority => ({
    scopeId: SCOPE,
    boundaries: (seeded as { boundaries: DecisionBoundaries }).boundaries,
    requiredFrontiers,
    ...overrides,
  })

  const prepareInput = (overrides: Partial<ProtectedPrepareInput> = {}): ProtectedPrepareInput => ({
    binding: overrides.binding ?? makeBinding(),
    lease: overrides.lease ?? lease,
    authority: overrides.authority ?? authority(),
    ...(overrides.refUpdates === undefined ? {} : { refUpdates: overrides.refUpdates }),
    ...(overrides.expiresAt === undefined ? {} : { expiresAt: overrides.expiresAt }),
    ...(overrides.canDefer === undefined ? {} : { canDefer: overrides.canDefer }),
  })

  return {
    directory,
    state,
    projections,
    leases,
    lease,
    host,
    reseed,
    authority,
    prepareInput,
    makeBinding,
  }
}

describe('ProtectedExecutionHost', () => {
  it('executes one fresh prepared archive exactly once and refuses replay', async () => {
    const h = await setup()
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    expect(prepared).toEqual({
      ok: true,
      status: 'queued',
      authorizationId: 'auth-1',
      expiresAt: 6000,
    })
    let executions = 0
    const result = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: (binding) => {
        executions += 1
        expect(binding).toEqual(h.makeBinding())
        return 'archived'
      },
    })
    expect(result).toEqual({ ok: true, value: 'archived' })
    expect(executions).toBe(1)

    const replay = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        executions += 1
        return 'replayed'
      },
    })
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(executions).toBe(1)
  })

  it.each([
    ['managed-merge', 'op-pair-feature-main'],
    ['goal-completion', 'op-goal-complete'],
    ['workflows-start', 'op-workflows-start'],
    ['workflows-resume', 'op-workflows-resume'],
    ['workflows-cancel', 'op-workflows-cancel'],
    ['workflows-update', 'op-workflows-update'],
    ['workflows-note', 'op-workflows-note'],
    ['workflows-evidence', 'op-workflows-evidence'],
    ['workflows-adopt', 'op-workflows-adopt'],
    ['workflows-execution', 'op-workflows-execution'],
  ] as const)('executes protected %s once', async (operation, fingerprint) => {
    const h = await setup({ operation, fingerprint })
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    let executions = 0
    const result = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        executions += 1
        return operation
      },
    })
    expect(result).toEqual({ ok: true, value: operation })
    expect(executions).toBe(1)
  })

  it('applies the managed-merge expected-SHA ref transition once and executes once', async () => {
    const h = await setup({ operation: 'managed-merge', fingerprint: 'op-pair-feature-main' })
    const updates = [{ ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D }] as const
    const prepared = h.host.prepare(
      h.prepareInput({
        authority: h.authority({ approvedRefs: ['refs/heads/feature'] }),
        refUpdates: updates,
      }),
    )
    expectPrepared(prepared)
    const refs = new Map(Object.entries(h.state.body.refs ?? {}))
    let transitions = 0
    let merges = 0
    const result = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      refUpdates: updates,
      refTransition: async (given) => {
        transitions += 1
        const update = given[0]
        if (update === undefined) return { ok: false, reason: 'denied' }
        if (refs.get(update.ref) !== update.expectedOldSha)
          return { ok: false, reason: 'stale-sha' }
        refs.set(update.ref, update.newSha)
        return { ok: true }
      },
      operation: (binding) => {
        merges += 1
        expect(binding.operation).toBe('managed-merge')
        return 'merged'
      },
    })
    expect(result).toEqual({ ok: true, value: 'merged' })
    expect(transitions).toBe(1)
    expect(merges).toBe(1)
    expect(refs.get('refs/heads/feature')).toBe(SHA_D)
  })

  it('rejects stale-SHA before the ref transition and burns the authorization', async () => {
    const h = await setup({ operation: 'managed-merge', fingerprint: 'op-pair-feature-main' })
    const staleUpdates = [
      { ref: 'refs/heads/feature', expectedOldSha: SHA_D, newSha: SHA_A },
    ] as const
    const prepared = h.host.prepare(
      h.prepareInput({
        authority: h.authority({ approvedRefs: ['refs/heads/feature'] }),
        refUpdates: staleUpdates,
      }),
    )
    expectPrepared(prepared)
    let transitions = 0
    let operations = 0
    const stale = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      refUpdates: staleUpdates,
      refTransition: () => {
        transitions += 1
        return { ok: true }
      },
      operation: () => {
        operations += 1
        return 'merged'
      },
    })
    expectRefusal(stale, 'DENY', 'stale-sha', false)
    expect(transitions).toBe(0)
    expect(operations).toBe(0)
    const replay = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      refUpdates: [{ ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D }],
      refTransition: () => {
        transitions += 1
        return { ok: true }
      },
      operation: () => {
        operations += 1
        return 'merged'
      },
    })
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(transitions).toBe(0)
    expect(operations).toBe(0)

    const raced = await setup({ operation: 'managed-merge', fingerprint: 'op-pair-feature-main' })
    const racedUpdates = [
      { ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D },
    ] as const
    const racedPrepared = raced.host.prepare(
      raced.prepareInput({
        authority: raced.authority({ approvedRefs: ['refs/heads/feature'] }),
        refUpdates: racedUpdates,
      }),
    )
    expectPrepared(racedPrepared)
    let racedMerges = 0
    const race = await raced.host.execute({
      authorizationId: racedPrepared.authorizationId,
      binding: raced.makeBinding(),
      lease: raced.lease,
      refUpdates: racedUpdates,
      refTransition: () => ({ ok: false, reason: 'stale-sha' }),
      operation: () => {
        racedMerges += 1
        return 'merged'
      },
    })
    expectRefusal(race, 'DENY', 'stale-sha', false)
    expect(racedMerges).toBe(0)
  })

  it('binds exact approved ref updates at prepare and rejects unauthorized refs', async () => {
    const archive = await setup({ operation: 'archive', fingerprint: 'op-archive' })
    const prepared = archive.host.prepare(archive.prepareInput())
    expectPrepared(prepared)
    let transitions = 0
    let operations = 0
    const arbitrary = [{ ref: 'refs/heads/main', expectedOldSha: SHA_C, newSha: SHA_D }] as const
    const injected = await archive.host.execute({
      authorizationId: prepared.authorizationId,
      binding: archive.makeBinding(),
      lease: archive.lease,
      refUpdates: arbitrary,
      refTransition: () => {
        transitions += 1
        return { ok: true }
      },
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(injected, 'DENY', 'ref-unauthorized', false)
    expect(transitions).toBe(0)
    expect(operations).toBe(0)
    const replay = await archive.host.execute({
      authorizationId: prepared.authorizationId,
      binding: archive.makeBinding(),
      lease: archive.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(operations).toBe(0)

    const archiveWithRef = archive.host.prepare(
      archive.prepareInput({
        authority: archive.authority({ approvedRefs: ['refs/heads/main'] }),
        refUpdates: arbitrary,
      }),
    )
    expectRefusal(archiveWithRef, 'DENY', 'ref-unauthorized', false)
    for (const [operation, fingerprint] of [
      ['goal-completion', 'op-goal'],
      ['workflows-start', 'op-workflows-start'],
    ] as const) {
      const other = await setup({ operation, fingerprint })
      const refused = other.host.prepare(
        other.prepareInput({
          authority: other.authority({ approvedRefs: ['refs/heads/main'] }),
          refUpdates: arbitrary,
        }),
      )
      expectRefusal(refused, 'DENY', 'ref-unauthorized', false)
    }

    const merge = await setup({ operation: 'managed-merge', fingerprint: 'op-pair-feature-main' })
    const unapproved = merge.host.prepare(
      merge.prepareInput({ authority: merge.authority(), refUpdates: arbitrary }),
    )
    expectRefusal(unapproved, 'DENY', 'ref-unauthorized', false)
    const wrongTarget = merge.host.prepare(
      merge.prepareInput({
        authority: merge.authority({ approvedRefs: ['refs/heads/feature'] }),
        refUpdates: arbitrary,
      }),
    )
    expectRefusal(wrongTarget, 'DENY', 'ref-unauthorized', false)
    const tagUpdate = [{ ref: 'refs/tags/v1', expectedOldSha: SHA_B, newSha: SHA_D }] as const
    const tagTarget = merge.host.prepare(
      merge.prepareInput({
        authority: merge.authority({ approvedRefs: ['refs/tags/v1'] }),
        refUpdates: tagUpdate,
      }),
    )
    expectRefusal(tagTarget, 'DENY', 'ref-unauthorized', false)

    const approvedUpdates = [
      { ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D },
    ] as const
    const valid = merge.host.prepare(
      merge.prepareInput({
        authority: merge.authority({ approvedRefs: ['refs/heads/feature'] }),
        refUpdates: approvedUpdates,
      }),
    )
    expectPrepared(valid)
    const changed = [{ ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_A }] as const
    const changedResult = await merge.host.execute({
      authorizationId: valid.authorizationId,
      binding: merge.makeBinding(),
      lease: merge.lease,
      refUpdates: changed,
      refTransition: () => {
        transitions += 1
        return { ok: true }
      },
      operation: () => {
        operations += 1
        return 'merged'
      },
    })
    expectRefusal(changedResult, 'DENY', 'ref-unauthorized', false)
    expect(transitions).toBe(0)
    expect(operations).toBe(0)
  })

  it('executes no operation after revoke, dispose or expiry during async refTransition', async () => {
    const race = async (mode: 'revoke' | 'dispose' | 'expire', ttlMs?: number) => {
      const h = await setup({
        operation: 'managed-merge',
        fingerprint: 'op-pair-feature-main',
        ...(ttlMs === undefined ? {} : { ttlMs }),
      })
      const updates = [{ ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D }] as const
      const prepared = h.host.prepare(
        h.prepareInput({
          authority: h.authority({ approvedRefs: ['refs/heads/feature'] }),
          refUpdates: updates,
        }),
      )
      expectPrepared(prepared)
      const started = gate()
      const release = gate()
      let transitions = 0
      let operations = 0
      const running = h.host.execute({
        authorizationId: prepared.authorizationId,
        binding: h.makeBinding(),
        lease: h.lease,
        refUpdates: updates,
        refTransition: async () => {
          transitions += 1
          started.resolve()
          await release.promise
          return { ok: true }
        },
        operation: () => {
          operations += 1
          return 'merged'
        },
      })
      await started.promise
      if (mode === 'revoke') {
        expect(h.host.revoke({ session: 'session-1', turn: 'turn-1' }, 'user stop')).toBe(1)
      } else if (mode === 'dispose') {
        h.host.dispose('host unloaded')
      } else {
        h.state.clock.value = prepared.expiresAt
      }
      release.resolve()
      return { result: await running, transitions, operations }
    }

    const revoked = await race('revoke')
    expectRefusal(revoked.result, 'DENY', 'authorization-revoked', false)
    expect(revoked.transitions).toBe(1)
    expect(revoked.operations).toBe(0)

    const disposed = await race('dispose')
    expectRefusal(disposed.result, 'DENY', 'disposed', false)
    expect(disposed.transitions).toBe(1)
    expect(disposed.operations).toBe(0)

    const expired = await race('expire', 60)
    expectRefusal(expired.result, 'DENY', 'authorization-expired', false)
    expect(expired.transitions).toBe(1)
    expect(expired.operations).toBe(0)
  })

  it('checks revoke, dispose and expiry after delayed readStore before refTransition and operation', async () => {
    const race = async (mode: 'revoke' | 'dispose' | 'expire', ttlMs?: number) => {
      const h = await setup({
        operation: 'managed-merge',
        fingerprint: 'op-pair-feature-main',
        ...(ttlMs === undefined ? {} : { ttlMs }),
      })
      const updates = [{ ref: 'refs/heads/feature', expectedOldSha: SHA_B, newSha: SHA_D }] as const
      const prepared = h.host.prepare(
        h.prepareInput({
          authority: h.authority({ approvedRefs: ['refs/heads/feature'] }),
          refUpdates: updates,
        }),
      )
      expectPrepared(prepared)
      const started = gate()
      const release = gate()
      h.state.read = async () => {
        started.resolve()
        await release.promise
        return signProtectedStore(h.state.body, AUTH)
      }
      let transitions = 0
      let operations = 0
      const running = h.host.execute({
        authorizationId: prepared.authorizationId,
        binding: h.makeBinding(),
        lease: h.lease,
        refUpdates: updates,
        refTransition: () => {
          transitions += 1
          return { ok: true }
        },
        operation: () => {
          operations += 1
          return 'merged'
        },
      })
      await started.promise
      if (mode === 'revoke') {
        expect(h.host.revoke({ session: 'session-1', turn: 'turn-1' }, 'user stop')).toBe(1)
      } else if (mode === 'dispose') {
        h.host.dispose('host unloaded')
      } else {
        h.state.clock.value = prepared.expiresAt
      }
      release.resolve()
      return { result: await running, transitions, operations }
    }

    const revoked = await race('revoke')
    expectRefusal(revoked.result, 'DENY', 'authorization-revoked', false)
    expect(revoked.transitions).toBe(0)
    expect(revoked.operations).toBe(0)

    const disposed = await race('dispose')
    expectRefusal(disposed.result, 'DENY', 'disposed', false)
    expect(disposed.transitions).toBe(0)
    expect(disposed.operations).toBe(0)

    const expired = await race('expire', 60)
    expectRefusal(expired.result, 'DENY', 'authorization-expired', false)
    expect(expired.transitions).toBe(0)
    expect(expired.operations).toBe(0)
  })

  it('rejects wrong pair, wrong operation and wrong fingerprint', async () => {
    const h = await setup({ operation: 'managed-merge', fingerprint: 'op-pair-feature-main' })
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    let operations = 0
    const wrongPair = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding({ operationFingerprint: 'op-pair-other-main' }),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'merged'
      },
    })
    expectRefusal(wrongPair, 'DENY', 'binding-changed', false)
    expect(operations).toBe(0)
    const replay = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'merged'
      },
    })
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(operations).toBe(0)

    const archive = await setup({ operation: 'archive', fingerprint: 'op-archive' })
    const wrongOperation = archive.host.prepare(
      archive.prepareInput({
        binding: archive.makeBinding({
          operation: 'managed-merge',
          operationFingerprint: 'op-pair-feature-main',
        }),
      }),
    )
    expectRefusal(wrongOperation, 'PENDING', 'decision-unavailable', true)
    let archiveOperations = 0
    const archivePrepared = archive.host.prepare(archive.prepareInput())
    expectPrepared(archivePrepared)
    const mergeWithArchiveAuth = await archive.host.execute({
      authorizationId: archivePrepared.authorizationId,
      binding: archive.makeBinding({
        operation: 'managed-merge',
        operationFingerprint: 'op-pair-feature-main',
      }),
      lease: archive.lease,
      operation: () => {
        archiveOperations += 1
        return 'merged'
      },
    })
    expectRefusal(mergeWithArchiveAuth, 'DENY', 'binding-changed', false)
    expect(archiveOperations).toBe(0)
  })

  it('rejects concurrent store, head, revision and projection writes during revalidation', async () => {
    const h = await setup()
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    h.state.body = { ...h.state.body, head: SHA_D }
    let operations = 0
    const staleHead = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding({ head: SHA_A }),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(staleHead, 'DENY', 'head-changed', false)
    expect(operations).toBe(0)

    const second = h.host.prepare(h.prepareInput({ binding: h.makeBinding({ head: SHA_D }) }))
    expectPrepared(second)
    h.state.body = { ...h.state.body, changeRevision: 'change-2' }
    const staleRevision = await h.host.execute({
      authorizationId: second.authorizationId,
      binding: h.makeBinding({ head: SHA_D }),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(staleRevision, 'DENY', 'revision-changed', false)
    expect(operations).toBe(0)

    h.state.body = { ...h.state.body, changeRevision: 'change-1' }
    const third = h.host.prepare(h.prepareInput({ binding: h.makeBinding({ head: SHA_D }) }))
    expectPrepared(third)
    const started = gate()
    const release = gate()
    h.state.read = async () => {
      started.resolve()
      await release.promise
      return signProtectedStore(h.state.body, AUTH)
    }
    const running = h.host.execute({
      authorizationId: third.authorizationId,
      binding: h.makeBinding({ head: SHA_D }),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    await started.promise
    h.projections.invalidateScope(WORKSPACE, SCOPE)
    release.resolve()
    const invalidated = await running
    expectRefusal(invalidated, 'DENY', 'revision-changed', false)
    expect(operations).toBe(0)
  })

  it('allows only one execution across concurrent contenders and rejects replay', async () => {
    const h = await setup()
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    const started = gate()
    const release = gate()
    h.state.read = async () => {
      started.resolve()
      await release.promise
      return signProtectedStore(h.state.body, AUTH)
    }
    let executions = 0
    const request = {
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        executions += 1
        return 'archived'
      },
    }
    const first = h.host.execute(request)
    await started.promise
    const contender = await h.host.execute(request)
    expectRefusal(contender, 'DENY', 'authorization-invalid', false)
    expect(executions).toBe(0)
    release.resolve()
    expect(await first).toEqual({ ok: true, value: 'archived' })
    expect(executions).toBe(1)
    const replay = await h.host.execute(request)
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(executions).toBe(1)
  })

  it('fences stale lease epochs after another owner takes over and rejects owner mismatch', async () => {
    const h = await setup()
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    h.state.clock.value = 2000
    const successor = new LeaseManager(h.directory, 'owner-b', {
      ttlMs: 1000,
      now: () => h.state.clock.value,
      lockWaitMs: 60,
      fence: () => h.state.body.storeRevision,
    })
    const takeover = await successor.acquire()
    expect(takeover).toEqual({
      ownerId: 'owner-b',
      epoch: 2,
      expiresAt: 3000,
      storeRevision: 'store-1',
    })
    let operations = 0
    const stale = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(stale, 'DENY', 'lease-fenced', false)
    expect(operations).toBe(0)
    const replay = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: takeover as RuntimeLease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(replay, 'DENY', 'authorization-invalid', false)
    expect(operations).toBe(0)

    const other = await setup()
    const wrongOwner = other.host.prepare(
      other.prepareInput({ binding: other.makeBinding({ owner: 'owner-b' }) }),
    )
    expectRefusal(wrongOwner, 'DENY', 'lease-invalid', false)
  })

  it('rejects stop/revoke during revalidation and expiry against the fake clock', async () => {
    const h = await setup()
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    const started = gate()
    const release = gate()
    h.state.read = async () => {
      started.resolve()
      await release.promise
      return signProtectedStore(h.state.body, AUTH)
    }
    let operations = 0
    const running = h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    await started.promise
    expect(h.host.revoke({ session: 'session-1', turn: 'turn-1' }, 'user stop')).toBe(1)
    release.resolve()
    const stopped = await running
    expectRefusal(stopped, 'DENY', 'authorization-revoked', false)
    expect(operations).toBe(0)

    h.state.read = () => signProtectedStore(h.state.body, AUTH)
    const short = await setup({ ttlMs: 60 })
    const expiring = short.host.prepare(short.prepareInput())
    expectPrepared(expiring)
    expect(expiring.expiresAt).toBe(1060)
    short.state.clock.value = 1060
    const expired = await short.host.execute({
      authorizationId: expiring.authorizationId,
      binding: short.makeBinding(),
      lease: short.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(expired, 'DENY', 'authorization-expired', false)
    expect(operations).toBe(0)
  })

  it('fails closed on missing and failed definitions and recovers without restart', async () => {
    const h = await setup({ definitionsState: { state: 'idle', revision: '' } })
    const missing = h.host.prepare(h.prepareInput())
    expectRefusal(missing, 'PENDING', 'definitions-pending', true)
    h.reseed({
      definitionsState: { state: 'failed', revision: 'defs-1', error: 'bad catalog token' },
    })
    const failed = h.host.prepare(h.prepareInput())
    expectRefusal(failed, 'PENDING', 'definitions-failed', true)
    expect(failed.reason).toContain('bad catalog token')
    h.reseed({ definitionsState: { state: 'ready', revision: 'defs-1' } })
    const recovered = h.host.prepare(h.prepareInput())
    expectPrepared(recovered)
    h.projections.setDefinitionsState(WORKSPACE, {
      state: 'failed',
      revision: 'defs-1',
      error: 'reload failed',
    })
    let operations = 0
    const degraded = await h.host.execute({
      authorizationId: recovered.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(degraded, 'PENDING', 'definitions-failed', true)
    expect(operations).toBe(0)
    h.reseed({ definitionsState: { state: 'ready', revision: 'defs-1' } })
    const again = h.host.prepare(h.prepareInput())
    expectPrepared(again)
    expect(
      await h.host.execute({
        authorizationId: again.authorizationId,
        binding: h.makeBinding(),
        lease: h.lease,
        operation: () => {
          operations += 1
          return 'archived'
        },
      }),
    ).toEqual({ ok: true, value: 'archived' })
    expect(operations).toBe(1)
  })

  it('fails closed on an unreadable store and corrupt HMAC, then recovers in place', async () => {
    const h = await setup()
    let operations = 0
    const run = async () => {
      const prepared = h.host.prepare(h.prepareInput())
      expectPrepared(prepared)
      return await h.host.execute({
        authorizationId: prepared.authorizationId,
        binding: h.makeBinding(),
        lease: h.lease,
        operation: () => {
          operations += 1
          return 'archived'
        },
      })
    }

    h.state.read = () => {
      throw new Error('store read failed')
    }
    const unreadable = await run()
    expectRefusal(unreadable, 'PENDING', 'store-unreadable', true)
    expect(operations).toBe(0)

    h.state.read = () => undefined
    const missing = await run()
    expectRefusal(missing, 'PENDING', 'store-unreadable', true)
    expect(operations).toBe(0)

    h.state.read = () => {
      const signed = signProtectedStore(h.state.body, AUTH)
      return { ...signed, signature: '0'.repeat(64) }
    }
    const corruptSignature = await run()
    expectRefusal(corruptSignature, 'DENY', 'integrity-failed', false)
    expect(operations).toBe(0)

    h.state.read = () => {
      const signed = signProtectedStore(h.state.body, AUTH)
      return { body: { ...signed.body, head: SHA_D }, signature: signed.signature }
    }
    const tamperedBody = await run()
    expectRefusal(tamperedBody, 'DENY', 'integrity-failed', false)
    expect(operations).toBe(0)

    h.state.read = () => signProtectedStore(h.state.body, AUTH)
    expect(await run()).toEqual({ ok: true, value: 'archived' })
    expect(operations).toBe(1)
  })

  it('fails closed on unconfirmed/stale frontiers and a degraded worker, then recovers', async () => {
    const h = await setup()
    let operations = 0
    const executeWithFreshPrepare = async () => {
      const prepared = h.host.prepare(h.prepareInput())
      expectPrepared(prepared)
      return await h.host.execute({
        authorizationId: prepared.authorizationId,
        binding: h.makeBinding(),
        lease: h.lease,
        operation: () => {
          operations += 1
          return 'archived'
        },
      })
    }
    const original = h.state.body
    const staleSequence = await (() => {
      h.state.body = {
        ...h.state.body,
        frontiers: [{ producerId: 'host-a', producerEpoch: 1, sequence: 3 }],
      }
      return executeWithFreshPrepare()
    })()
    expectRefusal(staleSequence, 'PENDING', 'frontier-unconfirmed', true)
    expect(operations).toBe(0)

    h.state.body = {
      ...original,
      frontiers: [{ producerId: 'host-a', producerEpoch: 2, sequence: 5 }],
    }
    const staleEpoch = await executeWithFreshPrepare()
    expectRefusal(staleEpoch, 'PENDING', 'frontier-unconfirmed', true)
    expect(operations).toBe(0)

    h.state.body = { ...original, ownerFrontier: 2 }
    const staleFrontier = await executeWithFreshPrepare()
    expectRefusal(staleFrontier, 'DENY', 'frontier-changed', false)
    expect(operations).toBe(0)

    h.state.body = original
    h.state.worker = 'degraded'
    const degradedPrepare = h.host.prepare(h.prepareInput())
    expectRefusal(degradedPrepare, 'PENDING', 'worker-degraded', true)
    h.state.worker = 'ready'
    const prepared = h.host.prepare(h.prepareInput())
    expectPrepared(prepared)
    h.state.worker = 'degraded'
    const degradedExecute = await h.host.execute({
      authorizationId: prepared.authorizationId,
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(degradedExecute, 'PENDING', 'worker-degraded', true)
    expect(operations).toBe(0)
    h.state.worker = 'ready'
    expect(await executeWithFreshPrepare()).toEqual({ ok: true, value: 'archived' })
    expect(operations).toBe(1)
  })

  it('returns the exact authoritative prepared-retry fallback when DSH cannot defer', async () => {
    const h = await setup({ canDefer: () => false })
    const hostFallback = h.host.prepare(h.prepareInput())
    expect(hostFallback).toBe(PREPARED_RETRY_FALLBACK)
    expect(hostFallback).toEqual({
      ok: false,
      status: 'PENDING',
      code: 'defer-unavailable',
      retryable: true,
      reason: 'workflows state is being prepared; retry the call',
      fallback: 'prepared-retry',
    })
    if (hostFallback.ok) throw new Error('expected the undeferrable host to refuse')
    expect(hostFallback.reason).toBe(PREPARED_RETRY_REASON)
    let operations = 0
    const noAuthorization = await h.host.execute({
      authorizationId: 'auth-1',
      binding: h.makeBinding(),
      lease: h.lease,
      operation: () => {
        operations += 1
        return 'archived'
      },
    })
    expectRefusal(noAuthorization, 'DENY', 'authorization-invalid', false)
    expect(operations).toBe(0)

    const perRequest = await setup()
    expect(perRequest.host.prepare(perRequest.prepareInput({ canDefer: false }))).toBe(
      PREPARED_RETRY_FALLBACK,
    )
    const throwingProbe = await setup({
      canDefer: () => {
        throw new Error('deferral capability probe failed')
      },
    })
    expect(throwingProbe.host.prepare(throwingProbe.prepareInput())).toBe(PREPARED_RETRY_FALLBACK)
  })
})
