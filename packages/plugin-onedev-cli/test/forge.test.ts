import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { TodCredentialSettings } from '../src/host/config.js'
import type { ForgeHttpOptions } from '../src/host/forge.js'
import {
  countPatchLines,
  OneDevForgeProvider,
  OneDevHttpError,
  oneDevHttpRequest,
  parsePullRequestUrl,
  parseRemote,
  TOD_COMMAND_RULE,
  todOutputPullRequestUrls,
} from '../src/host/forge.js'

const ORIGIN = 'https://onedev.example.com'
const HOST = 'onedev.example.com'
const REF = {
  repository: { forge: 'onedev', host: HOST, owner: 'Group', name: 'Project' },
  number: 7,
}
const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const SIGNAL = new AbortController().signal
const servers: Array<ReturnType<typeof createServer>> = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

function settings(overrides: Partial<TodCredentialSettings> = {}): TodCredentialSettings {
  return { serverUrl: ORIGIN, accessToken: 'secret-token', ...overrides }
}

function provider(
  handler: (options: ForgeHttpOptions) => Promise<string> | string,
  credentials: () => Promise<TodCredentialSettings> = async () => settings(),
) {
  const calls: ForgeHttpOptions[] = []
  const instance = new OneDevForgeProvider({
    origin: ORIGIN,
    host: HOST,
    credentials,
    request: async (options) => {
      calls.push(options)
      return await handler(options)
    },
  })
  return { instance, calls }
}

function detail(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    status: 'OPEN (Waiting for approvals)',
    title: 'Fix the widget',
    workInProgress: false,
    targetBranch: 'main',
    sourceBranch: 'feature/widget',
    submitDate: '2026-12-27T10:00:00.000Z',
    closeDate: null,
    mergeStrategy: 'SQUASH_SOURCE_BRANCH_COMMITS',
    number: 7,
    autoMerge: { enabled: false, commitMessage: null, userId: null },
    targetProjectId: 12,
    sourceProjectId: 13,
    reference: 'Group/Project#7',
    submitter: 'alice',
    targetProject: 'Group/Project',
    sourceProject: 'Group/Project',
    lastActivityDate: '2026-12-27T11:00:00.000Z',
    link: `${ORIGIN}/Group/Project/~pulls/7`,
    hasMergeConflicts: false,
    headCommitHash: HEAD,
    baseCommitHash: BASE,
    reviews: [],
    builds: [],
    labels: [],
    mergePlanToken: 'plan-token',
    ...overrides,
  })
}

function patch(): string {
  return [
    'diff --git a/a.txt b/a.txt',
    'index 1111111..2222222 100644',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1,2 +1,2 @@',
    '-old',
    '+new',
    '+newer',
    ' context',
    '',
  ].join('\n')
}

function row(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    sourceBranch: 'feature/widget',
    sourceProject: 'Group/Project',
    targetProject: 'Group/Project',
    status: 'OPEN',
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolved) => {
    resolve = resolved
  })
  return { promise, resolve }
}

describe('OneDev forge URLs', () => {
  it('maps HTTPS, SSH and SCP remotes and pull-request URLs', () => {
    expect(parseRemote('https://onedev.example.com/Group/Project.git', HOST)).toEqual({
      forge: 'onedev',
      host: HOST,
      owner: 'Group',
      name: 'Project',
    })
    expect(parseRemote('git@onedev.example.com:Group/Sub/Project.git', HOST)).toEqual({
      forge: 'onedev',
      host: HOST,
      owner: 'Group/Sub',
      name: 'Project',
    })
    expect(parseRemote('ssh://git@onedev.example.com:2222/Group/Project', HOST)?.name).toBe(
      'Project',
    )
    expect(parseRemote('https://github.com/Group/Project.git', HOST)).toBeUndefined()
    expect(parsePullRequestUrl(`${ORIGIN}/Group/Project/~pulls/7/files?x=1`, HOST)).toEqual(REF)
    expect(parsePullRequestUrl(`${ORIGIN}/Group/Project/~pulls/0`, HOST)).toBeUndefined()
    expect(
      parsePullRequestUrl('https://other.example/Group/Project/~pulls/7', HOST),
    ).toBeUndefined()
    expect(
      parsePullRequestUrl('https://onedev.example.com/Group/Project/~issues/7', HOST),
    ).toBeUndefined()
  })

  it('builds and parses the canonical pull-request URL', () => {
    const { instance } = provider(() => '')
    const url = instance.changeRequestUrl(REF)
    expect(url).toBe(`${ORIGIN}/Group/Project/~pulls/7`)
    expect(instance.changeRequestFromUrl(url)).toEqual(REF)
    expect(instance.repositoryFromRemote(`${ORIGIN}/Group/Project`)).toEqual(REF.repository)
  })
})

