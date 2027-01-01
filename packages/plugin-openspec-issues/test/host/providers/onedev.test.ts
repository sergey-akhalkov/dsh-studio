import { describe, expect, it } from 'vitest'
import type { BindingConfig } from '../../../lib/config.js'
import { OwnershipError } from '../../../lib/ownership.js'
import { DEFAULT_CAPABILITIES, markerFor, ProviderError } from '../../../lib/provider-contract.js'
import {
  fetchTransport,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '../../../lib/provider-http.js'
import {
  OneDevAdapter,
  type OneDevBackend,
  type OneDevBackendOptions,
  type OneDevComment,
  OneDevHttpBackend,
  type OneDevIssue,
  type OneDevPullRequest,
} from '../../../lib/provider-onedev.js'

const SERVER = 'https://dev.example.test'

const binding: BindingConfig = {
  id: 'dev',
  provider: 'onedev',
  server: 'dev.example.test',
  scope: 'PROJ/repo',
  nodeId: 'local',
  workspaceId: 'ws-1',
  targetBranch: 'main',
  agentPreset: 'openspec-issues',
  credentialRef: 'bot-onedev',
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

type ConcreteExtra = Partial<
  Pick<
    OneDevBackendOptions,
    'now' | 'maxPages' | 'artifacts' | 'htmlArtifacts' | 'getToken' | 'server'
  >
>

function concrete(
  transport: HttpTransport,
  extra: ConcreteExtra = {},
): { adapter: OneDevAdapter; backend: OneDevHttpBackend } {
  const backend = new OneDevHttpBackend({
    transport,
    getToken: async () => 'bot-token',
    server: SERVER,
    ...extra,
  })
  return { adapter: new OneDevAdapter(backend), backend }
}

function issue(overrides: Partial<OneDevIssue> = {}): OneDevIssue {
  return {
    id: 5,
    url: 'https://dev.example.test/PROJ/repo/~issues/5',
    title: 'Issue',
    state: 'open',
    labels: ['openspec-explore'],
    author: 'owner',
    updatedAt: '2027-01-01T00:00:00Z',
    ...overrides,
  }
}

function pull(overrides: Partial<OneDevPullRequest> = {}): OneDevPullRequest {
  return {
    number: 3,
    url: 'https://dev.example.test/PROJ/repo/~pulls/3',
    title: 'Plan',
    state: 'open',
    headBranch: 'openspec/5/propose-1',
    baseBranch: 'main',
    labels: [],
    body: 'plan',
    author: 'bot',
    ...overrides,
  }
}

function issueComment(overrides: Partial<OneDevComment> = {}): OneDevComment {
  return {
    id: 'c1',
    author: 'owner',
    body: 'question',
    createdAt: '2027-01-01T00:01:00Z',
    updatedAt: '2027-01-01T00:02:00Z',
    target: { target: 'issue', number: 5 },
    ...overrides,
  }
}

function prComment(overrides: Partial<OneDevComment> = {}): OneDevComment {
  return {
    id: 'g1',
    author: 'owner',
    body: 'note',
    createdAt: '2027-01-01T00:01:00Z',
    target: { target: 'pr', number: 3 },
    ...overrides,
  }
}

function backend(overrides: Partial<OneDevBackend> = {}): OneDevBackend {
  const base: OneDevBackend = {
    capabilities: { ...DEFAULT_CAPABILITIES },
    getActor: async () => ({ id: 'bot', name: 'Bot' }),
    isMaintainer: async (_binding, actor) => actor === 'owner',
    listIssues: async () => ({
      issues: [issue(), issue({ id: 6, labels: ['bug'] }), issue({ id: 7, state: 'closed' })],
      cursor: '2027-01-01T00:00:00Z',
    }),
    getIssue: async () => issue(),
    getIssueComments: async () => [issueComment()],
    getPullRequest: async () => pull(),
    getPullComments: async () => ({
      general: [prComment()],
      code: [
        {
          id: 'k1',
          author: 'reviewer',
          body: 'finding',
          createdAt: '2027-01-01T00:02:00Z',
          resolved: false,
          threadId: 'thread-1',
          path: 'src/a.ts',
          line: 3,
          target: { target: 'pr', number: 3 },
        },
        {
          id: 'k2',
          author: 'bot',
          body: 'reply',
          createdAt: '2027-01-01T00:03:00Z',
          resolved: false,
          threadId: 'thread-1',
          replyToId: 'k1',
          path: 'src/a.ts',
          line: 3,
          target: { target: 'pr', number: 3 },
        },
      ],
    }),
    listPullRequests: async () => [],
    createComment: async (_binding, target, body) => ({
      id: 'new',
      author: 'bot',
      body,
      createdAt: '2027-01-01T00:00:00Z',
      target,
    }),
    updateComment: async (_binding, target, id, body) => ({
      id,
      author: 'bot',
      body,
      createdAt: '2027-01-01T00:00:00Z',
      target,
    }),
    createPullRequest: async (_binding, input) =>
      pull({
        title: input.title,
        body: input.body,
        headBranch: input.headBranch,
        baseBranch: input.baseBranch,
        author: 'bot',
      }),
    updatePullRequest: async (_binding, _number, input) =>
      pull({ title: input.title, body: input.body, author: 'bot' }),
  }
  return { ...base, ...overrides }
}

describe('OneDev adapter reads', () => {
  it('normalizes intent issues, comments, code replies and merge facts', async () => {
    const adapter = new OneDevAdapter(
      backend({
        getPullRequest: async () =>
          pull({
            state: 'merged',
            mergeCommit: '123456789abcdef',
            author: 'owner',
            labels: ['openspec-propose-review'],
          }),
      }),
    )
    const comments = (await adapter.observePullRequest(binding, 3)).comments
    expect(comments.map((item) => item.kind)).toEqual([
      'issue-comment',
      'review-comment',
      'review-comment',
    ])
    expect(comments[1]).toMatchObject({
      resolved: false,
      threadId: 'thread-1',
      path: 'src/a.ts',
      line: 3,
    })
    expect(comments[2]).toMatchObject({ threadId: 'thread-1', replyToId: 'k1' })
    expect(await adapter.getActor()).toBe('bot')
    expect(await adapter.isMaintainer(binding, 'owner')).toBe(true)
    expect(await adapter.isMaintainer(binding, 'outsider')).toBe(false)
    const scan = await adapter.listCandidateIssues(binding)
    expect(scan.issues.map((entry) => entry.number)).toEqual([5])
    expect(scan.cursor).toBe('2027-01-01T00:00:00Z')
    const observed = await adapter.observeIssue(binding, 5)
    expect(observed.comments[0]?.revision).not.toContain('question')
    expect(adapter.capabilities.labelEvents).toBe(false)
    expect(observed.labelEvents).toBeUndefined()
  })

  it('changes a code comment revision when resolution changes', async () => {
    let resolved = false
    const adapter = new OneDevAdapter(
      backend({
        getPullComments: async () => ({
          general: [],
          code: [
            {
              id: 'k1',
              author: 'reviewer',
              body: 'finding',
              createdAt: '2027-01-01T00:02:00Z',
              resolved,
              threadId: 'thread-1',
              path: 'src/a.ts',
              line: 3,
              target: { target: 'pr', number: 3 },
            },
          ],
        }),
      }),
    )
    const first = await adapter.observePullRequest(binding, 3)
    resolved = true
    const second = await adapter.observePullRequest(binding, 3)
    expect(first.comments[0]?.resolved).toBe(false)
    expect(second.comments[0]?.resolved).toBe(true)
    expect(second.comments[0]?.revision).not.toBe(first.comments[0]?.revision)
  })

  it('rejects malformed backend actors', async () => {
    const adapter = new OneDevAdapter(
      backend({ getActor: async () => ({ id: '', name: 'broken' }) }),
    )
    await expect(adapter.getActor()).rejects.toMatchObject({ code: 'invalid-response' })
  })
})

describe('OneDev adapter comment writes', () => {
  it('adopts a marked comment after an unknown create without posting twice', async () => {
    const comments: OneDevComment[] = []
    let posts = 0
    let fail = true
    const adapter = new OneDevAdapter(
      backend({
        getIssueComments: async () => comments,
        createComment: async (_binding, target, body) => {
          posts += 1
          const created: OneDevComment = {
            id: 'c-new',
            body,
            author: 'bot',
            createdAt: '2027-01-01T00:00:00Z',
            target,
          }
          comments.push(created)
          if (fail) {
            fail = false
            throw new ProviderError('network', 'onedev: request outcome is unknown', false)
          }
          return created
        },
        updateComment: async (_binding, target, id, body) => {
          const index = comments.findIndex((comment) => comment.id === id)
          const updated: OneDevComment = {
            ...(comments[index] as OneDevComment),
            id,
            body,
            author: 'bot',
            target,
          }
          comments[index] = updated
          return updated
        },
      }),
    )
    const marker = markerFor('summary')
    await expect(
      adapter.upsertComment(binding, { target: 'issue', number: 5, body: 'summary', marker }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    const adopted = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'summary',
      marker,
    })
    expect(adopted.id).toBe('c-new')
    expect(posts).toBe(1)
    expect(comments[0]?.body).toContain(marker)
  })

  it('ignores foreign markers and user-authored or wrong-target comments', async () => {
    const marker = markerFor('comment:owned')
    const comments: OneDevComment[] = [
      issueComment({ id: 'u1', author: 'owner', body: `stolen\n\n${marker}` }),
      issueComment({ id: 'b1', author: 'bot', body: `other\n\n${markerFor('comment:other')}` }),
      issueComment({ id: 'b2', author: 'bot', body: marker, target: { target: 'pr', number: 3 } }),
    ]
    const updates: string[] = []
    let creates = 0
    const adapter = new OneDevAdapter(
      backend({
        getIssueComments: async () => comments,
        updateComment: async (_binding, target, id, body) => {
          updates.push(id)
          return { ...issueComment({ id, body }), author: 'bot', target }
        },
        createComment: async (_binding, target, body) => {
          creates += 1
          const created: OneDevComment = {
            id: 'c-new',
            author: 'bot',
            body,
            createdAt: '2027-01-01T00:00:00Z',
            target,
          }
          comments.push(created)
          return created
        },
      }),
    )
    const ref = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'analysis',
      marker,
    })
    expect(ref.id).toBe('c-new')
    expect(creates).toBe(1)
    expect(updates).toEqual([])
    expect(comments[0]?.body).toBe(`stolen\n\n${marker}`)
  })

  it('updates an existingId only when it is bot-owned on the requested target with the marker', async () => {
    const marker = markerFor('comment:direct')
    const scenarios: Array<{
      existingId: string
      comment: OneDevComment
      expectUpdate: boolean
    }> = [
      {
        existingId: 'c-owner',
        comment: issueComment({ id: 'c-owner', author: 'owner', body: marker }),
        expectUpdate: false,
      },
      {
        existingId: 'c-other',
        comment: issueComment({
          id: 'c-other',
          author: 'bot',
          body: marker,
          target: { target: 'pr', number: 3 },
        }),
        expectUpdate: false,
      },
      {
        existingId: 'c-foreign',
        comment: issueComment({
          id: 'c-foreign',
          author: 'bot',
          body: `old\n\n${markerFor('comment:foreign')}`,
        }),
        expectUpdate: false,
      },
      {
        existingId: 'c-valid',
        comment: issueComment({ id: 'c-valid', author: 'bot', body: `old\n\n${marker}` }),
        expectUpdate: true,
      },
    ]
    for (const scenario of scenarios) {
      const comments: OneDevComment[] = []
      const updates: Array<{ id: string; body: string }> = []
      let creates = 0
      const adapter = new OneDevAdapter(
        backend({
          getIssueComments: async () => [scenario.comment, ...comments],
          updateComment: async (_binding, target, id, body) => {
            updates.push({ id, body })
            return { ...issueComment({ id, body }), author: 'bot', target }
          },
          createComment: async (_binding, target, body) => {
            creates += 1
            const created: OneDevComment = {
              id: 'c-new',
              author: 'bot',
              body,
              createdAt: '2027-01-01T00:00:00Z',
              target,
            }
            comments.push(created)
            return created
          },
        }),
      )
      const ref = await adapter.upsertComment(binding, {
        target: 'issue',
        number: 5,
        body: 'updated',
        marker,
        existingId: scenario.existingId,
      })
      if (scenario.expectUpdate) {
        expect(ref.id).toBe('c-valid')
        expect(updates).toEqual([{ id: 'c-valid', body: `updated\n\n${marker}` }])
        expect(creates).toBe(0)
      } else {
        expect(ref.id).toBe('c-new')
        expect(updates).toEqual([])
        expect(creates).toBe(1)
      }
    }
  })

  it('rejects a created comment with a foreign publication identity', async () => {
    const adapter = new OneDevAdapter(
      backend({
        getIssueComments: async () => [],
        createComment: async (_binding, target, body) => ({
          id: 'created',
          author: 'owner',
          body,
          createdAt: '2027-01-01T00:00:00Z',
          target,
        }),
      }),
    )
    await expect(
      adapter.upsertComment(binding, {
        target: 'issue',
        number: 5,
        body: 'analysis',
        marker: markerFor('comment:spoof'),
      }),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
  })
})

describe('OneDev adapter pull request writes', () => {
  it('adopts a marked PR after an unknown create and never replaces a closed one', async () => {
    let pulls: OneDevPullRequest[] = []
    let creates = 0
    let updates = 0
    let failAfterCreate = true
    const adapter = new OneDevAdapter(
      backend({
        listPullRequests: async () => pulls,
        getPullRequest: async (_binding, number) => {
          const found = pulls.find((entry) => entry.number === number)
          if (found === undefined) throw new ProviderError('not-found', 'onedev: missing', true)
          return found
        },
        createPullRequest: async (_binding, input) => {
          creates += 1
          const created = pull({
            number: 41,
            title: input.title,
            body: input.body,
            headBranch: input.headBranch,
            baseBranch: input.baseBranch,
            author: 'bot',
          })
          pulls = [...pulls, created]
          if (failAfterCreate) {
            failAfterCreate = false
            throw new ProviderError('network', 'onedev: request outcome is unknown', false)
          }
          return created
        },
        updatePullRequest: async (_binding, number, input) => {
          updates += 1
          const current = pulls.find((entry) => entry.number === number) as OneDevPullRequest
          const updated = { ...current, title: input.title, body: input.body }
          pulls = pulls.map((entry) => (entry.number === number ? updated : entry))
          return updated
        },
      }),
    )
    const marker = markerFor('pr:iteration:1')
    const input = {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    }
    await expect(adapter.ensurePullRequest(binding, input)).rejects.toMatchObject({
      code: 'network',
      definite: false,
    })
    const adopted = await adapter.ensurePullRequest(binding, input)
    expect(adopted.number).toBe(41)
    expect(adopted.author).toBe('bot')
    expect(creates).toBe(1)
    expect(updates).toBe(0)
    pulls = pulls.map((entry) => ({ ...entry, state: 'closed' as const }))
    const closed = await adapter.ensurePullRequest(binding, {
      ...input,
      title: 'Plan v2',
      body: 'plan-only v2',
    })
    expect(closed.state).toBe('closed')
    expect(creates).toBe(1)
    expect(updates).toBe(0)
  })

  it('rejects human, foreign-marker, wrong-head and wrong-base pull requests', async () => {
    const marker = markerFor('pr:ownership')
    const candidates: OneDevPullRequest[] = [
      pull({ number: 1, author: 'owner', body: `human\n\n${marker}` }),
      pull({ number: 2, author: 'bot', body: `other\n\n${markerFor('pr:other')}` }),
      pull({
        number: 3,
        author: 'bot',
        headBranch: 'other-head',
        body: `other\n\n${marker}`,
      }),
      pull({
        number: 4,
        author: 'bot',
        baseBranch: 'develop',
        body: `other\n\n${marker}`,
      }),
    ]
    let creates = 0
    const updates: number[] = []
    const adapter = new OneDevAdapter(
      backend({
        listPullRequests: async () => candidates,
        getPullRequest: async () => candidates[0] as OneDevPullRequest,
        createPullRequest: async (_binding, input) => {
          creates += 1
          return pull({
            number: 44,
            title: input.title,
            body: input.body,
            headBranch: input.headBranch,
            baseBranch: input.baseBranch,
            author: 'bot',
          })
        },
        updatePullRequest: async (_binding, number, input) => {
          updates.push(number)
          return pull({ number, title: input.title, body: input.body, author: 'bot' })
        },
      }),
    )
    expect(
      await adapter.findPullRequest(binding, 'openspec/5/propose-1', 'main', marker),
    ).toBeUndefined()
    const created = await adapter.ensurePullRequest(binding, {
      number: 1,
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    })
    expect(created.number).toBe(44)
    expect(creates).toBe(1)
    expect(updates).toEqual([])
  })

  it('updates an ensured open PR in place and reconciles an unknown update', async () => {
    const marker = markerFor('pr:update')
    let current = pull({
      number: 5,
      title: 'Old title',
      body: `old body\n\n${marker}`,
      author: 'bot',
    })
    let updates = 0
    let failAfterUpdate = true
    const adapter = new OneDevAdapter(
      backend({
        listPullRequests: async () => [current],
        getPullRequest: async () => current,
        updatePullRequest: async (_binding, _number, input) => {
          updates += 1
          current = { ...current, title: input.title, body: input.body }
          if (failAfterUpdate) {
            failAfterUpdate = false
            throw new ProviderError('network', 'onedev: request outcome is unknown', false)
          }
          return current
        },
        createPullRequest: async () => {
          throw new Error('must not create')
        },
      }),
    )
    const ensured = await adapter.ensurePullRequest(binding, {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'New title',
      body: 'new body',
      marker,
    })
    expect(ensured.title).toBe('New title')
    expect(ensured.body).toBe(`new body\n\n${marker}`)
    expect(updates).toBe(1)
    const unchanged = await adapter.ensurePullRequest(binding, {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'New title',
      body: 'new body',
      marker,
    })
    expect(unchanged.number).toBe(5)
    expect(updates).toBe(1)
  })

  it('does not create or retry when an unknown PR update cannot be confirmed', async () => {
    const marker = markerFor('pr:unknown-update-unapplied')
    const current = pull({
      number: 7,
      title: 'Old title',
      body: `old body\n\n${marker}`,
      author: 'bot',
    })
    let updates = 0
    let creates = 0
    const adapter = new OneDevAdapter(
      backend({
        listPullRequests: async () => [current],
        getPullRequest: async () => current,
        updatePullRequest: async () => {
          updates += 1
          throw new ProviderError('network', 'onedev: request outcome is unknown', false)
        },
        createPullRequest: async () => {
          creates += 1
          return current
        },
      }),
    )
    await expect(
      adapter.ensurePullRequest(binding, {
        headBranch: 'openspec/5/propose-1',
        baseBranch: 'main',
        title: 'New title',
        body: 'new body',
        marker,
      }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(updates).toBe(1)
    expect(creates).toBe(0)
  })
})

describe('OneDev adapter labels, capabilities and artifacts', () => {
  it('honestly refuses exact label mutation and exposes actor-provenance capability', async () => {
    const withoutEvents = new OneDevAdapter(backend())
    expect(withoutEvents.capabilities.labels).toBe(false)
    expect(withoutEvents.capabilities.labelEvents).toBe(false)
    await expect(
      withoutEvents.setLabel(
        binding,
        { target: 'issue', number: 5 },
        'openspec-apply-review',
        true,
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    await expect(
      withoutEvents.setLabel(
        binding,
        { target: 'pr', number: 3 },
        'openspec-propose-review',
        false,
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })

    const event = {
      id: '1:added:openspec-explore',
      action: 'added' as const,
      label: 'openspec-explore',
      actor: 'owner',
      createdAt: '2027-01-01T00:00:00Z',
    }
    const withEvents = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, labelEvents: true },
        getIssueLabelEvents: async () => [event],
      }),
    )
    expect(withEvents.capabilities.labels).toBe(false)
    expect(withEvents.capabilities.labelEvents).toBe(true)
    expect((await withEvents.observeIssue(binding, 5)).labelEvents).toEqual([event])
  })

  it('reports honest capabilities and keeps Markdown comments when artifacts are absent', async () => {
    const unavailable = new OneDevAdapter(
      backend({
        capabilities: {
          ...DEFAULT_CAPABILITIES,
          artifacts: true,
          htmlArtifacts: true,
          threadedReplies: true,
        },
      }),
    )
    expect(unavailable.capabilities.artifacts).toBe(false)
    expect(unavailable.capabilities.htmlArtifacts).toBe(false)
    expect(unavailable.capabilities.threadedReplies).toBe(false)
    await expect(
      unavailable.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'a.html',
        'text/html',
        new Uint8Array([1]),
        'm',
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    const comment = await unavailable.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'markdown result',
      marker: markerFor('comment:markdown'),
    })
    expect(comment.id).toBe('new')

    const noRead = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        findArtifact: async () => undefined,
        attachArtifact: async () => ({ id: 'a' }),
      }),
    )
    expect(noRead.capabilities.artifacts).toBe(false)
    expect(noRead.capabilities.htmlArtifacts).toBe(false)

    const noLookup = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        attachArtifact: async () => ({ id: 'a' }),
        readArtifact: async () => ({
          name: 'a.html',
          mediaType: 'text/html',
          bytes: new Uint8Array([1]),
        }),
      }),
    )
    expect(noLookup.capabilities.artifacts).toBe(false)

    const noHtml = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: false },
        findArtifact: async () => undefined,
        attachArtifact: async () => ({ id: 'a' }),
        readArtifact: async () => ({
          name: 'a.html',
          mediaType: 'text/html',
          bytes: new Uint8Array([1]),
        }),
      }),
    )
    expect(noHtml.capabilities.artifacts).toBe(true)
    expect(noHtml.capabilities.htmlArtifacts).toBe(false)
    await expect(
      noHtml.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'a.html',
        'text/html',
        new Uint8Array([1]),
        'm',
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
  })

  it('declares HTTP artifacts off by default, never advertises HTML from flags, and keeps Markdown comments', async () => {
    const comments: Array<{ id: number; user: string; date: string; content: string }> = []
    let nextId = 501
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/users/me') return jsonResponse({ name: 'bot' })
      if (url.pathname === '/~api/tod/get-issue-comments') return jsonResponse(comments)
      if (url.pathname === '/~api/tod/add-issue-comment') {
        const id = nextId
        nextId += 1
        const content = String(request.body)
        comments.push({ id, user: 'bot', date: '2027-01-01T00:00:00Z', content })
        return jsonResponse({ id })
      }
      return jsonResponse({}, 404)
    }
    const defaults = concrete(transport).adapter
    expect(defaults.capabilities.artifacts).toBe(false)
    expect(defaults.capabilities.htmlArtifacts).toBe(false)
    await expect(
      defaults.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.html',
        'text/html',
        Uint8Array.from([1]),
        'm',
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    const marker = markerFor('markdown:default')
    const ref = await defaults.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'markdown report',
      marker,
    })
    expect(ref.id).toBe('501')
    expect(comments[0]?.content).toBe(`markdown report\n\n${marker}`)

    const htmlOnly = concrete(transport, { htmlArtifacts: true }).adapter
    expect(htmlOnly.capabilities.artifacts).toBe(false)
    expect(htmlOnly.capabilities.htmlArtifacts).toBe(false)
    const enabled = concrete(transport, { artifacts: true, htmlArtifacts: true }).adapter
    expect(enabled.capabilities.artifacts).toBe(true)
    expect(enabled.capabilities.htmlArtifacts).toBe(false)
    await expect(
      enabled.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.html',
        'text/html',
        Uint8Array.from([1]),
        markerFor('html:flags-only'),
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    const enabledMarker = markerFor('markdown:enabled')
    const enabledRef = await enabled.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'markdown report',
      marker: enabledMarker,
    })
    expect(enabledRef.id).toBe('502')
    expect(comments[1]?.content).toBe(`markdown report\n\n${enabledMarker}`)
  })

  it('adopts a marked artifact before upload and verifies read-back exactly', async () => {
    const stored = {
      name: 'report.html',
      mediaType: 'text/html',
      bytes: Uint8Array.from([1, 2, 3]),
    }
    let attaches = 0
    const available = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        findArtifact: async () => ({ id: 'artifact-1', url: 'https://dev.example.test/a' }),
        attachArtifact: async () => {
          attaches += 1
          return { id: 'artifact-1' }
        },
        readArtifact: async () => stored,
      }),
    )
    expect(available.capabilities.artifacts).toBe(true)
    expect(available.capabilities.htmlArtifacts).toBe(true)
    const ref = await available.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.html',
      'text/html',
      stored.bytes,
      'm',
    )
    expect(ref.id).toBe('artifact-1')
    expect(attaches).toBe(0)
    for (const mismatch of [
      { ...stored, bytes: Uint8Array.from([1, 2, 4]) },
      { ...stored, mediaType: 'text/plain' },
      { ...stored, name: 'report.txt' },
    ]) {
      const adapter = new OneDevAdapter(
        backend({
          capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
          findArtifact: async () => ({ id: 'artifact-1' }),
          attachArtifact: async () => ({ id: 'artifact-1' }),
          readArtifact: async () => mismatch,
        }),
      )
      await expect(
        adapter.publishArtifact(
          binding,
          { target: 'issue', number: 5 },
          'report.html',
          'text/html',
          stored.bytes,
          'm',
        ),
      ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
    }
  })

  it('looks up an artifact after an unknown upload and parks when read-back is unresolved', async () => {
    let stored: { name: string; mediaType: string; bytes: Uint8Array } | undefined
    let attaches = 0
    const adapter = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        findArtifact: async () => (stored === undefined ? undefined : { id: 'artifact-1' }),
        attachArtifact: async (_binding, _target, name, mediaType, bytes) => {
          attaches += 1
          stored = { name, mediaType, bytes }
          throw new ProviderError('network', 'onedev: request outcome is unknown', false)
        },
        readArtifact: async () => stored,
      }),
    )
    const bytes = Uint8Array.from([7, 8, 9])
    await expect(
      adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.html',
        'text/html',
        bytes,
        'artifact:2',
      ),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(attaches).toBe(1)
    const adopted = await adapter.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.html',
      'text/html',
      bytes,
      'artifact:2',
    )
    expect(adopted.id).toBe('artifact-1')
    expect(attaches).toBe(1)

    const unresolved = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        findArtifact: async () => ({ id: 'artifact-3' }),
        attachArtifact: async () => ({ id: 'artifact-3' }),
        readArtifact: async () => undefined,
      }),
    )
    await expect(
      unresolved.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.html',
        'text/html',
        bytes,
        'artifact:3',
      ),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
  })
})

