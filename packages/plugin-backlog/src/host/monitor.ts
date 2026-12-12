import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, readBacklogConfig } from './config.js'
import type { GithubApi } from './github.js'
import { appTokenEnv } from './github.js'
import {
  type AutomationReceiptApi,
  commitArchive,
  prepareArchive,
  pushEnvironment,
  type ReviewStatusApi,
  unarchiveChange,
} from './implementation.js'
import {
  type ApprovalRecord,
  type IdentityRecord,
  type MonitorRecord,
  type PresentationRecord,
  readApproval,
  readCheckoutLock,
  readIdentity,
  readMonitorRecord,
  readPresentation,
  writeApproval,
  writeMonitorRecord,
  writePresentation,
} from './state.js'

/**
 * The one automation monitor. It reads every open automation pull request,
 * filters the owner's review (the app's own and foreign accounts never count),
 * presents the head, signs the owner approval's receipt through the workflows
 * Host, and merges only a proposal whose checks are green or an implementation
 * archive commit the owner approved. A remark updates the branch under the
 * checkout lock, a conflict is resolved by a base merge with an ordinary push,
 * and a stall or a repeated failure escalates once.
 */

/** One pull-request review as the GitHub API reports it. */
export interface MonitorReview {
  readonly id: number
  readonly login: string
  readonly state: string
  readonly commitId: string
  readonly submittedAt: string
}

/** One pull-request check as the GitHub API reports it. */
export interface MonitorCheck {
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
}

/** One owner issue comment, the remark surface besides a review. */
export interface MonitorComment {
  readonly id: number
  readonly login: string
  readonly createdAt: string
}

/** One open automation pull request and the state the monitor read for it. */
export interface MonitorEntry {
  readonly pullRequest: {
    readonly number: number
    readonly headRefName: string
    readonly headRefOid: string
    readonly baseRefName: string
    readonly mergeable?: string | null
  }
  readonly reviews: readonly MonitorReview[]
  readonly comments: readonly MonitorComment[]
  readonly checks: readonly MonitorCheck[]
  readonly presentation?: PresentationRecord
  readonly approval?: ApprovalRecord
  readonly monitor?: MonitorRecord
  /** Whether the workflows receipt check accepts the change's receipt. */
  readonly receipt: 'match' | 'mismatch' | 'missing'
  /** Whether the current integration review PASS exists for the change. */
  readonly integration: boolean
}

export type MonitorAction =
  | 'ignore'
  | 'present'
  | 'approve'
  | 'archive'
  | 'merge'
  | 'update'
  | 'unarchive'
  | 'escalate'
  | 'wait'

export interface MonitorDecision {
  readonly number: number
  readonly kind: 'proposal' | 'implementation' | 'unknown'
  readonly change?: string
  readonly head: string
  readonly action: MonitorAction
  readonly reasons: readonly string[]
  /** The review-filter outcomes the owner may need to see. */
  readonly ignored: readonly string[]
}

export interface MonitorSnapshot {
  readonly entries: readonly MonitorEntry[]
  readonly identity: { readonly ownerLogin: string; readonly appLogin: string }
  readonly now: number
  /** The inactivity window before one escalation. */
  readonly staleMs?: number
  /** The monitor's prior decisions are not part of the decision input. */
  readonly escalationShown?: ReadonlySet<number>
}

/** The automation branch a pull request belongs to. */
export function pullRequestKind(
  headRefName: string,
): { readonly kind: 'proposal' | 'implementation'; readonly change: string } | undefined {
  if (headRefName.startsWith('automation/change/')) {
    const change = headRefName.slice('automation/change/'.length)
    return change === '' ? undefined : { kind: 'proposal', change }
  }
  if (headRefName.startsWith('automation/impl/')) {
    const change = headRefName.slice('automation/impl/'.length)
    return change === '' ? undefined : { kind: 'implementation', change }
  }
  return undefined
}

const COMMIT = /^[0-9a-f]{40}$/u
/** shortcut: one inactivity window; add a registry key when a repository needs another. */
const STALE_MS = 24 * 60 * 60 * 1000