describe('OneDev forge status', () => {
  it('maps review, build, merge and diff data into one snapshot', async () => {
    const { instance, calls } = provider((options) => {
      if (options.url.includes('/tod/get-pull-request-diff')) return patch()
      return detail({
        reviews: [
          { reviewer: 'alice', status: 'PENDING' },
          { reviewer: 'bob', status: 'APPROVED', updateNumber: 1 },
        ],
        updates: [{ number: 1, headCommitHash: HEAD }],
        builds: [
          'Group/Project#12 (job: build, status: RUNNING)',
          'Group/Project#13 (job: test, status: FAILED)',
        ],
      })
    })
    const results = await instance.status.fetch([REF], SIGNAL)
    const snapshot = results.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof results.get>[0],
    )
    expect(snapshot).toMatchObject({
      url: `${ORIGIN}/Group/Project/~pulls/7`,
      title: 'Fix the widget',
      state: 'open',
      draft: false,
      author: 'alice',
      headBranch: 'feature/widget',
      headSha: HEAD,
      baseSha: BASE,
      baseBranch: 'main',
      additions: 2,
      deletions: 1,
      mergeability: 'mergeable',
      mergeReady: false,
      mergeMethods: ['squash'],
      reviewDecision: 'review-required',
      checksRollup: 'pending',
      canRequestReviews: false,
      canRerunChecks: false,
    })
    if (snapshot === undefined || 'code' in snapshot) throw new Error('expected snapshot')
    expect(snapshot.reviewers).toEqual([
      {
        kind: 'user',
        login: 'alice',
        avatarUrl: null,
        requested: true,
        codeOwner: false,
        verdict: null,
        reviewedSha: null,
      },
      {
        kind: 'user',
        login: 'bob',
        avatarUrl: null,
        requested: false,
        codeOwner: false,
        verdict: 'approved',
        reviewedSha: HEAD,
      },
    ])
    expect(snapshot.checks.map((check) => [check.name, check.state, check.url])).toEqual([
      ['build', 'pending', `${ORIGIN}/Group/Project/~builds/12`],
      ['test', 'failure', `${ORIGIN}/Group/Project/~builds/13`],
    ])
    expect(calls.filter((call) => call.url.includes('get-pull-request-diff'))).toHaveLength(1)
    await instance.status.fetch([REF], SIGNAL)
    expect(calls.filter((call) => call.url.includes('get-pull-request-diff'))).toHaveLength(1)
  })

  it('reads briefs without fetching diff statistics', async () => {
    const { instance, calls } = provider(() =>
      detail({ status: 'OPEN (ready to merge)', workInProgress: false }),
    )
    const results = await instance.status.briefs?.fetchBriefs([REF], SIGNAL)
    expect(calls.some((call) => call.url.includes('get-pull-request-diff'))).toBe(false)
    const brief = results?.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<
        NonNullable<typeof results>['get']
      >[0],
    )
    expect(brief).toMatchObject({
      title: 'Fix the widget',
      state: 'open',
      draft: false,
      mergeability: 'mergeable',
      reviewDecision: 'none',
      checksRollup: 'none',
    })
  })

  it('handles large diffs as zero statistics and reports the remaining status', async () => {
    const { instance, calls } = provider((options) => {
      if (options.url.includes('get-pull-request-diff')) {
        throw new OneDevHttpError('OneDev response exceeds the size limit', { code: 'too-large' })
      }
      return detail()
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const results = await instance.status.fetch([REF], SIGNAL)
      const snapshot = results.get(
        'onedev:onedev.example.com/group/project#7' as Parameters<typeof results.get>[0],
      )
      expect(snapshot).toMatchObject({ additions: 0, deletions: 0, title: 'Fix the widget' })
    }
    expect(calls.filter((call) => call.url.includes('get-pull-request-diff'))).toHaveLength(1)
  })

  it('retries a transient patch failure at the same head', async () => {
    let fail = true
    let patchCalls = 0
    const { instance } = provider((options) => {
      if (options.url.includes('get-pull-request-diff')) {
        patchCalls += 1
        if (fail)
          throw new OneDevHttpError('OneDev request failed temporarily', { code: 'unavailable' })
        return patch()
      }
      return detail()
    })
    const first = await instance.status.fetch([REF], SIGNAL)
    const firstSnapshot = first.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof first.get>[0],
    )
    expect(firstSnapshot).toMatchObject({ additions: 0, deletions: 0 })
    fail = false
    const second = await instance.status.fetch([REF], SIGNAL)
    const secondSnapshot = second.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof second.get>[0],
    )
    expect(secondSnapshot).toMatchObject({ additions: 2, deletions: 1 })
    expect(patchCalls).toBe(2)
  })

  it('recomputes statistics when each target identity component changes', async () => {
    const cases = [
      ['target branch', detail(), detail({ targetBranch: 'release' })],
      ['base commit', detail(), detail({ baseCommitHash: 'c'.repeat(40) })],
      [
        'target head',
        detail({
          updates: [{ number: 1, headCommitHash: HEAD, targetHeadCommitHash: 'c'.repeat(40) }],
        }),
        detail({
          updates: [{ number: 1, headCommitHash: HEAD, targetHeadCommitHash: 'd'.repeat(40) }],
        }),
      ],
    ] as const
    for (const [name, first, second] of cases) {
      let current = first
      let patchCalls = 0
      const { instance } = provider((options) => {
        if (options.url.includes('get-pull-request-diff')) {
          patchCalls += 1
          return patch()
        }
        return current
      })
      await instance.status.fetch([REF], SIGNAL)
      current = second
      const results = await instance.status.fetch([REF], SIGNAL)
      const snapshot = results.get(
        'onedev:onedev.example.com/group/project#7' as Parameters<typeof results.get>[0],
      )
      expect(patchCalls, name).toBe(2)
      expect(snapshot, name).toMatchObject({ additions: 2, deletions: 1 })
    }
  })

  it('does not join or overwrite statistics across a pending target change', async () => {
    let targetBranch = 'main'
    let patchCalls = 0
    const firstPatchStarted = deferred<void>()
    const releaseFirstPatch = deferred<string>()
    const { instance } = provider(async (options) => {
      if (options.url.includes('get-pull-request-diff')) {
        patchCalls += 1
        if (patchCalls === 1) {
          firstPatchStarted.resolve()
          return await releaseFirstPatch.promise
        }
        return patch()
      }
      return detail({ targetBranch })
    })
    const firstPoll = instance.status.fetch([REF], SIGNAL)
    await firstPatchStarted.promise
    targetBranch = 'release'
    const secondPoll = instance.status.fetch([REF], SIGNAL)
    for (let turn = 0; turn < 20 && patchCalls < 2; turn += 1) await Promise.resolve()
    expect(patchCalls).toBe(2)
    const second = await secondPoll
    const secondSnapshot = second.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof second.get>[0],
    )
    expect(secondSnapshot).toMatchObject({ additions: 2, deletions: 1 })
    releaseFirstPatch.resolve(
      ['diff --git a/old.txt b/old.txt', '@@ -0,0 +1 @@', '+old', ''].join('\n'),
    )
    const first = await firstPoll
    const firstSnapshot = first.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof first.get>[0],
    )
    expect(firstSnapshot).toMatchObject({ additions: 1, deletions: 0 })
    const third = await instance.status.fetch([REF], SIGNAL)
    const thirdSnapshot = third.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof third.get>[0],
    )
    expect(thirdSnapshot).toMatchObject({ additions: 2, deletions: 1 })
    expect(patchCalls).toBe(2)
  })

  it('reads patches from older OneDev servers through patch-info and download', async () => {
    const { instance, calls } = provider((options) => {
      if (options.url.includes('/tod/get-pull-request-diff')) {
        throw new OneDevHttpError('OneDev returned HTTP 404', {
          status: 404,
          code: 'not-found',
          sent: true,
        })
      }
      if (options.url.includes('/tod/get-pull-request-patch-info')) {
        return JSON.stringify({ projectId: 13, oldCommitHash: BASE, newCommitHash: HEAD })
      }
      if (options.url.includes('/~downloads/projects/13/patch')) return patch()
      return detail()
    })
    const results = await instance.status.fetch([REF], SIGNAL)
    const snapshot = results.get(
      'onedev:onedev.example.com/group/project#7' as Parameters<typeof results.get>[0],
    )
    expect(snapshot).toMatchObject({ additions: 2, deletions: 1 })
    const download = calls.find((call) => call.url.includes('/~downloads/'))
    expect(download?.url).toContain(`old-commit=${BASE}`)
    expect(download?.url).toContain(`new-commit=${HEAD}`)
    expect(download?.accept).toBe('text/plain')
    expect(download?.token).toBe('secret-token')
  })

  it('finds same-project head branches and skips the default branch', async () => {
    const calls: string[] = []
    const { instance } = provider((options) => {
      calls.push(options.url)
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      return JSON.stringify([
        {
          number: 7,
          sourceBranch: 'feature/widget',
          sourceProject: 'Group/Project',
          targetProject: 'Group/Project',
          status: 'OPEN (Waiting for approvals)',
        },
        {
          number: 8,
          sourceBranch: 'feature/widget',
          sourceProject: 'Group/Project',
          targetProject: 'Group/Other',
          status: 'OPEN',
        },
        {
          number: 9,
          sourceBranch: 'feature/other',
          sourceProject: 'Group/Project',
          targetProject: 'Group/Project',
          status: 'OPEN',
        },
      ])
    })
    expect(await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)).toEqual([REF])
    expect(await instance.findByHead(REF.repository, 'main', SIGNAL)).toEqual([])
    expect(calls.filter((url) => url.includes('query-pull-requests'))).toHaveLength(1)
  })

  it('paginates head lookup and stops after a short page', async () => {
    const offsets: number[] = []
    const { instance } = provider((options) => {
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      const offset = Number(new URL(options.url).searchParams.get('offset'))
      offsets.push(offset)
      const rows =
        offset === 0
          ? Array.from({ length: 100 }, (_, index) => row(index + 1))
          : [row(100), row(101), row(102), row(103), row(104)]
      return JSON.stringify(rows)
    })
    const result = await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)
    if (!Array.isArray(result)) throw new Error('expected references')
    expect(offsets).toEqual([0, 100])
    expect(result.map((entry) => entry.number)).toEqual(
      Array.from({ length: 104 }, (_, index) => index + 1),
    )
  })

  it('stops on a repeated raw page without duplicate references', async () => {
    const offsets: number[] = []
    const page = Array.from({ length: 100 }, (_, index) => row(index + 1))
    const { instance } = provider((options) => {
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      offsets.push(Number(new URL(options.url).searchParams.get('offset')))
      return JSON.stringify(page)
    })
    const result = await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)
    if (!Array.isArray(result)) throw new Error('expected references')
    expect(offsets).toEqual([0, 100])
    expect(result).toHaveLength(100)
    expect(new Set(result.map((entry) => entry.number)).size).toBe(100)
  })

  it('continues past a filtered-only page and returns the later match', async () => {
    const offsets: number[] = []
    const { instance } = provider((options) => {
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      const offset = Number(new URL(options.url).searchParams.get('offset'))
      offsets.push(offset)
      return JSON.stringify(
        offset === 0
          ? Array.from({ length: 100 }, (_, index) =>
              row(index + 1, { targetProject: 'Group/Other' }),
            )
          : [row(7)],
      )
    })
    const result = await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)
    expect(result).toEqual([REF])
    expect(offsets).toEqual([0, 100])
  })

  it('fails cleanly when a later head-lookup page is malformed', async () => {
    const offsets: number[] = []
    const { instance } = provider((options) => {
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      const offset = Number(new URL(options.url).searchParams.get('offset'))
      offsets.push(offset)
      return offset === 0
        ? JSON.stringify(Array.from({ length: 100 }, (_, index) => row(index + 1)))
        : JSON.stringify({ unexpected: true })
    })
    expect(await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)).toEqual({
      code: 'unavailable',
      message: 'OneDev returned an invalid pull-request list',
    })
    expect(offsets).toEqual([0, 100])
  })

  it('stops head lookup at the ten-page safety cap', async () => {
    const offsets: number[] = []
    const { instance } = provider((options) => {
      if (options.url.includes('/tod/get-project')) return JSON.stringify({ defaultBranch: 'main' })
      const offset = Number(new URL(options.url).searchParams.get('offset'))
      offsets.push(offset)
      return JSON.stringify(Array.from({ length: 100 }, (_, index) => row(offset + index + 1)))
    })
    const result = await instance.findByHead(REF.repository, 'feature/widget', SIGNAL)
    if (!Array.isArray(result)) throw new Error('expected references')
    expect(offsets).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900])
    expect(result).toHaveLength(1000)
  })
})

