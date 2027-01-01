import type { BindingConfig } from './config.js'
import {
  type CommentInput,
  type IssueObservation,
  type LabelTarget,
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
import { INTENT_LABELS } from './workflow-types.js'

export interface OneDevIssue {
  readonly id: number
  readonly url: string
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly author: string
  readonly updatedAt: string
}

export interface OneDevComment {
  readonly id: string
  readonly url?: string
  readonly author: string
  readonly body: string
  readonly createdAt: string
  readonly updatedAt?: string
  readonly resolved?: boolean
  readonly threadId?: string
  readonly replyToId?: string
  readonly path?: string
  readonly line?: number
}

export interface OneDevPullRequest {
  readonly number: number
  readonly url: string
  readonly title: string
  readonly state: 'open' | 'closed' | 'merged'
  readonly headBranch: string
  readonly baseBranch: string
  readonly headSha?: string
  readonly mergeCommit?: string
  readonly labels: readonly string[]
  readonly body: string
  readonly author?: string
}

export interface OneDevCommentTarget {
  readonly target: 'issue' | 'pr'
  readonly number: number
}

/**
 * Provider-specific operations verified by the OneDev adapter implementation.
 * The adapter owns marker, revision and idempotence rules; this boundary owns
 * only the concrete OneDev API/CLI calls and returns OneDev fields.
 */
export interface OneDevBackend {
  readonly capabilities: ProviderCapabilities
  getActor(): Promise<{ readonly id: string; readonly name: string }>
  isMaintainer(binding: BindingConfig, actor: string): Promise<boolean>
  listIssues(
    binding: BindingConfig,
    query: { readonly since?: string; readonly labels: readonly string[] },
  ): Promise<{ readonly issues: readonly OneDevIssue[]; readonly cursor?: string }>
  getIssue(binding: BindingConfig, number: number): Promise<OneDevIssue>
  getIssueComments(binding: BindingConfig, number: number): Promise<readonly OneDevComment[]>
  getPullRequest(binding: BindingConfig, number: number): Promise<OneDevPullRequest>
  getPullComments(
    binding: BindingConfig,
    number: number,
  ): Promise<{
    readonly general: readonly OneDevComment[]
    readonly code: readonly OneDevComment[]
  }>
  findPullRequest(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
    marker?: string,
  ): Promise<OneDevPullRequest | undefined>
  findComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    marker: string,
  ): Promise<OneDevComment | undefined>
  createComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    body: string,
  ): Promise<OneDevComment>
  updateComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    id: string,
    body: string,
  ): Promise<OneDevComment>
  createPullRequest(binding: BindingConfig, input: PullRequestInput): Promise<OneDevPullRequest>
  setLabel(
    binding: BindingConfig,
    target: LabelTarget,
    label: string,
    present: boolean,
  ): Promise<void>
  attachArtifact?(
    binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef>
  readArtifact?(
    binding: BindingConfig,
    reference: RemoteRef,
    marker: string,
  ): Promise<
    { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array } | undefined
  >
}

function safeBackendError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error
  return new ProviderError('network', 'onedev: request outcome is unknown', false)
}

export class OneDevAdapter implements ProviderAdapter {
  readonly kind = 'onedev' as const
  readonly capabilities: ProviderCapabilities
  readonly #backend: OneDevBackend