function parseTime(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

/** The latest APPROVED owner review on the presented head after the presentation. */
export function acceptedMonitorApproval(input: {
  readonly reviews: readonly MonitorReview[]
  readonly presentation: PresentationRecord | undefined
  readonly ownerLogin: string
  readonly appLogin: string
}): MonitorReview | undefined {
  const presentation = input.presentation
  const owner = input.ownerLogin.trim()
  const app = input.appLogin.trim()
  if (presentation === undefined || owner === '' || app === '' || owner === app) return undefined
  if (!COMMIT.test(presentation.headSha)) return undefined
  const presentedAt = parseTime(presentation.presentedAt)
  let accepted: MonitorReview | undefined
  for (const review of input.reviews) {
    if (review.login === app) continue
    if (review.state !== 'APPROVED' || review.login !== owner) continue
    if (review.commitId !== presentation.headSha) continue
    if (parseTime(review.submittedAt) < presentedAt) continue
    if (accepted === undefined || review.id > accepted.id) accepted = review
  }
  return accepted
}

/** The ignored-review lines for one entry: app, foreign, stale-head, pre-presentation. */
export function ignoredReviewLines(input: {
  readonly reviews: readonly MonitorReview[]
  readonly presentation: PresentationRecord | undefined
  readonly ownerLogin: string
  readonly appLogin: string
}): string[] {
  const ignored: string[] = []
  for (const review of input.reviews) {
    if (review.login === input.appLogin) {
      ignored.push(`review ${String(review.id)} is the automation app's own and is ignored`)
      continue
    }
    if (review.login !== input.ownerLogin) {
      ignored.push(`review ${String(review.id)} is from a foreign account and is ignored`)
      continue
    }
    if (input.presentation !== undefined) {
      if (review.commitId !== input.presentation.headSha) {
        ignored.push(`review ${String(review.id)} approves another head and is ignored`)
        continue
      }
      if (parseTime(review.submittedAt) < parseTime(input.presentation.presentedAt)) {
        ignored.push(
          `review ${String(review.id)} was submitted before the presentation and is ignored`,
        )
      }
    }
  }
  return ignored
}

/** Whether every check is green; a queued or failed check is not. */
export function monitorChecksGreen(checks: readonly MonitorCheck[]): boolean {
  return checks.every(
    (check) =>
      check.status === 'completed' &&
      (check.conclusion === 'success' ||
        check.conclusion === 'neutral' ||
        check.conclusion === 'skipped'),
  )
}

interface RemarkRead {
  readonly at: number
  readonly reason: string
}

/** The newest owner remark — a changes-requested review or an owner comment. */
function latestRemark(
  entry: MonitorEntry,
  identity: MonitorSnapshot['identity'],
): RemarkRead | undefined {
  let newest: RemarkRead | undefined
  const consider = (at: number, reason: string): void => {
    if (Number.isNaN(at) || at <= 0) return
    if (newest === undefined || at > newest.at) newest = { at, reason }
  }
  for (const review of entry.reviews) {
    if (review.login !== identity.ownerLogin) continue
    if (review.state !== 'CHANGES_REQUESTED') continue
    // A changes-requested review on an earlier head still reworks the branch.
    consider(parseTime(review.submittedAt), 'changes-requested review')
  }
  for (const comment of entry.comments) {
    if (comment.login !== identity.ownerLogin) continue
    if (comment.login === identity.appLogin) continue
    consider(parseTime(comment.createdAt), 'owner comment')
  }
  return newest
}

function decideEntry(entry: MonitorEntry, input: MonitorSnapshot): MonitorDecision {
  const kind = pullRequestKind(entry.pullRequest.headRefName)
  const head = entry.pullRequest.headRefOid
  const ignored = ignoredReviewLines({
    reviews: entry.reviews,
    presentation: entry.presentation,
    ownerLogin: input.identity.ownerLogin,
    appLogin: input.identity.appLogin,
  })
  if (kind === undefined) {
    return {
      number: entry.pullRequest.number,
      kind: 'unknown',
      head,
      action: 'ignore',
      reasons: ['an unknown automation branch prefix never merges'],
      ignored,
    }
  }
  const base = { number: entry.pullRequest.number, kind: kind.kind, change: kind.change, head }
  const green = monitorChecksGreen(entry.checks)
  const presentation = entry.presentation
  const approval = acceptedMonitorApproval({
    reviews: entry.reviews,
    presentation,
    ownerLogin: input.identity.ownerLogin,
    appLogin: input.identity.appLogin,
  })
  const remark = latestRemark(entry, input.identity)
  const approvalAt = approval === undefined ? 0 : parseTime(approval.submittedAt)
  const remarkWins = remark !== undefined && remark.at > approvalAt

  if (presentation === undefined || presentation.headSha !== head) {
    // A new head invalidates the previous approval; the monitor presents it.
    return {
      ...base,
      action: 'present',
      reasons: [
        presentation === undefined
          ? 'no head has been presented to the owner yet'
          : 'the head moved after the previous presentation; a new review is required',
      ],
      ignored,
    }
  }
  // A remark after the archive commit unarchives; before the archive it updates.
  if (remarkWins) {
    if (kind.kind === 'implementation' && entry.monitor?.archive !== undefined) {
      return {
        ...base,
        action: 'unarchive',
        reasons: [`${remark.reason} after the archive commit cancels the pending merge`],
        ignored,
      }
    }
    return {
      ...base,
      action: 'update',
      reasons: [`${remark.reason} asks for a branch update before the approval path`],
      ignored,
    }
  }
  if (entry.pullRequest.mergeable === 'CONFLICTING') {
    return {
      ...base,
      action: 'update',
      reasons: ['the branch conflicts with its base and is updated by a base merge'],
      ignored,
    }
  }
  // A red check never merges; a repeated failure escalates once.
  if (!green) {
    const failures = entry.monitor?.failures ?? 0
    if (failures >= 2 && entry.monitor?.escalatedAt === undefined) {
      return {
        ...base,
        action: 'escalate',
        reasons: ['checks failed twice in a row; the owner is told once'],
        ignored,
      }
    }
    return {
      ...base,
      action: 'wait',
      reasons: ['a pull-request check is red or still running'],
      ignored,
    }
  }
  if (approval === undefined) {
    const presentedAt = parseTime(presentation.presentedAt)
    const stale = input.staleMs ?? STALE_MS
    const idle = input.now - presentedAt
    if (idle >= stale && entry.monitor?.escalatedAt === undefined) {
      return {
        ...base,
        action: 'escalate',
        reasons: [
          `the presented head has waited ${String(Math.round(idle / 3_600_000))}h without the owner's review`,
        ],
        ignored,
      }
    }
    return {
      ...base,
      action: 'wait',
      reasons: ['waiting for the owner APPROVED review on the presented head'],
      ignored,
    }
  }
  const processed = entry.monitor?.processedReviews?.includes(approval.id) === true
  if (kind.kind === 'proposal') {
    if (!processed) {
      return {
        ...base,
        action: 'approve',
        reasons: ['the owner approved the presented proposal head'],
        ignored,
      }
    }
    return {
      ...base,
      action: 'merge',
      reasons: ['the approved proposal head has green checks'],
      ignored,
    }
  }
  const archive = entry.monitor?.archive
  if (archive !== undefined) {
    if (archive.h2 !== head) {
      return {
        ...base,
        action: 'update',
        reasons: ['the head moved after the archive commit; the archive state is stale'],
        ignored,
      }
    }
    if (!processed || entry.approval?.commitSha !== head) {
      return {
        ...base,
        action: 'approve',
        reasons: ['the owner approved the archive commit; record the H2 approval'],
        ignored,
      }
    }
    return {
      ...base,
      action: 'merge',
      reasons: ['the owner approved the archive commit and its checks are green'],
      ignored,
    }
  }
  if (entry.receipt !== 'match') {
    if (!processed) {
      return {
        ...base,
        action: 'approve',
        reasons: [
          entry.receipt === 'missing'
            ? 'the owner approved the implementation head; the receipt signs the current plan'
            : 'the receipt signs another plan; the owner approval re-signs the presented plan',
        ],
        ignored,
      }
    }
    return {
      ...base,
      action: 'wait',
      reasons: [
        'the receipt does not match the current whole-spec PASS; the owner must approve the re-presented plan',
      ],
      ignored,
    }
  }
  if (!entry.integration) {
    return {
      ...base,
      action: 'wait',
      reasons: [
        'the implementation head needs a current integration review PASS before the archive',
      ],
      ignored,
    }
  }
  if (!processed || entry.approval?.commitSha !== head) {
    return {
      ...base,
      action: 'approve',
      reasons: ['the owner approved the implementation head; record H1 as the archive permission'],
      ignored,
    }
  }
  return {
    ...base,
    action: 'archive',
    reasons: [
      'H1 is approved, the receipt matches the current PASS, and the integration review passed',
    ],
    ignored,
  }
}

/** Plan the monitor decisions; pure over the read snapshot, so it can be tested. */
export function planMonitor(input: MonitorSnapshot): MonitorDecision[] {
  return input.entries
    .map((entry) => decideEntry(entry, input))
    .sort((left, right) => left.number - right.number)
}

// ---------------------------------------------------------------------------
// GitHub reads
// ---------------------------------------------------------------------------

export interface MonitorToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  readonly api: GithubApi
  readonly receipts: () => AutomationReceiptApi | undefined
  readonly reviews: () => ReviewStatusApi | undefined
  readonly readConfig?: (root: string) => BacklogConfig
  readonly now?: () => number
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

function fail(message: string): never {
  throw new Error(`backlog monitor: ${message}`)
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return fail(`${what} returned unreadable JSON`)
  }
}

