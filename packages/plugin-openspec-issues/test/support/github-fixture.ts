import type { HttpRequest, HttpResponse, HttpTransport } from '../../lib/provider-http.js'
import type {
  ScriptedComment,
  ScriptedMergeFacts,
  ScriptedProvider,
  ScriptedPull,
} from './scripted-provider.js'

const SCOPE = 'owner/repo'
const TIME = '2027-01-01T06:00:00Z'
const UPDATED_TIME = '2027-01-01T06:30:00Z'
const MERGED_TIME = '2027-01-01T07:00:00Z'

interface GhComment {
  readonly id: number
  readonly targetNumber: number
  body: string
  readonly author: string
  readonly createdAt: string
  updatedAt: string
}

interface GhLabelEvent {
  readonly id: number
  readonly targetNumber: number
  readonly action: 'added' | 'removed'
  readonly label: string
  readonly actor: string
  readonly createdAt: string
}

interface GhIssue {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly state: 'open' | 'closed'
  readonly labels: string[]
  readonly author: string
  updatedAt: string
}

interface GhPull {
  readonly number: number
  title: string
  body: string
  state: 'open' | 'closed'
  merged: boolean
  mergedAt: string | null
  mergeCommit: string | null
  readonly headBranch: string
  baseBranch: string
  labels: string[]
  readonly author: string
}

function ok(body: unknown, status = 200): HttpResponse {
  return { status, headers: {}, body }
}

function commentJson(comment: GhComment): Record<string, unknown> {
  return {
    id: comment.id,
    body: comment.body,
    user: { login: comment.author },
    created_at: comment.createdAt,
    updated_at: comment.updatedAt,
    issue_url: `https://api.github.com/repos/${SCOPE}/issues/${String(comment.targetNumber)}`,
    html_url: `https://github.com/${SCOPE}/issues/${String(comment.targetNumber)}#issuecomment-${String(comment.id)}`,
  }
}

function eventJson(event: GhLabelEvent): Record<string, unknown> {
  return {
    id: event.id,
    event: event.action === 'added' ? 'labeled' : 'unlabeled',
    actor: { login: event.actor },
    label: { name: event.label },
    created_at: event.createdAt,
  }
}

function issueJson(issue: GhIssue): Record<string, unknown> {
  return {
    number: issue.number,
    html_url: `https://github.com/${SCOPE}/issues/${String(issue.number)}`,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    labels: issue.labels.map((name) => ({ name })),
    user: { login: issue.author },
    updated_at: issue.updatedAt,
  }
}

function pullJson(pull: GhPull): Record<string, unknown> {
  return {
    number: pull.number,
    html_url: `https://github.com/${SCOPE}/pull/${String(pull.number)}`,
    title: pull.title,
    body: pull.body,
    state: pull.state,
    merged: pull.merged,
    merged_at: pull.mergedAt,
    merge_commit_sha: pull.mergeCommit,
    head: { ref: pull.headBranch, sha: `head-${String(pull.number)}` },
    base: { ref: pull.baseBranch },
    labels: pull.labels.map((name) => ({ name })),
    user: { login: pull.author },
  }
}

export class GitHubScriptedServer implements ScriptedProvider {
  readonly requests: HttpRequest[] = []
  readonly transport: HttpTransport = async (request) => {
    this.requests.push(request)
    return await this.#handle(request)
  }
  readonly #issues = new Map<number, GhIssue>()
  readonly #pulls = new Map<number, GhPull>()
  readonly #comments: GhComment[] = []
  readonly #events: GhLabelEvent[] = []
  #nextCommentId = 1
  #nextEventId = 1
  #nextPullNumber = 101