describe('OneDev HTTP backend identity and reads', () => {
  it('keeps binary request and response bodies intact in the fetch transport', async () => {
    const upload = Uint8Array.from([1, 2, 3])
    let sentBody: unknown
    let sentType: string | undefined
    const transport = fetchTransport({
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        sentBody = init?.body
        const headers = new Headers(init?.headers)
        sentType = headers.get('content-type') ?? undefined
        return new Response(Uint8Array.from([9, 8, 7]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      }) as typeof fetch,
    })
    const response = await transport({
      method: 'POST',
      url: 'https://dev.example.test/~api/issues/77/attachments/a',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: upload,
      responseType: 'bytes',
    })
    expect(sentBody).toBe(upload)
    expect(sentType).toBe('application/octet-stream')
    expect(response.body).toEqual(Uint8Array.from([9, 8, 7]))
  })

  it('sends string bodies as-is and objects as JSON through fetchTransport', async () => {
    const bodies: Array<{ body: unknown; type: string | null }> = []
    const transport = fetchTransport({
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push({
          body: init?.body,
          type: new Headers(init?.headers).get('content-type'),
        })
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch,
    })
    await transport({
      method: 'POST',
      url: 'https://dev.example.test/~api/tod/add-issue-comment?reference=PROJ%2Frepo%235',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: 'plain comment',
    })
    await transport({
      method: 'POST',
      url: 'https://dev.example.test/~api/issues/77/fields',
      headers: { 'Content-Type': 'application/json' },
      body: { Labels: ['bug'] },
    })
    expect(bodies).toEqual([
      { body: 'plain comment', type: 'text/plain; charset=utf-8' },
      { body: '{"Labels":["bug"]}', type: 'application/json' },
    ])
  })

  it('publishes comments through OneDevHttpBackend and fetchTransport as raw text', async () => {
    const marker = markerFor('fetch:comment')
    let comments: Array<{ id: number; user: string; date: string; content: string }> = []
    let nextId = 500
    const posts: Array<{ body: unknown; type: string | null }> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      if (url.pathname === '/~api/users/me') {
        return new Response(JSON.stringify({ name: 'bot' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.pathname === '/~api/tod/get-issue-comments') {
        return new Response(JSON.stringify(comments), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.pathname === '/~api/tod/add-issue-comment') {
        const id = nextId
        nextId += 1
        const content = String(init?.body)
        posts.push({ body: init?.body, type: headers.get('content-type') })
        comments = [...comments, { id, user: 'bot', date: '2027-01-01T00:00:00Z', content }]
        return new Response(JSON.stringify({ id }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch
    const backend = new OneDevHttpBackend({
      transport: fetchTransport({ fetch: mockFetch }),
      getToken: async () => 'bot-token',
      server: SERVER,
    })
    const adapter = new OneDevAdapter(backend)
    const ref = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'analysis',
      marker,
    })
    expect(ref.id).toBe('500')
    expect(posts).toEqual([{ body: `analysis\n\n${marker}`, type: 'text/plain; charset=utf-8' }])
    expect(comments[0]?.content).toBe(`analysis\n\n${marker}`)
  })

  it('verifies the bot actor with its own token provider and checks maintainer permission', async () => {
    const calls: HttpRequest[] = []
    const transport: HttpTransport = async (request) => {
      calls.push(request)
      const url = new URL(request.url)
      if (url.pathname === '/~api/users/me') {
        return jsonResponse({ id: 7, name: 'bot', fullName: 'Bot' })
      }
      if (url.pathname === '/~api/tod/get-project') {
        expect(url.searchParams.get('project')).toBe('PROJ/repo')
        return jsonResponse({ id: 42, path: 'PROJ/repo', defaultBranch: 'main' })
      }
      if (url.pathname === '/~api/users/ids/owner') return jsonResponse(9)
      if (url.pathname === '/~api/projects/42/user-authorizations') {
        return jsonResponse([{ id: 1, projectId: 42, userId: 9, roleId: 3 }])
      }
      if (url.pathname === '/~api/roles/3') {
        return jsonResponse({ id: 3, codePrivilege: 'WRITE', manageIssues: false })
      }
      if (url.pathname === '/~api/users/ids/outsider') return jsonResponse({}, 404)
      return jsonResponse({}, 404)
    }
    process.env.ONEDEV_ACCESS_TOKEN = 'owner-cli-secret'
    try {
      const { adapter } = concrete(transport)
      expect(await adapter.getActor()).toBe('bot')
      expect(await adapter.isMaintainer(binding, 'owner')).toBe(true)
      expect(await adapter.isMaintainer(binding, 'outsider')).toBe(false)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((call) => call.headers?.Authorization === 'Bearer bot-token')).toBe(true)
      expect(JSON.stringify(calls.map((call) => call.headers))).not.toContain('owner-cli-secret')
    } finally {
      delete process.env.ONEDEV_ACCESS_TOKEN
    }

    const groupTransport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/tod/get-project') {
        return jsonResponse({ id: 42, path: 'PROJ/repo' })
      }
      if (url.pathname === '/~api/users/ids/reviewer') return jsonResponse(10)
      if (url.pathname === '/~api/projects/42/user-authorizations') return jsonResponse([])
      if (url.pathname === '/~api/users/10/memberships') {
        return jsonResponse([{ id: 1, userId: 10, groupId: 5 }])
      }
      if (url.pathname === '/~api/projects/42/group-authorizations') {
        return jsonResponse([{ id: 2, projectId: 42, groupId: 5, roleId: 4 }])
      }
      if (url.pathname === '/~api/roles/4') {
        return jsonResponse({ id: 4, codePrivilege: 'READ', manageIssues: true })
      }
      return jsonResponse({}, 404)
    }
    const { adapter: groupAdapter } = concrete(groupTransport)
    expect(await groupAdapter.isMaintainer(binding, 'reviewer')).toBe(true)
  })

  it('rejects a missing actor login and sanitizes credential provider failures', async () => {
    const missing = concrete(async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/users/me') return jsonResponse({ id: 1, name: '' })
      return jsonResponse({}, 404)
    })
    await expect(missing.adapter.getActor()).rejects.toMatchObject({
      code: 'invalid-response',
      definite: true,
    })

    let transportCalls = 0
    const failed = new OneDevHttpBackend({
      transport: async () => {
        transportCalls += 1
        return jsonResponse({ id: 1, name: 'bot' })
      },
      getToken: async () => {
        throw new Error('vault denied secret-token')
      },
      server: SERVER,
    })
    const error = await new OneDevAdapter(failed).getActor().catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'unauthorized',
      definite: true,
      message: 'onedev: bot credential is unavailable',
    })
    expect(String(error)).not.toContain('secret-token')
    expect(String(error)).not.toContain('vault')
    expect(transportCalls).toBe(0)
  })

  it('paginates issue reads, keeps cursors and bounds runaway pagination', async () => {
    const offsets: number[] = []
    let firstPage = Array.from({ length: 100 }, (_, index) => ({
      number: 1000 + index,
      title: `Filler ${String(index)}`,
      state: 'Open',
      labels: ['bug'],
      submitter: 'owner',
      lastActivityDate: '2027-01-01T00:00:00Z',
      link: `https://dev.example.test/PROJ/repo/~issues/${String(1000 + index)}`,
    }))
    firstPage = [
      {
        number: 1,
        title: 'Explore',
        state: 'Open',
        labels: ['openspec-explore'],
        submitter: 'owner',
        lastActivityDate: '2027-01-01T00:00:00Z',
        link: 'https://dev.example.test/PROJ/repo/~issues/1',
      },
      ...firstPage.slice(1),
    ]
    const secondPage = [
      {
        number: 2,
        title: 'Propose',
        state: 'Open',
        labels: ['openspec-propose'],
        submitter: 'owner',
        lastActivityDate: '2027-01-01T00:02:00Z',
        link: 'https://dev.example.test/PROJ/repo/~issues/2',
      },
    ]
    let issueBody = 'first question'
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/tod/query-issues') {
        expect(url.searchParams.get('project')).toBe('PROJ/repo')
        expect(url.searchParams.get('query')).toBe('open')
        const offset = Number(url.searchParams.get('offset'))
        offsets.push(offset)
        return jsonResponse(offset === 0 ? firstPage : offset === 100 ? secondPage : [])
      }
      if (url.pathname === '/~api/tod/get-issue') {
        expect(url.searchParams.get('reference')).toBe('PROJ/repo#1')
        return jsonResponse({
          number: 1,
          reference: 'PROJ/repo#1',
          title: 'Explore',
          state: 'Open',
          labels: ['openspec-explore'],
          submitter: 'owner',
          lastActivityDate: '2027-01-01T00:00:00Z',
          link: 'https://dev.example.test/PROJ/repo/~issues/1',
        })
      }
      if (url.pathname === '/~api/tod/get-issue-comments') {
        return jsonResponse([
          {
            id: 10,
            user: 'owner',
            date: '2027-01-01T00:01:00Z',
            content: issueBody,
            link: 'https://dev.example.test/PROJ/repo/~issues/1#comment-10',
          },
        ])
      }
      if (url.pathname === '/~api/issues') {
        return jsonResponse([{ id: 77, number: 1, uuid: 'issue-uuid', projectId: 42 }])
      }
      if (url.pathname === '/~api/issues/77/changes') return jsonResponse([])
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    const scan = await adapter.listCandidateIssues(binding)
    expect(scan.issues.map((entry) => entry.number)).toEqual([1, 2])
    expect(scan.cursor).toBe('2027-01-01T00:02:00Z')
    expect(offsets).toEqual([0, 100])
    const since = await adapter.listCandidateIssues(binding, '2027-01-01T00:01:00Z')
    expect(since.issues.map((entry) => entry.number)).toEqual([2])
    expect(since.cursor).toBe('2027-01-01T00:02:00Z')
    const first = await adapter.observeIssue(binding, 1)
    expect(first.comments[0]?.revision).not.toContain('first question')
    issueBody = 'changed question'
    const second = await adapter.observeIssue(binding, 1)
    expect(second.comments[0]?.revision).not.toBe(first.comments[0]?.revision)

    const bounded = concrete(
      async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/~api/tod/query-issues') return jsonResponse(firstPage)
        return jsonResponse({}, 404)
      },
      { maxPages: 1 },
    )
    await expect(bounded.adapter.listCandidateIssues(binding)).rejects.toMatchObject({
      code: 'invalid-response',
      definite: false,
      message: 'onedev: pagination limit exceeded',
    })

    const repeatedOffsets: number[] = []
    const repeated = concrete(
      async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/~api/tod/query-issues') {
          repeatedOffsets.push(Number(url.searchParams.get('offset')))
          return jsonResponse(firstPage)
        }
        return jsonResponse({}, 404)
      },
      { maxPages: 5 },
    )
    await expect(repeated.adapter.listCandidateIssues(binding)).rejects.toMatchObject({
      code: 'invalid-response',
      definite: false,
      message: 'onedev: pagination did not advance',
    })
    expect(repeatedOffsets).toEqual([0, 100])
  })

  it('reports rate-limit retry timing with the injected clock', async () => {
    const retry = concrete(
      async () => response(429, { message: 'slow down' }, { 'retry-after': '7' }),
      { now: () => 1_000_000 },
    )
    await expect(retry.adapter.listCandidateIssues(binding)).rejects.toMatchObject({
      code: 'rate-limited',
      status: 429,
      definite: true,
      retryAfterMs: 7000,
    })

    const resetAt = 1_700_000_100
    const reset = concrete(
      async () =>
        response(
          403,
          { message: 'rate limited' },
          { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAt) },
        ),
      { now: () => resetAt * 1000 - 99_500 },
    )
    await expect(reset.adapter.listCandidateIssues(binding)).rejects.toMatchObject({
      code: 'rate-limited',
      status: 403,
      retryAfterMs: 99_500,
    })

    const dated = concrete(
      async () => response(429, {}, { 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }),
      { now: () => Date.parse('2015-10-21T07:27:30Z') },
    )
    await expect(dated.adapter.listCandidateIssues(binding)).rejects.toMatchObject({
      retryAfterMs: 30_000,
    })
  })

  it('reads PR target and merge facts plus resolved code comments and replies', async () => {
    let resolved = false
    let status = 'MERGED'
    let mergePreviewCalls = 0
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/tod/get-pull-request') {
        expect(url.searchParams.get('reference')).toBe('PROJ/repo#3')
        return jsonResponse({
          number: 3,
          reference: 'PROJ/repo#3',
          title: 'Plan',
          description: 'plan body',
          status,
          sourceBranch: 'openspec/5/propose-1',
          targetBranch: 'main',
          submitter: 'owner',
          labels: ['openspec-propose-review'],
          link: 'https://dev.example.test/PROJ/repo/~pulls/3',
          headCommitHash: 'head-sha',
          baseCommitHash: 'base-sha',
          targetProject: 'PROJ/repo',
          sourceProject: 'PROJ/repo',
        })
      }
      if (url.pathname === '/~api/pulls') {
        expect(url.searchParams.get('query')).toContain('PROJ/repo#3')
        return jsonResponse([
          { id: 33, number: 3, uuid: 'pr-uuid', targetProjectId: 42, sourceProjectId: 42 },
        ])
      }
      if (url.pathname === '/~api/pulls/33/merge-preview') {
        mergePreviewCalls += 1
        return jsonResponse({ mergeCommitHash: 'merge-sha', landingCommitHash: 'landing-sha' })
      }
      if (url.pathname === '/~api/tod/get-pull-request-comments') {
        return jsonResponse([
          { id: 20, user: 'reviewer', date: '2027-01-01T00:01:00Z', content: 'general' },
        ])
      }
      if (url.pathname === '/~api/tod/get-pull-request-code-comments') {
        return jsonResponse([
          {
            id: 30,
            filePath: 'src/a.ts',
            fromLineNumber: 4,
            toLineNumber: 4,
            user: 'reviewer',
            date: '2027-01-01T00:02:00Z',
            content: 'finding',
            resolved,
            replies: [{ id: 31, user: 'bot', date: '2027-01-01T00:03:00Z', content: 'reply' }],
          },
        ])
      }
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    const first = await adapter.observePullRequest(binding, 3)
    expect(first.pullRequest).toMatchObject({
      number: 3,
      state: 'merged',
      mergeCommit: 'merge-sha',
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      headSha: 'head-sha',
      author: 'owner',
      labels: ['openspec-propose-review'],
    })
    expect(first.comments.map((comment) => comment.kind)).toEqual([
      'issue-comment',
      'review-comment',
      'review-comment',
    ])
    const root = first.comments[1]
    const reply = first.comments[2]
    expect(root).toMatchObject({
      id: '30',
      resolved: false,
      threadId: 'code-comment:30',
      path: 'src/a.ts',
      line: 4,
    })
    expect(root?.replyToId).toBeUndefined()
    expect(reply).toMatchObject({
      id: '31',
      resolved: false,
      threadId: 'code-comment:30',
      replyToId: '30',
      path: 'src/a.ts',
      line: 4,
    })
    resolved = true
    const second = await adapter.observePullRequest(binding, 3)
    expect(second.comments[1]?.resolved).toBe(true)
    expect(second.comments[2]?.resolved).toBe(true)
    expect(second.comments[1]?.revision).not.toBe(root?.revision)
    expect(second.comments[2]?.revision).not.toBe(reply?.revision)
    expect(mergePreviewCalls).toBe(2)
    status = 'OPEN (ready to merge)'
    const open = await adapter.observePullRequest(binding, 3)
    expect(open.pullRequest.state).toBe('open')
    expect(mergePreviewCalls).toBe(2)
  })
})