async function repositoryOf(
  deps: MonitorToolDeps,
  root: string,
  token: string,
  config: BacklogConfig,
  signal?: AbortSignal,
): Promise<string> {
  if (config.repository !== undefined) return config.repository
  const view = await deps.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
    cwd: root,
    env: appTokenEnv(token),
    ...(signal === undefined ? {} : { signal }),
  })
  const name = view.exitCode === 0 ? parseJson(view.stdout, 'gh repo view') : undefined
  if (isRecord(name) && typeof name.nameWithOwner === 'string') return name.nameWithOwner
  return fail('the target repository could not be read; run backlog_admin preflight')
}

/** Read the app token's reviews for one pull request. */
async function readReviews(
  api: GithubApi,
  repository: string,
  token: string,
  pullRequest: number,
  signal?: AbortSignal,
): Promise<MonitorReview[]> {
  const response = await api.request<unknown>({
    method: 'GET',
    path: `/repos/${repository}/pulls/${String(pullRequest)}/reviews?per_page=100`,
    token,
    ...(signal === undefined ? {} : { signal }),
  })
  if (response.status !== 200 || !Array.isArray(response.data)) {
    fail(
      `the reviews of #${String(pullRequest)} could not be read (HTTP ${String(response.status)})`,
    )
  }
  const reviews: MonitorReview[] = []
  for (const entry of response.data) {
    if (!isRecord(entry)) continue
    const user = isRecord(entry.user) ? entry.user : {}
    if (
      typeof entry.id !== 'number' ||
      typeof user.login !== 'string' ||
      typeof entry.state !== 'string' ||
      typeof entry.commit_id !== 'string' ||
      typeof entry.submitted_at !== 'string'
    ) {
      continue
    }
    reviews.push({
      id: entry.id,
      login: user.login,
      state: entry.state,
      commitId: entry.commit_id,
      submittedAt: entry.submitted_at,
    })
  }
  return reviews
}

