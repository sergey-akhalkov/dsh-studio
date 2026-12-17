import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { activeClaim, claimRef, createClaim, releaseClaim, renewClaim } from '../src/host/claim.ts'
import type { GithubApi } from '../src/host/github.ts'
import { appendJournalEntry, readClaimRecord, writeClaimRecord } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-claim-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

const REPOSITORY = 'owner/name'
const SHA = 'a'.repeat(40)

interface RecordedRequest {
  method: string
  path: string
  body?: unknown
  token: string
}

function fakeApi(
  handler: (
    request: RecordedRequest,
  ) => { status: number; data: unknown } | Promise<{ status: number; data: unknown }>,
) {
  const requests: RecordedRequest[] = []
  const api: GithubApi = {
    async request<T>(request: {
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      readonly path: string
      readonly token: string
      readonly body?: unknown
    }): Promise<{ readonly status: number; readonly data: T }> {
      const recorded = {
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
        token: request.token,
      }
      requests.push(recorded)
      const response = await handler(recorded)
      return { status: response.status, data: response.data as T }
    },
  }
  return { api, requests }
}

const created = (sha = SHA) => ({
  status: 201,
  data: { ref: claimRef('one'), object: { sha } },
})

describe('implementation claim', () => {
  it('renews a live claim and releases it only after confirmed handoff', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi((request) =>
      request.method === 'DELETE'
        ? { status: 204, data: {} }
        : request.method === 'GET'
          ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
          : created(),
    )
    const claim = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(claim.created).toBe(true)
    const renewed = await renewClaim({
      root,
      change: 'one',
      runId: 'run-1',
      ttlMs: 60_000,
      now: 50_000,
    })
    expect(renewed.renewed).toBe(true)
    if (renewed.renewed) expect(renewed.claim.expiresAt).toBe(110_000)
    expect(
      await renewClaim({
        root,
        change: 'one',
        runId: 'run-2',
        ttlMs: 60_000,
        now: 50_000,
      }),
    ).toMatchObject({ renewed: false, reason: 'not-owner' })
    expect(
      await renewClaim({
        root,
        change: 'one',
        runId: 'run-1',
        ttlMs: 60_000,
        now: 200_000,
      }),
    ).toMatchObject({ renewed: false, reason: 'expired' })
    // Unconfirmed handoff keeps the ref and the claim record.
    const unconfirmed = await releaseClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      token: 'app-token',
      api,
      runId: 'run-1',
      now: 50_000,
      confirmHandoff: () => Promise.resolve(false),
    })
    expect(unconfirmed).toEqual({ released: false, reason: 'unconfirmed' })
    expect(requests).toHaveLength(1)
    expect(await readClaimRecord(root, 'one')).toBeDefined()
    const released = await releaseClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      token: 'app-token',
      api,
      runId: 'run-1',
      now: 50_000,
      confirmHandoff: () => Promise.resolve(true),
    })
    expect(released.released).toBe(true)
    expect(requests.map((entry) => entry.method)).toEqual(['POST', 'GET', 'DELETE'])
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
  })

  it('records the run and lease before the create and reads the 201 response back', async () => {
    const root = await tempRoot()
    let sawPending = false
    const { api, requests } = fakeApi(async () => {
      const pending = await readClaimRecord(root, 'one')
      sawPending = pending?.runId === 'run-1' && pending.refSha === undefined
      return created()
    })
    const result = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(sawPending).toBe(true)
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/repos/owner/name/git/refs',
        body: { ref: 'refs/heads/automation/claim/one', sha: SHA },
        token: 'app-token',
      },
    ])
    expect(result).toMatchObject({ created: true, claim: { refSha: SHA, runId: 'run-1' } })
    expect(await activeClaim(root, 'one', () => 2_000)).toMatchObject({
      runId: 'run-1',
      refSha: SHA,
    })
  })

  it('refuses a second live claim without touching the ref', async () => {
    const root = await tempRoot()
    let response = created()
    const { api, requests } = fakeApi(() => response)
    const first = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(first.created).toBe(true)
    const second = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 2_000,
    })
    expect(second).toMatchObject({ created: false, reason: 'claimed', claim: { runId: 'run-1' } })
    expect(requests).toHaveLength(1)
    // The same run retrying is idempotent; a restart can read the record.
    response = created()
    const retry = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 2_000,
    })
    expect(retry.created).toBe(true)
    expect(requests).toHaveLength(1)
  })

  it('refuses a Create Reference conflict and leaves no phantom record', async () => {
    const root = await tempRoot()
    const { api } = fakeApi(() => ({ status: 422, data: { message: 'Reference already exists' } }))
    const result = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(result).toMatchObject({ created: false, reason: 'ref-exists', status: 422 })
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
  })

  it('keeps a lost create response and compares the existing ref before re-creating', async () => {
    const root = await tempRoot()
    let refCreated = false
    const { api, requests } = fakeApi((request) => {
      if (request.method === 'POST') {
        refCreated = true
        throw new Error('connection reset by peer')
      }
      if (request.method === 'GET') {
        return refCreated
          ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
          : { status: 404, data: {} }
      }
      return { status: 500, data: {} }
    })
    const create = (now: number) =>
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now,
      })
    await expect(create(1_000)).rejects.toThrow(/connection reset/u)
    // The unresolved claim stays recorded, so a crash cannot orphan the ref.
    const pending = await readClaimRecord(root, 'one')
    expect(pending?.runId).toBe('run-1')
    expect(pending?.refSha).toBeUndefined()
    const retry = await create(2_000)
    expect(retry).toMatchObject({ created: true, claim: { runId: 'run-1', refSha: SHA } })
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1)
    expect(requests.filter((request) => request.method === 'GET')).toHaveLength(1)
    expect(requests[1]).toMatchObject({
      method: 'GET',
      path: '/repos/owner/name/git/ref/heads/automation/claim/one',
    })
    expect(await activeClaim(root, 'one', () => 2_500)).toMatchObject({
      runId: 'run-1',
      refSha: SHA,
    })
  })

  it('keeps the record when the first create completes during the retry POST', async () => {
    const root = await tempRoot()
    let posts = 0
    let reads = 0
    const { api, requests } = fakeApi((request) => {
      if (request.method === 'POST') {
        posts += 1
        if (posts === 1) throw new Error('request timed out')
        // The delayed first create made the ref between the retry read and
        // this create, so GitHub answers with a conflict.
        return { status: 422, data: { message: 'Reference already exists' } }
      }
      if (request.method === 'GET') {
        reads += 1
        return reads === 1
          ? { status: 404, data: {} }
          : { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
      }
      return { status: 500, data: {} }
    })
    const create = (now: number) =>
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now,
      })
    await expect(create(1_000)).rejects.toThrow(/request timed out/u)
    const retried = await create(2_000)
    expect(retried).toMatchObject({ created: true, claim: { runId: 'run-1', refSha: SHA } })
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(2)
    expect(requests.filter((request) => request.method === 'GET')).toHaveLength(2)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1', refSha: SHA })
  })

  it('keeps the pending record until the conflicting retry can be resolved', async () => {
    const root = await tempRoot()
    let posts = 0
    let refPresent = true
    let reads = 0
    const { api } = fakeApi((request) => {
      if (request.method === 'POST') {
        posts += 1
        if (posts === 1) throw new Error('request timed out')
        if (posts === 2) return { status: 409, data: { message: 'Reference already exists' } }
        refPresent = true
        return { status: 201, data: { ref: claimRef('one'), object: { sha: SHA } } }
      }
      if (request.method === 'GET') {
        reads += 1
        // The ref is still invisible to the read after the late create.
        return reads <= 2 && refPresent
          ? { status: 404, data: {} }
          : refPresent
            ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
            : { status: 404, data: {} }
      }
      if (request.method === 'DELETE') {
        refPresent = false
        return { status: 204, data: {} }
      }
      return { status: 500, data: {} }
    })
    const create = (now: number) =>
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 600,
        token: 'app-token',
        api,
        now,
      })
    await expect(create(1_000)).rejects.toThrow(/request timed out/u)
    const retried = await create(1_500)
    expect(retried).toMatchObject({ created: false, reason: 'ref-exists', status: 409 })
    // The unknown outcome is kept: after the lease, release deletes the ref the
    // lost create owns instead of reporting the claim absent.
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1' })
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        now: 3_000,
      }),
    ).toEqual({ released: true })
    expect(refPresent).toBe(false)
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
    const next = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 3_000,
    })
    expect(next).toMatchObject({ created: true, claim: { runId: 'run-2' } })
  })

  it('releases a lost-response ref after the lease and lets the next run create', async () => {
    const root = await tempRoot()
    let refSha: string | undefined
    let posts = 0
    const { api } = fakeApi((request) => {
      if (request.method === 'POST') {
        posts += 1
        refSha = SHA
        if (posts === 1) throw new Error('connection reset by peer')
        return { status: 201, data: { ref: claimRef('one'), object: { sha: SHA } } }
      }
      if (request.method === 'GET') {
        return refSha === undefined
          ? { status: 404, data: {} }
          : { status: 200, data: { ref: claimRef('one'), object: { sha: refSha } } }
      }
      if (request.method === 'DELETE') {
        const existed = refSha !== undefined
        refSha = undefined
        return { status: existed ? 204 : 404, data: {} }
      }
      return { status: 500, data: {} }
    })
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 600,
        token: 'app-token',
        api,
        now: 1_000,
      }),
    ).rejects.toThrow(/connection reset/u)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1' })
    // After the lease the recovery deletes the ref the lost response created.
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        now: 2_000,
      }),
    ).toEqual({ released: true })
    expect(refSha).toBeUndefined()
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
    const next = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 3_000,
    })
    expect(next).toMatchObject({ created: true, claim: { runId: 'run-2', refSha: SHA } })
  })

  it('refuses a live run whose claim outcome is still unresolved', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi(() => ({ status: 201, data: {} }))
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 9_000,
    })
    const result = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 2_000,
    })
    expect(result).toMatchObject({
      created: false,
      reason: 'claimed',
      claim: { runId: 'run-1' },
    })
    expect((result as { claim: { refSha?: string } }).claim.refSha).toBeUndefined()
    expect(requests).toHaveLength(0)
  })

  it('keeps the recorded claim when the ref cannot be read', async () => {
    const root = await tempRoot()
    const { api } = fakeApi(() => ({ status: 500, data: { message: 'boom' } }))
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 9_000,
    })
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 2_000,
      }),
    ).rejects.toThrow(/could not be read.*recorded claim is kept/u)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1' })
  })

  it('deletes an expired ref before recording and creating the next claim', async () => {
    const root = await tempRoot()
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 2_000,
      refSha: SHA,
    })
    const { api, requests } = fakeApi((request) =>
      request.method === 'DELETE'
        ? { status: 204, data: {} }
        : request.method === 'GET'
          ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
          : { status: 201, data: { ref: claimRef('one'), object: { sha: SHA } } },
    )
    const result = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-2',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 3_000,
    })
    expect(result).toMatchObject({ created: true, claim: { runId: 'run-2' } })
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'GET /repos/owner/name/git/ref/heads/automation/claim/one',
      'DELETE /repos/owner/name/git/refs/heads/automation/claim/one',
      'POST /repos/owner/name/git/refs',
    ])
  })

  it('refuses a 201 that does not read back the requested ref and commit', async () => {
    const root = await tempRoot()
    const { api } = fakeApi(() => ({
      status: 201,
      data: { ref: claimRef('one'), object: { sha: 'b'.repeat(40) } },
    }))
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 1_000,
      }),
    ).rejects.toThrow(/did not read back the requested ref and commit/u)
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
  })

  it('releases only its own live claim and deletes the ref', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi((request) =>
      request.method === 'GET'
        ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
        : { status: 204, data: {} },
    )
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 10_000,
      expiresAt: 20_000,
      refSha: SHA,
    })
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-2',
        now: 11_000,
      }),
    ).toEqual({ released: false, reason: 'not-owner' })
    expect(requests).toHaveLength(0)
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        now: 11_000,
        confirmHandoff: () => Promise.resolve(true),
      }),
    ).toEqual({ released: true })
    expect(requests[1]).toMatchObject({
      method: 'DELETE',
      path: '/repos/owner/name/git/refs/heads/automation/claim/one',
    })
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
    // A later tick can select the change again: no record and no live claim.
    expect(await activeClaim(root, 'one', () => 12_000)).toBeUndefined()
  })

  it('releases an expired claim without an owner and refuses a bad identity', async () => {
    const root = await tempRoot()
    const { api } = fakeApi(() => ({ status: 404, data: {} }))
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 2_000,
      refSha: SHA,
    })
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        now: 3_000,
      }),
    ).toEqual({ released: true })
    await expect(
      createClaim({
        root,
        repository: 'not a repo',
        change: 'one',
        sha: SHA,
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 1_000,
      }),
    ).rejects.toThrow(/owner\/name/u)
  })

  it('distinguishes a takeover from a late release of the earlier attempt', async () => {
    const root = await tempRoot()
    let refSha: string | undefined
    const { api } = fakeApi((request) => {
      if (request.method === 'POST') {
        refSha = (request.body as { sha?: string }).sha
        return created(refSha)
      }
      if (request.method === 'GET') {
        return refSha === undefined
          ? { status: 404, data: {} }
          : { status: 200, data: { ref: claimRef('one'), object: { sha: refSha } } }
      }
      if (request.method === 'DELETE') {
        const existed = refSha !== undefined
        refSha = undefined
        return { status: existed ? 204 : 404, data: {} }
      }
      return { status: 500, data: {} }
    })
    const create = (runId: string, now: number) =>
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId,
        ttlMs: 1_000,
        token: 'app-token',
        api,
        now,
      })
    const first = await create('run-1', 1_000)
    if (!first.created) throw new Error('the first claim was not created')
    const second = await create('run-2', 3_000)
    if (!second.created) throw new Error('the takeover was not created')
    expect(second.claim.runId).toBe('run-2')
    expect(second.claim.attempt).not.toBe(first.claim.attempt)
    // The expired run's attempt never releases the record the takeover owns.
    await expect(
      releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        attempt: first.claim.attempt,
        now: 3_100,
      }),
    ).resolves.toEqual({ released: false, reason: 'not-owner' })
    expect(await readClaimRecord(root, 'one')).toMatchObject({
      runId: 'run-2',
      attempt: second.claim.attempt,
    })
    await expect(
      releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-2',
        attempt: second.claim.attempt,
        now: 3_100,
        confirmHandoff: () => Promise.resolve(true),
      }),
    ).resolves.toEqual({ released: true })
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
  })

  it('refuses to release a live claim without a confirmed handoff and keeps its ref', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi((request) =>
      request.method === 'GET'
        ? { status: 200, data: { ref: claimRef('one'), object: { sha: SHA } } }
        : request.method === 'DELETE'
          ? { status: 204, data: {} }
          : created(),
    )
    const claim = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(claim.created).toBe(true)
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        now: 2_000,
      }),
    ).toEqual({ released: false, reason: 'unconfirmed' })
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        runId: 'run-1',
        now: 2_000,
        confirmHandoff: () => Promise.resolve(false),
      }),
    ).toEqual({ released: false, reason: 'unconfirmed' })
    expect(requests.filter((request) => request.method === 'DELETE')).toHaveLength(0)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1', refSha: SHA })
  })

  it('renews the live lease when the owner run repeats its create', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi(() => created())
    const first = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    expect(first.created).toBe(true)
    const again = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 60_000,
      token: 'app-token',
      api,
      now: 50_000,
    })
    expect(again).toMatchObject({ created: true, claim: { expiresAt: 110_000 } })
    expect(requests).toHaveLength(1)
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: 'b'.repeat(40),
        runId: 'run-1',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 60_000,
      }),
    ).rejects.toThrow(/records commit/u)
  })

  it('keeps both sides when the expired claim ref moved to another commit', async () => {
    const root = await tempRoot()
    const other = 'b'.repeat(40)
    const remote = { ref: claimRef('one'), sha: SHA }
    const { api, requests } = fakeApi((request) => {
      if (request.method === 'GET') {
        return { status: 200, data: { ref: remote.ref, object: { sha: remote.sha } } }
      }
      if (request.method === 'DELETE') return { status: 204, data: {} }
      remote.sha = (request.body as { sha?: string }).sha ?? SHA
      return created(remote.sha)
    })
    const createdClaim = await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 1_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    if (!createdClaim.created) throw new Error('the first claim was not created')
    remote.sha = other
    const before = requests.length
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: 'c'.repeat(40),
        runId: 'run-2',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 61_000,
      }),
    ).rejects.toThrow(/points to .*not the recorded commit/u)
    expect(
      requests.slice(before).map((request) => `${request.method} ${request.path}`),
    ).toEqual(['GET /repos/owner/name/git/ref/heads/automation/claim/one'])
    expect(remote.sha).toBe(other)
    expect(await readClaimRecord(root, 'one')).toMatchObject({
      runId: 'run-1',
      attempt: createdClaim.claim.attempt,
      sha: SHA,
    })
  })

  it('refuses expired takeover while a publication of the change is unsettled', async () => {
    const root = await tempRoot()
    const { api, requests } = fakeApi(() => created())
    await createClaim({
      root,
      repository: REPOSITORY,
      change: 'one',
      sha: SHA,
      runId: 'run-1',
      ttlMs: 1_000,
      token: 'app-token',
      api,
      now: 1_000,
    })
    await appendJournalEntry(root, {
      kind: 'publication',
      key: 'implementation-pr/one',
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt: 'pub-1',
      change: 'one',
      data: { destination: 'pr/implementation/one', revision: SHA, branch: 'automation/impl/one' },
    })
    const before = requests.length
    await expect(
      createClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        sha: SHA,
        runId: 'run-2',
        ttlMs: 60_000,
        token: 'app-token',
        api,
        now: 61_000,
      }),
    ).rejects.toThrow(/unfinished publication/u)
    expect(requests.slice(before)).toEqual([])
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-1' })
    expect(await activeClaim(root, 'one', () => 2_000)).toBeUndefined()
  })

  it('releases an expired claim only while the remote ref still matches the record', async () => {
    const root = await tempRoot()
    const record = {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      attempt: 'attempt-1',
      acquiredAt: 1_000,
      expiresAt: 2_000,
      refSha: SHA,
    }
    await writeClaimRecord(root, record)
    const { api, requests } = fakeApi((request) =>
      request.method === 'GET'
        ? { status: 200, data: { ref: claimRef('one'), object: { sha: 'b'.repeat(40) } } }
        : { status: 204, data: {} },
    )
    expect(
      await releaseClaim({
        root,
        repository: REPOSITORY,
        change: 'one',
        token: 'app-token',
        api,
        now: 3_000,
      }),
    ).toEqual({ released: false, reason: 'mismatch' })
    expect(requests.map((request) => request.method)).toEqual(['GET'])
    expect(await readClaimRecord(root, 'one')).toEqual(record)
  })
})
