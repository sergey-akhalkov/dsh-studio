import { describe, expect, it } from 'vitest'
import type { BindingConfig } from '../../../lib/config.js'
import { OwnershipError } from '../../../lib/ownership.js'
import { markerFor, ProviderError } from '../../../lib/provider-contract.js'
import { GitHubAdapter, githubApiBaseUrl } from '../../../lib/provider-github.js'
import type { HttpResponse, HttpTransport } from '../../../lib/provider-http.js'

const binding: BindingConfig = {
  id: 'main',
  provider: 'github',
  server: 'github.com',
  scope: 'owner/repo',
  nodeId: 'local',
  workspaceId: 'ws-1',
  targetBranch: 'main',
  agentPreset: 'openspec-issues',
  credentialRef: 'bot',
  maintainers: ['owner'],
}

function response(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponse {
  return { status, headers, body }
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): HttpResponse {
  return response(status, body, headers)
}

function adapter(
  transport: HttpTransport,
  extra: Partial<{
    now: () => number
    maxPages: number
    overlapMs: number
    baseUrl: string
    server: string
    assertOwnerCurrent: () => void
  }> = {},
): GitHubAdapter {
  return new GitHubAdapter({ transport, getToken: async () => 'test-token', ...extra })
}

function issue(number: number, title: string, overrides: Record<string, unknown> = {}) {
  return {
    number,
    html_url: `https://github.com/owner/repo/issues/${number}`,
    title,
    state: 'open',
    labels: [],
    user: { login: 'owner' },
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides,
  }
}

function pull(number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number,
    html_url: `https://github.com/owner/repo/pull/${number}`,
    title: 'Plan',
    state: 'open',
    merged: false,
    head: { ref: 'openspec/issue-1/propose' },
    base: { ref: 'main' },
    labels: [],
    body: 'plan body',
    user: { login: 'bot' },
    ...overrides,
  }
}