/** Read the issue comments of one pull request. */
async function readComments(
  api: GithubApi,
  repository: string,
  token: string,
  pullRequest: number,
  signal?: AbortSignal,
): Promise<MonitorComment[]> {
  const response = await api.request<unknown>({
    method: 'GET',
    path: `/repos/${repository}/issues/${String(pullRequest)}/comments?per_page=100`,
    token,
    ...(signal === undefined ? {} : { signal }),
  })
  if (response.status !== 200 || !Array.isArray(response.data)) {
    fail(
      `the comments of #${String(pullRequest)} could not be read (HTTP ${String(response.status)})`,
    )
  }
  const comments: MonitorComment[] = []
  for (const entry of response.data) {
    if (!isRecord(entry)) continue
    const user = isRecord(entry.user) ? entry.user : {}
    if (
      typeof entry.id !== 'number' ||
      typeof user.login !== 'string' ||
      typeof entry.created_at !== 'string'
    ) {
      continue
    }
    comments.push({ id: entry.id, login: user.login, createdAt: entry.created_at })
  }
  return comments
}

/** Read every check on one head. */
async function readChecks(
  api: GithubApi,
  repository: string,
  token: string,
  head: string,
  signal?: AbortSignal,
): Promise<MonitorCheck[]> {
  const response = await api.request<unknown>({
    method: 'GET',
    path: `/repos/${repository}/commits/${head}/check-runs?per_page=100`,
    token,
    ...(signal === undefined ? {} : { signal }),
  })
  if (
    response.status !== 200 ||
    !isRecord(response.data) ||
    !Array.isArray(response.data.check_runs)
  ) {
    fail(`the checks on ${head.slice(0, 12)} could not be read (HTTP ${String(response.status)})`)
  }
  const checks: MonitorCheck[] = []
  for (const entry of response.data.check_runs) {
    if (!isRecord(entry)) continue
    if (typeof entry.name !== 'string' || typeof entry.status !== 'string') continue
    checks.push({
      name: entry.name,
      status: entry.status,
      conclusion: typeof entry.conclusion === 'string' ? entry.conclusion : null,
    })
  }
  return checks
}