describe('OneDev forge actions and readiness', () => {
  it('merges at the confirmed head and keeps the merge plan token', async () => {
    const { instance, calls } = provider((options) => {
      if (options.method === 'POST') return '{}'
      return detail()
    })
    expect(
      await instance.actions.merge(REF, { method: 'squash', headSha: HEAD }, SIGNAL),
    ).toBeUndefined()
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.url).toContain('merge-pull-request?')
    expect(post?.url).toContain('reference=Group%2FProject%237')
    expect(post?.url).toContain('mergePlanToken=plan-token')
    expect(post?.contentType).toContain('text/plain')
  })

  it('refuses to merge a moved head and reports uncertain sends', async () => {
    const stale = provider(() => detail({ headCommitHash: 'c'.repeat(40) }))
    expect(
      await stale.instance.actions.merge(REF, { method: 'merge', headSha: HEAD }, SIGNAL),
    ).toEqual({
      code: 'stale',
      message: 'The OneDev pull request head moved before it could be merged',
    })
    expect(stale.calls.some((call) => call.method === 'POST')).toBe(false)

    const uncertain = provider((options) => {
      if (options.method === 'POST') {
        throw new OneDevHttpError('OneDev request was cancelled', { sent: true, timedOut: true })
      }
      return detail()
    })
    expect(
      await uncertain.instance.actions.merge(REF, { method: 'squash', headSha: HEAD }, SIGNAL),
    ).toMatchObject({ code: 'unknown' })
  })

  it('marks a draft ready through the pull-request id', async () => {
    const { instance, calls } = provider((options) => {
      if (options.url.includes('/pulls?')) return JSON.stringify([{ id: 42, number: 7 }])
      return '{}'
    })
    expect(await instance.actions.markReady(REF, SIGNAL)).toBeUndefined()
    expect(calls.at(-1)?.url).toBe(`${ORIGIN}/~api/pulls/42/work-in-progress`)
    expect(calls.at(-1)?.body).toBe('false')
  })

  it('reports readiness from the configured host and token', async () => {
    const missing = provider(
      () => '',
      async () => settings({ accessToken: undefined }),
    )
    expect(await missing.instance.readiness(HOST, SIGNAL)).toMatchObject({
      state: 'unauthenticated',
      signIn: null,
    })
    const ready = provider((options) => {
      expect(options.url).toBe(`${ORIGIN}/~api/tod/get-login-name`)
      return 'alice\n'
    })
    expect(await ready.instance.readiness(HOST, SIGNAL)).toEqual({
      state: 'ready',
      message: null,
      signIn: null,
    })
    expect(await ready.instance.readiness('other.example.com', SIGNAL)).toMatchObject({
      state: 'unavailable',
    })
  })
})

