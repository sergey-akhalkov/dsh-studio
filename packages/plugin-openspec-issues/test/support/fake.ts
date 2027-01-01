import type { BindingConfig, ProviderKind } from '../../lib/config.js'
import {
  type CommentInput,
  DEFAULT_CAPABILITIES,
  type IssueObservation,
  type NormalizedComment,
  type NormalizedIssue,
  type NormalizedLabelEvent,
  type NormalizedPullRequest,
  type ProviderAdapter,
  type ProviderScan,
  type PullObservation,
  type PullRequestInput,
  type RemoteRef,
  revisionOf,
} from '../../lib/provider-contract.js'
import type { SessionDriver, SessionEvent, SessionPromptResult } from '../../lib/sessions.js'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export class FakeTracker implements ProviderAdapter {
  readonly kind: ProviderKind
  readonly capabilities = { ...DEFAULT_CAPABILITIES }
  issues = new Map<number, Mutable<NormalizedIssue>>()
  comments = new Map<number, NormalizedComment[]>()
  labelEvents = new Map<number, NormalizedLabelEvent[]>()
  pulls = new Map<number, Mutable<NormalizedPullRequest>>()
  prComments = new Map<number, NormalizedComment[]>()
  markerComments = new Map<
    string,
    { id: string; number: number; target: 'issue' | 'pr'; body: string }
  >()
  createdComments = 0
  createdPulls = 0
  private nextId = 1

  constructor(kind: ProviderKind) {
    this.kind = kind
  }

  async getActor(): Promise<string> {
    return 'bot'
  }
  async isMaintainer(_binding: BindingConfig, actor: string): Promise<boolean> {
    return actor === 'owner'
  }
  addIssue(number: number, labels: string[], _body = 'Issue body'): void {
    this.issues.set(number, {
      number,
      url: `https://tracker.test/${String(number)}`,
      title: `Issue ${String(number)}`,
      state: 'open',
      labels: [...labels],
      author: 'owner',
      updatedAt: '2027-01-01T00:00:00Z',
    })
    for (const label of labels) {
      this.labelEvents.set(number, [
        ...(this.labelEvents.get(number) ?? []),
        {
          id: `ev-${label}`,
          action: 'added',
          label,
          actor: 'owner',
          createdAt: '2027-01-01T00:00:00Z',
        },
      ])
    }
  }
  addLabel(number: number, label: string, actor = 'owner'): void {
    const issue = this.issues.get(number)
    if (issue === undefined) throw new Error('issue missing')
    if (!issue.labels.includes(label)) issue.labels = [...issue.labels, label]
    this.labelEvents.set(number, [
      ...(this.labelEvents.get(number) ?? []),
      {
        id: `ev-${label}-${String(this.nextId++)}`,
        action: 'added',
        label,
        actor,
        createdAt: '2027-01-01T01:00:00Z',
      },
    ])
  }
  removeLabel(number: number, label: string): void {
    const issue = this.issues.get(number)
    if (issue !== undefined) issue.labels = issue.labels.filter((entry) => entry !== label)
  }
  addComment(number: number, author: string, body: string): NormalizedComment {
    const id = String(this.nextId++)
    const comment: NormalizedComment = {
      id,
      revision: revisionOf(id, body, '2027-01-01T02:00:00Z'),
      author,
      body,
      createdAt: '2027-01-01T02:00:00Z',
      kind: 'issue-comment',
    }
    this.comments.set(number, [...(this.comments.get(number) ?? []), comment])
    return comment
  }
  addPullComment(number: number, author: string, body: string): NormalizedComment {
    const id = String(this.nextId++)
    const comment: NormalizedComment = {
      id,
      revision: revisionOf(id, body, '2027-01-01T02:00:00Z'),
      author,
      body,
      createdAt: '2027-01-01T02:00:00Z',
      kind: 'review-comment',
    }
    this.prComments.set(number, [...(this.prComments.get(number) ?? []), comment])
    return comment
  }
  async listCandidateIssues(_binding: BindingConfig, since?: string): Promise<ProviderScan> {
    const intent = ['openspec-explore', 'openspec-propose', 'openspec-apply', 'openspec-archive']
    return {
      issues: [...this.issues.values()].filter(
        (issue) =>
          issue.state === 'open' &&
          issue.labels.some((label) => intent.includes(label)) &&
          (since === undefined || issue.updatedAt >= since),
      ),
      cursor: '2027-01-01T03:00:00Z',
    }
  }
  async observeIssue(_binding: BindingConfig, number: number): Promise<IssueObservation> {
    const issue = this.issues.get(number)
    if (issue === undefined) throw new Error('issue missing')
    return {
      issue: { ...issue, labels: [...issue.labels] },
      comments: [...(this.comments.get(number) ?? [])],
      labelEvents: [...(this.labelEvents.get(number) ?? [])],
    }
  }
  async observePullRequest(_binding: BindingConfig, number: number): Promise<PullObservation> {
    const pull = this.pulls.get(number)
    if (pull === undefined) throw new Error('pr missing')
    return {
      pullRequest: { ...pull, labels: [...pull.labels] },
      comments: [...(this.prComments.get(number) ?? [])],
    }
  }
  async findPullRequest(
    _binding: BindingConfig,
    head: string,
    base: string,
    marker?: string,
  ): Promise<Mutable<NormalizedPullRequest> | undefined> {
    return [...this.pulls.values()].find(
      (pull) =>
        pull.headBranch === head &&
        pull.baseBranch === base &&
        (marker === undefined || pull.body.includes(marker)),
    )
  }
  async upsertComment(_binding: BindingConfig, input: CommentInput): Promise<RemoteRef> {
    const body = `${input.body}\n\n${input.marker}`
    const existing = this.markerComments.get(input.marker)
    if (existing !== undefined) {
      existing.body = body
      const list =
        existing.target === 'issue'
          ? this.comments.get(existing.number)
          : this.prComments.get(existing.number)
      const index = list?.findIndex((comment) => comment.id === existing.id) ?? -1
      if (list !== undefined && index !== -1) {
        const current = list[index] as NormalizedComment
        list[index] = {
          ...current,
          body,
          revision: `rev-${existing.id}-${String(this.nextId++)}`,
        }
      }
      return { id: existing.id }
    }
    const id = String(this.createdComments + 1000)
    this.createdComments += 1
    this.markerComments.set(input.marker, { id, number: input.number, target: input.target, body })
    const comment: NormalizedComment = {
      id,
      revision: `rev-${id}`,
      author: 'bot',
      body,
      createdAt: '2027-01-01T04:00:00Z',
      kind: 'issue-comment',
    }
    if (input.target === 'issue')
      this.comments.set(input.number, [...(this.comments.get(input.number) ?? []), comment])
    else this.prComments.set(input.number, [...(this.prComments.get(input.number) ?? []), comment])
    return { id }
  }
  async ensurePullRequest(
    _binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<NormalizedPullRequest> {
    const existing = input.number === undefined ? undefined : this.pulls.get(input.number)
    if (existing !== undefined) {
      existing.title = input.title
      existing.body = `${input.body}\n\n${input.marker}`
      return existing
    }
    const found = await this.findPullRequest(
      _binding,
      input.headBranch,
      input.baseBranch,
      input.marker,
    )
    if (found !== undefined) {
      found.title = input.title
      found.body = `${input.body}\n\n${input.marker}`
      return found
    }
    const number = this.createdPulls + 500
    this.createdPulls += 1
    const pull: NormalizedPullRequest = {
      number,
      url: `https://tracker.test/pr/${String(number)}`,
      title: input.title,
      state: 'open',
      headBranch: input.headBranch,
      baseBranch: input.baseBranch,
      labels: [],
      body: `${input.body}\n\n${input.marker}`,
      author: 'bot',
    }
    this.pulls.set(number, pull)
    return pull
  }
  async setLabel(
    _binding: BindingConfig,
    target: { target: 'issue' | 'pr'; number: number },
    label: string,
    present: boolean,
  ): Promise<void> {
    if (target.target === 'issue') {
      const issue = this.issues.get(target.number)
      if (issue === undefined) throw new Error('issue missing')
      if (present) {
        if (!issue.labels.includes(label)) issue.labels = [...issue.labels, label]
        this.labelEvents.set(target.number, [
          ...(this.labelEvents.get(target.number) ?? []),
          {
            id: `bot-${String(this.nextId++)}`,
            action: 'added',
            label,
            actor: 'bot',
            createdAt: '2027-01-01T05:00:00Z',
          },
        ])
      } else {
        issue.labels = issue.labels.filter((entry) => entry !== label)
        this.labelEvents.set(target.number, [
          ...(this.labelEvents.get(target.number) ?? []),
          {
            id: `bot-${String(this.nextId++)}`,
            action: 'removed',
            label,
            actor: 'bot',
            createdAt: '2027-01-01T05:00:00Z',
          },
        ])
      }
      return
    }
    const pr = this.pulls.get(target.number)
    if (pr === undefined) throw new Error('pr missing')
    if (present) {
      if (!pr.labels.includes(label)) pr.labels = [...pr.labels, label]
    } else {
      pr.labels = pr.labels.filter((entry) => entry !== label)
    }
  }
  mergePull(number: number): void {
    const pr = this.pulls.get(number)
    if (pr === undefined) throw new Error('pr missing')
    pr.state = 'merged'
    pr.mergeCommit = `merge-${String(number)}`
  }
  closePull(number: number): void {
    const pr = this.pulls.get(number)
    if (pr === undefined) throw new Error('pr missing')
    pr.state = 'closed'
    delete pr.mergeCommit
  }
}

export class FakeSessions implements SessionDriver {
  readonly existing = new Set<string>()
  readonly ensureInputs: Array<{
    sessionId: string
    workspaceId: string
    agentPreset: string
    nodeId?: string
  }> = []
  readonly prompts: Array<{
    sessionId: string
    requestId: string
    text: string
    nodeId?: string
  }> = []
  readonly eventsBySession = new Map<string, SessionEvent[]>()
  private turn = 1

  async ensure(input: {
    sessionId: string
    workspaceId?: string
    agentPreset?: string
    nodeId?: string
  }): Promise<{ sessionId: string }> {
    this.ensureInputs.push({
      sessionId: input.sessionId,
      workspaceId: input.workspaceId ?? '',
      agentPreset: input.agentPreset ?? '',
      ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
    })
    this.existing.add(input.sessionId)
    return { sessionId: input.sessionId }
  }
  async exists(sessionId: string): Promise<boolean> {
    return this.existing.has(sessionId)
  }
  async prompt(
    sessionId: string,
    requestId: string,
    text: string,
    nodeId?: string,
  ): Promise<SessionPromptResult> {
    this.prompts.push({ sessionId, requestId, text, ...(nodeId === undefined ? {} : { nodeId }) })
    return { outcome: 'accepted', cursor: 0 }
  }
  async events(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.eventsBySession.get(sessionId) ?? []
  }
  complete(sessionId: string, requestId: string): void {
    const turn = this.turn++
    const events = this.eventsBySession.get(sessionId) ?? []
    events.push(
      { seq: events.length + 1, type: 'turn/start', data: { turn } },
      { seq: events.length + 2, type: 'user/message', data: { source: { rpcId: requestId } } },
      { seq: events.length + 3, type: 'turn/end', data: { turn } },
    )
    this.eventsBySession.set(sessionId, events)
  }
}
