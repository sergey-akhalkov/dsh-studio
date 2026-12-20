import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  ProtectedActionCoordinator,
  type ProtectedActionGate,
  type ProtectedObservation,
} from '../../src/host/runtime/integration-protected.ts'

type MutableObservation = {
  -readonly [K in keyof ProtectedObservation]: ProtectedObservation[K]
} & { refs: Record<string, string> }

const AUTH = HostAuth.fromKey(Buffer.from('a'.repeat(64), 'hex'))
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const directories: string[] = []
const coordinators: ProtectedActionCoordinator[] = []

afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) coordinator.dispose()
  await Promise.all(
    directories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
          () => undefined,
        ),
      ),
  )
})

interface Harness {
  readonly workspace: string
  readonly leaseDirectory: string
  readonly observation: MutableObservation
  readonly setReadable: (readable: boolean) => void
  readonly setWorker: (health: 'ready' | 'degraded') => void
  readonly setDefinitions: (state: 'ready' | 'empty' | 'loading' | 'failed', error?: string) => void
  readonly setTampered: (value: boolean) => void
  readonly coordinator: ProtectedActionCoordinator
  readonly recovery: ReturnType<typeof vi.fn<() => void>>
}

async function harness(): Promise<Harness> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-protected-live-'))
  directories.push(workspace)
  const leaseDirectory = join(workspace, '.dsh', 'workflows', 'runtime', 'lease')
  const observation: MutableObservation = {
    storeRevision: 'store-1',
    changeRevision: 'change-1',
    evidenceRevision: 'evidence-1',
    ownerFrontier: 1,
    evaluatedThrough: 7,
    head: SHA_A,
    inputDigest: 'digest-1',
    refs: { 'refs/heads/main': SHA_B, 'refs/heads/feature': SHA_C },
  }
  let readable = true
  let worker: 'ready' | 'degraded' = 'ready'
  let tampered = false
  const auth = {
    sign: AUTH.sign.bind(AUTH),
    verify: (domain: string, payload: unknown, signature: unknown): boolean =>
      tampered ? false : AUTH.verify(domain, payload, signature),
  } as unknown as HostAuth
  const recovery = vi.fn<() => void>()
  const setTampered = (value: boolean): void => {
    tampered = value
  }
  const coordinator = new ProtectedActionCoordinator({
    observe: async () => (readable ? { ...observation, refs: { ...observation.refs } } : undefined),
    storeRevision: () => observation.storeRevision,
    auth: async () => auth,
    workerHealth: () => worker,
    leaseDirectory: () => leaseDirectory,
  })
  coordinators.push(coordinator)
  return {
    workspace,
    leaseDirectory,
    observation,
    setReadable: (value) => {
      readable = value
    },
    setWorker: (value) => {
      worker = value
    },
    setDefinitions: (state, error) => {
      void state
      void error
    },
    setTampered,
    coordinator,
    recovery,
  }
}

function gate(h: Harness, overrides: Partial<ProtectedActionGate> = {}): ProtectedActionGate {
  return {
    workspace: h.workspace,
    operation: 'archive' as const,
    session: 'session-1',
    turn: '1',
    callId: 'call-1',
    operationFingerprint: 'archive:demo',
    gate: () => ({ allow: true as const }),
    recovery: h.recovery,
    definitions: {
      state: 'ready' as const,
      revision: 'defs-1',
    },
    ...overrides,
  }
}

