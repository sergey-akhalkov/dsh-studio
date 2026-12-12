import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { activeClaim, claimRef, createClaim, releaseClaim } from '../src/host/claim.ts'
import type { GithubApi } from '../src/host/github.ts'
import { readClaimRecord, writeClaimRecord } from '../src/host/state.ts'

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
    expect(await activeClaim(root, 'one', 2_000)).toMatchObject({ runId: 'run-1', refSha: SHA })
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

  it('deletes an expired ref before recording and creating the next claim', async () => {
    const root = await tempRoot()
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
      acquiredAt: 1_000,
      expiresAt: 2_000,
      refSha: SHA,
    })
    const { api, requests } = fakeApi((request) =>
      request.method === 'DELETE'
        ? { status: 204, data: {} }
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
    const { api, requests } = fakeApi(() => ({ status: 204, data: {} }))
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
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
      }),
    ).toEqual({ released: true })
    expect(requests[0]).toMatchObject({
      method: 'DELETE',
      path: '/repos/owner/name/git/refs/heads/automation/claim/one',
    })
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
    // A later tick can select the change again: no record and no live claim.
    expect(await activeClaim(root, 'one', 12_000)).toBeUndefined()
  })

  it('releases an expired claim without an owner and refuses a bad identity', async () => {
    const root = await tempRoot()
    const { api } = fakeApi(() => ({ status: 404, data: {} }))
    await writeClaimRecord(root, {
      change: 'one',
      ref: claimRef('one'),
      sha: SHA,
      runId: 'run-1',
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
})
