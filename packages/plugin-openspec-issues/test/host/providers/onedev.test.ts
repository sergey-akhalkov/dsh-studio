import { describe, expect, it } from 'vitest'
import type { BindingConfig } from '../../../lib/config.js'
import { DEFAULT_CAPABILITIES, markerFor, ProviderError } from '../../../lib/provider-contract.js'
import {
  OneDevAdapter,
  type OneDevBackend,
  type OneDevComment,
  type OneDevIssue,
  type OneDevPullRequest,
} from '../../../lib/provider-onedev.js'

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

function issue(overrides: Partial<OneDevIssue> = {}): OneDevIssue {
  return {
    id: 5,
    url: 'https://dev.example.test/PROJ/repo/issues/5',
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
    getIssueComments: async () => [
      {
        id: 'c1',
        author: 'owner',
        body: 'question',
        createdAt: '2027-01-01T00:01:00Z',
        updatedAt: '2027-01-01T00:02:00Z',
      },
    ],
    getPullRequest: async () => pull(),
    getPullComments: async () => ({
      general: [{ id: 'g1', author: 'owner', body: 'note', createdAt: '2027-01-01T00:01:00Z' }],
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
        },
      ],
    }),
    findPullRequest: async () => undefined,
    findComment: async () => undefined,
    createComment: async () => ({ id: 'new' }),
    updateComment: async (_binding, _target, id, body) => ({ id, body }),
    createPullRequest: async () => pull(),
    setLabel: async () => undefined,
  }
  return { ...base, ...overrides }
}

describe('OneDev adapter reads', () => {
  it('observes intent issues, resolved code comments, replies and PR merge facts', async () => {
    const comments = await (
      await new OneDevAdapter(
        backend({
          getPullRequest: async () =>
            pull({
              state: 'merged',
              mergeCommit: '123456789abcdef',
              author: 'owner',
            }),
        }),
      ).observePullRequest(binding, 3)
    ).comments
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
    const adapter = new OneDevAdapter(backend())
    expect(await adapter.getActor()).toBe('bot')
    expect(await adapter.isMaintainer(binding, 'owner')).toBe(true)
    expect(await adapter.isMaintainer(binding, 'outsider')).toBe(false)
    const scan = await adapter.listCandidateIssues(binding)
    expect(scan.issues.map((entry) => entry.number)).toEqual([5])
    expect(scan.cursor).toBe('2027-01-01T00:00:00Z')
    const observed = await adapter.observeIssue(binding, 5)
    expect(observed.comments[0]?.revision).not.toContain('question')
  })
})

describe('OneDev adapter writes', () => {
  it('adopts a marked comment after an unknown create and reuses the same ID', async () => {
    const comments: OneDevComment[] = []
    let posts = 0
    let fail = true
    const adapter = new OneDevAdapter(
      backend({
        findComment: async (_binding, _target, marker) =>
          comments.find((comment) => comment.body.includes(marker)),
        createComment: async (_binding, _target, body) => {
          posts += 1
          const created: OneDevComment = {
            id: 'c-new',
            body,
            author: 'bot',
            createdAt: '2027-01-01T00:00:00Z',
          }
          comments.push(created)
          if (fail) {
            fail = false
            throw new ProviderError('network', 'onedev: request outcome is unknown', false)
          }
          return created
        },
        updateComment: async (_binding, _target, id, body) => {
          const index = comments.findIndex((comment) => comment.id === id)
          const updated = { ...comments[index], id, body } as OneDevComment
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

  it('adopts existing marked PRs and refuses to create replacements for closed ones', async () => {
    let pulls: OneDevPullRequest[] = [
      pull({ state: 'closed', body: `plan\n\n${markerFor('pr:1')}` }),
    ]
    let creates = 0
    const adapter = new OneDevAdapter(
      backend({
        findPullRequest: async () => pulls[0],
        getPullRequest: async () => pulls[0] as OneDevPullRequest,
        createPullRequest: async () => {
          creates += 1
          return pull()
        },
      }),
    )
    const closed = await adapter.ensurePullRequest(binding, {
      headBranch: 'openspec/5/propose-1',
      baseBranch: 'main',
      title: 'Plan',
      body: 'plan',
      marker: markerFor('pr:1'),
    })
    expect(closed.state).toBe('closed')
    expect(creates).toBe(0)
    pulls = []
  })

  it('declares HTML only when attach and read-back are both available', async () => {
    const unavailable = new OneDevAdapter(backend())
    expect(unavailable.capabilities.htmlArtifacts).toBe(false)
    await expect(
      unavailable.publishArtifact(
        binding,
        { target: 'issue', number: 5 },
        'a.html',
        'text/html',
        new Uint8Array([1]),
        'm',
      ),
    ).rejects.toMatchObject({ code: 'unsupported' })

    let stored: { name: string; mediaType: string; bytes: Uint8Array } | undefined
    const available = new OneDevAdapter(
      backend({
        capabilities: { ...DEFAULT_CAPABILITIES, artifacts: true, htmlArtifacts: true },
        attachArtifact: async (_binding, _target, name, mediaType, bytes) => {
          stored = { name, mediaType, bytes }
          return { id: 'artifact-1' }
        },
        readArtifact: async () => stored,
      }),
    )
    expect(available.capabilities.htmlArtifacts).toBe(true)
    const ref = await available.publishArtifact(
      binding,
      { target: 'issue', number: 5 },
      'report.html',
      'text/html',
      new Uint8Array([1, 2, 3]),
      'm',
    )
    expect(ref.id).toBe('artifact-1')
  })

  it('delegates exact label changes and rejects malformed backend actors', async () => {
    const labels: unknown[] = []
    const adapter = new OneDevAdapter(
      backend({
        setLabel: async (_binding, target, label, present) => {
          labels.push({ target, label, present })
        },
        getActor: async () => ({ id: '', name: 'broken' }),
      }),
    )
    await adapter.setLabel(binding, { target: 'issue', number: 5 }, 'openspec-apply-review', true)
    await adapter.setLabel(binding, { target: 'pr', number: 3 }, 'openspec-propose-review', false)
    expect(labels).toEqual([
      { target: { target: 'issue', number: 5 }, label: 'openspec-apply-review', present: true },
      { target: { target: 'pr', number: 3 }, label: 'openspec-propose-review', present: false },
    ])
    await expect(adapter.getActor()).rejects.toMatchObject({ code: 'invalid-response' })
  })
})