describe('OneDev HTTP backend writes', () => {
  it('adopts a marked comment after an unknown create and rejects foreign markers', async () => {
    const marker = markerFor('comment:1')
    let comments: Array<{ id: number; user: string; date: string; content: string }> = [
      { id: 60, user: 'owner', date: '2027-01-01T00:00:00Z', content: `stolen\n\n${marker}` },
      { id: 61, user: 'bot', date: '2027-01-01T00:00:00Z', content: markerFor('comment:other') },
    ]
    let nextId = 100
    let posts = 0
    let edits = 0
    let failAfterStore = false
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/users/me') return jsonResponse({ name: 'bot' })
      if (url.pathname === '/~api/tod/get-issue-comments') {
        return jsonResponse(comments)
      }
      if (url.pathname === '/~api/tod/add-issue-comment') {
        expect(request.headers?.['Content-Type']).toBe('text/plain; charset=utf-8')
        posts += 1
        const content = String(request.body)
        const created = {
          id: nextId,
          user: 'bot',
          date: '2027-01-01T00:00:00Z',
          content,
        }
        nextId += 1
        comments = [...comments, created]
        if (failAfterStore) {
          failAfterStore = false
          throw new Error('connection reset')
        }
        return jsonResponse({
          id: created.id,
          link: `https://dev.example.test/c/${String(created.id)}`,
        })
      }
      if (url.pathname === '/~api/tod/edit-issue-comment') {
        edits += 1
        const id = Number(url.searchParams.get('commentId'))
        const content = String(request.body)
        comments = comments.map((comment) =>
          comment.id === id ? { ...comment, content } : comment,
        )
        return jsonResponse({ id, link: `https://dev.example.test/c/${String(id)}` })
      }
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    const ref = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'analysis',
      marker,
    })
    expect(ref.id).toBe('100')
    expect(posts).toBe(1)
    expect(edits).toBe(0)
    expect(comments[0]?.content).toBe(`stolen\n\n${marker}`)
    const updated = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'updated',
      marker,
      existingId: '60',
    })
    expect(updated.id).toBe('100')
    expect(posts).toBe(1)
    expect(edits).toBe(1)
    expect(comments.find((comment) => comment.id === 60)?.content).toBe(`stolen\n\n${marker}`)

    const unknownMarker = markerFor('comment:unknown')
    failAfterStore = true
    await expect(
      adapter.upsertComment(binding, {
        target: 'issue',
        number: 5,
        body: 'retry me',
        marker: unknownMarker,
      }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(posts).toBe(2)
    const adopted = await adapter.upsertComment(binding, {
      target: 'issue',
      number: 5,
      body: 'retry me',
      marker: unknownMarker,
    })
    expect(adopted.id).toBe('101')
    expect(posts).toBe(2)
    expect(edits).toBe(2)
  })

  it('rejects written comments whose stored author, marker, or text differs on read-back', async () => {
    const marker = markerFor('comment:readback')
    const expected = `analysis\n\n${marker}`
    const scenarios: Array<{
      name: string
      create: boolean
      user: string
      storedBody: string | ((body: string) => string)
      store: boolean
    }> = [
      {
        name: 'corrupted create text',
        create: true,
        user: 'bot',
        storedBody: 'tampered',
        store: true,
      },
      {
        name: 'stripped create marker',
        create: true,
        user: 'bot',
        storedBody: (body) => body.replace(marker, ''),
        store: true,
      },
      {
        name: 'wrong create author',
        create: true,
        user: 'owner',
        storedBody: (body) => body,
        store: true,
      },
      {
        name: 'missing create read-back',
        create: true,
        user: 'bot',
        storedBody: (body) => body,
        store: false,
      },
      {
        name: 'corrupted update text',
        create: false,
        user: 'bot',
        storedBody: 'tampered',
        store: true,
      },
    ]
    for (const scenario of scenarios) {
      let comments: Array<{ id: number; user: string; date: string; content: string }> =
        scenario.create
          ? []
          : [{ id: 50, user: 'bot', date: '2027-01-01T00:00:00Z', content: expected }]
      let nextId = 100
      const transport: HttpTransport = async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/~api/users/me') return jsonResponse({ name: 'bot' })
        if (url.pathname === '/~api/tod/get-issue-comments') return jsonResponse(comments)
        if (url.pathname === '/~api/tod/add-issue-comment') {
          const id = nextId
          nextId += 1
          const content = String(request.body)
          if (scenario.store) {
            const stored =
              typeof scenario.storedBody === 'function'
                ? scenario.storedBody(content)
                : scenario.storedBody
            comments = [
              ...comments,
              { id, user: scenario.user, date: '2027-01-01T00:00:00Z', content: stored },
            ]
          }
          return jsonResponse({ id })
        }
        if (url.pathname === '/~api/tod/edit-issue-comment') {
          const id = Number(url.searchParams.get('commentId'))
          const content = String(request.body)
          if (scenario.store) {
            const stored =
              typeof scenario.storedBody === 'function'
                ? scenario.storedBody(content)
                : scenario.storedBody
            comments = comments.map((comment) =>
              comment.id === id ? { ...comment, user: scenario.user, content: stored } : comment,
            )
          }
          return jsonResponse({ id })
        }
        return jsonResponse({}, 404)
      }
      const { adapter } = concrete(transport)
      await expect(
        adapter.upsertComment(binding, {
          target: 'issue',
          number: 5,
          body: 'analysis',
          marker,
        }),
        scenario.name,
      ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
    }
  })

  it('creates PR comments on the PR discussion endpoint', async () => {
    const calls: string[] = []
    const comments: Array<{ id: number; user: string; date: string; content: string }> = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)
      if (url.pathname === '/~api/users/me') return jsonResponse({ name: 'bot' })
      if (url.pathname === '/~api/tod/get-pull-request-comments') return jsonResponse(comments)
      if (url.pathname === '/~api/tod/get-pull-request-code-comments') return jsonResponse([])
      if (url.pathname === '/~api/tod/add-pull-request-comment') {
        comments.push({
          id: 12,
          user: 'bot',
          date: '2027-01-01T00:00:00Z',
          content: String(request.body),
        })
        return jsonResponse({ id: 12, link: 'https://dev.example.test/c/12' })
      }
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    const ref = await adapter.upsertComment(binding, {
      target: 'pr',
      number: 3,
      body: 'answer',
      marker: markerFor('answer:pr'),
    })
    expect(ref.id).toBe('12')
    expect(comments[0]?.content).toBe(`answer\n\n${markerFor('answer:pr')}`)
    expect(calls).toContain('POST /~api/tod/add-pull-request-comment')
  })

  it('refuses label writes without issuing HTTP or replacing the full Labels field', async () => {
    const calls: HttpRequest[] = []
    const transport: HttpTransport = async (request) => {
      calls.push(request)
      return jsonResponse({}, 500)
    }
    const { adapter, backend } = concrete(transport)
    expect(adapter.capabilities.labels).toBe(false)
    expect(backend.capabilities.labels).toBe(false)
    expect(backend.capabilities.labelEvents).toBe(true)
    await expect(
      adapter.setLabel(binding, { target: 'issue', number: 5 }, 'openspec-apply-review', true),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    await expect(
      adapter.setLabel(binding, { target: 'pr', number: 3 }, 'openspec-apply-review', true),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    expect(calls).toEqual([])
  })

  it('creates, adopts and reconciles marked pull requests through OneDev endpoints', async () => {
    interface PrDetail {
      id: number
      number: number
      uuid: string
      reference: string
      title: string
      description: string
      status: string
      sourceBranch: string
      targetBranch: string
      submitter: string
      labels: string[]
      link: string
      headCommitHash: string
      targetProject: string
      sourceProject: string
    }
    let current: PrDetail | undefined
    let nextNumber = 41
    let creates = 0
    let edits = 0
    let failAfterCreate = true
    let failAfterUpdate = true
    let applyUpdate = true
    let listOverride: Record<string, unknown>[] | undefined
    const summary = (pr: PrDetail): Record<string, unknown> => ({
      number: pr.number,
      reference: pr.reference,
      title: pr.title,
      description: pr.description,
      status: pr.status,
      sourceBranch: pr.sourceBranch,
      targetBranch: pr.targetBranch,
      submitter: pr.submitter,
      labels: pr.labels,
      link: pr.link,
      targetProject: pr.targetProject,
      sourceProject: pr.sourceProject,
    })
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/users/me') return jsonResponse({ name: 'bot' })
      if (url.pathname === '/~api/tod/query-pull-requests') {
        expect(url.searchParams.get('query')).toContain('Source Branch')
        expect(url.searchParams.get('query')).toContain('Target Branch')
        return jsonResponse(listOverride ?? (current === undefined ? [] : [summary(current)]))
      }
      if (url.pathname === '/~api/tod/get-pull-request') {
        if (current === undefined) return jsonResponse({}, 404)
        return jsonResponse({
          number: current.number,
          reference: current.reference,
          title: current.title,
          description: current.description,
          status: current.status,
          sourceBranch: current.sourceBranch,
          targetBranch: current.targetBranch,
          submitter: current.submitter,
          labels: current.labels,
          link: current.link,
          headCommitHash: current.headCommitHash,
          targetProject: current.targetProject,
          sourceProject: current.sourceProject,
        })
      }
      if (url.pathname === '/~api/tod/create-pull-request') {
        creates += 1
        expect(url.searchParams.get('sourceProject')).toBe('PROJ/repo')
        expect(url.searchParams.get('targetProject')).toBe('PROJ/repo')
        const body = request.body as {
          title: string
          description: string
          sourceBranch: string
          targetBranch: string
        }
        const number = nextNumber
        nextNumber += 1
        current = {
          id: 200 + number,
          number,
          uuid: `pr-uuid-${String(number)}`,
          reference: `PROJ/repo#${String(number)}`,
          title: body.title,
          description: body.description,
          status: 'OPEN',
          sourceBranch: body.sourceBranch,
          targetBranch: body.targetBranch,
          submitter: 'bot',
          labels: [],
          link: `https://dev.example.test/PROJ/repo/~pulls/${String(number)}`,
          headCommitHash: 'head-sha',
          targetProject: 'PROJ/repo',
          sourceProject: 'PROJ/repo',
        }
        if (failAfterCreate) {
          failAfterCreate = false
          throw new Error('connection reset')
        }
        return jsonResponse({
          id: current.id,
          number: current.number,
          reference: current.reference,
          link: current.link,
        })
      }
      if (url.pathname === '/~api/tod/edit-pull-request') {
        edits += 1
        const body = request.body as { title: string; description: string }
        if (applyUpdate && current !== undefined) {
          current = { ...current, title: body.title, description: body.description }
        }
        if (failAfterUpdate) {
          failAfterUpdate = false
          throw new Error('connection reset')
        }
        return jsonResponse({
          id: current?.id ?? 0,
          number: current?.number ?? 0,
          reference: current?.reference ?? '',
          link: current?.link ?? '',
        })
      }
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    const marker = markerFor('pr:iteration:1')
    const input = {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker,
    }
    await expect(adapter.ensurePullRequest(binding, input)).rejects.toMatchObject({
      code: 'network',
      definite: false,
    })
    expect(creates).toBe(1)
    const adopted = await adapter.ensurePullRequest(binding, input)
    expect(adopted.number).toBe(41)
    expect(adopted.author).toBe('bot')
    expect(creates).toBe(1)
    expect(edits).toBe(0)

    const updated = await adapter.ensurePullRequest(binding, {
      ...input,
      title: 'Plan v2',
      body: 'plan-only v2',
    })
    expect(updated.title).toBe('Plan v2')
    expect(updated.body).toBe(`plan-only v2\n\n${marker}`)
    expect(edits).toBe(1)
    expect(creates).toBe(1)

    failAfterUpdate = true
    applyUpdate = false
    await expect(
      adapter.ensurePullRequest(binding, {
        ...input,
        title: 'Plan v3',
        body: 'plan-only v3',
      }),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(edits).toBe(2)
    expect(creates).toBe(1)

    if (current !== undefined) current = { ...current, status: 'DISCARDED' }
    const closed = await adapter.ensurePullRequest(binding, {
      ...input,
      title: 'Plan v4',
      body: 'plan-only v4',
    })
    expect(closed.state).toBe('closed')
    expect(creates).toBe(1)
    expect(edits).toBe(2)

    failAfterUpdate = false
    applyUpdate = true
    const foreignMarker = markerFor('pr:foreign')
    listOverride = [
      {
        ...summary(current as PrDetail),
        number: 1,
        reference: 'PROJ/repo#1',
        submitter: 'owner',
        description: `human\n\n${foreignMarker}`,
        status: 'OPEN',
      },
      {
        ...summary(current as PrDetail),
        number: 2,
        reference: 'PROJ/repo#2',
        description: `foreign\n\n${markerFor('pr:other')}`,
        status: 'OPEN',
      },
      {
        ...summary(current as PrDetail),
        number: 3,
        reference: 'PROJ/repo#3',
        description: `wrong head\n\n${foreignMarker}`,
        status: 'OPEN',
        sourceBranch: 'other-head',
      },
      {
        ...summary(current as PrDetail),
        number: 4,
        reference: 'PROJ/repo#4',
        description: `wrong base\n\n${foreignMarker}`,
        status: 'OPEN',
        targetBranch: 'develop',
      },
    ]
    const created = await adapter.ensurePullRequest(binding, {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan-only',
      marker: foreignMarker,
    })
    expect(created.number).toBe(42)
    expect(created.author).toBe('bot')
    expect(creates).toBe(2)
  })

  it('uploads marked artifacts, adopts unknown uploads and verifies read-back', async () => {
    const files = new Map<string, { bytes: Uint8Array; type: string }>()
    let uploads = 0
    let failAfterStore = false
    let overrideType: string | undefined
    let overrideBytes: Uint8Array | undefined
    const uploadRequests: HttpRequest[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/~api/tod/get-project') {
        return jsonResponse({ id: 42, path: 'PROJ/repo' })
      }
      if (url.pathname === '/~api/issues') {
        return jsonResponse([{ id: 77, number: 5, uuid: 'issue-uuid', projectId: 42 }])
      }
      if (url.pathname.startsWith('/~api/issues/77/attachments/')) {
        uploadRequests.push(request)
        uploads += 1
        expect(request.headers?.['Content-Type']).toBe('application/octet-stream')
        const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '')
        files.set(fileName, { bytes: request.body as Uint8Array, type: 'text/markdown' })
        if (failAfterStore) {
          failAfterStore = false
          throw new Error('connection reset')
        }
        return jsonResponse(`/~downloads/projects/42/attachments/issue-uuid/${fileName}`)
      }
      if (url.pathname.startsWith('/~downloads/projects/42/attachments/issue-uuid/')) {
        const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '')
        const entry = files.get(fileName)
        if (entry === undefined) return jsonResponse({}, 404)
        return response(
          200,
          overrideBytes ?? entry.bytes,
          overrideType === 'missing' ? {} : { 'content-type': overrideType ?? entry.type },
        )
      }
      return jsonResponse({}, 404)
    }
    const { adapter, backend } = concrete(transport, { artifacts: true })
    expect(adapter.capabilities.artifacts).toBe(true)
    expect(adapter.capabilities.htmlArtifacts).toBe(false)
    const bytes = Uint8Array.from([60, 104, 116, 109, 108, 62])
    const marker = markerFor('artifact:1')
    const ref = await adapter.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.md',
      'text/markdown',
      bytes,
      marker,
    )
    expect(ref.url).toContain('/~downloads/projects/42/attachments/issue-uuid/')
    expect(decodeURIComponent(ref.url?.split('/').pop() ?? '')).toContain('dshoi-')
    expect(uploads).toBe(1)
    expect(uploadRequests[0]?.headers?.Authorization).toBe('Bearer bot-token')
    expect(uploadRequests[0]?.body).toEqual(bytes)

    const adopted = await adapter.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.md',
      'text/markdown',
      bytes,
      marker,
    )
    expect(adopted.url).toBe(ref.url)
    expect(uploads).toBe(1)

    failAfterStore = true
    uploadRequests.length = 0
    const retryMarker = markerFor('artifact:2')
    const retryBytes = Uint8Array.from([1, 2, 3, 4])
    await expect(
      adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.md',
        'text/markdown',
        retryBytes,
        retryMarker,
      ),
    ).rejects.toMatchObject({ code: 'network', definite: false })
    expect(uploads).toBe(2)
    const recovered = await adapter.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.md',
      'text/markdown',
      retryBytes,
      retryMarker,
    )
    expect(recovered.url).toContain('dshoi-')
    expect(uploads).toBe(2)

    await expect(
      backend.readArtifact(binding, recovered, markerFor('artifact:foreign')),
    ).rejects.toMatchObject({
      code: 'invalid-response',
      message: 'onedev: artifact marker did not match',
    })

    overrideType = 'application/octet-stream'
    const marker3 = markerFor('artifact:3')
    await expect(
      adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.md',
        'text/markdown',
        Uint8Array.from([5, 6]),
        marker3,
      ),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
    overrideType = 'missing'
    await expect(
      adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.md',
        'text/markdown',
        Uint8Array.from([5, 6]),
        markerFor('artifact:no-content-type'),
      ),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: true })
    overrideType = undefined
    overrideBytes = Uint8Array.from([9, 9])
    const marker4 = markerFor('artifact:4')
    await expect(
      adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.md',
        'text/markdown',
        Uint8Array.from([5, 6]),
        marker4,
      ),
    ).rejects.toMatchObject({ code: 'invalid-response', definite: true })

    const noHtml = concrete(transport, { artifacts: true, htmlArtifacts: true })
    expect(noHtml.adapter.capabilities.artifacts).toBe(true)
    expect(noHtml.adapter.capabilities.htmlArtifacts).toBe(false)
    const uploadsBefore = uploads
    await expect(
      noHtml.adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.html',
        'text/html',
        Uint8Array.from([1]),
        markerFor('artifact:no-html'),
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    expect(uploads).toBe(uploadsBefore)

    const noArtifacts = concrete(transport, { artifacts: false })
    expect(noArtifacts.adapter.capabilities.artifacts).toBe(false)
    expect(noArtifacts.adapter.capabilities.htmlArtifacts).toBe(false)

    const renamed = concrete(
      async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/~api/tod/get-project') {
          return jsonResponse({ id: 42, path: 'PROJ/repo' })
        }
        if (url.pathname === '/~api/issues') {
          return jsonResponse([{ id: 77, number: 5, uuid: 'issue-uuid', projectId: 42 }])
        }
        if (url.pathname.startsWith('/~downloads/')) return jsonResponse({}, 404)
        if (url.pathname.startsWith('/~api/issues/77/attachments/')) {
          return jsonResponse('/~downloads/projects/42/attachments/issue-uuid/other.md')
        }
        return jsonResponse({}, 404)
      },
      { artifacts: true },
    )
    await expect(
      renamed.adapter.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'report.md',
        'text/markdown',
        Uint8Array.from([1]),
        markerFor('artifact:rename'),
      ),
    ).rejects.toMatchObject({
      code: 'invalid-response',
      message: 'onedev: uploaded artifact name did not match',
    })
  })

  it('rejects uploaded artifact URLs for another project, target, or path prefix', async () => {
    const scenarios: Array<{
      target: 'issue' | 'pr'
      url: (fileName: string) => string
      message: string
    }> = [
      {
        target: 'issue',
        url: (fileName) => `/~downloads/projects/42/attachments/other-issue-uuid/${fileName}`,
        message: 'onedev: uploaded artifact target did not match',
      },
      {
        target: 'pr',
        url: (fileName) => `/~downloads/projects/42/attachments/other-pr-uuid/${fileName}`,
        message: 'onedev: uploaded artifact target did not match',
      },
      {
        target: 'issue',
        url: (fileName) => `/~downloads/projects/43/attachments/issue-uuid/${fileName}`,
        message: 'onedev: uploaded artifact project did not match',
      },
      {
        target: 'issue',
        url: (fileName) => `/~downloads/projects/42/attachments/issue-uuid/extra/${fileName}`,
        message: 'onedev: uploaded artifact URL is invalid',
      },
      {
        target: 'issue',
        url: (fileName) => `/elsewhere/~downloads/projects/42/attachments/issue-uuid/${fileName}`,
        message: 'onedev: uploaded artifact URL is invalid',
      },
    ]
    for (const scenario of scenarios) {
      const transport: HttpTransport = async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/~api/tod/get-project') {
          return jsonResponse({ id: 42, path: 'PROJ/repo' })
        }
        if (url.pathname === '/~api/issues') {
          return jsonResponse([{ id: 77, number: 5, uuid: 'issue-uuid', projectId: 42 }])
        }
        if (url.pathname === '/~api/pulls') {
          return jsonResponse([
            { id: 88, number: 3, uuid: 'pr-uuid', targetProjectId: 42, sourceProjectId: 42 },
          ])
        }
        if (
          url.pathname.startsWith('/~api/issues/77/attachments/') ||
          url.pathname.startsWith('/~api/pulls/88/attachments/')
        ) {
          const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '')
          return jsonResponse(scenario.url(fileName))
        }
        return jsonResponse({}, 404)
      }
      const { adapter } = concrete(transport, { artifacts: true })
      const target =
        scenario.target === 'issue'
          ? ({ target: 'issue', number: 5 } as const)
          : ({ target: 'pr', number: 3 } as const)
      await expect(
        adapter.publishArtifact(
          binding,
          target,
          'report.md',
          'text/markdown',
          Uint8Array.from([1]),
          markerFor('artifact:path'),
        ),
      ).rejects.toMatchObject({
        code: 'invalid-response',
        message: scenario.message,
        definite: true,
      })
    }
  })

  it('validates artifact read-back paths against the server path and supports a server subpath', async () => {
    const server = 'https://dev.example.test/onedev'
    const subpathBinding: BindingConfig = { ...binding, server }
    const files = new Map<string, { bytes: Uint8Array; type: string }>()
    const requests: HttpRequest[] = []
    const transport: HttpTransport = async (request) => {
      requests.push(request)
      const url = new URL(request.url)
      if (url.pathname === '/onedev/~api/tod/get-project') {
        return jsonResponse({ id: 42, path: 'PROJ/repo' })
      }
      if (url.pathname === '/onedev/~api/issues') {
        return jsonResponse([{ id: 77, number: 5, uuid: 'issue-uuid', projectId: 42 }])
      }
      if (url.pathname.startsWith('/onedev/~api/issues/77/attachments/')) {
        const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '')
        files.set(fileName, { bytes: request.body as Uint8Array, type: 'text/markdown' })
        return jsonResponse(`/onedev/~downloads/projects/42/attachments/issue-uuid/${fileName}`)
      }
      if (url.pathname.startsWith('/onedev/~downloads/projects/42/attachments/issue-uuid/')) {
        const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '')
        const entry = files.get(fileName)
        if (entry === undefined) return jsonResponse({}, 404)
        return response(200, entry.bytes, { 'content-type': entry.type })
      }
      return jsonResponse({}, 404)
    }
    const { adapter, backend } = concrete(transport, { artifacts: true, server })
    expect(adapter.capabilities.htmlArtifacts).toBe(false)
    const bytes = Uint8Array.from([35, 32, 104, 105])
    const marker = markerFor('artifact:subpath')
    const ref = await adapter.publishArtifact(
      subpathBinding,
      { target: 'issue', number: 5 },
      'report.md',
      'text/markdown',
      bytes,
      marker,
    )
    const published = new URL(ref.url ?? '')
    expect(published.pathname).toMatch(
      /^\/onedev\/~downloads\/projects\/42\/attachments\/issue-uuid\/[^/]+$/u,
    )
    expect(requests.some((request) => new URL(request.url).pathname === published.pathname)).toBe(
      true,
    )
    const requestCount = requests.length
    for (const badPath of [
      `/elsewhere${published.pathname}`,
      published.pathname.replace('/onedev/', '/'),
    ]) {
      await expect(
        backend.readArtifact(
          subpathBinding,
          { id: badPath, url: `https://dev.example.test${badPath}` },
          marker,
        ),
      ).rejects.toMatchObject({
        code: 'invalid-response',
        message: 'onedev: artifact URL is invalid',
      })
    }
    expect(requests.length).toBe(requestCount)
  })
})