  constructor(backend: OneDevBackend) {
    this.#backend = backend
    this.capabilities = {
      ...backend.capabilities,
      htmlArtifacts:
        backend.capabilities.htmlArtifacts === true &&
        typeof backend.attachArtifact === 'function' &&
        typeof backend.readArtifact === 'function',
      artifacts:
        backend.capabilities.artifacts === true && typeof backend.attachArtifact === 'function',
    }
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      throw safeBackendError(error)
    }
  }

  async getActor(): Promise<string> {
    const actor = await this.#call(() => this.#backend.getActor())
    if (actor.id.trim() === '')
      throw new ProviderError('invalid-response', 'onedev: actor is missing', true)
    return actor.id
  }

  async isMaintainer(binding: BindingConfig, actor: string): Promise<boolean> {
    return await this.#call(() => this.#backend.isMaintainer(binding, actor))
  }

  #issue(raw: OneDevIssue): NormalizedIssue {
    return {
      number: raw.id,
      url: raw.url,
      title: raw.title,
      state: raw.state,
      labels: [...raw.labels],
      author: raw.author,
      updatedAt: raw.updatedAt,
    }
  }

  async listCandidateIssues(binding: BindingConfig, since?: string): Promise<ProviderScan> {
    const intent = Object.values(INTENT_LABELS)
    const raw = await this.#call(() =>
      this.#backend.listIssues(binding, {
        ...(since === undefined ? {} : { since }),
        labels: intent,
      }),
    )
    const allowed = new Set(intent)
    const issues: NormalizedIssue[] = raw.issues
      .filter((issue) => issue.state === 'open' && issue.labels.some((label) => allowed.has(label)))
      .map((issue) => this.#issue(issue))
    return { issues, ...(raw.cursor === undefined ? {} : { cursor: raw.cursor }) }
  }

  #comment(raw: OneDevComment): NormalizedComment {
    const updatedAt = raw.updatedAt ?? raw.createdAt
    return {
      id: raw.id,
      revision: revisionOf(raw.id, raw.body, updatedAt),
      author: raw.author,
      body: raw.body,
      createdAt: raw.createdAt,
      ...(raw.updatedAt === undefined ? {} : { updatedAt: raw.updatedAt }),
      kind: raw.path === undefined ? 'issue-comment' : 'review-comment',
      ...(raw.resolved === undefined ? {} : { resolved: raw.resolved }),
      ...(raw.threadId === undefined ? {} : { threadId: raw.threadId }),
      ...(raw.replyToId === undefined ? {} : { replyToId: raw.replyToId }),
      ...(raw.path === undefined ? {} : { path: raw.path }),
      ...(raw.line === undefined ? {} : { line: raw.line }),
    }
  }

  async observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation> {
    const issue = await this.#call(() => this.#backend.getIssue(binding, number))
    const comments = await this.#call(() => this.#backend.getIssueComments(binding, number))
    return {
      issue: this.#issue(issue),
      comments: comments.map((comment) => this.#comment(comment)),
    }
  }

  async observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation> {
    const pullRequest = await this.#call(() => this.#backend.getPullRequest(binding, number))
    const comments = await this.#call(() => this.#backend.getPullComments(binding, number))
    return {
      pullRequest,
      comments: [
        ...comments.general.map((comment) => this.#comment(comment)),
        ...comments.code.map((comment) => ({
          ...this.#comment(comment),
          kind: 'review-comment' as const,
        })),
      ],
    }
  }

  async findPullRequest(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
    marker?: string,
  ): Promise<NormalizedPullRequest | undefined> {
    return await this.#call(() =>
      this.#backend.findPullRequest(binding, headBranch, baseBranch, marker),
    )
  }

  async upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef> {
    const body = `${input.body.trimEnd()}\n\n${input.marker}`
    const target: OneDevCommentTarget = { target: input.target, number: input.number }
    try {
      if (input.existingId !== undefined) {
        const updated = await this.#call(() =>
          this.#backend.updateComment(binding, target, input.existingId as string, body),
        )
        return { id: updated.id, ...(updated.url === undefined ? {} : { url: updated.url }) }
      }
      const existing = await this.#call(() =>
        this.#backend.findComment(binding, target, input.marker),
      )
      if (existing !== undefined) {
        const updated = await this.#call(() =>
          this.#backend.updateComment(binding, target, existing.id, body),
        )
        return { id: updated.id, ...(updated.url === undefined ? {} : { url: updated.url }) }
      }
      const created = await this.#call(() => this.#backend.createComment(binding, target, body))
      return { id: created.id, ...(created.url === undefined ? {} : { url: created.url }) }
    } catch (error) {
      throw safeBackendError(error)
    }
  }

  async ensurePullRequest(
    binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<NormalizedPullRequest> {
    if (input.number !== undefined) {
      try {
        return await this.#call(() => this.#backend.getPullRequest(binding, input.number as number))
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
    return await this.#call(() => this.#backend.createPullRequest(binding, { ...input, body }))
  }

  async setLabel(
    binding: BindingConfig,
    target: LabelTarget,
    label: string,
    present: boolean,
  ): Promise<void> {
    await this.#call(() => this.#backend.setLabel(binding, target, label, present))
  }

  async publishArtifact(
    binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef> {
    if (
      !this.capabilities.artifacts ||
      this.#backend.attachArtifact === undefined ||
      this.#backend.readArtifact === undefined
    ) {
      throw new ProviderError('unsupported', 'onedev: artifact publication is unavailable', true)
    }
    const ref = await this.#call(() =>
      (this.#backend.attachArtifact as NonNullable<OneDevBackend['attachArtifact']>)(
        binding,
        target,
        name,
        mediaType,
        bytes,
        marker,
      ),
    )
    const readBack = await this.#call(() =>
      (this.#backend.readArtifact as NonNullable<OneDevBackend['readArtifact']>)(
        binding,
        ref,
        marker,
      ),
    )
    if (
      readBack === undefined ||
      readBack.name !== name ||
      readBack.mediaType !== mediaType ||
      readBack.bytes.length !== bytes.length
    ) {
      throw new ProviderError('invalid-response', 'onedev: artifact read-back did not match', true)
    }
    return ref
  }
}
