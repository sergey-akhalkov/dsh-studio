import { createHash } from 'node:crypto'
import type { BindingConfig } from './config.js'

export interface ProviderCapabilities {
  readonly issueComments: boolean
  readonly editOwnComment: boolean
  readonly threadedReplies: boolean
  readonly labels: boolean
  readonly labelEvents: boolean
  readonly pullRequests: boolean
  readonly mergeObservation: boolean
  readonly artifacts: boolean
  readonly htmlArtifacts: boolean
  readonly reactions: boolean
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  issueComments: true,
  editOwnComment: true,
  threadedReplies: false,
  labels: true,
  labelEvents: true,
  pullRequests: true,
  mergeObservation: true,
  artifacts: false,
  htmlArtifacts: false,
  reactions: false,
}

export type ProviderErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'network'
  | 'invalid-response'
  | 'unsupported'
  | 'conflict'

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly definite: boolean,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

export interface NormalizedIssue {
  readonly number: number
  readonly url: string
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly author: string
  readonly updatedAt: string
}

export interface NormalizedComment {
  readonly id: string
  readonly revision: string
  readonly author: string
  readonly body: string
  readonly createdAt: string
  readonly updatedAt?: string
  readonly kind: 'issue-comment' | 'review-comment' | 'review'
  readonly resolved?: boolean
  readonly threadId?: string
  readonly replyToId?: string
  readonly reviewState?: string
  readonly path?: string
  readonly line?: number
}

export interface NormalizedPullRequest {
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

export interface NormalizedLabelEvent {
  readonly id: string
  readonly action: 'added' | 'removed'
  readonly label: string
  readonly actor: string
  readonly createdAt: string
}

export interface IssueObservation {
  readonly issue: NormalizedIssue
  readonly comments: readonly NormalizedComment[]
  readonly labelEvents?: readonly NormalizedLabelEvent[]
}

export interface PullObservation {
  readonly pullRequest: NormalizedPullRequest
  readonly comments: readonly NormalizedComment[]
  readonly labelEvents?: readonly NormalizedLabelEvent[]
}

export interface ProviderScan {
  readonly issues: readonly NormalizedIssue[]
  readonly cursor?: string
}

export interface RemoteRef {
  readonly id: string
  readonly url?: string
}

export interface CommentInput {
  readonly target: 'issue' | 'pr'
  readonly number: number
  readonly body: string
  readonly marker: string
  readonly existingId?: string
}

export interface PullRequestInput {
  readonly number?: number
  readonly headBranch: string
  readonly baseBranch: string
  readonly title: string
  readonly body: string
  readonly marker: string
}

export interface LabelTarget {
  readonly target: 'issue' | 'pr'
  readonly number: number
}

export interface ProviderAdapter {
  readonly kind: 'github' | 'onedev'
  readonly capabilities: ProviderCapabilities
  getActor(): Promise<string>
  isMaintainer(binding: BindingConfig, actor: string): Promise<boolean>
  listCandidateIssues(binding: BindingConfig, since?: string): Promise<ProviderScan>
  observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation>
  observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation>
  findPullRequest(
    binding: BindingConfig,
    headBranch: string,
    baseBranch: string,
    marker?: string,
  ): Promise<NormalizedPullRequest | undefined>
  upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef>
  ensurePullRequest(binding: BindingConfig, input: PullRequestInput): Promise<NormalizedPullRequest>
  setLabel(
    binding: BindingConfig,
    target: LabelTarget,
    label: string,
    present: boolean,
  ): Promise<void>
  publishArtifact?(
    binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef>
  findArtifact?(
    binding: BindingConfig,
    target: LabelTarget,
    marker: string,
    name: string,
    mediaType: string,
  ): Promise<RemoteRef | undefined>
}

const MARKER_PREFIX = '<!-- dsh-openspec-issues:'
const MARKER_SUFFIX = ' -->'

export function markerFor(id: string): string {
  if (id.includes('-->') || id.includes('\0')) throw new Error('invalid marker id')
  return `${MARKER_PREFIX}${id}${MARKER_SUFFIX}`
}

export function markerOf(text: string): string | undefined {
  const start = text.indexOf(MARKER_PREFIX)
  if (start === -1) return undefined
  const end = text.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length)
  if (end === -1) return undefined
  return text.slice(start + MARKER_PREFIX.length, end)
}

export function hasMarker(text: string, marker: string): boolean {
  return text.includes(marker)
}

export function withMarker(body: string, marker: string): string {
  return body.includes(marker) ? body : `${body.trimEnd()}\n\n${marker}`
}

export function revisionOf(id: string, body: string, updatedAt: string, context?: string): string {
  const hash = createHash('sha256')
    .update(id)
    .update('\0')
    .update(updatedAt)
    .update('\0')
    .update(body)
  if (context !== undefined && context !== '') hash.update('\0').update(context)
  return hash.digest('hex')
}

export function isRateLimitStatus(
  status: number,
  headers: Record<string, string | undefined>,
): boolean {
  return (
    status === 429 ||
    (status === 403 &&
      (headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined))
  )
}