describe('OneDev label-event provenance and owner fencing', () => {
  it('derives confirmed label-change actors from issue changes and ignores unrelated field changes', async () => {
    const calls: string[] = []
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)
      if (url.pathname === '/~api/tod/get-issue') {
        return jsonResponse({
          number: 5,
          title: 'Issue',
          state: 'Open',
          labels: ['bug'],
          submitter: 'owner',
          lastActivityDate: '2027-01-01T00:05:00Z',
        })
      }
      if (url.pathname === '/~api/tod/get-issue-comments') return jsonResponse([])
      if (url.pathname === '/~api/issues') {
        expect(url.searchParams.get('query')).toContain('PROJ/repo#5')
        return jsonResponse([{ id: 77, number: 5, uuid: 'issue-uuid', projectId: 42 }])
      }
      if (url.pathname === '/~api/issues/77/changes') {
        return jsonResponse([
          {
            id: 3,
            date: '2027-01-01T00:03:00Z',
            userId: 9,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields: {
                Labels: {
                  name: 'Labels',
                  type: 'Enumeration',
                  values: ['openspec-explore', 'bug'],
                },
              },
              newFields: {
                Labels: { name: 'Labels', type: 'Enumeration', values: ['bug'] },
              },
            },
          },
          {
            id: 5,
            date: '2027-01-01T00:05:00Z',
            userId: 9,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields: { Priority: { name: 'Priority', type: 'Enumeration', values: ['Low'] } },
              newFields: { Priority: { name: 'Priority', type: 'Enumeration', values: ['High'] } },
            },
          },
          {
            id: 1,
            date: '2027-01-01T00:01:00Z',
            userId: 9,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields: {},
              newFields: {
                Labels: { name: 'Labels', type: 'Enumeration', values: ['openspec-explore'] },
              },
            },
          },
          {
            id: 2,
            date: '2027-01-01T00:02:00Z',
            userId: 77,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields: {
                Labels: { name: 'Labels', type: 'Enumeration', values: ['openspec-explore'] },
              },
              newFields: {
                Labels: {
                  name: 'Labels',
                  type: 'Enumeration',
                  values: ['openspec-explore', 'bug'],
                },
              },
            },
          },
          {
            id: 4,
            date: '2027-01-01T00:04:00Z',
            userId: 7,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields: { Labels: { name: 'Labels', type: 'Enumeration', values: ['bug'] } },
              newFields: {
                Labels: { name: 'Labels', type: 'Enumeration', values: ['bug', 'openspec-apply'] },
              },
            },
          },
        ])
      }
      if (url.pathname === '/~api/users/me') return jsonResponse({ id: 7, name: 'bot' })
      if (url.pathname === '/~api/users/ids/owner') return jsonResponse(9)
      if (url.pathname === '/~api/users/ids/bot') return jsonResponse(7)
      return jsonResponse({}, 404)
    }
    const { adapter } = concrete(transport)
    expect(adapter.capabilities.labelEvents).toBe(true)
    const observed = await adapter.observeIssue(binding, 5)
    expect(observed.labelEvents).toEqual([
      {
        id: '1:added:openspec-explore',
        action: 'added',
        label: 'openspec-explore',
        actor: 'owner',
        createdAt: '2027-01-01T00:01:00Z',
      },
      {
        id: '2:added:bug',
        action: 'added',
        label: 'bug',
        actor: '',
        createdAt: '2027-01-01T00:02:00Z',
      },
      {
        id: '3:removed:openspec-explore',
        action: 'removed',
        label: 'openspec-explore',
        actor: 'owner',
        createdAt: '2027-01-01T00:03:00Z',
      },
      {
        id: '4:added:openspec-apply',
        action: 'added',
        label: 'openspec-apply',
        actor: 'bot',
        createdAt: '2027-01-01T00:04:00Z',
      },
    ])
    expect(calls).toContain('GET /~api/issues/77/changes')
  })

  it('asserts owner after credential acquisition and before every HTTP request', async () => {
    const events: string[] = []
    const backend = new OneDevHttpBackend({
      transport: async (request) => {
        events.push(`http ${new URL(request.url).pathname}`)
        return jsonResponse({ id: 7, name: 'bot' })
      },
      getToken: async () => {
        events.push('token')
        return 'bot-token'
      },
      server: SERVER,
      assertOwnerCurrent: () => {
        events.push('assert')
      },
    })
    const adapter = new OneDevAdapter(backend)
    expect(await adapter.getActor()).toBe('bot')
    expect(events).toEqual(['token', 'assert', 'http /~api/users/me'])

    const stale: string[] = []
    const staleBackend = new OneDevHttpBackend({
      transport: async () => {
        stale.push('http')
        return jsonResponse({ id: 1, name: 'bot' })
      },
      getToken: async () => {
        stale.push('token')
        return 'bot-token'
      },
      server: SERVER,
      assertOwnerCurrent: () => {
        stale.push('assert')
        throw new OwnershipError('stale-owner', 'lease was released')
      },
    })
    await expect(new OneDevAdapter(staleBackend).getActor()).rejects.toMatchObject({
      name: 'OwnershipError',
      code: 'stale-owner',
    })
    expect(stale).toEqual(['token', 'assert'])
  })

  it('rejects a stale owner between an internal read and the next write without issuing HTTP', async () => {
    const calls: string[] = []
    let tokenCalls = 0
    let stale = false
    const transport: HttpTransport = async (request) => {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)
      if (url.pathname === '/~api/users/me') return jsonResponse({ id: 7, name: 'bot' })
      if (url.pathname === '/~api/tod/get-issue-comments') {
        stale = true
        return jsonResponse([
          {
            id: 501,
            user: 'bot',
            date: '2027-01-01T00:00:00Z',
            content: `old\n\n${markerFor('comment:stale')}`,
          },
        ])
      }
      throw new Error(`unexpected request ${request.method} ${url.pathname}`)
    }
    const backend = new OneDevHttpBackend({
      transport,
      getToken: async () => {
        tokenCalls += 1
        return 'bot-token'
      },
      server: SERVER,
      assertOwnerCurrent: () => {
        if (stale) throw new OwnershipError('stale-owner', 'lease was released')
      },
    })
    const adapter = new OneDevAdapter(backend)
    await expect(
      adapter.upsertComment(binding, {
        target: 'issue',
        number: 5,
        body: 'new body',
        marker: markerFor('comment:stale'),
      }),
    ).rejects.toMatchObject({ name: 'OwnershipError', code: 'stale-owner' })
    expect(calls).toEqual(['GET /~api/users/me', 'GET /~api/tod/get-issue-comments'])
    expect(tokenCalls).toBe(3)
  })
})