describe('OneDev forge command binding and HTTP', () => {
  it('selects pull requests from tod commands and output', () => {
    expect(
      TOD_COMMAND_RULE.select(
        {
          kind: 'reference',
          subcommand: ['pr', 'get'],
          operands: [`${ORIGIN}/Group/Project/~pulls/7`],
          values: [],
        },
        {},
      ),
    ).toEqual({ url: `${ORIGIN}/Group/Project/~pulls/7` })
    expect(
      TOD_COMMAND_RULE.select(
        {
          kind: 'reference',
          subcommand: ['pr', 'get'],
          operands: ['Group/Project#7'],
          values: [],
        },
        { ONEDEV_SERVER_URL: ORIGIN },
      ),
    ).toEqual({ url: `${ORIGIN}/Group/Project/~pulls/7` })
    expect(
      todOutputPullRequestUrls(['pr', 'create'], {
        exitCode: 0,
        timedOut: false,
        cancelled: false,
        stdout: `Created ${ORIGIN}/Group/Project/~pulls/7`,
        stderr: '',
      }),
    ).toEqual([`${ORIGIN}/Group/Project/~pulls/7`])
    expect(
      todOutputPullRequestUrls(['pr', 'get'], {
        exitCode: 0,
        timedOut: false,
        cancelled: false,
        stdout: JSON.stringify({
          description: `See ${ORIGIN}/Group/Other/~pulls/8`,
          link: `${ORIGIN}/Group/Project/~pulls/7`,
        }),
        stderr: '',
      }),
    ).toEqual([`${ORIGIN}/Group/Project/~pulls/7`])
  })

  it('counts patch lines only inside hunks', () => {
    expect(
      countPatchLines('+++ b/a\n--- a/a\n@@ -1 +1 @@\n+++literal\n---literal\n+new\n-old'),
    ).toEqual({
      additions: 2,
      deletions: 2,
    })
  })

  it('sends the token and classifies OneDev HTTP errors', async () => {
    const seen: string[] = []
    const server = createServer((request, response) => {
      seen.push(String(request.headers.authorization))
      if (request.url === '/unauthorized') {
        response.writeHead(401, { 'content-type': 'application/json' })
        response.end('{"error":"unauthorized"}')
        return
      }
      if (request.url === '/large') {
        response.writeHead(200, { 'content-type': 'text/plain' })
        response.end('x'.repeat(100))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"ok":true}')
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing test port')
    const base = `http://127.0.0.1:${address.port}`
    expect(
      await oneDevHttpRequest({
        url: `${base}/ok`,
        token: 'secret-token',
        signal: SIGNAL,
      }),
    ).toBe('{"ok":true}')
    expect(seen[0]).toBe('Bearer secret-token')
    await expect(
      oneDevHttpRequest({ url: `${base}/unauthorized`, token: 'secret-token', signal: SIGNAL }),
    ).rejects.toMatchObject({ code: 'unauthenticated', status: 401 })
    await expect(
      oneDevHttpRequest({
        url: `${base}/large`,
        token: 'secret-token',
        signal: SIGNAL,
        maxBytes: 10,
      }),
    ).rejects.toMatchObject({ code: 'too-large' })
  })
})