interface OpenPullRequest {
  readonly number: number
  readonly headRefName: string
  readonly headRefOid: string
  readonly baseRefName: string
  readonly mergeable: string | null
}

async function listOpenPullRequests(
  deps: MonitorToolDeps,
  root: string,
  token: string,
  signal?: AbortSignal,
): Promise<OpenPullRequest[]> {
  const listed = await deps.gh.run(
    'gh',
    [
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number,headRefName,headRefOid,baseRefName,mergeable',
    ],
    { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) },
  )
  if (listed.exitCode !== 0) {
    fail(`the open pull-request list could not be read: ${firstLine(listed.stderr)}`)
  }
  const parsed = parseJson(listed.stdout, 'gh pr list')
  if (!Array.isArray(parsed)) fail('gh pr list returned a non-array')
  const pullRequests: OpenPullRequest[] = []
  for (const entry of parsed) {
    if (!isRecord(entry)) continue
    if (
      typeof entry.number !== 'number' ||
      typeof entry.headRefName !== 'string' ||
      typeof entry.headRefOid !== 'string' ||
      typeof entry.baseRefName !== 'string'
    ) {
      continue
    }
    pullRequests.push({
      number: entry.number,
      headRefName: entry.headRefName,
      headRefOid: entry.headRefOid,
      baseRefName: entry.baseRefName,
      mergeable: typeof entry.mergeable === 'string' ? entry.mergeable : null,
    })
  }
  return pullRequests
}

/** The change's current integration PASS, from the workflows review status service. */
async function integrationPass(
  deps: MonitorToolDeps,
  root: string,
  change: string,
): Promise<boolean> {
  const reviews = deps.reviews()
  if (reviews?.integrationPass === undefined) return false
  return reviews.integrationPass(root, change)
}

async function readEntry(
  deps: MonitorToolDeps,
  root: string,
  repository: string,
  token: string,
  pullRequest: OpenPullRequest,
  signal?: AbortSignal,
): Promise<MonitorEntry> {
  const split = pullRequestKind(pullRequest.headRefName)
  const [reviews, comments, checks, presentation, approval, monitor] = await Promise.all([
    readReviews(deps.api, repository, token, pullRequest.number, signal),
    readComments(deps.api, repository, token, pullRequest.number, signal),
    readChecks(deps.api, repository, token, pullRequest.headRefOid, signal),
    readPresentation(root, pullRequest.number),
    readApproval(root, pullRequest.number),
    readMonitorRecord(root, pullRequest.number),
  ])
  let receipt: MonitorEntry['receipt'] = 'missing'
  let integration = false
  if (split !== undefined) {
    const receipts = deps.receipts()
    if (receipts !== undefined) {
      const verified = await receipts.verify({
        workspace: root,
        change: split.change,
        commit: pullRequest.headRefOid,
        ...(signal === undefined ? {} : { signal }),
      })
      receipt = verified.ok
        ? 'match'
        : verified.reason.includes('no valid host-signed receipt')
          ? 'missing'
          : 'mismatch'
    }
    integration = await integrationPass(deps, root, split.change)
  }
  return {
    pullRequest: {
      number: pullRequest.number,
      headRefName: pullRequest.headRefName,
      headRefOid: pullRequest.headRefOid,
      baseRefName: pullRequest.baseRefName,
      mergeable: pullRequest.mergeable,
    },
    reviews,
    comments,
    checks,
    ...(presentation === undefined ? {} : { presentation }),
    ...(approval === undefined ? {} : { approval }),
    ...(monitor === undefined ? {} : { monitor }),
    receipt,
    integration,
  }
}

async function identityOf(root: string): Promise<IdentityRecord> {
  const identity = await readIdentity(root)
  if (identity === undefined) {
    fail(
      'the app and owner identities are not recorded in this checkout; run backlog_admin with action "bootstrap" from the main checkout',
    )
  }
  return identity
}