describe('protected action coordinator', () => {
  it('prepares one authorization and executes the side effect at most once', async () => {
    const h = await harness()
    const prepare = await h.coordinator.prepareProtected(gate(h))
    expect(prepare.ok).toBe(true)
    if (!prepare.ok) return
    const run = vi.fn(async () => 'archived')
    const first = await h.coordinator.executeProtected(prepare.prepared, run)
    expect(first).toEqual({ ok: true, value: 'archived' })
    expect(run).toHaveBeenCalledTimes(1)
    const replay = await h.coordinator.executeProtected(prepare.prepared, run)
    expect(replay).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'authorization-invalid',
      retryable: false,
    })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('consumes a concurrent double execute only once', async () => {
    const h = await harness()
    const prepare = await h.coordinator.prepareProtected(gate(h))
    expect(prepare.ok).toBe(true)
    if (!prepare.ok) return
    const run = vi.fn(async () => 'done')
    const results = await Promise.all([
      h.coordinator.executeProtected(prepare.prepared, run),
      h.coordinator.executeProtected(prepare.prepared, run),
    ])
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('rejects changed input digest, head and store revision without running the operation', async () => {
    const h = await harness()
    const prepare = await h.coordinator.prepareProtected(gate(h))
    expect(prepare.ok).toBe(true)
    if (!prepare.ok) return
    h.observation.inputDigest = 'digest-2'
    const run = vi.fn(async () => 'never')
    expect(await h.coordinator.executeProtected(prepare.prepared, run)).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'input-changed',
    })
    expect(run).not.toHaveBeenCalled()

    const second = await h.coordinator.prepareProtected(gate(h))
    expect(second.ok).toBe(true)
    if (!second.ok) return
    h.observation.head = SHA_C
    expect(await h.coordinator.executeProtected(second.prepared, run)).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'head-changed',
    })

    const third = await h.coordinator.prepareProtected(gate(h))
    expect(third.ok).toBe(true)
    if (!third.ok) return
    h.observation.storeRevision = 'store-2'
    expect(await h.coordinator.executeProtected(third.prepared, run)).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'lease-fenced',
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('fails closed with retryable PENDING for unreadable store and degraded worker, then recovers', async () => {
    const h = await harness()
    h.setWorker('degraded')
    const degraded = await h.coordinator.prepareProtected(gate(h))
    expect(degraded).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'worker-degraded',
      retryable: true,
    })
    h.setWorker('ready')
    const beforeUnreadable = await h.coordinator.prepareProtected(gate(h))
    expect(beforeUnreadable.ok).toBe(true)
    if (!beforeUnreadable.ok) return
    h.setReadable(false)
    const unreadable = await h.coordinator.executeProtected(
      beforeUnreadable.prepared,
      async () => 'x',
    )
    expect(unreadable).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'store-unreadable',
      retryable: true,
    })
    h.setReadable(true)
    const recovered = await h.coordinator.runProtected({
      ...gate(h),
      run: async () => 'recovered',
    })
    expect(recovered).toEqual({ ok: true, value: 'recovered' })
  })

  it('fails closed on corrupt HMAC and missing/failed definitions, recovering without restart', async () => {
    const h = await harness()
    let definitions: 'ready' | 'failed' | 'loading' = 'loading'
    const request = () => ({
      ...gate(h),
      definitions: { state: definitions as 'ready' | 'failed' | 'loading', revision: 'defs-1' },
    })
    const loading = await h.coordinator.prepareProtected(request())
    expect(loading).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'definitions-pending',
      retryable: true,
    })
    expect(h.recovery).toHaveBeenCalledTimes(1)
    definitions = 'failed'
    const failed = await h.coordinator.prepareProtected(request())
    expect(failed).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'definitions-failed',
      retryable: true,
    })
    definitions = 'ready'
    const prepared = await h.coordinator.prepareProtected(request())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const fresh = await h.coordinator.prepareProtected(request())
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) return
    h.setTampered(true)
    const corrupt = await h.coordinator.executeProtected(fresh.prepared, async () => 'never')
    expect(corrupt).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'integrity-failed',
      retryable: false,
    })
  })

  it('turns a stale lease into a structured DENY and does not run the operation', async () => {
    const h = await harness()
    const prepare = await h.coordinator.prepareProtected(gate(h))
    expect(prepare.ok).toBe(true)
    if (!prepare.ok) return
    await writeFile(join(h.leaseDirectory, 'lease.json'), '{"v":1}', 'utf8')
    const run = vi.fn(async () => 'never')
    const stale = await h.coordinator.executeProtected(prepare.prepared, run)
    expect(stale).toMatchObject({ ok: false, status: 'DENY', code: 'lease-fenced' })
    expect(run).not.toHaveBeenCalled()
  })

  it('validates expected-SHA ref transitions before allowing a guarded transition', async () => {
    const h = await harness()
    const updates = [{ ref: 'refs/heads/main', expectedOldSha: SHA_B, newSha: SHA_A }] as const
    const missingApproval = await h.coordinator.prepareProtected({
      ...gate(h),
      operation: 'managed-merge',
      refUpdates: updates,
    })
    expect(missingApproval).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'ref-unauthorized',
    })
    const stale = await h.coordinator.prepareProtected({
      ...gate(h),
      operation: 'managed-merge',
      refUpdates: [{ ref: 'refs/heads/main', expectedOldSha: SHA_C, newSha: SHA_A }],
      approvedRefs: ['refs/heads/main'],
    })
    expect(stale.ok).toBe(true)
    if (!stale.ok) return
    const transition = vi.fn(async () => ({ ok: true as const }))
    const run = vi.fn(async () => 'merged')
    const staleResult = await h.coordinator.executeProtected(stale.prepared, run, transition)
    expect(staleResult).toMatchObject({ ok: false, status: 'DENY', code: 'stale-sha' })
    expect(transition).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()

    const fresh = await h.coordinator.prepareProtected({
      ...gate(h),
      operation: 'managed-merge',
      refUpdates: updates,
      approvedRefs: ['refs/heads/main'],
    })
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) return
    const order: string[] = []
    const okTransition = vi.fn(async () => {
      order.push('transition')
      return { ok: true as const }
    })
    const okRun = vi.fn(async () => {
      order.push('operation')
      return 'merged'
    })
    const merged = await h.coordinator.executeProtected(fresh.prepared, okRun, okTransition)
    expect(merged).toEqual({ ok: true, value: 'merged' })
    expect(okTransition).toHaveBeenCalledWith(
      updates,
      expect.objectContaining({ operation: 'managed-merge' }),
    )
    expect(order).toEqual(['transition', 'operation'])
  })

  it('passes through structured gate refusals and maps thrown gates to DENY', async () => {
    const h = await harness()
    const denied = await h.coordinator.prepareProtected({
      ...gate(h),
      gate: () => ({
        allow: false,
        reason: 'missing PASS',
        status: 'PENDING',
        code: 'decision-pending',
        retryable: true,
      }),
    })
    expect(denied).toEqual({
      ok: false,
      status: 'PENDING',
      code: 'decision-pending',
      retryable: true,
      reason: 'missing PASS',
    })
    const thrown = await h.coordinator.prepareProtected({
      ...gate(h),
      gate: () => {
        throw new Error('gate exploded')
      },
    })
    expect(thrown).toMatchObject({
      ok: false,
      status: 'DENY',
      code: 'decision-unavailable',
      retryable: false,
    })
    const unresolved = await h.coordinator.prepareProtected({ ...gate(h), unresolved: true })
    expect(unresolved).toMatchObject({
      ok: false,
      status: 'PENDING',
      code: 'unresolved-authority',
      retryable: true,
    })
  })

  it('refuses a prepare that was waiting for auth when the coordinator is disposed', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-protected-dispose-'))
    directories.push(workspace)
    const leaseDirectory = join(workspace, '.dsh', 'workflows', 'runtime', 'lease')
    let resolveAuth!: (auth: HostAuth | undefined) => void
    const pendingAuth = new Promise<HostAuth | undefined>((resolve) => {
      resolveAuth = resolve
    })
    let authRequested = false
    const coordinator = new ProtectedActionCoordinator({
      observe: async () => ({
        storeRevision: 'store-1',
        changeRevision: 'change-1',
        evidenceRevision: 'evidence-1',
        ownerFrontier: 0,
        evaluatedThrough: 0,
        head: SHA_A,
        inputDigest: 'digest-1',
      }),
      storeRevision: () => 'store-1',
      auth: async () => {
        authRequested = true
        return await pendingAuth
      },
      leaseDirectory: () => leaseDirectory,
    })
    coordinators.push(coordinator)
    const preparing = coordinator.prepareProtected({
      workspace,
      operation: 'archive',
      session: 'session-1',
      turn: '1',
      callId: 'call-1',
      operationFingerprint: 'archive:dispose',
      definitions: { state: 'ready', revision: 'defs-1' },
      gate: () => ({ allow: true }),
    })
    for (let attempt = 0; attempt < 100 && !authRequested; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(authRequested).toBe(true)
    coordinator.dispose()
    resolveAuth(AUTH)
    const outcome = await preparing
    expect(outcome).toMatchObject({ ok: false, status: 'DENY', code: 'disposed' })
    expect(existsSync(join(workspace, '.dsh'))).toBe(false)
  })

  it('binds auxiliary workspace input digests and revalidates them under the lease lock', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-protected-aux-'))
    const auxiliary = await mkdtemp(join(tmpdir(), 'workflows-protected-aux-evidence-'))
    directories.push(workspace, auxiliary)
    const primaryDigest = 'primary-1'
    let auxiliaryDigest = 'evidence-1'
    const coordinator = new ProtectedActionCoordinator({
      observe: async (observedWorkspace, auxiliaries = []) => {
        const digest =
          observedWorkspace === workspace
            ? [primaryDigest, ...auxiliaries.map(() => auxiliaryDigest)].join('|')
            : auxiliaryDigest
        return {
          storeRevision: 'store-1',
          changeRevision: digest,
          evidenceRevision: digest,
          ownerFrontier: 0,
          evaluatedThrough: 0,
          head: SHA_A,
          inputDigest: digest,
        }
      },
      storeRevision: () => 'store-1',
      auth: async () => AUTH,
      leaseDirectory: () => join(workspace, '.dsh', 'workflows', 'runtime', 'lease'),
    })
    coordinators.push(coordinator)
    const prepared = await coordinator.prepareProtected({
      workspace,
      operation: 'managed-merge',
      session: 'session-1',
      turn: '1',
      callId: 'call-merge',
      operationFingerprint: 'merge:dual',
      auxiliaryWorkspaces: [auxiliary],
      definitions: { state: 'ready', revision: 'defs-1' },
      gate: () => ({ allow: true }),
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.prepared.binding.inputDigest).toBe('primary-1|evidence-1')
    auxiliaryDigest = 'evidence-2'
    const run = vi.fn(async () => 'never')
    const outcome = await coordinator.executeProtected(prepared.prepared, run)
    expect(outcome).toMatchObject({ ok: false, status: 'DENY' })
    expect(['input-changed', 'revision-changed']).toContain((outcome as { code?: string }).code)
    expect(run).not.toHaveBeenCalled()
  })
})