  addIssue(number: number, labels: readonly string[], body = 'Issue body'): void {
    this.#issues.set(number, {
      number,
      title: `Issue ${String(number)}`,
      body,
      state: 'open',
      labels: [...labels],
      author: 'owner',
      updatedAt: TIME,
    })
    for (const label of labels) {
      this.#events.push({
        id: this.#nextEventId++,
        targetNumber: number,
        action: 'added',
        label,
        actor: 'owner',
        createdAt: TIME,
      })
    }
  }

  addLabel(number: number, label: string): void {
    const labels = this.#labels(number)
    if (labels.includes(label)) return
    labels.push(label)
    const issue = this.#issues.get(number)
    if (issue !== undefined) issue.updatedAt = UPDATED_TIME
    this.#events.push({
      id: this.#nextEventId++,
      targetNumber: number,
      action: 'added',
      label,
      actor: 'owner',
      createdAt: UPDATED_TIME,
    })
  }

  setMergeFacts(number: number, facts: ScriptedMergeFacts): void {
    const pull = this.#pulls.get(number)
    if (pull === undefined) throw new Error('pull request missing')
    if (facts.baseBranch !== undefined) pull.baseBranch = facts.baseBranch
    if (facts.state === 'merged') {
      pull.merged = true
      pull.state = 'closed'
      pull.mergedAt = MERGED_TIME
      pull.mergeCommit = facts.mergeCommit ?? null
    } else if (facts.state === 'closed') {
      pull.merged = false
      pull.state = 'closed'
      pull.mergedAt = null
      pull.mergeCommit = null
    } else {
      pull.merged = false
      pull.state = 'open'
      pull.mergedAt = null
      pull.mergeCommit = null
    }
  }

  issueLabels(number: number): readonly string[] {
    return [...this.#labels(number)]
  }

  issueComments(number: number): readonly ScriptedComment[] {
    return this.#comments
      .filter((comment) => comment.targetNumber === number)
      .map((comment) => ({ author: comment.author, body: comment.body }))
  }

  pull(number: number): ScriptedPull {
    const pull = this.#pulls.get(number)
    if (pull === undefined) throw new Error('pull request missing')
    return {
      state: pull.merged ? 'merged' : pull.state,
      title: pull.title,
      body: pull.body,
      baseBranch: pull.baseBranch,
      labels: [...pull.labels],
    }
  }

  #labels(number: number): string[] {
    const pull = this.#pulls.get(number)
    if (pull !== undefined) return pull.labels
    const issue = this.#issues.get(number)
    if (issue !== undefined) return issue.labels
    throw new Error('tracker target missing')
  }

  #createComment(number: number, body: string): GhComment {
    const comment: GhComment = {
      id: this.#nextCommentId++,
      targetNumber: number,
      body,
      author: 'bot',
      createdAt: TIME,
      updatedAt: TIME,
    }
    this.#comments.push(comment)
    return comment
  }

  async #handle(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const path = url.pathname

    if (method === 'GET' && path === '/user') return ok({ login: 'bot' })
    if (method === 'GET' && path === `/repos/${SCOPE}/collaborators/owner/permission`) {
      return ok({ permission: 'write' })
    }
    if (method === 'GET' && path.startsWith(`/repos/${SCOPE}/collaborators/`)) {
      return ok({}, 404)
    }

    const commentMatch = /^\/repos\/owner\/repo\/issues\/comments\/(\d+)$/u.exec(path)
    if (commentMatch !== null) {
      const id = Number(commentMatch[1])
      const comment = this.#comments.find((entry) => entry.id === id)
      if (comment === undefined) return ok({}, 404)
      if (method === 'GET') return ok(commentJson(comment))
      if (method === 'PATCH') {
        const body = request.body as { body?: unknown } | undefined
        if (typeof body?.body === 'string') comment.body = body.body
        comment.updatedAt = UPDATED_TIME
        return ok(commentJson(comment))
      }
    }

    const eventsMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/events$/u.exec(path)
    if (method === 'GET' && eventsMatch !== null) {
      const number = Number(eventsMatch[1])
      return ok(
        this.#events
          .filter((event) => event.targetNumber === number)
          .map((event) => eventJson(event)),
      )
    }

    const commentsMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/comments$/u.exec(path)
    if (commentsMatch !== null) {
      const number = Number(commentsMatch[1])
      if (method === 'GET') {
        return ok(
          this.#comments
            .filter((comment) => comment.targetNumber === number)
            .map((comment) => commentJson(comment)),
        )
      }
      if (method === 'POST') {
        const body = request.body as { body?: unknown } | undefined
        const created = this.#createComment(number, typeof body?.body === 'string' ? body.body : '')
        return ok(commentJson(created), 201)
      }
    }

    const labelsMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/labels$/u.exec(path)
    if (method === 'POST' && labelsMatch !== null) {
      const number = Number(labelsMatch[1])
      const labels = this.#labels(number)
      const body = request.body as { labels?: unknown } | undefined
      const requested = Array.isArray(body?.labels)
        ? body.labels.filter((label): label is string => typeof label === 'string')
        : []
      for (const label of requested) {
        if (labels.includes(label)) continue
        labels.push(label)
        this.#events.push({
          id: this.#nextEventId++,
          targetNumber: number,
          action: 'added',
          label,
          actor: 'bot',
          createdAt: UPDATED_TIME,
        })
      }
      return ok(labels.map((name) => ({ name })))
    }

    const labelDeleteMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/labels\/(.+)$/u.exec(path)
    if (method === 'DELETE' && labelDeleteMatch !== null) {
      const number = Number(labelDeleteMatch[1])
      const label = decodeURIComponent(labelDeleteMatch[2] ?? '')
      const labels = this.#labels(number)
      const index = labels.indexOf(label)
      if (index !== -1) {
        labels.splice(index, 1)
        this.#events.push({
          id: this.#nextEventId++,
          targetNumber: number,
          action: 'removed',
          label,
          actor: 'bot',
          createdAt: UPDATED_TIME,
        })
      }
      return { status: 204, headers: {}, body: undefined }
    }

    const issueDetail = /^\/repos\/owner\/repo\/issues\/(\d+)$/u.exec(path)
    if (method === 'GET' && issueDetail !== null) {
      const issue = this.#issues.get(Number(issueDetail[1]))
      return issue === undefined ? ok({}, 404) : ok(issueJson(issue))
    }
    if (method === 'GET' && path === `/repos/${SCOPE}/issues`) {
      return ok([...this.#issues.values()].map((issue) => issueJson(issue)))
    }

    if (
      method === 'GET' &&
      (/^\/repos\/owner\/repo\/pulls\/\d+\/comments$/u.test(path) ||
        /^\/repos\/owner\/repo\/pulls\/\d+\/reviews$/u.test(path))
    ) {
      return ok([])
    }

    const pullDetail = /^\/repos\/owner\/repo\/pulls\/(\d+)$/u.exec(path)
    if (pullDetail !== null) {
      const number = Number(pullDetail[1])
      const pull = this.#pulls.get(number)
      if (pull === undefined) return ok({}, 404)
      if (method === 'GET') return ok(pullJson(pull))
      if (method === 'PATCH') {
        const body = request.body as { title?: unknown; body?: unknown } | undefined
        if (typeof body?.title === 'string') pull.title = body.title
        if (typeof body?.body === 'string') pull.body = body.body
        return ok(pullJson(pull))
      }
    }

    if (method === 'GET' && path === `/repos/${SCOPE}/pulls`) {
      return ok([...this.#pulls.values()].map((pull) => pullJson(pull)))
    }
    if (method === 'POST' && path === `/repos/${SCOPE}/pulls`) {
      const body = request.body as
        | { title?: unknown; body?: unknown; head?: unknown; base?: unknown }
        | undefined
      const number = this.#nextPullNumber++
      const pull: GhPull = {
        number,
        title: typeof body?.title === 'string' ? body.title : '',
        body: typeof body?.body === 'string' ? body.body : '',
        state: 'open',
        merged: false,
        mergedAt: null,
        mergeCommit: null,
        headBranch: typeof body?.head === 'string' ? body.head : '',
        baseBranch: typeof body?.base === 'string' ? body.base : '',
        labels: [],
        author: 'bot',
      }
      this.#pulls.set(number, pull)
      return ok(pullJson(pull), 201)
    }

    if (method === 'POST' && path === '/graphql') {
      return ok({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        },
      })
    }

    return ok({}, 404)
  }
}