/** The snapshot the pure planner reads, plus the data needed by the write actions. */
async function readSnapshot(
  deps: MonitorToolDeps,
  root: string,
  token: string,
  repository: string,
  signal?: AbortSignal,
): Promise<{ identity: IdentityRecord; entries: MonitorEntry[] }> {
  const identity = await identityOf(root)
  const pullRequests = await listOpenPullRequests(deps, root, token, signal)
  const entries: MonitorEntry[] = []
  for (const pullRequest of pullRequests) {
    entries.push(await readEntry(deps, root, repository, token, pullRequest, signal))
  }
  return { identity, entries }
}

// ---------------------------------------------------------------------------
// Host tool
// ---------------------------------------------------------------------------

function requireReceipts(deps: MonitorToolDeps): AutomationReceiptApi {
  const receipts = deps.receipts()
  if (receipts === undefined) {
    fail(
      'the workflows automation receipt service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
    )
  }
  return receipts
}

function pullRequestNumber(args: Record<string, unknown>): number {
  const value = args.pullRequest
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    fail('a positive pullRequest number is required')
  }
  return value
}

/**
 * The monitor tool: scan, present, approve, archive, merge, update, unarchive,
 * and escalate. Every GitHub read and write uses the app installation token;
 * the review facts come from the reads, never from the model arguments.
 */
