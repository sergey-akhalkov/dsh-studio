import type { HttpRequest, HttpResponse, HttpTransport } from '../../lib/provider-http.js'
import type {
  ScriptedComment,
  ScriptedMergeFacts,
  ScriptedProvider,
  ScriptedPull,
} from './scripted-provider.js'

const SCOPE = 'PROJ/repo'
const BASE = 'https://dev.example.test'
const TIME = '2027-01-01T06:00:00Z'
const UPDATED_TIME = '2027-01-01T06:30:00Z'

const LABEL_NAMES = [
  'openspec-explore',
  'openspec-propose',
  'openspec-apply',
  'openspec-archive',
  'openspec-explore-review',
  'openspec-propose-review',
  'openspec-apply-review',
  'openspec-archive-review',
  'openspec-explore-done',
  'openspec-propose-done',
  'openspec-apply-done',
  'openspec-archive-done',
  'openspec-attention',
]

interface OdComment {
  readonly id: number
  readonly target: 'issue' | 'pr'
  readonly targetNumber: number
  body: string
  readonly author: string
  readonly createdAt: string
}

interface OdIssue {
  readonly id: number
  readonly number: number
  readonly title: string
  readonly state: 'Open' | 'Closed'
  labels: string[]
  readonly author: string
  updatedAt: string
}

interface OdPull {
  readonly id: number
  readonly number: number
  title: string
  body: string
  status: 'OPEN' | 'MERGED' | 'DISCARDED'
  readonly headBranch: string
  baseBranch: string
  readonly author: string
  previewMergeCommit?: string
}

interface OdLabelRelation {
  readonly id: number
  readonly requestId: number
  readonly specId: number
}

interface OdIssueChange {
  readonly id: number
  readonly number: number
  readonly date: string
  readonly userId: number
  readonly oldLabels: readonly string[]
  readonly newLabels: readonly string[]
}

function ok(body: unknown, status = 200): HttpResponse {
  return { status, headers: {}, body }
}

