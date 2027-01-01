import type { BindingConfig } from './config.js'
import {
  type CommentInput,
  DEFAULT_CAPABILITIES,
  hasMarker,
  type IssueObservation,
  isRateLimitStatus,
  type LabelTarget,
  markerFor,
  type NormalizedComment,
  type NormalizedIssue,
  type NormalizedPullRequest,
  type ProviderAdapter,
  type ProviderCapabilities,
  ProviderError,
  type ProviderScan,
  type PullObservation,
  type PullRequestInput,
  type RemoteRef,
  revisionOf,
} from './provider-contract.js'
import type { HttpRequest, HttpResponse, HttpTransport } from './provider-http.js'
import { INTENT_LABELS } from './workflow-types.js'

export interface GitHubAdapterOptions {
  readonly transport: HttpTransport
  readonly getToken: () => Promise<string>
  readonly baseUrl?: string
}

interface GitHubIssue {
  number: number
  html_url?: string
  url?: string
  title?: string
  state?: string
  labels?: Array<{ name?: string } | string>
  user?: { login?: string }
  updated_at?: string
  pull_request?: unknown
}

interface GitHubComment {
  id: number
  html_url?: string
  body?: string
  user?: { login?: string }
  created_at?: string
  updated_at?: string
  path?: string
  line?: number
  pull_request_review_id?: number
  state?: string
  submitted_at?: string
}

interface GitHubPull {
  number: number
  html_url?: string
  title?: string
  state?: string
  merged?: boolean
  merged_at?: string | null
  merge_commit_sha?: string | null
  head?: { ref?: string; sha?: string }
  base?: { ref?: string }
  labels?: Array<{ name?: string } | string>
  body?: string | null
  user?: { login?: string }
}

const API_VERSION = '2022-11-28'
const PER_PAGE = 100

function labelsOf(value: Array<{ name?: string } | string> | undefined): string[] {
  return (value ?? [])
    .map((label) => (typeof label === 'string' ? label : label.name))
    .filter((label): label is string => typeof label === 'string' && label !== '')
}

function safeError(
  code: ProviderError['code'],
  message: string,
  definite: boolean,
  status?: number,
): ProviderError {
  return new ProviderError(code, `github: ${message}`, definite, status)
}

export class GitHubAdapter implements ProviderAdapter {
  readonly kind = 'github' as const
  readonly capabilities: ProviderCapabilities = { ...DEFAULT_CAPABILITIES }
  readonly #transport: HttpTransport
  readonly #getToken: () => Promise<string>
  readonly #baseUrl: string

  constructor(options: GitHubAdapterOptions) {
    this.#transport = options.transport
    this.#getToken = options.getToken
    this.#baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/$/u, '')
  }