describe('GitHub adapter reads', () => {
  it('discovers only intent-labeled issues, reads direct comments, and preserves merge facts', async () => {
    const calls: string[] = []
    let commentBody = 'first question'
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}${url.search}`)
      if (url.pathname === '/user') return jsonResponse({ login: 'bot' })
      if (url.pathname.endsWith('/collaborators/owner/permission'))
        return jsonResponse({ permission: 'write' })
      if (url.pathname === '/repos/owner/repo/issues') {
        return jsonResponse([
          {
            number: 1,
            html_url: 'https://github.com/owner/repo/issues/1',
            title: 'Explore this',
            state: 'open',
            labels: [{ name: 'openspec-explore' }],
            user: { login: 'owner' },
            updated_at: '2027-01-01T00:00:00Z',
          },
          {
            number: 2,
            html_url: 'https://github.com/owner/repo/pull/2',
            title: 'A PR item',
            state: 'open',
            labels: [{ name: 'openspec-propose' }],
            user: { login: 'owner' },
            updated_at: '2027-01-01T00:01:00Z',
            pull_request: {},
          },
          {
            number: 3,
            title: 'No intent',
            state: 'open',
            labels: [{ name: 'bug' }],
            user: { login: 'owner' },
            updated_at: '2027-01-01T00:02:00Z',
          },
        ])
      }
      if (url.pathname === '/repos/owner/repo/issues/1') {
        return jsonResponse({
          number: 1,
          html_url: 'https://github.com/owner/repo/issues/1',
          title: 'Explore this',
          state: 'open',
          labels: [{ name: 'openspec-explore' }],
          user: { login: 'owner' },
          updated_at: '2027-01-01T00:00:00Z',
        })
      }
      if (url.pathname === '/repos/owner/repo/issues/1/comments') {
        return jsonResponse([
          {
            id: 10,
            body: commentBody,
            user: { login: 'owner' },
            created_at: '2027-01-01T00:03:00Z',
            updated_at: '2027-01-01T00:03:00Z',
            html_url: 'https://github.com/owner/repo/issues/1#issuecomment-10',
          },
        ])
      }
      if (url.pathname === '/repos/owner/repo/issues/1/events') return jsonResponse([])
      if (url.pathname === '/repos/owner/repo/pulls/2') {
        return jsonResponse({
          number: 2,
          html_url: 'https://github.com/owner/repo/pull/2',
          title: 'Plan',
          state: 'closed',
          merged: true,
          merged_at: '2027-01-01T01:00:00Z',
          merge_commit_sha: 'abcdef1234567',
          head: { ref: 'openspec/issue-1/propose', sha: 'head-sha' },
          base: { ref: 'main' },
          labels: [{ name: 'openspec-propose-review' }],
          body: `plan body\n\n${markerFor('pr:1')}`,
          user: { login: 'bot' },
        })
      }
      if (url.pathname === '/repos/owner/repo/issues/2/comments') return jsonResponse([])
      if (url.pathname === '/repos/owner/repo/pulls/2/comments') {
        return jsonResponse([
          {
            id: 20,
            body: 'inline finding',
            user: { login: 'reviewer' },
            created_at: '2027-01-01T00:30:00Z',
            updated_at: '2027-01-01T00:31:00Z',
            path: 'src/a.ts',
            line: 4,
            pull_request_review_id: 30,
          },
        ])
      }
      if (url.pathname === '/repos/owner/repo/pulls/2/reviews') {
        return jsonResponse([
          {
            id: 30,
            body: 'needs work',
            state: 'CHANGES_REQUESTED',
            user: { login: 'reviewer' },
            submitted_at: '2027-01-01T00:32:00Z',
          },
          { id: 31, body: '', state: 'COMMENTED', user: { login: 'reviewer' } },
        ])
      }
      if (url.pathname === '/repos/owner/repo/issues/2/events') return jsonResponse([])
      if (url.pathname === '/graphql') {
        return jsonResponse({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'PRRT_1',
                      isResolved: false,
                      comments: { nodes: [{ databaseId: 20 }] },
                    },
                  ],
                },
              },
            },
          },
        })
      }
      if (url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse([
          {
            number: 2,
            state: 'closed',
            merged: true,
            merged_at: '2027-01-01T01:00:00Z',
            merge_commit_sha: 'abcdef1234567',
            head: { ref: 'openspec/issue-1/propose' },
            base: { ref: 'main' },
            body: `plan body\n\n${markerFor('pr:1')}`,
            user: { login: 'bot' },
          },
        ])
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    expect(await github.getActor()).toBe('bot')
    expect(await github.isMaintainer(binding, 'owner')).toBe(true)
    expect(await github.isMaintainer(binding, 'outsider')).toBe(false)
    const scan = await github.listCandidateIssues(binding, '2026-12-31T00:00:00Z')
    expect(scan.issues.map((entry) => entry.number)).toEqual([1])
    expect(scan.cursor).toBe('2027-01-01T00:00:00Z')
    const issueObservation = await github.observeIssue(binding, 1)
    expect(issueObservation.comments[0]?.revision).not.toContain(commentBody)
    const firstRevision = issueObservation.comments[0]?.revision
    commentBody = 'changed question'
    expect((await github.observeIssue(binding, 1)).comments[0]?.revision).not.toBe(firstRevision)
    const pullObservation = await github.observePullRequest(binding, 2)
    expect(pullObservation.pullRequest.state).toBe('merged')
    expect(pullObservation.pullRequest.mergeCommit).toBe('abcdef1234567')
    expect(pullObservation.comments.map((comment) => comment.kind)).toEqual([
      'review-comment',
      'review',
    ])
    expect(pullObservation.comments[0]).toMatchObject({
      threadId: 'PRRT_1',
      resolved: false,
      reviewState: 'CHANGES_REQUESTED',
    })
    const found = await github.findPullRequest(
      binding,
      'openspec/issue-1/propose',
      'main',
      markerFor('pr:1'),
    )
    expect(found?.number).toBe(2)
    expect(calls.some((call) => call.includes('/search'))).toBe(false)
  })

  it('exposes normalized label events from paginated direct event reads', async () => {
    const eventPages: number[] = []
    const firstPage = [
      {
        id: 900,
        event: 'labeled',
        actor: { login: 'owner' },
        label: { name: 'openspec-propose' },
        created_at: '2027-01-01T00:00:00Z',
      },
      {
        id: 901,
        event: 'unlabeled',
        actor: { login: 'bot' },
        label: { name: 'openspec-explore' },
        created_at: '2027-01-01T00:01:00Z',
      },
      ...Array.from({ length: 98 }, (_, index) => ({
        id: 2000 + index,
        event: 'commented',
      })),
    ]
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/repos/owner/repo/issues/4') {
        return jsonResponse(issue(4, 'Events'))
      }
      if (url.pathname === '/repos/owner/repo/issues/4/comments') return jsonResponse([])
      if (url.pathname === '/repos/owner/repo/issues/4/events') {
        const page = Number(url.searchParams.get('page'))
        eventPages.push(page)
        if (page === 1) return jsonResponse(firstPage)
        if (page === 2) {
          return jsonResponse([
            {
              id: 902,
              event: 'labeled',
              actor: { login: 'maintainer' },
              label: { name: 'openspec-apply' },
              created_at: '2027-01-01T00:02:00Z',
            },
          ])
        }
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const observation = await github.observeIssue(binding, 4)
    expect(eventPages).toEqual([1, 2])
    expect(observation.labelEvents).toEqual([
      {
        id: '900',
        action: 'added',
        label: 'openspec-propose',
        actor: 'owner',
        createdAt: '2027-01-01T00:00:00Z',
      },
      {
        id: '901',
        action: 'removed',
        label: 'openspec-explore',
        actor: 'bot',
        createdAt: '2027-01-01T00:01:00Z',
      },
      {
        id: '902',
        action: 'added',
        label: 'openspec-apply',
        actor: 'maintainer',
        createdAt: '2027-01-01T00:02:00Z',
      },
    ])
  })

  it('uses ETag conditional reads and reuses cached bodies on 304', async () => {
    let etag = '"v1"'
    let current = issue(5, 'Alpha')
    const seen: Array<string | undefined> = []
    let notModified = 0
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/repos/owner/repo/issues/5') {
        const condition = request.headers?.['If-None-Match']
        seen.push(condition)
        if (condition === etag) {
          notModified += 1
          return response(304, undefined, { etag })
        }
        return jsonResponse(current, 200, { etag })
      }
      if (
        url.pathname === '/repos/owner/repo/issues/5/comments' ||
        url.pathname === '/repos/owner/repo/issues/5/events'
      ) {
        return jsonResponse([])
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    expect((await github.observeIssue(binding, 5)).issue.title).toBe('Alpha')
    expect((await github.observeIssue(binding, 5)).issue.title).toBe('Alpha')
    etag = '"v2"'
    current = issue(5, 'Beta')
    expect((await github.observeIssue(binding, 5)).issue.title).toBe('Beta')
    expect((await github.observeIssue(binding, 5)).issue.title).toBe('Beta')
    expect(seen).toEqual([undefined, '"v1"', '"v1"', '"v2"'])
    expect(notModified).toBe(2)
  })

  it('reports retry timing from rate-limit headers using the injected clock', async () => {
    const retry = adapter(
      async () => response(429, { message: 'slow down' }, { 'retry-after': '7' }),
      { now: () => 1_000_000 },
    )
    await expect(retry.getActor()).rejects.toMatchObject({
      code: 'rate-limited',
      status: 429,
      definite: true,
      retryAfterMs: 7000,
    })

    const resetAt = 1_700_000_100
    const reset = adapter(
      async () =>
        response(
          403,
          { message: 'rate limited' },
          { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAt) },
        ),
      { now: () => resetAt * 1000 - 99_500 },
    )
    await expect(reset.getActor()).rejects.toMatchObject({
      code: 'rate-limited',
      status: 403,
      retryAfterMs: 99_500,
    })

    const dated = adapter(
      async () => response(429, {}, { 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }),
      { now: () => Date.parse('2015-10-21T07:27:30Z') },
    )
    await expect(dated.getActor()).rejects.toMatchObject({ retryAfterMs: 30_000 })
  })

  it('normalizes review threads, replies, resolution and review state into revisions', async () => {
    let resolved = false
    let reviewState = 'CHANGES_REQUESTED'
    let threadId = 'PRRT_1'
    const graphqlCalls: Array<Record<string, unknown>> = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/3') {
        return jsonResponse(pull(3))
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/3/comments') {
        return jsonResponse([])
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/3/comments') {
        return jsonResponse([
          {
            id: 20,
            body: 'root finding',
            user: { login: 'reviewer' },
            created_at: '2027-01-01T00:10:00Z',
            updated_at: '2027-01-01T00:10:00Z',
            path: 'src/a.ts',
            line: 4,
            pull_request_review_id: 30,
          },
          {
            id: 21,
            body: 'reply',
            user: { login: 'maintainer' },
            created_at: '2027-01-01T00:11:00Z',
            updated_at: '2027-01-01T00:11:00Z',
            path: 'src/a.ts',
            line: 4,
            pull_request_review_id: 31,
            in_reply_to_id: 20,
          },
        ])
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/3/reviews') {
        return jsonResponse([
          {
            id: 30,
            body: 'needs work',
            state: reviewState,
            user: { login: 'reviewer' },
            submitted_at: '2027-01-01T00:09:00Z',
          },
          {
            id: 31,
            body: '',
            state: 'COMMENTED',
            user: { login: 'maintainer' },
            submitted_at: '2027-01-01T00:11:00Z',
          },
        ])
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/3/events') {
        return jsonResponse([
          {
            id: 900,
            event: 'labeled',
            actor: { login: 'maintainer' },
            label: { name: 'openspec-propose-review' },
            created_at: '2027-01-01T00:12:00Z',
          },
          { id: 901, event: 'closed' },
        ])
      }
      if (request.method === 'POST' && url.pathname === '/graphql') {
        const body = request.body as { variables: Record<string, unknown> }
        graphqlCalls.push(body.variables)
        return jsonResponse({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: threadId,
                      isResolved: resolved,
                      comments: { nodes: [{ databaseId: 20 }] },
                    },
                  ],
                },
              },
            },
          },
        })
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const first = await github.observePullRequest(binding, 3)
    expect(graphqlCalls[0]).toMatchObject({ owner: 'owner', name: 'repo', number: 3 })
    expect(first.labelEvents).toEqual([
      {
        id: '900',
        action: 'added',
        label: 'openspec-propose-review',
        actor: 'maintainer',
        createdAt: '2027-01-01T00:12:00Z',
      },
    ])
    expect(first.comments.map((comment) => comment.kind)).toEqual([
      'review-comment',
      'review-comment',
      'review',
    ])
    const root = first.comments.find((comment) => comment.id === '20')
    const reply = first.comments.find((comment) => comment.id === '21')
    const review = first.comments.find((comment) => comment.id === '30')
    expect(root).toMatchObject({
      kind: 'review-comment',
      threadId: 'PRRT_1',
      resolved: false,
      reviewState: 'CHANGES_REQUESTED',
      path: 'src/a.ts',
      line: 4,
    })
    expect(root?.replyToId).toBeUndefined()
    expect(reply).toMatchObject({
      kind: 'review-comment',
      threadId: 'PRRT_1',
      resolved: false,
      replyToId: '20',
      reviewState: 'COMMENTED',
    })
    expect(review).toMatchObject({ kind: 'review', reviewState: 'CHANGES_REQUESTED' })
    const rootRevision = root?.revision
    const replyRevision = reply?.revision
    const reviewRevision = review?.revision
    expect(rootRevision).toBeDefined()

    resolved = true
    const second = await github.observePullRequest(binding, 3)
    const rootResolved = second.comments.find((comment) => comment.id === '20')
    const replyResolved = second.comments.find((comment) => comment.id === '21')
    expect(rootResolved?.resolved).toBe(true)
    expect(replyResolved?.resolved).toBe(true)
    expect(rootResolved?.revision).not.toBe(rootRevision)
    expect(replyResolved?.revision).not.toBe(replyRevision)
    expect(second.comments.find((comment) => comment.id === '30')?.revision).toBe(reviewRevision)

    reviewState = 'APPROVED'
    const third = await github.observePullRequest(binding, 3)
    const rootApproved = third.comments.find((comment) => comment.id === '20')
    expect(rootApproved?.reviewState).toBe('APPROVED')
    expect(rootApproved?.revision).not.toBe(rootResolved?.revision)

    threadId = 'PRRT_2'
    const fourth = await github.observePullRequest(binding, 3)
    const rootMoved = fourth.comments.find((comment) => comment.id === '20')
    expect(rootMoved?.threadId).toBe('PRRT_2')
    expect(rootMoved?.revision).not.toBe(rootApproved?.revision)
  })
})

describe('GitHub adapter cursor scans', () => {
  function issueFeed(items: Array<Record<string, unknown>>) {
    const sinceValues: Array<string | null> = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname !== '/repos/owner/repo/issues') return jsonResponse({}, 404)
      const since = url.searchParams.get('since')
      sinceValues.push(since)
      return jsonResponse(
        since === null
          ? items
          : items.filter((item) => Date.parse(String(item.updated_at)) >= Date.parse(since)),
      )
    }
    return { transport, sinceValues }
  }

  it('finds a late issue inside the overlap window without moving the cursor back', async () => {
    const feed = issueFeed([
      issue(1, 'Late', {
        labels: [{ name: 'openspec-propose' }],
        updated_at: '2027-01-01T00:07:00Z',
      }),
    ])
    const github = adapter(feed.transport)
    const scan = await github.listCandidateIssues(binding, '2027-01-01T00:10:00Z')
    expect(feed.sinceValues).toEqual(['2027-01-01T00:05:00.000Z'])
    expect(scan.issues.map((entry) => entry.number)).toEqual([1])
    expect(scan.cursor).toBe('2027-01-01T00:10:00Z')
  })

  it('advances the cursor from observed issue timestamps and subtracts overlap once per query', async () => {
    const feed = issueFeed([
      issue(1, 'Late', {
        labels: [{ name: 'openspec-propose' }],
        updated_at: '2027-01-01T00:07:00Z',
      }),
      issue(2, 'New', {
        labels: [{ name: 'openspec-explore' }],
        updated_at: '2027-01-01T00:12:00Z',
      }),
    ])
    const github = adapter(feed.transport)
    const first = await github.listCandidateIssues(binding, '2027-01-01T00:10:00Z')
    expect(first.cursor).toBe('2027-01-01T00:12:00Z')
    const second = await github.listCandidateIssues(binding, first.cursor)
    expect(second.cursor).toBe('2027-01-01T00:12:00Z')
    expect(second.issues.map((entry) => entry.number)).toEqual([1, 2])
    expect(feed.sinceValues).toEqual(['2027-01-01T00:05:00.000Z', '2027-01-01T00:07:00.000Z'])
  })

  it('supports a full sweep without since', async () => {
    const feed = issueFeed([
      issue(1, 'Old', {
        labels: [{ name: 'openspec-apply' }],
        updated_at: '2026-12-20T00:00:00Z',
      }),
    ])
    const github = adapter(feed.transport)
    const scan = await github.listCandidateIssues(binding)
    expect(feed.sinceValues).toEqual([null])
    expect(scan.issues.map((entry) => entry.number)).toEqual([1])
    expect(scan.cursor).toBe('2026-12-20T00:00:00Z')
  })

  it('honors an injected overlap window', async () => {
    const feed = issueFeed([])
    const github = adapter(feed.transport, { overlapMs: 30_000 })
    await github.listCandidateIssues(binding, '2027-01-01T00:10:00Z')
    expect(feed.sinceValues).toEqual(['2027-01-01T00:09:30.000Z'])
  })
})

describe('GitHub adapter writes', () => {
  it('adopts a marked comment after an unknown create without posting twice', async () => {
    let comments: Array<Record<string, unknown>> = []
    let postCount = 0
    let failAfterCreate = true
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        return jsonResponse(comments)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        postCount += 1
        const created = {
          id: 100 + postCount,
          body: String((request.body as { body: string }).body),
          user: { login: 'bot' },
          html_url: 'https://github.com/owner/repo/issues/1#issuecomment-101',
        }
        comments = [...comments, created]
        if (failAfterCreate) {
          failAfterCreate = false
          throw new Error('connection reset')
        }
        return jsonResponse(created, 201)
      }
      if (request.method === 'PATCH' && url.pathname === '/repos/owner/repo/issues/comments/101') {
        const updated = {
          ...comments[0],
          body: String((request.body as { body: string }).body),
        }
        comments = comments.map((comment) => (comment.id === 101 ? updated : comment))
        return jsonResponse(updated)
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const marker = markerFor('comment:1')
    await expect(
      github.upsertComment(binding, { target: 'issue', number: 1, body: 'analysis', marker }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    const adopted = await github.upsertComment(binding, {
      target: 'issue',
      number: 1,
      body: 'analysis',
      marker,
    })
    expect(adopted.id).toBe('101')
    expect(postCount).toBe(1)
    expect(comments[0]?.body).toContain(marker)
  })

  it('ignores a user-authored marker when adopting a comment', async () => {
    let comments: Array<Record<string, unknown>> = [
      {
        id: 60,
        body: `stolen\n\n${markerFor('comment:user')}`,
        user: { login: 'owner' },
        html_url: 'https://github.com/owner/repo/issues/1#issuecomment-60',
      },
    ]
    const marker = markerFor('comment:user')
    let postCount = 0
    const patches: number[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        return jsonResponse(comments)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        postCount += 1
        const created = {
          id: 101,
          body: String((request.body as { body: string }).body),
          user: { login: 'bot' },
          html_url: 'https://github.com/owner/repo/issues/1#issuecomment-101',
        }
        comments = [...comments, created]
        return jsonResponse(created, 201)
      }
      if (
        request.method === 'PATCH' &&
        url.pathname.startsWith('/repos/owner/repo/issues/comments/')
      ) {
        patches.push(Number(url.pathname.split('/').pop()))
        return jsonResponse({ id: Number(url.pathname.split('/').pop()), body: '' })
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const ref = await github.upsertComment(binding, {
      target: 'issue',
      number: 1,
      body: 'analysis',
      marker,
    })
    expect(ref.id).toBe('101')
    expect(postCount).toBe(1)
    expect(patches).toEqual([])
    expect(comments[1]?.body).toContain(marker)
  })

  it('does not update an existingId owned by a user or attached to another target', async () => {
    for (const scenario of [
      {
        existingId: '55',
        comment: {
          id: 55,
          body: markerFor('comment:1'),
          user: { login: 'owner' },
          issue_url: 'https://api.github.com/repos/owner/repo/issues/1',
        },
      },
      {
        existingId: '56',
        comment: {
          id: 56,
          body: markerFor('comment:1'),
          user: { login: 'bot' },
          issue_url: 'https://api.github.com/repos/owner/repo/issues/2',
        },
      },
    ]) {
      let postCount = 0
      const patches: number[] = []
      const transport: HttpTransport = async (request) => {
        const url = new URL(request.url)
        if (request.method === 'GET' && url.pathname === '/user') {
          return jsonResponse({ login: 'bot' })
        }
        if (
          request.method === 'GET' &&
          url.pathname === `/repos/owner/repo/issues/comments/${scenario.existingId}`
        ) {
          return jsonResponse(scenario.comment)
        }
        if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/1/comments') {
          return jsonResponse([])
        }
        if (request.method === 'POST' && url.pathname === '/repos/owner/repo/issues/1/comments') {
          postCount += 1
          const created = {
            id: 101,
            body: String((request.body as { body: string }).body),
            user: { login: 'bot' },
            html_url: 'https://github.com/owner/repo/issues/1#issuecomment-101',
          }
          return jsonResponse(created, 201)
        }
        if (request.method === 'PATCH') {
          patches.push(Number(url.pathname.split('/').pop()))
          return jsonResponse({ id: 0, body: '' })
        }
        return jsonResponse({}, 404)
      }
      const github = adapter(transport)
      const ref = await github.upsertComment(binding, {
        target: 'issue',
        number: 1,
        body: 'analysis',
        marker: markerFor('comment:1'),
        existingId: scenario.existingId,
      })
      expect(ref.id).toBe('101')
      expect(postCount).toBe(1)
      expect(patches).toEqual([])
    }
  })

  it('updates a bot-owned existingId only on the requested target', async () => {
    const marker = markerFor('comment:direct')
    const patches: Array<{ id: string; body: string }> = []
    let postCount = 0
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/comments/57') {
        return jsonResponse({
          id: 57,
          body: `old\n\n${marker}`,
          user: { login: 'bot' },
          issue_url: 'https://api.github.com/repos/owner/repo/issues/1',
        })
      }
      if (request.method === 'PATCH' && url.pathname === '/repos/owner/repo/issues/comments/57') {
        const body = (request.body as { body: string }).body
        patches.push({ id: '57', body })
        return jsonResponse({
          id: 57,
          body,
          html_url: 'https://github.com/owner/repo/issues/1#issuecomment-57',
        })
      }
      if (request.method === 'POST') {
        postCount += 1
        return jsonResponse({ id: 999 })
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const ref = await github.upsertComment(binding, {
      target: 'issue',
      number: 1,
      body: 'updated',
      marker,
      existingId: '57',
    })
    expect(ref.id).toBe('57')
    expect(postCount).toBe(0)
    expect(patches).toEqual([{ id: '57', body: `updated\n\n${marker}` }])
  })

  it('changes exact labels without replacing the full label set', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push({ method: request.method, path: url.pathname, body: request.body })
      return response(204, undefined)
    }
    const github = adapter(transport)
    await github.setLabel(binding, { target: 'issue', number: 7 }, 'openspec-apply-review', true)
    await github.setLabel(binding, { target: 'pr', number: 8 }, 'openspec-propose-review', false)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/repos/owner/repo/issues/7/labels',
      body: { labels: ['openspec-apply-review'] },
    })
    expect(calls[1]).toMatchObject({
      method: 'DELETE',
      path: '/repos/owner/repo/issues/8/labels/openspec-propose-review',
    })
    expect(calls.some((entry) => entry.method === 'PUT')).toBe(false)
  })

  it('adopts a marked PR after an unknown create and never replaces a closed unmerged PR', async () => {
    let pulls: Array<Record<string, unknown>> = []
    let postCount = 0
    let patchCount = 0
    let failAfterCreate = true
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse(pulls)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        const body = request.body as { title: string; body: string; head: string; base: string }
        const created = pull(postCount, {
          title: body.title,
          body: body.body,
          head: { ref: body.head },
          base: { ref: body.base },
        })
        pulls = [...pulls, created]
        if (failAfterCreate) {
          failAfterCreate = false
          throw new Error('dropped')
        }
        return jsonResponse(created, 201)
      }
      if (request.method === 'PATCH' && url.pathname.startsWith('/repos/owner/repo/pulls/')) {
        patchCount += 1
        return jsonResponse({})
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const marker = markerFor('pr:iteration:1')
    const input = {
      headBranch: 'openspec/issue-1/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    }
    await expect(github.ensurePullRequest(binding, input)).rejects.toMatchObject({
      code: 'network',
    })
    const adopted = await github.ensurePullRequest(binding, input)
    expect(adopted.number).toBe(1)
    expect(adopted.author).toBe('bot')
    expect(postCount).toBe(1)
    expect(patchCount).toBe(0)
    pulls = pulls.map((entry) => ({ ...entry, state: 'closed', merged: false }))
    const closed = await github.ensurePullRequest(binding, {
      ...input,
      title: 'Plan v2',
      body: 'plan-only v2',
    })
    expect(closed.state).toBe('closed')
    expect(postCount).toBe(1)
    expect(patchCount).toBe(0)
    expect(github.capabilities.htmlArtifacts).toBe(false)
    expect('publishArtifact' in github).toBe(false)
  })

  it('paginates pull request lookup fully and finds a marked PR on a later page', async () => {
    const marker = markerFor('pr:page:2')
    const pagesSeen: number[] = []
    const target = pull(77, {
      title: 'Plan',
      body: `plan-only\n\n${marker}`,
    })
    const filler = Array.from({ length: 100 }, (_, index) =>
      pull(1000 + index, {
        head: { ref: 'other-branch' },
        body: `other\n\n${markerFor(`other:${index}`)}`,
      }),
    )
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        const page = Number(url.searchParams.get('page'))
        pagesSeen.push(page)
        if (page === 1) return jsonResponse(filler)
        if (page === 2) return jsonResponse([target])
      }
      if (request.method === 'POST') return jsonResponse(pull(999), 201)
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const found = await github.findPullRequest(binding, 'openspec/issue-1/propose', 'main', marker)
    expect(found?.number).toBe(77)
    expect(pagesSeen).toEqual([1, 2])
    const ensured = await github.ensurePullRequest(binding, {
      headBranch: 'openspec/issue-1/propose',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    })
    expect(ensured.number).toBe(77)
    expect(pagesSeen).toEqual([1, 2, 1, 2])
  })

  it('treats an incomplete pull request lookup as unknown and does not create', async () => {
    let postCount = 0
    const filler = Array.from({ length: 100 }, (_, index) =>
      pull(1000 + index, {
        head: { ref: 'other-branch' },
        body: `other\n\n${markerFor(`other:${index}`)}`,
      }),
    )
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse(filler)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        return jsonResponse(pull(1), 201)
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport, { maxPages: 1 })
    await expect(
      github.ensurePullRequest(binding, {
        headBranch: 'openspec/issue-1/propose',
        baseBranch: 'main',
        title: 'Plan',
        body: 'plan-only',
        marker: markerFor('pr:incomplete'),
      }),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: false })
    expect(postCount).toBe(0)
  })

  it('updates title and body of an ensured open PR in place', async () => {
    const marker = markerFor('pr:update')
    let current = pull(5, {
      title: 'Old title',
      body: `old body\n\n${marker}`,
    })
    let postCount = 0
    const patches: unknown[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse([current])
      }
      if (request.method === 'PATCH' && url.pathname === '/repos/owner/repo/pulls/5') {
        const body = request.body as { title: string; body: string }
        patches.push(body)
        current = { ...current, title: body.title, body: body.body }
        return jsonResponse(current)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        return jsonResponse(current, 201)
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const ensured = await github.ensurePullRequest(binding, {
      headBranch: 'openspec/issue-1/propose',
      baseBranch: 'main',
      title: 'New title',
      body: 'new body',
      marker,
    })
    expect(ensured.title).toBe('New title')
    expect(ensured.body).toBe(`new body\n\n${marker}`)
    expect(patches).toEqual([{ title: 'New title', body: `new body\n\n${marker}` }])
    expect(postCount).toBe(0)
  })

  it('reconciles an unknown PR update from provider state', async () => {
    const marker = markerFor('pr:unknown-update')
    let current = pull(6, { title: 'Old title', body: `old body\n\n${marker}` })
    let patchCount = 0
    let postCount = 0
    let detailReads = 0
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse([current])
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/6') {
        detailReads += 1
        return jsonResponse(current)
      }
      if (request.method === 'PATCH' && url.pathname === '/repos/owner/repo/pulls/6') {
        patchCount += 1
        const body = request.body as { title: string; body: string }
        current = { ...current, title: body.title, body: body.body }
        throw new Error('connection reset')
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        return jsonResponse(current, 201)
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const ensured = await github.ensurePullRequest(binding, {
      headBranch: 'openspec/issue-1/propose',
      baseBranch: 'main',
      title: 'New title',
      body: 'new body',
      marker,
    })
    expect(ensured.title).toBe('New title')
    expect(ensured.body).toBe(`new body\n\n${marker}`)
    expect(patchCount).toBe(1)
    expect(detailReads).toBe(1)
    expect(postCount).toBe(0)
  })

  it('does not create or retry when an unknown PR update cannot be confirmed', async () => {
    const marker = markerFor('pr:unknown-update-unapplied')
    const current = pull(7, { title: 'Old title', body: `old body\n\n${marker}` })
    let patchCount = 0
    let postCount = 0
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse([current])
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/7') {
        return jsonResponse(current)
      }
      if (request.method === 'PATCH' && url.pathname === '/repos/owner/repo/pulls/7') {
        patchCount += 1
        throw new Error('connection reset')
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        return jsonResponse(current, 201)
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    await expect(
      github.ensurePullRequest(binding, {
        headBranch: 'openspec/issue-1/propose',
        baseBranch: 'main',
        title: 'New title',
        body: 'new body',
        marker,
      }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(patchCount).toBe(1)
    expect(postCount).toBe(0)
  })

  it('ignores user-authored and wrong-target marked pull requests', async () => {
    const marker = markerFor('pr:ownership')
    const pulls = [
      pull(1, {
        title: 'Human',
        body: `human\n\n${marker}`,
        user: { login: 'owner' },
      }),
      pull(2, {
        title: 'Other head',
        body: `other\n\n${marker}`,
        head: { ref: 'other' },
      }),
      pull(3, {
        title: 'Other base',
        body: `other\n\n${marker}`,
        base: { ref: 'develop' },
      }),
    ]
    let postCount = 0
    const patches: string[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse(pulls)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        const body = request.body as { title: string; body: string; head: string; base: string }
        return jsonResponse(
          pull(9, {
            title: body.title,
            body: body.body,
            head: { ref: body.head },
            base: { ref: body.base },
          }),
          201,
        )
      }
      if (request.method === 'PATCH' && url.pathname.startsWith('/repos/owner/repo/pulls/')) {
        patches.push(url.pathname)
        return jsonResponse({})
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    expect(
      await github.findPullRequest(binding, 'openspec/issue-1/propose', 'main', marker),
    ).toBeUndefined()
    const created = await github.ensurePullRequest(binding, {
      headBranch: 'openspec/issue-1/propose',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    })
    expect(created.number).toBe(9)
    expect(postCount).toBe(1)
    expect(patches).toEqual([])
  })

  it('does not adopt a numbered PR that is not bot-owned on the requested branches', async () => {
    const marker = markerFor('pr:numbered')
    const human = pull(5, {
      title: 'Human',
      body: `human\n\n${marker}`,
      user: { login: 'owner' },
    })
    let postCount = 0
    const patchPaths: string[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls/5') {
        return jsonResponse(human)
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse([])
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        const body = request.body as { body: string }
        return jsonResponse(pull(8, { body: body.body }), 201)
      }
      if (request.method === 'PATCH') {
        patchPaths.push(url.pathname)
        return jsonResponse({})
      }
      return jsonResponse({}, 404)
    }
    const github = adapter(transport)
    const ensured = await github.ensurePullRequest(binding, {
      number: 5,
      headBranch: 'openspec/issue-1/propose',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    })
    expect(ensured.number).toBe(8)
    expect(postCount).toBe(1)
    expect(patchPaths).toEqual([])
  })

  it('converts credential reader failures into safe sanitized errors', async () => {
    let transportCalls = 0
    const transport: HttpTransport = async () => {
      transportCalls += 1
      return jsonResponse({ login: 'bot' })
    }
    const github = new GitHubAdapter({
      transport,
      getToken: async () => {
        throw new Error('vault denied secret test-token')
      },
    })
    const error = await github.getActor().catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'unauthorized',
      definite: true,
      message: 'github: bot credential is unavailable',
    })
    expect(String(error)).not.toContain('test-token')
    expect(String(error)).not.toContain('vault')
    expect(transportCalls).toBe(0)
  })
})

describe('GitHub server mapping and owner fencing', () => {
  it('maps github.com and Enterprise servers to their REST API base URLs', async () => {
    expect(githubApiBaseUrl('github.com')).toBe('https://api.github.com')
    expect(githubApiBaseUrl('https://github.com/')).toBe('https://api.github.com')
    expect(githubApiBaseUrl('api.github.com')).toBe('https://api.github.com')
    expect(githubApiBaseUrl('ghe.example.test')).toBe('https://ghe.example.test/api/v3')
    expect(githubApiBaseUrl('https://ghe.example.test/')).toBe('https://ghe.example.test/api/v3')
    expect(githubApiBaseUrl('https://ghe.example.test:8443')).toBe(
      'https://ghe.example.test:8443/api/v3',
    )

    const urls: string[] = []
    const transport: HttpTransport = async (request) => {
      urls.push(request.url)
      return jsonResponse({ login: 'bot' })
    }
    expect(await adapter(transport).getActor()).toBe('bot')
    expect(await adapter(transport, { server: 'github.com' }).getActor()).toBe('bot')
    expect(await adapter(transport, { server: 'ghe.example.test' }).getActor()).toBe('bot')
    expect(await adapter(transport, { server: 'https://ghe.example.test' }).getActor()).toBe('bot')
    expect(await adapter(transport, { baseUrl: 'https://api.example.test/root/' }).getActor()).toBe(
      'bot',
    )
    expect(urls).toEqual([
      'https://api.github.com/user',
      'https://api.github.com/user',
      'https://ghe.example.test/api/v3/user',
      'https://ghe.example.test/api/v3/user',
      'https://api.example.test/root/user',
    ])
  })

  it('rejects unsupported or unsafe GitHub server and base URLs before any request', () => {
    const transport: HttpTransport = async () => {
      throw new Error('transport must not be called')
    }
    for (const server of [
      '',
      'ftp://ghe.example.test',
      'https://user:secret@ghe.example.test',
      'https://ghe.example.test/subpath',
      'https://ghe.example.test?x=1',
      'github.com:8443',
    ]) {
      expect(() => adapter(transport, { server })).toThrow(ProviderError)
    }
    for (const baseUrl of ['', 'ftp://api.example.test', 'https://u:p@api.example.test']) {
      expect(() => adapter(transport, { baseUrl })).toThrow(ProviderError)
    }
  })

  it('asserts owner after credential acquisition and rejects stale owners without HTTP', async () => {
    const events: string[] = []
    const github = new GitHubAdapter({
      transport: async () => {
        events.push('http')
        return jsonResponse({ login: 'bot' })
      },
      getToken: async () => {
        events.push('token')
        return 'test-token'
      },
      assertOwnerCurrent: () => {
        events.push('assert')
      },
    })
    expect(await github.getActor()).toBe('bot')
    expect(events).toEqual(['token', 'assert', 'http'])

    const stale: string[] = []
    const staleAdapter = new GitHubAdapter({
      transport: async () => {
        stale.push('http')
        return jsonResponse({ login: 'bot' })
      },
      getToken: async () => {
        stale.push('token')
        return 'test-token'
      },
      assertOwnerCurrent: () => {
        stale.push('assert')
        throw new OwnershipError('stale-owner', 'lease was released')
      },
    })
    await expect(staleAdapter.getActor()).rejects.toMatchObject({
      name: 'OwnershipError',
      code: 'stale-owner',
    })
    expect(stale).toEqual(['token', 'assert'])
  })

  it('rejects a stale owner between an internal read and the next write without issuing HTTP', async () => {
    const calls: string[] = []
    let tokenCalls = 0
    let stale = false
    const marker = markerFor('comment:stale')
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)
      if (request.method === 'GET' && url.pathname === '/user') {
        return jsonResponse({ login: 'bot' })
      }
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/comments/55') {
        stale = true
        return jsonResponse({
          id: 55,
          issue_url: 'https://api.github.com/repos/owner/repo/issues/1',
          body: `old\n\n${marker}`,
          user: { login: 'bot' },
          updated_at: '2027-01-01T00:00:00Z',
        })
      }
      throw new Error(`unexpected request ${request.method} ${url.pathname}`)
    }
    const github = new GitHubAdapter({
      transport,
      getToken: async () => {
        tokenCalls += 1
        return 'test-token'
      },
      assertOwnerCurrent: () => {
        if (stale) throw new OwnershipError('stale-owner', 'lease was released')
      },
    })
    await expect(
      github.upsertComment(binding, {
        target: 'issue',
        number: 1,
        body: 'new body',
        marker,
        existingId: '55',
      }),
    ).rejects.toMatchObject({ name: 'OwnershipError', code: 'stale-owner' })
    expect(calls).toEqual(['GET /user', 'GET /repos/owner/repo/issues/comments/55'])
    expect(tokenCalls).toBe(3)
  })
})
