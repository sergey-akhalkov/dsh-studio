import { createHash } from 'node:crypto'
import type { BindingConfig } from './config.js'
import { OwnershipError } from './ownership.js'
import {
  type CommentInput,
  DEFAULT_CAPABILITIES,
  hasMarker,
  type IssueObservation,
  isRateLimitStatus,
  type LabelTarget,
  markerOf,
  type NormalizedComment,
  type NormalizedIssue,
  type NormalizedLabelEvent,
  type NormalizedPullRequest,
  type ProviderAdapter,
  type ProviderCapabilities,
  ProviderError,
  type ProviderScan,
  type PullObservation,
  type PullRequestInput,
  type RemoteRef,
  revisionOf,
  withMarker,
} from './provider-contract.js'
import type { HttpResponse, HttpTransport } from './provider-http.js'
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

export interface OneDevCommentTarget {
  readonly target: 'issue' | 'pr'
  readonly number: number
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
  readonly target?: OneDevCommentTarget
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
  listPullRequests(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
  ): Promise<readonly OneDevPullRequest[]>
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
  updatePullRequest(
    binding: BindingConfig,
    number: number,
    input: { readonly title: string; readonly body: string },
  ): Promise<OneDevPullRequest>
  getIssueLabelEvents?(
    binding: BindingConfig,
    number: number,
  ): Promise<readonly NormalizedLabelEvent[]>
  findArtifact?(
    binding: BindingConfig,
    target: LabelTarget,
    marker: string,
    name: string,
    mediaType: string,
  ): Promise<RemoteRef | undefined>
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

function sameActor(left: string | undefined, right: string | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.trim() !== '' &&
    left.toLowerCase() === right.toLowerCase()
  )
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

export class OneDevAdapter implements ProviderAdapter {
  readonly kind = 'onedev' as const
  readonly capabilities: ProviderCapabilities
  readonly #backend: OneDevBackend

  constructor(backend: OneDevBackend) {
    this.#backend = backend
    const artifacts =
      backend.capabilities.artifacts === true &&
      typeof backend.attachArtifact === 'function' &&
      typeof backend.readArtifact === 'function' &&
      typeof backend.findArtifact === 'function'
    const labelEvents =
      backend.capabilities.labelEvents === true && typeof backend.getIssueLabelEvents === 'function'
    this.capabilities = {
      ...backend.capabilities,
      threadedReplies: false,
      labels: false,
      labelEvents,
      artifacts,
      htmlArtifacts: artifacts && backend.capabilities.htmlArtifacts === true,
    }
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof OwnershipError) throw error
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
    const kind = raw.path === undefined ? 'issue-comment' : 'review-comment'
    const revisionContext = JSON.stringify([
      kind,
      raw.resolved ?? null,
      raw.threadId ?? '',
      raw.replyToId ?? '',
      raw.path ?? '',
      raw.line ?? null,
    ])
    return {
      id: raw.id,
      revision: revisionOf(raw.id, raw.body, updatedAt, revisionContext),
      author: raw.author,
      body: raw.body,
      createdAt: raw.createdAt,
      ...(raw.updatedAt === undefined ? {} : { updatedAt: raw.updatedAt }),
      kind,
      ...(raw.resolved === undefined ? {} : { resolved: raw.resolved }),
      ...(raw.threadId === undefined ? {} : { threadId: raw.threadId }),
      ...(raw.replyToId === undefined ? {} : { replyToId: raw.replyToId }),
      ...(raw.path === undefined ? {} : { path: raw.path }),
      ...(raw.line === undefined ? {} : { line: raw.line }),
    }
  }

