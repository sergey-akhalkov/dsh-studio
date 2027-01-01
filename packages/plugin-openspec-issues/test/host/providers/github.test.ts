import { describe, expect, it } from 'vitest'
import type { BindingConfig } from '../../../lib/config.js'
import { markerFor, ProviderError } from '../../../lib/provider-contract.js'
import { GitHubAdapter } from '../../../lib/provider-github.js'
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

function adapter(transport: HttpTransport): GitHubAdapter {
  return new GitHubAdapter({ transport, getToken: async () => 'test-token' })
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
    expect(scan.issues.map((issue) => issue.number)).toEqual([1])
    expect(scan.cursor).toBe('2027-01-01T00:00:00Z')
    const issue = await github.observeIssue(binding, 1)
    expect(issue.comments[0]?.revision).not.toContain(commentBody)
    const firstRevision = issue.comments[0]?.revision
    commentBody = 'changed question'
    expect((await github.observeIssue(binding, 1)).comments[0]?.revision).not.toBe(firstRevision)
    const pull = await github.observePullRequest(binding, 2)
    expect(pull.pullRequest.state).toBe('merged')
    expect(pull.pullRequest.mergeCommit).toBe('abcdef1234567')
    expect(pull.comments.map((comment) => comment.kind)).toEqual(['review-comment', 'review'])
    const found = await github.findPullRequest(
      binding,
      'openspec/issue-1/propose',
      'main',
      markerFor('pr:1'),
    )
    expect(found?.number).toBe(2)
    expect(calls.some((call) => call.includes('contains no search'))).toBe(false)
    expect(await github.isMaintainer(binding, 'outsider')).toBe(false)
  })
})

describe('GitHub adapter writes', () => {
  it('adopts a marked comment after an unknown create without posting twice', async () => {
    let comments: Array<{ id: number; body: string; html_url: string }> = []
    let postCount = 0
    let failAfterCreate = true
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        return jsonResponse(comments)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/issues/1/comments') {
        postCount += 1
        const created = {
          id: 100 + postCount,
          body: String((request.body as { body: string }).body),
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
        comments = comments.map((comment) =>
          comment.id === 101
            ? { ...comment, body: String((request.body as { body: string }).body) }
            : comment,
        )
        return jsonResponse(comments[0])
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
    let failAfterCreate = true
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/repos/owner/repo/pulls') {
        return jsonResponse(pulls)
      }
      if (request.method === 'POST' && url.pathname === '/repos/owner/repo/pulls') {
        postCount += 1
        const body = request.body as { title: string; body: string; head: string; base: string }
        pulls = [
          ...pulls,
          {
            number: postCount,
            html_url: `https://github.com/owner/repo/pull/${postCount}`,
            title: body.title,
            state: 'open',
            merged: false,
            head: { ref: body.head },
            base: { ref: body.base },
            labels: [],
            body: body.body,
          },
        ]
        if (failAfterCreate) {
          failAfterCreate = false
          throw new Error('dropped')
        }
        return jsonResponse(pulls[0], 201)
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
    expect(postCount).toBe(1)
    pulls = pulls.map((pull) => ({ ...pull, state: 'closed', merged: false }))
    const closed = await github.ensurePullRequest(binding, input)
    expect(closed.state).toBe('closed')
    expect(postCount).toBe(1)
    expect(github.capabilities.htmlArtifacts).toBe(false)
    expect(github.publishArtifact).toBeUndefined()
  })

  it('does not expose a bot token in provider failures', async () => {
    const transport: HttpTransport = async () =>
      jsonResponse({ message: 'bad token test-token' }, 401)
    const github = adapter(transport)
    await expect(github.getActor()).rejects.toMatchObject({ code: 'unauthorized', definite: true })
    try {
      await github.getActor()
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError)
      expect(String(error)).not.toContain('test-token')
    }
  })
})