  async #request(
    method: string,
    path: string,
    body?: unknown,
    absolute = false,
  ): Promise<HttpResponse> {
    const token = await this.#getToken()
    if (token.trim() === '') throw safeError('unauthorized', 'bot token is empty', true)
    const request: HttpRequest = {
      method,
      url: absolute ? path : `${this.#baseUrl}${path}`,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': 'dsh-openspec-issues',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body }),
    }
    let response: HttpResponse
    try {
      response = await this.#transport(request)
    } catch {
      throw safeError('network', 'request outcome is unknown', false)
    }
    if (response.status >= 200 && response.status < 300) return response
    if (isRateLimitStatus(response.status, response.headers)) {
      const retry = Number(response.headers['retry-after'])
      throw new ProviderError(
        'rate-limited',
        'github: rate limit exceeded',
        true,
        response.status,
        Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined,
      )
    }
    if (response.status === 401)
      throw safeError('unauthorized', 'authentication failed', true, response.status)
    if (response.status === 403)
      throw safeError('forbidden', 'operation is forbidden', true, response.status)
    if (response.status === 404)
      throw safeError('not-found', 'object was not found', true, response.status)
    if (response.status === 409)
      throw safeError('conflict', 'operation conflicts with remote state', true, response.status)
    if (response.status === 422)
      throw safeError('invalid-response', 'provider rejected the request', true, response.status)
    throw safeError(
      'network',
      `provider returned status ${String(response.status)}`,
      false,
      response.status,
    )
  }

  async getActor(): Promise<string> {
    const response = await this.#request('GET', '/user')
    const login = (response.body as { login?: unknown } | undefined)?.login
    if (typeof login !== 'string' || login === '')
      throw safeError('invalid-response', 'actor login is missing', true)
    return login
  }

  async isMaintainer(binding: BindingConfig, actor: string): Promise<boolean> {
    try {
      const response = await this.#request(
        'GET',
        `/repos/${binding.scope}/collaborators/${encodeURIComponent(actor)}/permission`,
      )
      const permission = (response.body as { permission?: unknown } | undefined)?.permission
      return (
        permission === 'admin' ||
        permission === 'maintain' ||
        permission === 'write' ||
        permission === 'triage'
      )
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not-found') return false
      throw error
    }
  }

  async #pages<T>(
    path: string,
    query: Record<string, string | number | undefined> = {},
  ): Promise<T[]> {
    const entries: T[] = []
    for (let page = 1; page <= 1000; page += 1) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries({ ...query, per_page: PER_PAGE, page })) {
        if (value !== undefined) params.set(key, String(value))
      }
      const response = await this.#request('GET', `${path}?${params.toString()}`)
      if (!Array.isArray(response.body))
        throw safeError('invalid-response', 'expected a list response', true)
      entries.push(...(response.body as T[]))
      if (response.body.length < PER_PAGE) return entries
    }
    throw safeError('invalid-response', 'pagination limit exceeded', true)
  }

  #issue(binding: BindingConfig, raw: GitHubIssue): NormalizedIssue {
    const number = raw.number
    const url = raw.html_url ?? `https://github.com/${binding.scope}/issues/${String(number)}`
    return {
      number,
      url,
      title: raw.title ?? '',
      state: raw.state === 'closed' ? 'closed' : 'open',
      labels: labelsOf(raw.labels),
      author: raw.user?.login ?? '',
      updatedAt: raw.updated_at ?? '',
    }
  }

  #comment(raw: GitHubComment, kind: NormalizedComment['kind']): NormalizedComment {
    const id = String(raw.id)
    const body = raw.body ?? ''
    const updatedAt = raw.updated_at ?? raw.created_at ?? ''
    return {
      id,
      revision: revisionOf(id, body, updatedAt),
      author: raw.user?.login ?? '',
      body,
      createdAt: raw.created_at ?? raw.submitted_at ?? '',
      updatedAt,
      kind,
      ...(raw.path === undefined ? {} : { path: raw.path }),
      ...(typeof raw.line === 'number' ? { line: raw.line } : {}),
      ...(kind === 'review' && raw.state !== undefined ? { reviewState: raw.state } : {}),
    }
  }

  #pull(binding: BindingConfig, raw: GitHubPull): NormalizedPullRequest {
    const number = raw.number
    const state =
      raw.merged === true || (raw.merged_at !== null && raw.merged_at !== undefined)
        ? 'merged'
        : raw.state === 'closed'
          ? 'closed'
          : 'open'
    return {
      number,
      url: raw.html_url ?? `https://github.com/${binding.scope}/pull/${String(number)}`,
      title: raw.title ?? '',
      state,
      headBranch: raw.head?.ref ?? '',
      baseBranch: raw.base?.ref ?? '',
      ...(raw.head?.sha === undefined ? {} : { headSha: raw.head.sha }),
      ...(raw.merge_commit_sha != null ? { mergeCommit: raw.merge_commit_sha } : {}),
      labels: labelsOf(raw.labels),
      body: raw.body ?? '',
      ...(raw.user?.login === undefined ? {} : { author: raw.user.login }),
    }
  }

  async listCandidateIssues(binding: BindingConfig, since?: string): Promise<ProviderScan> {
    const intent = new Set(Object.values(INTENT_LABELS))
    const raw = await this.#pages<GitHubIssue>(`/repos/${binding.scope}/issues`, {
      state: 'open',
      ...(since === undefined ? {} : { since }),
    })
    const issues = raw
      .filter((issue) => issue.pull_request === undefined)
      .map((issue) => this.#issue(binding, issue))
      .filter((issue) => issue.labels.some((label) => intent.has(label)))
    let cursor = since ?? ''
    for (const issue of issues) {
      if (issue.updatedAt > cursor) cursor = issue.updatedAt
    }
    return { issues, ...(cursor === '' ? {} : { cursor }) }
  }

  async observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation> {
    const response = await this.#request('GET', `/repos/${binding.scope}/issues/${String(number)}`)
    const raw = response.body as GitHubIssue
    const comments = await this.#pages<GitHubComment>(
      `/repos/${binding.scope}/issues/${String(number)}/comments`,
    )
    return {
      issue: this.#issue(binding, raw),
      comments: comments.map((comment) => this.#comment(comment, 'issue-comment')),
    }
  }

  async observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation> {
    const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(number)}`)
    const pullRequest = this.#pull(binding, response.body as GitHubPull)
    const general = await this.#pages<GitHubComment>(
      `/repos/${binding.scope}/issues/${String(number)}/comments`,
    )
    const inline = await this.#pages<GitHubComment>(
      `/repos/${binding.scope}/pulls/${String(number)}/comments`,
    )
    const reviews = await this.#pages<GitHubComment>(
      `/repos/${binding.scope}/pulls/${String(number)}/reviews`,
    )
    return {
      pullRequest,
      comments: [
        ...general.map((comment) => this.#comment(comment, 'issue-comment')),
        ...inline.map((comment) => this.#comment(comment, 'review-comment')),
        ...reviews
          .filter(
            (review) =>
              (review.body ?? '') !== '' ||
              ['CHANGES_REQUESTED', 'APPROVED'].includes(review.state ?? ''),
          )
          .map((review) => this.#comment(review, 'review')),
      ],
    }
  }

  async findPullRequest(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
    marker?: string,
  ): Promise<NormalizedPullRequest | undefined> {
    const owner = binding.scope.split('/')[0] ?? ''
    const query = new URLSearchParams({
      state: 'all',
      head: `${owner}:${headBranch}`,
      base: baseBranch,
      per_page: String(PER_PAGE),
    })
    const response = await this.#request('GET', `/repos/${binding.scope}/pulls?${query.toString()}`)
    if (!Array.isArray(response.body))
      throw safeError('invalid-response', 'expected a list response', true)
    const match = (response.body as GitHubPull[]).find(
      (pull) => marker === undefined || (pull.body ?? '').includes(marker),
    )
    return match === undefined ? undefined : this.#pull(binding, match)
  }

  async #issueComments(binding: BindingConfig, number: number): Promise<GitHubComment[]> {
    return await this.#pages<GitHubComment>(
      `/repos/${binding.scope}/issues/${String(number)}/comments`,
    )
  }

  async upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef> {
    const body = `${input.body.trimEnd()}\n\n${input.marker}`
    if (input.existingId !== undefined) {
      try {
        const updated = await this.#request(
          'PATCH',
          `/repos/${binding.scope}/issues/comments/${input.existingId}`,
          { body },
        )
        const raw = updated.body as GitHubComment
        return {
          id: String(raw.id ?? input.existingId),
          ...(raw.html_url === undefined ? {} : { url: raw.html_url }),
        }
      } catch (error) {
        if (!(error instanceof ProviderError) || error.code !== 'not-found') throw error
      }
    }
    const existing = (await this.#issueComments(binding, input.number)).find((comment) =>
      hasMarker(comment.body ?? '', input.marker),
    )
    if (existing !== undefined) {
      const updated = await this.#request(
        'PATCH',
        `/repos/${binding.scope}/issues/comments/${String(existing.id)}`,
        { body },
      )
      const raw = updated.body as GitHubComment
      return {
        id: String(raw.id ?? existing.id),
        ...(raw.html_url === undefined ? {} : { url: raw.html_url }),
      }
    }
    const created = await this.#request(
      'POST',
      `/repos/${binding.scope}/issues/${String(input.number)}/comments`,
      { body },
    )
    const raw = created.body as GitHubComment
    if (typeof raw.id !== 'number')
      throw safeError('invalid-response', 'created comment id is missing', true)
    return { id: String(raw.id), ...(raw.html_url === undefined ? {} : { url: raw.html_url }) }
  }

  async ensurePullRequest(
    binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<NormalizedPullRequest> {
    if (input.number !== undefined) {
      try {
        const response = await this.#request(
          'GET',
          `/repos/${binding.scope}/pulls/${String(input.number)}`,
        )
        return this.#pull(binding, response.body as GitHubPull)
      } catch (error) {
        if (!(error instanceof ProviderError) || error.code !== 'not-found') throw error
      }
    }
    const found = await this.findPullRequest(
      binding,
      input.headBranch,
      input.baseBranch,
      input.marker,
    )
    if (found !== undefined) return found
    const body = `${input.body.trimEnd()}\n\n${input.marker}`
    const created = await this.#request('POST', `/repos/${binding.scope}/pulls`, {
      title: input.title,
      body,
      head: input.headBranch,
      base: input.baseBranch,
    })
    return this.#pull(binding, created.body as GitHubPull)
  }

  async setLabel(
    binding: BindingConfig,
    target: LabelTarget,
    label: string,
    present: boolean,
  ): Promise<void> {
    const number = String(target.number)
    if (present) {
      await this.#request('POST', `/repos/${binding.scope}/issues/${number}/labels`, {
        labels: [label],
      })
    } else {
      try {
        await this.#request(
          'DELETE',
          `/repos/${binding.scope}/issues/${number}/labels/${encodeURIComponent(label)}`,
        )
      } catch (error) {
        if (!(error instanceof ProviderError) || error.code !== 'not-found') throw error
      }
    }
  }
}

export function githubMarker(id: string): string {
  return markerFor(id)
}