  #pull(raw: OneDevPullRequest): NormalizedPullRequest {
    if (!Number.isSafeInteger(raw.number) || raw.number <= 0) {
      throw new ProviderError('invalid-response', 'onedev: pull request number is missing', true)
    }
    if (raw.state !== 'open' && raw.state !== 'closed' && raw.state !== 'merged') {
      throw new ProviderError('invalid-response', 'onedev: pull request state is invalid', true)
    }
    return {
      number: raw.number,
      url: raw.url,
      title: raw.title,
      state: raw.state,
      headBranch: raw.headBranch,
      baseBranch: raw.baseBranch,
      ...(raw.headSha === undefined ? {} : { headSha: raw.headSha }),
      ...(raw.mergeCommit === undefined ? {} : { mergeCommit: raw.mergeCommit }),
      labels: [...raw.labels],
      body: raw.body,
      ...(raw.author === undefined ? {} : { author: raw.author }),
    }
  }

  async observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation> {
    const issue = await this.#call(() => this.#backend.getIssue(binding, number))
    const comments = await this.#call(() => this.#backend.getIssueComments(binding, number))
    const getLabelEvents = this.capabilities.labelEvents
      ? this.#backend.getIssueLabelEvents
      : undefined
    const labelEvents =
      getLabelEvents === undefined
        ? undefined
        : await this.#call(() => getLabelEvents.call(this.#backend, binding, number))
    return {
      issue: this.#issue(issue),
      comments: comments.map((comment) => this.#comment(comment)),
      ...(labelEvents === undefined ? {} : { labelEvents }),
    }
  }

  async observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation> {
    const pullRequest = await this.#call(() => this.#backend.getPullRequest(binding, number))
    const comments = await this.#call(() => this.#backend.getPullComments(binding, number))
    return {
      pullRequest: this.#pull(pullRequest),
      comments: [
        ...comments.general.map((comment) => this.#comment(comment)),
        ...comments.code.map((comment) => ({
          ...this.#comment(comment),
          kind: 'review-comment' as const,
        })),
      ],
    }
  }

  #ownedComment(raw: OneDevComment, bot: string, target: OneDevCommentTarget): boolean {
    return (
      sameActor(raw.author, bot) &&
      raw.target !== undefined &&
      raw.target.target === target.target &&
      raw.target.number === target.number
    )
  }

  #ownsPull(
    raw: OneDevPullRequest,
    bot: string,
    headBranch: string,
    baseBranch: string,
    marker: string | undefined,
  ): boolean {
    return (
      sameActor(raw.author, bot) &&
      raw.headBranch === headBranch &&
      raw.baseBranch === baseBranch &&
      (marker === undefined || hasMarker(raw.body, marker))
    )
  }

  async findPullRequest(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
    marker?: string,
  ): Promise<NormalizedPullRequest | undefined> {
    const bot = await this.getActor()
    const raw = await this.#call(() =>
      this.#backend.listPullRequests(binding, headBranch, baseBranch),
    )
    const found = raw.find((pull) => this.#ownsPull(pull, bot, headBranch, baseBranch, marker))
    return found === undefined ? undefined : this.#pull(found)
  }

  async #targetComments(
    binding: BindingConfig,
    target: OneDevCommentTarget,
  ): Promise<readonly OneDevComment[]> {
    if (target.target === 'issue') {
      return await this.#call(() => this.#backend.getIssueComments(binding, target.number))
    }
    const comments = await this.#call(() => this.#backend.getPullComments(binding, target.number))
    return comments.general
  }

  #verifyComment(
    comment: OneDevComment,
    bot: string,
    target: OneDevCommentTarget,
    marker: string,
  ): void {
    if (
      comment.id.trim() === '' ||
      !this.#ownedComment(comment, bot, target) ||
      !hasMarker(comment.body, marker)
    ) {
      throw new ProviderError('invalid-response', 'onedev: comment identity did not match', true)
    }
  }

  async upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef> {
    const body = withMarker(input.body.trimEnd(), input.marker)
    const target: OneDevCommentTarget = { target: input.target, number: input.number }
    const bot = await this.getActor()
    const comments = await this.#targetComments(binding, target)
    let existing: OneDevComment | undefined
    if (input.existingId !== undefined) {
      const candidate = comments.find((comment) => comment.id === input.existingId)
      if (
        candidate !== undefined &&
        this.#ownedComment(candidate, bot, target) &&
        hasMarker(candidate.body, input.marker)
      ) {
        existing = candidate
      }
    }
    if (existing === undefined) {
      existing = comments.find(
        (comment) =>
          this.#ownedComment(comment, bot, target) && hasMarker(comment.body, input.marker),
      )
    }
    if (existing !== undefined) {
      const updated = await this.#call(() =>
        this.#backend.updateComment(binding, target, existing.id, body),
      )
      this.#verifyComment(updated, bot, target, input.marker)
      if (updated.id !== existing.id) {
        throw new ProviderError(
          'invalid-response',
          'onedev: updated comment id did not match',
          true,
        )
      }
      return { id: updated.id, ...(updated.url === undefined ? {} : { url: updated.url }) }
    }
    const created = await this.#call(() => this.#backend.createComment(binding, target, body))
    this.#verifyComment(created, bot, target, input.marker)
    return { id: created.id, ...(created.url === undefined ? {} : { url: created.url }) }
  }

  async ensurePullRequest(
    binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<NormalizedPullRequest> {
    const desiredBody = withMarker(input.body.trimEnd(), input.marker)
    const bot = await this.getActor()
    let candidate: OneDevPullRequest | undefined
    if (input.number !== undefined) {
      try {
        const found = await this.#call(() =>
          this.#backend.getPullRequest(binding, input.number as number),
        )
        if (
          found.number === input.number &&
          this.#ownsPull(found, bot, input.headBranch, input.baseBranch, input.marker)
        ) {
          candidate = found
        }
      } catch (error) {
        if (!(error instanceof ProviderError) || error.code !== 'not-found') throw error
      }
    }
    if (candidate === undefined) {
      const listed = await this.#call(() =>
        this.#backend.listPullRequests(binding, input.headBranch, input.baseBranch),
      )
      candidate = listed.find((pull) =>
        this.#ownsPull(pull, bot, input.headBranch, input.baseBranch, input.marker),
      )
    }
    if (candidate === undefined) {
      const created = await this.#call(() =>
        this.#backend.createPullRequest(binding, { ...input, body: desiredBody }),
      )
      if (!this.#ownsPull(created, bot, input.headBranch, input.baseBranch, input.marker)) {
        throw new ProviderError(
          'invalid-response',
          'onedev: created pull request identity did not match',
          true,
        )
      }
      return this.#pull(created)
    }
    if (candidate.state !== 'open') return this.#pull(candidate)
    if (candidate.title === input.title && candidate.body === desiredBody) {
      return this.#pull(candidate)
    }
    try {
      const updated = await this.#call(() =>
        this.#backend.updatePullRequest(binding, candidate.number, {
          title: input.title,
          body: desiredBody,
        }),
      )
      if (
        updated.number !== candidate.number ||
        !this.#ownsPull(updated, bot, input.headBranch, input.baseBranch, input.marker)
      ) {
        throw new ProviderError(
          'invalid-response',
          'onedev: updated pull request identity did not match',
          true,
        )
      }
      return this.#pull(updated)
    } catch (error) {
      if (!(error instanceof ProviderError) || error.definite) throw error
      let current: OneDevPullRequest
      try {
        current = await this.#call(() => this.#backend.getPullRequest(binding, candidate.number))
      } catch {
        throw error
      }
      if (
        current.number === candidate.number &&
        this.#ownsPull(current, bot, input.headBranch, input.baseBranch, input.marker) &&
        current.title === input.title &&
        current.body === desiredBody
      ) {
        return this.#pull(current)
      }
      throw error
    }
  }

  async setLabel(
    _binding: BindingConfig,
    _target: LabelTarget,
    _label: string,
    _present: boolean,
  ): Promise<void> {
    throw new ProviderError('unsupported', 'onedev: exact label mutation is unavailable', true)
  }

  async #readArtifact(
    binding: BindingConfig,
    reference: RemoteRef,
    marker: string,
  ): Promise<{ name: string; mediaType: string; bytes: Uint8Array }> {
    const readArtifact = this.#backend.readArtifact
    if (readArtifact === undefined) {
      throw new ProviderError('unsupported', 'onedev: artifact publication is unavailable', true)
    }
    const readBack = await this.#call(() =>
      readArtifact.call(this.#backend, binding, reference, marker),
    )
    if (readBack === undefined) {
      throw new ProviderError('invalid-response', 'onedev: artifact read-back did not match', true)
    }
    return readBack
  }

  #verifyArtifact(
    readBack: { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array },
    name: string,
    mediaType: string,
    bytes: Uint8Array,
  ): void {
    if (
      readBack.name !== name ||
      readBack.mediaType.trim().toLowerCase() !== mediaType.trim().toLowerCase() ||
      !bytesEqual(readBack.bytes, bytes)
    ) {
      throw new ProviderError('invalid-response', 'onedev: artifact read-back did not match', true)
    }
  }

  async findArtifact(
    binding: BindingConfig,
    target: LabelTarget,
    marker: string,
    name: string,
    mediaType: string,
  ): Promise<RemoteRef | undefined> {
    const findArtifact = this.#backend.findArtifact
    if (!this.capabilities.artifacts || findArtifact === undefined) return undefined
    return await this.#call(() =>
      findArtifact.call(this.#backend, binding, target, marker, name, mediaType),
    )
  }

  async publishArtifact(
    binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef> {
    const attachArtifact = this.#backend.attachArtifact
    const readArtifact = this.#backend.readArtifact
    const findArtifact = this.#backend.findArtifact
    if (
      !this.capabilities.artifacts ||
      attachArtifact === undefined ||
      readArtifact === undefined ||
      findArtifact === undefined
    ) {
      throw new ProviderError('unsupported', 'onedev: artifact publication is unavailable', true)
    }
    if (mediaType.trim().toLowerCase() === 'text/html' && !this.capabilities.htmlArtifacts) {
      throw new ProviderError(
        'unsupported',
        'onedev: HTML artifact publication is unavailable',
        true,
      )
    }
    const existing = await this.#call(() =>
      findArtifact.call(this.#backend, binding, target, marker, name, mediaType),
    )
    if (existing !== undefined) {
      const readBack = await this.#readArtifact(binding, existing, marker)
      this.#verifyArtifact(readBack, name, mediaType, bytes)
      return existing
    }
    const ref = await this.#call(() =>
      attachArtifact.call(this.#backend, binding, target, name, mediaType, bytes, marker),
    )
    const readBack = await this.#readArtifact(binding, ref, marker)
    this.#verifyArtifact(readBack, name, mediaType, bytes)
    return ref
  }
}