export class OneDevScriptedServer implements ScriptedProvider {
  readonly requests: HttpRequest[] = []
  readonly transport: HttpTransport = async (request) => {
    this.requests.push(request)
    return await this.#handle(request)
  }
  readonly #issues = new Map<number, OdIssue>()
  readonly #pulls = new Map<number, OdPull>()
  readonly #comments: OdComment[] = []
  readonly #labelSpecs = new Map<string, number>(
    LABEL_NAMES.map((name, index) => [name, index + 1]),
  )
  readonly #labelNames = new Map<number, string>(
    LABEL_NAMES.map((name, index) => [index + 1, name]),
  )
  readonly #relations: OdLabelRelation[] = []
  readonly #changes: OdIssueChange[] = []
  #nextCommentId = 100
  #nextPullNumber = 41
  #nextRelationId = 1000
  #nextChangeId = 1

  addIssue(number: number, labels: readonly string[]): void {
    this.#issues.set(number, {
      id: 76 + number,
      number,
      title: `Issue ${String(number)}`,
      state: 'Open',
      labels: [...labels],
      author: 'owner',
      updatedAt: TIME,
    })
    if (labels.length > 0) this.#recordIssueLabels(number, [], labels, 9, TIME)
  }

  addLabel(number: number, label: string): void {
    const issue = this.#issues.get(number)
    if (issue === undefined) throw new Error('issue missing')
    const before = [...issue.labels]
    if (!issue.labels.includes(label)) issue.labels.push(label)
    issue.updatedAt = UPDATED_TIME
    if (!before.includes(label))
      this.#recordIssueLabels(number, before, issue.labels, 9, UPDATED_TIME)
  }

  #recordIssueLabels(
    number: number,
    oldLabels: readonly string[],
    newLabels: readonly string[],
    userId: number,
    date: string,
  ): void {
    this.#changes.push({
      id: this.#nextChangeId++,
      number,
      date,
      userId,
      oldLabels: [...oldLabels],
      newLabels: [...newLabels],
    })
  }

  setMergeFacts(number: number, facts: ScriptedMergeFacts): void {
    const pull = this.#pulls.get(number)
    if (pull === undefined) throw new Error('pull request missing')
    if (facts.baseBranch !== undefined) pull.baseBranch = facts.baseBranch
    if (facts.state === 'merged') {
      pull.status = 'MERGED'
      pull.previewMergeCommit = facts.mergeCommit
    } else if (facts.state === 'closed') {
      pull.status = 'DISCARDED'
      pull.previewMergeCommit = undefined
    } else {
      pull.status = 'OPEN'
      pull.previewMergeCommit = undefined
    }
  }

  issueLabels(number: number): readonly string[] {
    const issue = this.#issues.get(number)
    if (issue === undefined) throw new Error('issue missing')
    return [...issue.labels]
  }

  issueComments(number: number): readonly ScriptedComment[] {
    return this.#comments
      .filter((comment) => comment.target === 'issue' && comment.targetNumber === number)
      .map((comment) => ({ author: comment.author, body: comment.body }))
  }

  pull(number: number): ScriptedPull {
    const pull = this.#pull(number)
    return {
      state: pull.status === 'MERGED' ? 'merged' : pull.status === 'DISCARDED' ? 'closed' : 'open',
      title: pull.title,
      body: pull.body,
      baseBranch: pull.baseBranch,
      labels: this.#pullLabels(pull),
    }
  }

  #pull(number: number): OdPull {
    for (const pull of this.#pulls.values()) {
      if (pull.number === number) return pull
    }
    throw new Error('pull request missing')
  }

  #pullLabels(pull: OdPull): string[] {
    return this.#relations
      .filter((relation) => relation.requestId === pull.id)
      .map((relation) => this.#labelNames.get(relation.specId))
      .filter((name): name is string => name !== undefined)
  }

  #referenceNumber(text: string | null): number | undefined {
    if (text === null) return undefined
    const match = /#(\d+)/u.exec(text)
    return match === null ? undefined : Number(match[1])
  }

  #issue(number: number): OdIssue | undefined {
    return this.#issues.get(number)
  }

  #issueRow(issue: OdIssue): Record<string, unknown> {
    return {
      number: issue.number,
      reference: `${SCOPE}#${String(issue.number)}`,
      title: issue.title,
      state: issue.state,
      labels: [...issue.labels],
      submitter: issue.author,
      lastActivityDate: issue.updatedAt,
      link: `${BASE}/${SCOPE}/~issues/${String(issue.number)}`,
    }
  }

  #pullRow(pull: OdPull): Record<string, unknown> {
    return {
      number: pull.number,
      reference: `${SCOPE}#${String(pull.number)}`,
      title: pull.title,
      description: pull.body,
      status: pull.status,
      sourceBranch: pull.headBranch,
      targetBranch: pull.baseBranch,
      submitter: pull.author,
      labels: this.#pullLabels(pull),
      link: `${BASE}/${SCOPE}/~pulls/${String(pull.number)}`,
      headCommitHash: `head-${String(pull.number)}`,
      targetProject: SCOPE,
      sourceProject: SCOPE,
    }
  }

  #commentRow(comment: OdComment): Record<string, unknown> {
    return {
      id: comment.id,
      user: comment.author,
      date: comment.createdAt,
      content: comment.body,
      link: `${BASE}/${SCOPE}/~issues/${String(comment.targetNumber)}#comment-${String(comment.id)}`,
    }
  }

  #createComment(target: 'issue' | 'pr', targetNumber: number, body: string): OdComment {
    const comment: OdComment = {
      id: this.#nextCommentId++,
      target,
      targetNumber,
      body,
      author: 'bot',
      createdAt: TIME,
    }
    this.#comments.push(comment)
    return comment
  }

  #resolveIssueRow(number: number): Record<string, unknown> | undefined {
    const issue = this.#issue(number)
    if (issue === undefined) return undefined
    return {
      id: issue.id,
      number: issue.number,
      uuid: `issue-uuid-${String(number)}`,
      projectId: 42,
    }
  }

  #resolvePullRow(pull: OdPull): Record<string, unknown> {
    return {
      id: pull.id,
      number: pull.number,
      uuid: `pr-uuid-${String(pull.number)}`,
      targetProjectId: 42,
      sourceProjectId: 42,
    }
  }

  async #handle(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const path = url.pathname
    const body = request.body

    if (method === 'GET' && path === '/~api/users/me') {
      return ok({ id: 7, name: 'bot', fullName: 'Bot' })
    }
    if (method === 'GET' && path === '/~api/tod/get-project') {
      return ok({ id: 42, path: SCOPE, defaultBranch: 'main' })
    }
    const userIdMatch = /^\/~api\/users\/ids\/(.+)$/u.exec(path)
    if (method === 'GET' && userIdMatch !== null) {
      const actor = decodeURIComponent(userIdMatch[1] ?? '')
      if (actor === 'owner') return ok(9)
      if (actor === 'bot') return ok(7)
      return ok({}, 404)
    }
    if (method === 'GET' && path === '/~api/projects/42/user-authorizations') {
      return ok([{ id: 1, projectId: 42, userId: 9, roleId: 3 }])
    }
    if (method === 'GET' && path === '/~api/roles/3') {
      return ok({
        id: 3,
        codePrivilege: 'WRITE',
        manageIssues: false,
        managePullRequests: false,
        manageProject: false,
      })
    }
    if (method === 'GET' && /^\/~api\/users\/\d+\/memberships$/u.test(path)) return ok([])

    if (method === 'GET' && path === '/~api/tod/query-issues') {
      return ok([...this.#issues.values()].map((issue) => this.#issueRow(issue)))
    }
    if (method === 'GET' && path === '/~api/tod/get-issue') {
      const issue = this.#issue(this.#referenceNumber(url.searchParams.get('reference')) ?? -1)
      return issue === undefined ? ok({}, 404) : ok(this.#issueRow(issue))
    }
    if (method === 'GET' && path === '/~api/tod/get-issue-comments') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      return ok(
        this.#comments
          .filter((comment) => comment.target === 'issue' && comment.targetNumber === number)
          .map((comment) => this.#commentRow(comment)),
      )
    }
    const changesMatch = /^\/~api\/issues\/(\d+)\/changes$/u.exec(path)
    if (method === 'GET' && changesMatch !== null) {
      const id = Number(changesMatch[1])
      const issue = [...this.#issues.values()].find((entry) => entry.id === id)
      if (issue === undefined) return ok({}, 404)
      return ok(
        this.#changes
          .filter((change) => change.number === issue.number)
          .map((change) => ({
            id: change.id,
            issueId: issue.id,
            userId: change.userId,
            date: change.date,
            data: {
              '@type': 'IssueFieldChangeData',
              oldFields:
                change.oldLabels.length === 0
                  ? {}
                  : {
                      Labels: {
                        name: 'Labels',
                        type: 'Enumeration',
                        values: [...change.oldLabels],
                      },
                    },
              newFields:
                change.newLabels.length === 0
                  ? {}
                  : {
                      Labels: {
                        name: 'Labels',
                        type: 'Enumeration',
                        values: [...change.newLabels],
                      },
                    },
            },
          })),
      )
    }
    if (method === 'GET' && path === '/~api/tod/get-pull-request') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      const pull = [...this.#pulls.values()].find((entry) => entry.number === number)
      return pull === undefined ? ok({}, 404) : ok(this.#pullRow(pull))
    }
    if (method === 'GET' && path === '/~api/tod/get-pull-request-comments') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      return ok(
        this.#comments
          .filter((comment) => comment.target === 'pr' && comment.targetNumber === number)
          .map((comment) => this.#commentRow(comment)),
      )
    }
    if (method === 'GET' && path === '/~api/tod/get-pull-request-code-comments') return ok([])
    if (method === 'GET' && path === '/~api/tod/query-pull-requests') {
      return ok([...this.#pulls.values()].map((pull) => this.#pullRow(pull)))
    }
    if (method === 'POST' && path === '/~api/tod/create-pull-request') {
      const input = (body ?? {}) as {
        title?: string
        description?: string
        sourceBranch?: string
        targetBranch?: string
      }
      const number = this.#nextPullNumber++
      const pull: OdPull = {
        id: 200 + number,
        number,
        title: input.title ?? '',
        body: input.description ?? '',
        status: 'OPEN',
        headBranch: input.sourceBranch ?? '',
        baseBranch: input.targetBranch ?? '',
        author: 'bot',
      }
      this.#pulls.set(number, pull)
      return ok({
        id: pull.id,
        number: pull.number,
        reference: `${SCOPE}#${String(pull.number)}`,
        link: `${BASE}/${SCOPE}/~pulls/${String(pull.number)}`,
      })
    }
    if (method === 'POST' && path === '/~api/tod/edit-pull-request') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      const pull = [...this.#pulls.values()].find((entry) => entry.number === number)
      if (pull === undefined) return ok({}, 404)
      const input = (body ?? {}) as { title?: string; description?: string }
      if (typeof input.title === 'string') pull.title = input.title
      if (typeof input.description === 'string') pull.body = input.description
      return ok({
        id: pull.id,
        number: pull.number,
        reference: `${SCOPE}#${String(pull.number)}`,
        link: `${BASE}/${SCOPE}/~pulls/${String(pull.number)}`,
      })
    }

    if (method === 'POST' && path === '/~api/tod/add-issue-comment') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      const comment = this.#createComment('issue', number, typeof body === 'string' ? body : '')
      return ok({ id: comment.id, link: `${BASE}/c/${String(comment.id)}` })
    }
    if (method === 'POST' && path === '/~api/tod/add-pull-request-comment') {
      const number = this.#referenceNumber(url.searchParams.get('reference')) ?? -1
      const comment = this.#createComment('pr', number, typeof body === 'string' ? body : '')
      return ok({ id: comment.id, link: `${BASE}/c/${String(comment.id)}` })
    }
    if (
      method === 'POST' &&
      (path === '/~api/tod/edit-issue-comment' || path === '/~api/tod/edit-pull-request-comment')
    ) {
      const id = Number(url.searchParams.get('commentId'))
      const comment = this.#comments.find((entry) => entry.id === id)
      if (comment === undefined) return ok({}, 404)
      if (typeof body === 'string') comment.body = body
      return ok({ id: comment.id, link: `${BASE}/c/${String(comment.id)}` })
    }

    if (method === 'GET' && path === '/~api/label-specs') {
      const name = url.searchParams.get('name')
      return ok(
        [...this.#labelSpecs.entries()]
          .filter(([label]) => name === null || label === name)
          .map(([label, id]) => ({ id, name: label })),
      )
    }
    if (method === 'GET' && path === '/~api/pulls') {
      const number = this.#referenceNumber(url.searchParams.get('query')) ?? -1
      const pull = [...this.#pulls.values()].find((entry) => entry.number === number)
      return ok(pull === undefined ? [] : [this.#resolvePullRow(pull)])
    }
    const mergePreviewMatch = /^\/~api\/pulls\/(\d+)\/merge-preview$/u.exec(path)
    if (method === 'GET' && mergePreviewMatch !== null) {
      const id = Number(mergePreviewMatch[1])
      const pull = [...this.#pulls.values()].find((entry) => entry.id === id)
      return ok(
        pull?.previewMergeCommit === undefined ? {} : { mergeCommitHash: pull.previewMergeCommit },
      )
    }
    const pullLabelsMatch = /^\/~api\/pulls\/(\d+)\/labels$/u.exec(path)
    if (method === 'GET' && pullLabelsMatch !== null) {
      const requestId = Number(pullLabelsMatch[1])
      return ok(this.#relations.filter((relation) => relation.requestId === requestId))
    }
    if (method === 'POST' && path === '/~api/pull-request-labels') {
      const input = (body ?? {}) as { requestId?: number; specId?: number }
      const relation: OdLabelRelation = {
        id: this.#nextRelationId++,
        requestId: input.requestId ?? 0,
        specId: input.specId ?? 0,
      }
      this.#relations.push(relation)
      return ok(relation.id)
    }
    const relationDeleteMatch = /^\/~api\/pull-request-labels\/(\d+)$/u.exec(path)
    if (method === 'DELETE' && relationDeleteMatch !== null) {
      const id = Number(relationDeleteMatch[1])
      const index = this.#relations.findIndex((relation) => relation.id === id)
      if (index !== -1) this.#relations.splice(index, 1)
      return ok(null)
    }

    if (method === 'GET' && path === '/~api/issues') {
      const number = this.#referenceNumber(url.searchParams.get('query')) ?? -1
      const row = this.#resolveIssueRow(number)
      return ok(row === undefined ? [] : [row])
    }
    const fieldsMatch = /^\/~api\/issues\/(\d+)\/fields$/u.exec(path)
    if (fieldsMatch !== null) {
      const id = Number(fieldsMatch[1])
      const issue = [...this.#issues.values()].find((entry) => entry.id === id)
      if (issue === undefined) return ok({}, 404)
      if (method === 'GET') return ok({ Labels: [...issue.labels], Priority: 'High' })
      if (method === 'POST') {
        const input = (body ?? {}) as { Labels?: unknown }
        if (Array.isArray(input.Labels)) {
          issue.labels = input.Labels.filter((label): label is string => typeof label === 'string')
        }
        return ok(null)
      }
    }

    return ok({}, 404)
  }
}
