import { describe, expect, it, vi } from 'vitest'
import {
  createGitHubArtifactsClient,
  PAGES_ARTIFACT_NAME,
  type RunArtifact,
  selectPagesArtifact,
  waitForPagesArtifact,
} from '../lib/pages-artifact.ts'

const RUN_ID = 77

function artifact(id: number, overrides: Partial<RunArtifact> = {}): RunArtifact {
  return {
    id,
    name: PAGES_ARTIFACT_NAME,
    expired: false,
    runId: RUN_ID,
    ...overrides,
  }
}

describe('selectPagesArtifact', () => {
  it('returns none for an empty artifact list', () => {
    expect(selectPagesArtifact([], RUN_ID)).toEqual({ kind: 'none' })
  })

  it('matches only a live artifact with the Pages name in the same run', () => {
    expect(
      selectPagesArtifact(
        [
          artifact(10, { name: 'other' }),
          artifact(11, { runId: 99 }),
          artifact(12, { expired: true }),
          artifact(13),
        ],
        RUN_ID,
      ),
    ).toEqual({ kind: 'one', artifactId: 13 })
    expect(
      selectPagesArtifact(
        [
          artifact(10, { name: 'other' }),
          artifact(12, { expired: true }),
          artifact(13, { runId: 99 }),
        ],
        RUN_ID,
      ),
    ).toEqual({ kind: 'none' })
  })

  it('reports duplicates sorted by id and ignores expired artifacts', () => {
    expect(
      selectPagesArtifact(
        [artifact(20), artifact(5), artifact(9, { expired: true }), artifact(5, { runId: 99 })],
        RUN_ID,
      ),
    ).toEqual({ kind: 'multiple', artifactIds: [5, 20] })
  })
})

describe('createGitHubArtifactsClient', () => {
  it('lists the run artifacts with a read-only GET', async () => {
    const fetchImpl = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            total_count: 2,
            artifacts: [
              { id: 12, name: 'github-pages', expired: false, workflow_run: { id: RUN_ID } },
              { id: 13, name: 'github-pages', expired: true },
            ],
          }),
          { status: 200 },
        ),
    )
    const client = createGitHubArtifactsClient({
      token: 'read-token',
      repository: 'owner/repo',
      runId: RUN_ID,
      apiUrl: 'https://api.example.test/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await expect(client.listRunArtifacts()).resolves.toEqual([
      artifact(12),
      artifact(13, { expired: true }),
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const call = fetchImpl.mock.calls[0]
    if (call === undefined) throw new Error('fetch was not called')
    const [url, init] = call
    expect(url).toBe(
      'https://api.example.test/repos/owner/repo/actions/runs/77/artifacts?per_page=100',
    )
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer read-token')
    expect(headers.get('accept')).toBe('application/vnd.github+json')
    expect(init?.method).toBeUndefined()
  })

  it('rejects a non-2xx response instead of treating it as an empty artifact list', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('forbidden', { status: 403, statusText: 'Forbidden' }),
    )
    const client = createGitHubArtifactsClient({
      token: 'read-token',
      repository: 'owner/repo',
      runId: RUN_ID,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await expect(client.listRunArtifacts()).rejects.toThrow(
      'GitHub artifact list for run 77 answered HTTP 403 Forbidden',
    )
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('rejects a malformed artifact list response', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const client = createGitHubArtifactsClient({
      token: 'read-token',
      repository: 'owner/repo',
      runId: RUN_ID,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await expect(client.listRunArtifacts()).rejects.toThrow(/no artifacts array/u)
  })
})

describe('waitForPagesArtifact', () => {
  it('polls until the expected artifact is visible and stops immediately', async () => {
    let clock = 0
    const sleep = vi.fn(async (milliseconds: number) => {
      clock += milliseconds
    })
    const listArtifacts = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([artifact(41)])

    await expect(
      waitForPagesArtifact({
        runId: RUN_ID,
        expectedArtifactId: 41,
        listArtifacts,
        sleep,
        now: () => clock,
        timeoutMs: 10_000,
        intervalMs: 2_000,
      }),
    ).resolves.toBe(41)
    expect(listArtifacts).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls).toEqual([[2_000], [2_000]])
  })

  it('times out after a bounded number of polls without overshooting the deadline', async () => {
    let clock = 0
    const sleep = vi.fn(async (milliseconds: number) => {
      clock += milliseconds
    })
    const listArtifacts = vi.fn(async () => [])

    await expect(
      waitForPagesArtifact({
        runId: RUN_ID,
        expectedArtifactId: 41,
        listArtifacts,
        sleep,
        now: () => clock,
        timeoutMs: 5_000,
        intervalMs: 2_000,
      }),
    ).rejects.toThrow(
      'timed out after 5000 ms waiting for github-pages artifact 41 to become visible in run 77',
    )
    expect(listArtifacts).toHaveBeenCalledTimes(4)
    expect(sleep.mock.calls).toEqual([[2_000], [2_000], [1_000]])
  })

  it('fails immediately on duplicate live artifacts instead of deploying', async () => {
    const sleep = vi.fn(async () => {})
    const listArtifacts = vi.fn(async () => [artifact(2), artifact(1)])

    await expect(
      waitForPagesArtifact({
        runId: RUN_ID,
        expectedArtifactId: 41,
        listArtifacts,
        sleep,
        timeoutMs: 5_000,
        intervalMs: 2_000,
      }),
    ).rejects.toThrow(
      'multiple live github-pages artifacts exist in run 77: 1, 2; delete the duplicate artifacts in GitHub Actions manually before rerunning',
    )
    expect(listArtifacts).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('fails immediately when the visible artifact id is not the expected one', async () => {
    const sleep = vi.fn(async () => {})
    const listArtifacts = vi.fn(async () => [artifact(99)])

    await expect(
      waitForPagesArtifact({
        runId: RUN_ID,
        expectedArtifactId: 41,
        listArtifacts,
        sleep,
        timeoutMs: 5_000,
        intervalMs: 2_000,
      }),
    ).rejects.toThrow(
      'expected github-pages artifact 41 for run 77, but the run lists artifact 99; refusing to deploy the wrong artifact',
    )
    expect(listArtifacts).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('propagates a list failure instead of treating it as a missing artifact', async () => {
    const sleep = vi.fn(async () => {})
    const listArtifacts = vi.fn(async () => {
      throw new Error('GitHub artifact list for run 77 answered HTTP 500 Internal Server Error')
    })

    await expect(
      waitForPagesArtifact({
        runId: RUN_ID,
        expectedArtifactId: 41,
        listArtifacts,
        sleep,
        timeoutMs: 5_000,
        intervalMs: 2_000,
      }),
    ).rejects.toThrow('GitHub artifact list for run 77 answered HTTP 500 Internal Server Error')
    expect(listArtifacts).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })
})