const PAGE_SIZE = 100
const DEFAULT_MAX_PAGES = 20
const ISSUE_LABELS_FIELD = 'Labels'

function onedevError(
  code: ProviderError['code'],
  message: string,
  definite: boolean,
  status?: number,
  retryAfterMs?: number,
): ProviderError {
  return new ProviderError(code, message, definite, status, retryAfterMs)
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function integerOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function dateOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return undefined
}

function compareDates(left: string, right: string): number {
  const leftTime = Date.parse(left)
  const rightTime = Date.parse(right)
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return leftTime - rightTime
  return left < right ? -1 : left > right ? 1 : 0
}

function escapeQuery(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function artifactDownloadPath(
  baseUrl: URL,
  projectId: number,
  uuid: string,
  fileName: string,
): string {
  const basePath = baseUrl.pathname.replace(/\/+$/u, '')
  return `${basePath}/~downloads/projects/${String(projectId)}/attachments/${encodeURIComponent(uuid)}/${encodeURIComponent(fileName)}`
}

function normalizeMediaType(value: string): string {
  return (value.split(';')[0] ?? '').trim().toLowerCase()
}

function labelsOf(value: unknown): string[] {
  if (typeof value === 'string' && value.trim() !== '') {
    return value
      .split(',')
      .map((label) => label.trim())
      .filter((label) => label !== '')
  }
  if (!Array.isArray(value)) return []
  const labels: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      if (item !== '') labels.push(item)
      continue
    }
    const row = recordOf(item)
    const name =
      stringOf(row.name) ?? stringOf(recordOf(row.label).name) ?? stringOf(recordOf(row.spec).name)
    if (name !== undefined) labels.push(name)
  }
  return labels
}

function labelsFromFields(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const labels: string[] = []
  for (const item of value) {
    const field = recordOf(item)
    if (field.name !== ISSUE_LABELS_FIELD) continue
    labels.push(...labelsOf(field.value))
  }
  return labels
}

function inputLabels(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value) || typeof value === 'string') return labelsOf(value)
  const row = recordOf(value)
  return labelsOf(row.values ?? row.maskedValues ?? row.value)
}

function issueLabels(row: Record<string, unknown>): string[] {
  if (row[ISSUE_LABELS_FIELD] !== undefined || row.labels !== undefined) {
    return labelsOf(row[ISSUE_LABELS_FIELD] ?? row.labels)
  }
  return labelsFromFields(row.fields)
}

function issueState(value: unknown): 'open' | 'closed' {
  return stringOf(value)?.toLowerCase() === 'closed' ? 'closed' : 'open'
}

function pullState(value: unknown): 'open' | 'closed' | 'merged' {
  const status = stringOf(value)?.toUpperCase()
  if (status === undefined) {
    throw onedevError('invalid-response', 'onedev: pull request status is missing', true)
  }
  if (status.startsWith('MERGED')) return 'merged'
  if (status.startsWith('DISCARDED') || status.startsWith('CLOSED')) return 'closed'
  if (status.startsWith('OPEN')) return 'open'
  throw onedevError('invalid-response', 'onedev: pull request status is invalid', true)
}

function markerToken(marker: string): string {
  return `dshoi-${createHash('sha256').update(marker).digest('hex').slice(0, 16)}`
}

function artifactFileName(marker: string, name: string, mediaType: string): string {
  const token = markerToken(marker)
  const encoded = Buffer.from(JSON.stringify([name, mediaType]), 'utf8').toString('base64url')
  const extension = /\.([A-Za-z0-9]{1,16})$/u.exec(name)?.[1]
  return `${token}.${encoded}${extension === undefined ? '' : `.${extension}`}`
}

function decodeArtifactFileName(
  fileName: string,
): { readonly token: string; readonly name: string; readonly mediaType: string } | undefined {
  const match = /^(dshoi-[0-9a-f]{16})\.([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9]{1,16}))?$/u.exec(fileName)
  if (match === null) return undefined
  const token = match[1]
  const encoded = match[2]
  if (token === undefined || encoded === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (
      !Array.isArray(parsed) ||
      typeof parsed[0] !== 'string' ||
      typeof parsed[1] !== 'string' ||
      parsed[0].trim() === '' ||
      parsed[1].trim() === ''
    ) {
      return undefined
    }
    return { token, name: parsed[0], mediaType: parsed[1] }
  } catch {
    return undefined
  }
}

function bytesOf(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return undefined
}

function bodyOf(response: HttpResponse): unknown {
  if (typeof response.body === 'string') {
    const trimmed = response.body.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed) as unknown
      } catch {
        return response.body
      }
    }
  }
  return response.body
}

export interface OneDevBackendOptions {
  readonly transport: HttpTransport
  readonly getToken: () => Promise<string>
  readonly server: string
  readonly assertOwnerCurrent?: () => void
  readonly now?: () => number
  readonly maxPages?: number
  readonly artifacts?: boolean
  readonly htmlArtifacts?: boolean
}

/** OneDev HTTP backend using the bot's own credential provider and injected transport. */
export class OneDevHttpBackend implements OneDevBackend {
  readonly capabilities: ProviderCapabilities
  readonly #transport: HttpTransport
  readonly #getToken: () => Promise<string>
  readonly #server: string
  readonly #assertOwnerCurrent: (() => void) | undefined
  readonly #now: () => number
  readonly #maxPages: number
  readonly #projectIds = new Map<string, number>()
  readonly #userIds = new Map<string, number | undefined>()

  constructor(options: OneDevBackendOptions) {
    this.#transport = options.transport
    this.#getToken = options.getToken
    this.#server = options.server
    this.#assertOwnerCurrent = options.assertOwnerCurrent
    this.#now = options.now ?? Date.now
    this.#maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_MAX_PAGES))
    const artifacts = options.artifacts === true
    this.capabilities = {
      ...DEFAULT_CAPABILITIES,
      labels: false,
      labelEvents: true,
      artifacts,
      // No verified server capability probe exists, so flags cannot enable HTML.
      htmlArtifacts: false,
    }
  }