export function buildMonitorTool(deps: MonitorToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  const now = deps.now ?? Date.now
  return {
    name: 'backlog_monitor',
    description:
      'Run the automation monitor steps. "scan" reads every open automation pull request and reports the planned action for each, including the ignored app/foreign/stale reviews; "present" posts and records the head the owner must review; "approve" records the owner\'s APPROVED review and signs the workflows receipt; "archive" prepares/commits the archive after the standard shell `openspec archive` command; "merge" merges only an owner-approved head with green checks; "update" resolves a remark or a conflict by a base merge with an ordinary push; "unarchive" restores the change after a late remark; "escalate" tells the owner once. It never force-pushes and never writes a review verdict.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'scan',
          'present',
          'approve',
          'archive',
          'merge',
          'update',
          'unarchive',
          'escalate',
          'commit-archive',
        ],
        description: 'Which monitor step to run.',
      },
      pullRequest: { type: 'integer', description: 'Pull-request number.' },
      runId: {
        type: 'string',
        description: 'The run that holds the checkout lock (update/archive).',
      },
      h1: { type: 'string', description: 'The owner-approved pre-archive head (archive commit).' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      if (!isRecord(args)) fail('arguments must be an object')
      const action = typeof args.action === 'string' ? args.action : ''
      const root = deps.resolveRoot(exec)
      const config = readConfig(root)
      const signal = exec.signal
      const token = await deps.token(root, signal)
      const repository = await repositoryOf(deps, root, token, config, signal)
      if (action === 'scan') {
        const { entries } = await readSnapshot(deps, root, token, repository, signal)
        // Two consecutive red observations are the repeated-failure escalation.
        for (const entry of entries) {
          const state = entry.monitor ?? {}
          if (!monitorChecksGreen(entry.checks) && state.escalatedAt === undefined) {
            await writeMonitorRecord(root, entry.pullRequest.number, {
              ...state,
              failures: (state.failures ?? 0) + 1,
            })
          }
        }
        const refreshed = await readSnapshot(deps, root, token, repository, signal)
        const decisions = planMonitor({
          entries: refreshed.entries,
          identity: {
            ownerLogin: refreshed.identity.ownerLogin,
            appLogin: refreshed.identity.appLogin,
          },
          now: now(),
        })
        return { repository, decisions }
      }
      const number = pullRequestNumber(args)
      const records = await readMonitorRecord(root, number)
      if (action === 'present') {
        const pullRequests = await listOpenPullRequests(deps, root, token, signal)
        const pullRequest = pullRequests.find((entry) => entry.number === number)
        if (pullRequest === undefined) fail(`pull request #${String(number)} is not open`)
        const response = await deps.api.request<{ id?: unknown }>({
          method: 'POST',
          path: `/repos/${repository}/issues/${String(number)}/comments`,
          token,
          body: {
            body: `The automation presented head ${pullRequest.headRefOid} for the owner's review. Approve this commit with the standard GitHub review.`,
          },
          ...(signal === undefined ? {} : { signal }),
        })
        if (response.status !== 201 || typeof response.data.id !== 'number') {
          fail(
            `the presentation comment on #${String(number)} could not be posted (HTTP ${String(response.status)})`,
          )
        }
        const record: PresentationRecord = {
          headSha: pullRequest.headRefOid,
          presentedAt: new Date(now()).toISOString(),
          commentId: response.data.id,
        }
        await writePresentation(root, number, record)
        return { presented: record }
      }
      if (action === 'approve') {
        const pullRequests = await listOpenPullRequests(deps, root, token, signal)
        const pullRequest = pullRequests.find((entry) => entry.number === number)
        if (pullRequest === undefined) fail(`pull request #${String(number)} is not open`)
        const split = pullRequestKind(pullRequest.headRefName)
        if (split === undefined)
          fail(`pull request #${String(number)} has an unknown automation branch prefix`)
        const [reviews, checks, presentation] = await Promise.all([
          readReviews(deps.api, repository, token, number, signal),
          readChecks(deps.api, repository, token, pullRequest.headRefOid, signal),
          readPresentation(root, number),
        ])
        const identity = await identityOf(root)
        const accepted = acceptedMonitorApproval({
          reviews,
          presentation,
          ownerLogin: identity.ownerLogin,
          appLogin: identity.appLogin,
        })
        if (accepted === undefined) {
          return {
            ok: false,
            reason:
              'no APPROVED review by the repository owner on the presented head after its presentation; nothing was recorded',
          }
        }
        // The archive commit (H2) is approved as the merge permission only: the
        // receipt was checked before the archive and the plan no longer sits at
        // the active change directory, so H2 never re-signs a plan digest.
        const archive = records?.archive
        if (split.kind === 'implementation' && archive?.h2 === pullRequest.headRefOid) {
          await writeApproval(root, number, {
            reviewId: accepted.id,
            commitSha: pullRequest.headRefOid,
            approvedAt: accepted.submittedAt,
          })
          await writeMonitorRecord(root, number, {
            ...records,
            processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
          })
          return { ok: true, reviewId: accepted.id }
        }
        // The head may be a pull-request branch this checkout has not fetched.
        const fetched = await deps.git.run(
          'git',
          ['fetch', '--quiet', 'origin', pullRequest.headRefName],
          { cwd: root, env: pushEnvironment(token), ...(signal === undefined ? {} : { signal }) },
        )
        if (fetched.exitCode !== 0) {
          fail(`the pull-request head could not be fetched: ${firstLine(fetched.stderr)}`)
        }
        // A current receipt for this head needs no second signing; a re-planned
        // head signs the plan the owner just approved.
        const verified = await requireReceipts(deps).verify({
          workspace: root,
          change: split.change,
          commit: pullRequest.headRefOid,
          ...(signal === undefined ? {} : { signal }),
        })
        const issued = verified.ok
          ? { ok: true as const, digest: verified.digest }
          : await requireReceipts(deps).issue({
              workspace: root,
              change: split.change,
              presentation: {
                headSha: pullRequest.headRefOid,
                presentedAt: presentation?.presentedAt ?? '',
              },
              reviews,
              checks,
              ownerLogin: identity.ownerLogin,
              appLogin: identity.appLogin,
              ...(signal === undefined ? {} : { signal }),
            })
        if (!issued.ok) return issued
        await writeApproval(root, number, {
          reviewId: accepted.id,
          commitSha: pullRequest.headRefOid,
          approvedAt: accepted.submittedAt,
        })
        await writeMonitorRecord(root, number, {
          ...records,
          processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
        })
        return { ok: true, digest: issued.digest, reviewId: accepted.id }
      }
      if (action === 'escalate') {
        if (records?.escalatedAt !== undefined) {
          return { escalated: false, reason: 'this pull request was already escalated once' }
        }
        const response = await deps.api.request<{ id?: unknown }>({
          method: 'POST',
          path: `/repos/${repository}/issues/${String(number)}/comments`,
          token,
          body: {
            body: `The automation escalated pull request #${String(number)} once: it is stalled or its checks failed twice. The owner action is a review or a new instruction.`,
          },
          ...(signal === undefined ? {} : { signal }),
        })
        if (response.status !== 201) {
          fail(
            `the escalation comment on #${String(number)} could not be posted (HTTP ${String(response.status)})`,
          )
        }
        await writeMonitorRecord(root, number, {
          ...records,
          escalatedAt: new Date(now()).toISOString(),
        })
        return { escalated: true }
      }
      const pullRequests = await listOpenPullRequests(deps, root, token, signal)
      const pullRequest = pullRequests.find((entry) => entry.number === number)
      if (pullRequest === undefined) fail(`pull request #${String(number)} is not open`)
      const split = pullRequestKind(pullRequest.headRefName)
      if (action === 'merge') {
        if (split === undefined) {
          return { ok: false, reason: 'an unknown automation branch prefix never merges' }
        }
        const checks = await readChecks(deps.api, repository, token, pullRequest.headRefOid, signal)
        if (!monitorChecksGreen(checks)) {
          return {
            ok: false,
            reason: 'a pull-request check is red or still running; nothing was merged',
          }
        }
        const approval = await readApproval(root, number)
        const presentation = await readPresentation(root, number)
        if (approval === undefined || approval.commitSha !== pullRequest.headRefOid) {
          return { ok: false, reason: 'the owner has not approved this head; nothing was merged' }
        }
        if (presentation === undefined || presentation.headSha !== pullRequest.headRefOid) {
          return {
            ok: false,
            reason: 'this head was not presented to the owner; nothing was merged',
          }
        }
        if (split.kind === 'implementation') {
          const archive = records?.archive
          if (archive === undefined || archive.h2 !== pullRequest.headRefOid) {
            return {
              ok: false,
              reason:
                'the archive commit is missing or is not the approved head; the merge waits for its own approval',
            }
          }
        }
        const merged = await deps.gh.run('gh', ['pr', 'merge', String(number), '--merge'], {
          cwd: root,
          env: appTokenEnv(token),
          ...(signal === undefined ? {} : { signal }),
        })
        if (merged.exitCode !== 0) {
          fail(`pull request #${String(number)} could not be merged: ${firstLine(merged.stderr)}`)
        }
        return { ok: true, merged: number }
      }
      if (action === 'update') {
        if (split === undefined) {
          return { ok: false, reason: 'an unknown automation branch prefix is never updated' }
        }
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        const lock = await readCheckoutLock(root)
        if (runId === '' || lock === undefined || lock.runId !== runId || lock.expiresAt <= now()) {
          return {
            ok: false,
            reason:
              'acquire the checkout lock with backlog_lock for this run before updating the branch; no live lock was found',
          }
        }
        const branch = pullRequest.headRefName
        const switched = await deps.git.run('git', ['switch', branch], { cwd: root })
        if (switched.exitCode !== 0) {
          fail(`the pull-request branch could not be checked out: ${firstLine(switched.stderr)}`)
        }
        const merged = await deps.git.run(
          'git',
          ['merge', '--no-ff', `origin/${pullRequest.baseRefName}`],
          { cwd: root },
        )
        if (merged.exitCode !== 0) {
          await deps.git.run('git', ['merge', '--abort'], { cwd: root })
          return {
            ok: false,
            conflict: true,
            reason:
              'the base merge conflicts; the branch was aborted and is unchanged, so the owner must be escalated instead of force-pushed',
          }
        }
        const pushed = await deps.git.run(
          'git',
          ['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`],
          { cwd: root, env: pushEnvironment(token) },
        )
        if (pushed.exitCode !== 0) {
          return {
            ok: false,
            reason: `the updated branch could not be pushed: ${firstLine(pushed.stderr)}`,
          }
        }
        const head = await deps.git.run('git', ['rev-parse', 'HEAD'], { cwd: root })
        return {
          ok: true,
          head: head.stdout.trim(),
          revalidate: { change: split.change, definition: 'integration-review' },
        }
      }
      if (action === 'unarchive' || action === 'archive' || action === 'commit-archive') {
        if (split === undefined) {
          return { ok: false, reason: 'an unknown automation branch prefix never archives' }
        }
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          return {
            ok: false,
            reason: 'acquire the checkout lock and pass its runId before the archive work',
          }
        }
        const io = {
          root,
          change: split.change,
          pullRequest: number,
          git: deps.git,
          receipts: requireReceipts(deps),
          runId,
          token,
          ...(signal === undefined ? {} : { signal }),
        }
        if (action === 'unarchive') return unarchiveChange(io)
        const h1 = typeof args.h1 === 'string' ? args.h1 : ''
        if (action === 'commit-archive') return commitArchive({ ...io, h1 })
        if (!COMMIT.test(h1)) {
          return { ok: false, reason: 'archive needs the owner-approved h1 commit' }
        }
        return prepareArchive(io)
      }
      throw new Error(
        'backlog monitor: action must be scan, present, approve, archive, commit-archive, merge, update, unarchive, or escalate',
      )
    },
  }
}