  #baseUrl(binding: BindingConfig): string {
    const base = this.#normalizeBaseUrl(binding.server)
    if (base !== this.#normalizeBaseUrl(this.#server)) {
      throw onedevError(
        'invalid-response',
        'onedev: binding server does not match the configured backend server',
        true,
      )
    }
    return base
  }

  #normalizeBaseUrl(raw: string): string {
    const trimmed = raw.trim()
    let url: URL
    try {
      url = new URL(/^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      throw onedevError('invalid-response', 'onedev: server URL is invalid', true)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw onedevError('invalid-response', 'onedev: server URL is invalid', true)
    }
    if (url.username !== '' || url.password !== '') {
      throw onedevError('invalid-response', 'onedev: server URL must not contain credentials', true)
    }
    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`
  }

  #retryAfterMs(headers: Readonly<Record<string, string | undefined>>): number | undefined {
    const retryAfter = headers['retry-after']?.trim()
    if (retryAfter !== undefined && retryAfter !== '') {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000))
      const timestamp = Date.parse(retryAfter)
      if (Number.isFinite(timestamp)) return Math.max(0, timestamp - this.#now())
    }
    const reset = headers['x-ratelimit-reset']?.trim()
    if (reset !== undefined && reset !== '') {
      const epochSeconds = Number(reset)
      if (Number.isFinite(epochSeconds)) {
        return Math.max(0, epochSeconds * 1000 - this.#now())
      }
    }
    return undefined
  }

  async #request(
    binding: BindingConfig,
    method: string,
    path: string,
    options: {
      readonly body?: unknown
      readonly binary?: boolean
      readonly responseType?: 'bytes'
      readonly accept?: string
    } = {},
  ): Promise<HttpResponse> {
    return await this.#requestBase(this.#baseUrl(binding), method, path, options)
  }

  async #requestBase(
    base: string,
    method: string,
    path: string,
    options: {
      readonly body?: unknown
      readonly binary?: boolean
      readonly responseType?: 'bytes'
      readonly accept?: string
    },
  ): Promise<HttpResponse> {
    let token: string
    try {
      token = await this.#getToken()
    } catch {
      throw onedevError('unauthorized', 'onedev: bot credential is unavailable', true)
    }
    if (typeof token !== 'string' || token.trim() === '') {
      throw onedevError('unauthorized', 'onedev: bot token is empty', true)
    }
    const url = /^https?:\/\//iu.test(path) ? path : `${base}${path}`
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: options.accept ?? 'application/json',
      'User-Agent': 'dsh-openspec-issues',
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = options.binary
        ? 'application/octet-stream'
        : typeof options.body === 'string'
          ? 'text/plain; charset=utf-8'
          : 'application/json'
    }
    this.#assertOwnerCurrent?.()
    let response: HttpResponse
    try {
      response = await this.#transport({
        method,
        url,
        headers,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.responseType === undefined ? {} : { responseType: options.responseType }),
      })
    } catch {
      throw onedevError('network', 'onedev: request outcome is unknown', false)
    }
    if (response.status >= 200 && response.status < 300) return response
    if (isRateLimitStatus(response.status, response.headers)) {
      throw onedevError(
        'rate-limited',
        'onedev: rate limit exceeded',
        true,
        response.status,
        this.#retryAfterMs(response.headers),
      )
    }
    if (response.status === 401) {
      throw onedevError('unauthorized', 'onedev: authentication failed', true, response.status)
    }
    if (response.status === 403) {
      throw onedevError('forbidden', 'onedev: operation is forbidden', true, response.status)
    }
    if (response.status === 404) {
      throw onedevError('not-found', 'onedev: object was not found', true, response.status)
    }
    if (response.status === 409 || response.status === 412) {
      throw onedevError(
        'conflict',
        'onedev: operation conflicts with remote state',
        true,
        response.status,
      )
    }
    if (response.status === 400 || response.status === 406 || response.status === 422) {
      throw onedevError(
        'invalid-response',
        'onedev: provider rejected the request',
        true,
        response.status,
      )
    }
    throw onedevError(
      'network',
      `onedev: provider returned status ${String(response.status)}`,
      false,
      response.status,
    )
  }

  async #json(
    binding: BindingConfig,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.#request(binding, method, path, body === undefined ? {} : { body })
    return bodyOf(response)
  }

  async #jsonRecord(
    binding: BindingConfig,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    return recordOf(await this.#json(binding, method, path, body))
  }

  async #jsonArray(
    binding: BindingConfig,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown[]> {
    const value = await this.#json(binding, method, path, body)
    if (!Array.isArray(value)) {
      throw onedevError('invalid-response', 'onedev: expected a list response', true)
    }
    return value
  }

  async #pages(
    binding: BindingConfig,
    path: string,
    query: Readonly<Record<string, string | number | undefined>>,
  ): Promise<unknown[]> {
    const entries: unknown[] = []
    const seen = new Set<string>()
    for (let page = 0; ; page += 1) {
      if (page >= this.#maxPages) {
        throw onedevError('invalid-response', 'onedev: pagination limit exceeded', false)
      }
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries({
        ...query,
        offset: page * PAGE_SIZE,
        count: PAGE_SIZE,
      })) {
        if (value !== undefined) params.set(key, String(value))
      }
      const rows = await this.#jsonArray(binding, 'GET', `${path}?${params.toString()}`)
      let newRows = 0
      for (const row of rows) {
        const key = JSON.stringify(row)
        if (!seen.has(key)) {
          seen.add(key)
          entries.push(row)
          newRows += 1
        }
      }
      if (rows.length < PAGE_SIZE) return entries
      if (newRows === 0) {
        throw onedevError('invalid-response', 'onedev: pagination did not advance', false)
      }
    }
  }

  async #projectId(binding: BindingConfig): Promise<number> {
    const key = `${this.#baseUrl(binding)}\0${binding.scope}`
    const cached = this.#projectIds.get(key)
    if (cached !== undefined) return cached
    const raw = await this.#jsonRecord(
      binding,
      'GET',
      `/~api/tod/get-project?project=${encodeURIComponent(binding.scope)}`,
    )
    const id = integerOf(raw.id)
    if (id === undefined || id <= 0) {
      throw onedevError('invalid-response', 'onedev: project id is missing', true)
    }
    const path = stringOf(raw.path)
    if (path !== undefined && path !== binding.scope) {
      throw onedevError('invalid-response', 'onedev: project path does not match the binding', true)
    }
    this.#projectIds.set(key, id)
    return id
  }

  async getActor(): Promise<{ readonly id: string; readonly name: string }> {
    const base = this.#normalizeBaseUrl(this.#server)
    const response = await this.#requestBase(base, 'GET', '/~api/users/me', {})
    const raw = recordOf(bodyOf(response))
    const login = stringOf(raw.name)
    if (login === undefined) {
      throw onedevError('invalid-response', 'onedev: actor login is missing', true)
    }
    return { id: login, name: stringOf(raw.fullName) ?? login }
  }

  async #userId(binding: BindingConfig, name: string): Promise<number | undefined> {
    const key = `${this.#baseUrl(binding)}\0${name}`
    if (this.#userIds.has(key)) return this.#userIds.get(key)
    try {
      const raw = await this.#json(binding, 'GET', `/~api/users/ids/${encodeURIComponent(name)}`)
      const parsed =
        integerOf(raw) ?? (typeof raw === 'string' && /^\d+$/u.test(raw) ? Number(raw) : undefined)
      if (parsed === undefined || parsed <= 0) {
        throw onedevError('invalid-response', 'onedev: user id is missing', true)
      }
      this.#userIds.set(key, parsed)
      return parsed
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not-found') {
        this.#userIds.set(key, undefined)
        return undefined
      }
      throw error
    }
  }

  async isMaintainer(binding: BindingConfig, actor: string): Promise<boolean> {
    if (actor.trim() === '') return false
    const projectId = await this.#projectId(binding)
    const userId = await this.#userId(binding, actor)
    if (userId === undefined) return false
    const userAuths = await this.#jsonArray(
      binding,
      'GET',
      `/~api/projects/${String(projectId)}/user-authorizations`,
    )
    for (const item of userAuths) {
      const row = recordOf(item)
      if (integerOf(row.userId) !== userId) continue
      const authProject = integerOf(row.projectId)
      if (authProject !== undefined && authProject !== projectId) continue
      const roleId = integerOf(row.roleId)
      if (roleId !== undefined && (await this.#roleAllows(binding, roleId))) return true
    }
    const memberships = await this.#jsonArray(
      binding,
      'GET',
      `/~api/users/${String(userId)}/memberships`,
    )
    const groupIds = new Set<number>()
    for (const item of memberships) {
      const groupId = integerOf(recordOf(item).groupId)
      if (groupId !== undefined) groupIds.add(groupId)
    }
    if (groupIds.size === 0) return false
    const groupAuths = await this.#jsonArray(
      binding,
      'GET',
      `/~api/projects/${String(projectId)}/group-authorizations`,
    )
    for (const item of groupAuths) {
      const row = recordOf(item)
      const groupId = integerOf(row.groupId)
      if (groupId === undefined || !groupIds.has(groupId)) continue
      const authProject = integerOf(row.projectId)
      if (authProject !== undefined && authProject !== projectId) continue
      const roleId = integerOf(row.roleId)
      if (roleId !== undefined && (await this.#roleAllows(binding, roleId))) return true
    }
    return false
  }

  async #roleAllows(binding: BindingConfig, roleId: number): Promise<boolean> {
    const role = await this.#jsonRecord(binding, 'GET', `/~api/roles/${String(roleId)}`)
    return (
      role.codePrivilege === 'WRITE' ||
      role.manageIssues === true ||
      role.managePullRequests === true ||
      role.manageProject === true
    )
  }

  async listIssues(
    binding: BindingConfig,
    query: { readonly since?: string; readonly labels: readonly string[] },
  ): Promise<{ readonly issues: readonly OneDevIssue[]; readonly cursor?: string }> {
    const base = this.#baseUrl(binding)
    const rows = await this.#pages(binding, '/~api/tod/query-issues', {
      project: binding.scope,
      query: 'open',
    })
    const issues: OneDevIssue[] = []
    const seen = new Set<number>()
    for (const item of rows) {
      const issue = this.#issueFromRow(binding, base, recordOf(item))
      if (seen.has(issue.id)) continue
      seen.add(issue.id)
      if (query.labels.length > 0 && !issue.labels.some((label) => query.labels.includes(label))) {
        continue
      }
      if (
        query.since !== undefined &&
        issue.updatedAt !== '' &&
        compareDates(issue.updatedAt, query.since) < 0
      ) {
        continue
      }
      issues.push(issue)
    }
    let cursor = query.since ?? ''
    for (const issue of issues) {
      if (cursor === '' || compareDates(issue.updatedAt, cursor) > 0) cursor = issue.updatedAt
    }
    return { issues, ...(cursor === '' ? {} : { cursor }) }
  }

  #issueFromRow(
    binding: BindingConfig,
    base: string,
    row: Record<string, unknown>,
    expectedNumber?: number,
  ): OneDevIssue {
    const number = integerOf(row.number)
    if (number === undefined || number <= 0) {
      throw onedevError('invalid-response', 'onedev: issue number is missing', true)
    }
    if (expectedNumber !== undefined && number !== expectedNumber) {
      throw onedevError('invalid-response', 'onedev: issue number did not match', true)
    }
    const reference = stringOf(row.reference)
    if (reference !== undefined && reference !== `${binding.scope}#${String(number)}`) {
      throw onedevError('invalid-response', 'onedev: issue reference did not match', true)
    }
    const project = stringOf(row.Project) ?? stringOf(row.project)
    if (project !== undefined && project !== binding.scope) {
      throw onedevError('invalid-response', 'onedev: issue project did not match', true)
    }
    return {
      id: number,
      url: stringOf(row.link) ?? `${base}/${encodePath(binding.scope)}/~issues/${String(number)}`,
      title: stringOf(row.title) ?? '',
      state: issueState(row.state),
      labels: issueLabels(row),
      author: stringOf(row.submitter) ?? '',
      updatedAt: dateOf(row.lastActivityDate) ?? dateOf(row.submitDate) ?? '',
    }
  }

  async getIssue(binding: BindingConfig, number: number): Promise<OneDevIssue> {
    const base = this.#baseUrl(binding)
    const raw = await this.#jsonRecord(
      binding,
      'GET',
      `/~api/tod/get-issue?reference=${encodeURIComponent(`${binding.scope}#${String(number)}`)}`,
    )
    return this.#issueFromRow(binding, base, raw, number)
  }

  #commentFromRow(row: Record<string, unknown>, target: OneDevCommentTarget): OneDevComment {
    const rawId = row.id
    const id =
      typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : stringOf(rawId)
    if (id === undefined) {
      throw onedevError('invalid-response', 'onedev: comment id is missing', true)
    }
    const updatedAt = dateOf(row.updatedAt)
    return {
      id,
      ...(stringOf(row.link) === undefined ? {} : { url: stringOf(row.link) as string }),
      author: stringOf(row.user) ?? stringOf(row.author) ?? '',
      body:
        typeof row.content === 'string'
          ? row.content
          : typeof row.body === 'string'
            ? row.body
            : '',
      createdAt: dateOf(row.date) ?? dateOf(row.createdAt) ?? '',
      ...(updatedAt === undefined ? {} : { updatedAt }),
      target,
    }
  }

  async getIssueComments(
    binding: BindingConfig,
    number: number,
  ): Promise<readonly OneDevComment[]> {
    const target: OneDevCommentTarget = { target: 'issue', number }
    const rows = await this.#jsonArray(
      binding,
      'GET',
      `/~api/tod/get-issue-comments?reference=${encodeURIComponent(`${binding.scope}#${String(number)}`)}`,
    )
    return rows.map((row) => this.#commentFromRow(recordOf(row), target))
  }

  async getIssueLabelEvents(
    binding: BindingConfig,
    number: number,
  ): Promise<readonly NormalizedLabelEvent[]> {
    const issue = await this.#resolveIssue(binding, number)
    const rows = await this.#jsonArray(binding, 'GET', `/~api/issues/${String(issue.id)}/changes`)
    const changes: Array<{
      readonly index: number
      readonly id: string
      readonly date: string
      readonly userId: number
      readonly oldLabels: readonly string[]
      readonly newLabels: readonly string[]
    }> = []
    for (const [index, item] of rows.entries()) {
      const row = recordOf(item)
      const data = recordOf(row.data)
      const oldFields = recordOf(data.oldFields)
      const newFields = recordOf(data.newFields)
      if (!('Labels' in oldFields) && !('Labels' in newFields)) continue
      const rawId = row.id
      const id =
        typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : stringOf(rawId)
      const date = dateOf(row.date)
      const userId = integerOf(row.userId)
      if (id === undefined || date === undefined || userId === undefined) {
        throw onedevError('invalid-response', 'onedev: issue change identity is missing', true)
      }
      changes.push({
        index,
        id,
        date,
        userId,
        oldLabels: inputLabels(oldFields.Labels),
        newLabels: inputLabels(newFields.Labels),
      })
    }
    if (changes.length === 0) return []
    const actor = await this.getActor()
    const names = new Map<number, string>()
    for (const name of new Set([...binding.maintainers, actor.id])) {
      const id = await this.#userId(binding, name)
      if (id !== undefined) names.set(id, name)
    }
    changes.sort((left, right) => {
      const leftTime = Date.parse(left.date)
      const rightTime = Date.parse(right.date)
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
        return leftTime - rightTime
      }
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) {
        const leftId = Number(left.id)
        const rightId = Number(right.id)
        if (Number.isFinite(leftId) && Number.isFinite(rightId) && leftId !== rightId) {
          return leftId - rightId
        }
      }
      return left.index - right.index
    })
    const events: NormalizedLabelEvent[] = []
    for (const change of changes) {
      const eventActor = names.get(change.userId) ?? ''
      const before = new Set(change.oldLabels)
      const after = new Set(change.newLabels)
      for (const label of change.newLabels) {
        if (before.has(label)) continue
        events.push({
          id: `${change.id}:added:${label}`,
          action: 'added',
          label,
          actor: eventActor,
          createdAt: change.date,
        })
      }
      for (const label of change.oldLabels) {
        if (after.has(label)) continue
        events.push({
          id: `${change.id}:removed:${label}`,
          action: 'removed',
          label,
          actor: eventActor,
          createdAt: change.date,
        })
      }
    }
    return events
  }

  #pullFromRow(
    binding: BindingConfig,
    base: string,
    row: Record<string, unknown>,
    expectedNumber?: number,
  ): OneDevPullRequest {
    const number = integerOf(row.number)
    if (number === undefined || number <= 0) {
      throw onedevError('invalid-response', 'onedev: pull request number is missing', true)
    }
    if (expectedNumber !== undefined && number !== expectedNumber) {
      throw onedevError('invalid-response', 'onedev: pull request number did not match', true)
    }
    const reference = stringOf(row.reference)
    if (reference !== undefined && reference !== `${binding.scope}#${String(number)}`) {
      throw onedevError('invalid-response', 'onedev: pull request reference did not match', true)
    }
    const targetProject = stringOf(row.targetProject)
    if (targetProject !== undefined && targetProject !== binding.scope) {
      throw onedevError('invalid-response', 'onedev: pull request target did not match', true)
    }
    const sourceProject = stringOf(row.sourceProject)
    if (sourceProject !== undefined && sourceProject !== binding.scope) {
      throw onedevError('invalid-response', 'onedev: pull request source did not match', true)
    }
    const author = stringOf(row.submitter) ?? stringOf(row.author)
    const headSha = stringOf(row.headCommitHash) ?? stringOf(row.headSha)
    const mergeCommit = stringOf(row.mergeCommitHash) ?? stringOf(row.mergeCommit)
    return {
      number,
      url: stringOf(row.link) ?? `${base}/${encodePath(binding.scope)}/~pulls/${String(number)}`,
      title: stringOf(row.title) ?? '',
      state: pullState(stringOf(row.status) ?? stringOf(row.state)),
      headBranch: stringOf(row.sourceBranch) ?? '',
      baseBranch: stringOf(row.targetBranch) ?? '',
      ...(headSha === undefined ? {} : { headSha }),
      ...(mergeCommit === undefined ? {} : { mergeCommit }),
      labels: labelsOf(row.labels),
      body:
        typeof row.description === 'string'
          ? row.description
          : typeof row.body === 'string'
            ? row.body
            : '',
      ...(author === undefined ? {} : { author }),
    }
  }

  async getPullRequest(binding: BindingConfig, number: number): Promise<OneDevPullRequest> {
    const base = this.#baseUrl(binding)
    const reference = encodeURIComponent(`${binding.scope}#${String(number)}`)
    const raw = await this.#jsonRecord(
      binding,
      'GET',
      `/~api/tod/get-pull-request?reference=${reference}`,
    )
    const row = recordOf(raw)
    const state = pullState(stringOf(row.status) ?? stringOf(row.state))
    let pull = this.#pullFromRow(binding, base, row, number)
    if (state === 'merged' && pull.mergeCommit === undefined) {
      const mergeCommit = await this.#mergedCommit(binding, number)
      if (mergeCommit !== undefined) pull = { ...pull, mergeCommit }
    }
    return pull
  }

  async #mergedCommit(binding: BindingConfig, number: number): Promise<string | undefined> {
    try {
      const meta = await this.#resolvePull(binding, number)
      const raw = recordOf(
        await this.#json(binding, 'GET', `/~api/pulls/${String(meta.id)}/merge-preview`),
      )
      return stringOf(raw.mergeCommitHash) ?? stringOf(raw.landingCommitHash)
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not-found') return undefined
      throw error
    }
  }

  async getPullComments(
    binding: BindingConfig,
    number: number,
  ): Promise<{
    readonly general: readonly OneDevComment[]
    readonly code: readonly OneDevComment[]
  }> {
    const target: OneDevCommentTarget = { target: 'pr', number }
    const reference = encodeURIComponent(`${binding.scope}#${String(number)}`)
    const generalRows = await this.#jsonArray(
      binding,
      'GET',
      `/~api/tod/get-pull-request-comments?reference=${reference}`,
    )
    const codeRows = await this.#jsonArray(
      binding,
      'GET',
      `/~api/tod/get-pull-request-code-comments?reference=${reference}`,
    )
    const general = generalRows.map((row) => this.#commentFromRow(recordOf(row), target))
    const code: OneDevComment[] = []
    for (const item of codeRows) {
      const row = recordOf(item)
      const root = this.#commentFromRow(row, target)
      const resolved = typeof row.resolved === 'boolean' ? row.resolved : undefined
      const path = stringOf(row.filePath) ?? stringOf(row.path)
      const line = integerOf(row.fromLineNumber) ?? integerOf(row.line)
      const threadId = `code-comment:${root.id}`
      code.push({
        ...root,
        ...(resolved === undefined ? {} : { resolved }),
        threadId,
        ...(path === undefined ? {} : { path }),
        ...(line === undefined ? {} : { line }),
      })
      const replies = Array.isArray(row.replies) ? row.replies : []
      for (const replyItem of replies) {
        const reply = this.#commentFromRow(recordOf(replyItem), target)
        code.push({
          ...reply,
          ...(resolved === undefined ? {} : { resolved }),
          threadId,
          replyToId: root.id,
          ...(path === undefined ? {} : { path }),
          ...(line === undefined ? {} : { line }),
        })
      }
    }
    return { general, code }
  }

  async listPullRequests(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
  ): Promise<readonly OneDevPullRequest[]> {
    const base = this.#baseUrl(binding)
    const query = `"Source Branch" is "${escapeQuery(headBranch)}" and "Target Branch" is "${escapeQuery(baseBranch)}"`
    const rows = await this.#pages(binding, '/~api/tod/query-pull-requests', {
      project: binding.scope,
      query,
    })
    const pulls: OneDevPullRequest[] = []
    const seen = new Set<number>()
    for (const item of rows) {
      const row = recordOf(item)
      const targetProject = stringOf(row.targetProject)
      const sourceProject = stringOf(row.sourceProject)
      if (targetProject !== undefined && targetProject !== binding.scope) continue
      if (sourceProject !== undefined && sourceProject !== binding.scope) continue
      const pull = this.#pullFromRow(binding, base, row)
      if (pull.headBranch !== headBranch || pull.baseBranch !== baseBranch) continue
      if (seen.has(pull.number)) continue
      seen.add(pull.number)
      pulls.push(pull)
    }
    return pulls
  }

  async createComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    body: string,
  ): Promise<OneDevComment> {
    const reference = encodeURIComponent(`${binding.scope}#${String(target.number)}`)
    const created = await this.#json(
      binding,
      'POST',
      target.target === 'issue'
        ? `/~api/tod/add-issue-comment?reference=${reference}`
        : `/~api/tod/add-pull-request-comment?reference=${reference}`,
      body,
    )
    const row = recordOf(created)
    const id = integerOf(row.id) ?? stringOf(row.id)
    if (id === undefined) {
      throw onedevError('invalid-response', 'onedev: created comment id is missing', true)
    }
    return await this.#verifyWrittenComment(binding, target, String(id), body)
  }

  async updateComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    id: string,
    body: string,
  ): Promise<OneDevComment> {
    if (!/^\d+$/u.test(id)) {
      throw onedevError('invalid-response', 'onedev: comment id is invalid', true)
    }
    const updated = await this.#json(
      binding,
      'POST',
      target.target === 'issue'
        ? `/~api/tod/edit-issue-comment?commentId=${id}`
        : `/~api/tod/edit-pull-request-comment?commentId=${id}`,
      body,
    )
    const row = recordOf(updated)
    const resultId = stringOf(row.id) ?? integerOf(row.id)?.toString()
    if (resultId === undefined || resultId !== id) {
      throw onedevError('invalid-response', 'onedev: updated comment id did not match', true)
    }
    return await this.#verifyWrittenComment(binding, target, id, body)
  }

  async #verifyWrittenComment(
    binding: BindingConfig,
    target: OneDevCommentTarget,
    id: string,
    expectedBody: string,
  ): Promise<OneDevComment> {
    const comments =
      target.target === 'issue'
        ? await this.getIssueComments(binding, target.number)
        : (await this.getPullComments(binding, target.number)).general
    const stored = comments.find((comment) => comment.id === id)
    if (stored === undefined) {
      throw onedevError('invalid-response', 'onedev: written comment is missing', true)
    }
    const actor = await this.getActor()
    if (
      stored.id !== id ||
      !sameActor(stored.author, actor.id) ||
      stored.target === undefined ||
      stored.target.target !== target.target ||
      stored.target.number !== target.number
    ) {
      throw onedevError('invalid-response', 'onedev: written comment identity did not match', true)
    }
    const marker = markerOf(expectedBody)
    if (stored.body !== expectedBody || (marker !== undefined && !hasMarker(stored.body, marker))) {
      throw onedevError('invalid-response', 'onedev: stored comment content did not match', true)
    }
    return stored
  }

  async createPullRequest(
    binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<OneDevPullRequest> {
    const project = encodeURIComponent(binding.scope)
    const created = recordOf(
      await this.#json(
        binding,
        'POST',
        `/~api/tod/create-pull-request?sourceProject=${project}&targetProject=${project}`,
        {
          title: input.title,
          description: input.body,
          sourceBranch: input.headBranch,
          targetBranch: input.baseBranch,
        },
      ),
    )
    const number = integerOf(created.number)
    if (number === undefined || number <= 0) {
      throw onedevError('invalid-response', 'onedev: created pull request number is missing', true)
    }
    return await this.getPullRequest(binding, number)
  }

  async updatePullRequest(
    binding: BindingConfig,
    number: number,
    input: { readonly title: string; readonly body: string },
  ): Promise<OneDevPullRequest> {
    const reference = encodeURIComponent(`${binding.scope}#${String(number)}`)
    await this.#json(binding, 'POST', `/~api/tod/edit-pull-request?reference=${reference}`, {
      title: input.title,
      description: input.body,
    })
    return await this.getPullRequest(binding, number)
  }

  async #resolveIssue(
    binding: BindingConfig,
    number: number,
  ): Promise<{
    readonly id: number
    readonly uuid: string | undefined
    readonly projectId: number | undefined
  }> {
    const query = `"Number" is "${escapeQuery(`${binding.scope}#${String(number)}`)}"`
    const rows = await this.#jsonArray(
      binding,
      'GET',
      `/~api/issues?query=${encodeURIComponent(query)}&offset=0&count=1`,
    )
    const row = rows.map(recordOf).find((entry) => integerOf(entry.number) === number)
    if (row === undefined) {
      throw onedevError('not-found', 'onedev: issue was not found', true)
    }
    const id = integerOf(row.id)
    if (id === undefined || id <= 0) {
      throw onedevError('invalid-response', 'onedev: issue id is missing', true)
    }
    return {
      id,
      uuid: stringOf(row.uuid),
      projectId: integerOf(row.projectId),
    }
  }

  async #resolvePull(
    binding: BindingConfig,
    number: number,
  ): Promise<{
    readonly id: number
    readonly uuid: string | undefined
    readonly targetProjectId: number | undefined
    readonly sourceProjectId: number | undefined
  }> {
    const query = `"Number" is "${escapeQuery(`${binding.scope}#${String(number)}`)}"`
    const rows = await this.#jsonArray(
      binding,
      'GET',
      `/~api/pulls?query=${encodeURIComponent(query)}&offset=0&count=1`,
    )
    const row = rows.map(recordOf).find((entry) => integerOf(entry.number) === number)
    if (row === undefined) {
      throw onedevError('not-found', 'onedev: pull request was not found', true)
    }
    const id = integerOf(row.id)
    if (id === undefined || id <= 0) {
      throw onedevError('invalid-response', 'onedev: pull request id is missing', true)
    }
    return {
      id,
      uuid: stringOf(row.uuid),
      targetProjectId: integerOf(row.targetProjectId),
      sourceProjectId: integerOf(row.sourceProjectId),
    }
  }

  async #artifactTarget(
    binding: BindingConfig,
    target: LabelTarget,
  ): Promise<{ readonly id: number; readonly projectId: number; readonly uuid: string }> {
    const expectedProjectId = await this.#projectId(binding)
    if (target.target === 'issue') {
      const issue = await this.#resolveIssue(binding, target.number)
      if (issue.projectId !== undefined && issue.projectId !== expectedProjectId) {
        throw onedevError('invalid-response', 'onedev: issue project did not match', true)
      }
      if (issue.uuid === undefined) {
        throw onedevError('invalid-response', 'onedev: issue attachment identity is missing', true)
      }
      return { id: issue.id, projectId: expectedProjectId, uuid: issue.uuid }
    }
    const pull = await this.#resolvePull(binding, target.number)
    if (pull.targetProjectId !== undefined && pull.targetProjectId !== expectedProjectId) {
      throw onedevError('invalid-response', 'onedev: pull request project did not match', true)
    }
    if (pull.uuid === undefined) {
      throw onedevError(
        'invalid-response',
        'onedev: pull request attachment identity is missing',
        true,
      )
    }
    return { id: pull.id, projectId: expectedProjectId, uuid: pull.uuid }
  }

  async findArtifact(
    binding: BindingConfig,
    target: LabelTarget,
    marker: string,
    name: string,
    mediaType: string,
  ): Promise<RemoteRef | undefined> {
    const resolved = await this.#artifactTarget(binding, target)
    const fileName = artifactFileName(marker, name, mediaType)
    const relative = `/~downloads/projects/${String(resolved.projectId)}/attachments/${encodeURIComponent(resolved.uuid)}/${encodeURIComponent(fileName)}`
    try {
      await this.#request(binding, 'GET', relative, {
        responseType: 'bytes',
        accept: 'application/octet-stream',
      })
      return { id: relative, url: `${this.#baseUrl(binding)}${relative}` }
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not-found') return undefined
      throw error
    }
  }

  async attachArtifact(
    binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef> {
    const resolved = await this.#artifactTarget(binding, target)
    const fileName = artifactFileName(marker, name, mediaType)
    const uploadPath =
      target.target === 'issue'
        ? `/~api/issues/${String(resolved.id)}/attachments/${encodeURIComponent(fileName)}`
        : `/~api/pulls/${String(resolved.id)}/attachments/${encodeURIComponent(fileName)}`
    const response = await this.#request(binding, 'POST', uploadPath, {
      body: bytes,
      binary: true,
      accept: 'application/json',
    })
    const returned = stringOf(bodyOf(response))
    if (returned === undefined) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is missing', true)
    }
    const base = this.#baseUrl(binding)
    const baseUrl = new URL(base)
    let absolute: URL
    try {
      absolute = new URL(returned, `${base}/`)
    } catch {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is invalid', true)
    }
    if (
      (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') ||
      absolute.origin !== baseUrl.origin
    ) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is foreign', true)
    }
    const match = /\/~downloads\/projects\/(\d+)\/attachments\/([^/]+)\/([^/]+)$/u.exec(
      absolute.pathname,
    )
    if (match === null) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is invalid', true)
    }
    const projectId = Number(match[1])
    let uuid: string
    let returnedName: string
    try {
      uuid = decodeURIComponent(match[2] ?? '')
      returnedName = decodeURIComponent(match[3] ?? '')
    } catch {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is invalid', true)
    }
    if (!Number.isSafeInteger(projectId) || projectId !== resolved.projectId) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact project did not match', true)
    }
    if (uuid !== resolved.uuid) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact target did not match', true)
    }
    if (returnedName !== fileName) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact name did not match', true)
    }
    if (
      absolute.pathname !==
      artifactDownloadPath(baseUrl, resolved.projectId, resolved.uuid, fileName)
    ) {
      throw onedevError('invalid-response', 'onedev: uploaded artifact URL is invalid', true)
    }
    return { id: returned, url: absolute.toString() }
  }

  async readArtifact(
    binding: BindingConfig,
    reference: RemoteRef,
    marker: string,
  ): Promise<
    { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array } | undefined
  > {
    const base = this.#baseUrl(binding)
    const raw = reference.url ?? reference.id
    let url: URL
    try {
      url = new URL(raw, `${base}/`)
    } catch {
      throw onedevError('invalid-response', 'onedev: artifact URL is invalid', true)
    }
    const baseUrl = new URL(base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw onedevError('invalid-response', 'onedev: artifact URL is invalid', true)
    }
    if (url.origin !== baseUrl.origin) {
      throw onedevError('invalid-response', 'onedev: artifact URL is foreign', true)
    }
    const match = /\/~downloads\/projects\/(\d+)\/attachments\/([^/]+)\/([^/]+)$/u.exec(
      url.pathname,
    )
    if (match === null) {
      throw onedevError('invalid-response', 'onedev: artifact URL is invalid', true)
    }
    const projectId = Number(match[1])
    const expectedProjectId = await this.#projectId(binding)
    if (!Number.isSafeInteger(projectId) || projectId !== expectedProjectId) {
      throw onedevError('invalid-response', 'onedev: artifact project did not match', true)
    }
    let uuid: string
    let fileName: string
    try {
      uuid = decodeURIComponent(match[2] ?? '')
      fileName = decodeURIComponent(match[3] ?? '')
    } catch {
      throw onedevError('invalid-response', 'onedev: artifact URL is invalid', true)
    }
    if (uuid.trim() === '') {
      throw onedevError('invalid-response', 'onedev: artifact identity is invalid', true)
    }
    if (url.pathname !== artifactDownloadPath(baseUrl, expectedProjectId, uuid, fileName)) {
      throw onedevError('invalid-response', 'onedev: artifact URL is invalid', true)
    }
    const decoded = decodeArtifactFileName(fileName)
    if (decoded === undefined) {
      throw onedevError('invalid-response', 'onedev: artifact identity is invalid', true)
    }
    if (decoded.token !== markerToken(marker)) {
      throw onedevError('invalid-response', 'onedev: artifact marker did not match', true)
    }
    let response: HttpResponse
    try {
      response = await this.#request(binding, 'GET', url.toString(), {
        responseType: 'bytes',
        accept: '*/*',
      })
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not-found') return undefined
      throw error
    }
    const bytes = bytesOf(response.body)
    if (bytes === undefined) {
      throw onedevError('invalid-response', 'onedev: artifact body is missing', true)
    }
    const header = response.headers['content-type']
    const mediaType = header === undefined ? '' : normalizeMediaType(header)
    if (mediaType === '') {
      throw onedevError('invalid-response', 'onedev: artifact content type is missing', true)
    }
    return { name: decoded.name, mediaType, bytes }
  }
}
