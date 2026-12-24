import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import { DEFAULT_CLAIM_TTL_MS, renewClaim } from './claim.js'
import {
  type CommandRunner,
  commandInvocation,
  RELEASE_TIMEOUT_MS,
  withTimeout,
} from './command.js'
import { type BacklogConfig, readBacklogConfig } from './config.js'
import { appTokenEnv, type GithubAccount, isAppAccount, isAppLogin } from './github.js'
import {
  deliverPublishedChange,
  ISSUE_SESSION_SERVICE_UNAVAILABLE,
  type IssueSessionApi,
} from './issue-delivery.js'
import {
  CLOSING_KEYWORD,
  githubHttpsUrl,
  type IssueDiscussionComment,
  readIssueDiscussion,
} from './proposal.js'
import {
  attributedIssues,
  planReleaseWindow,
  type ReleaseBaseline,
  type ReleaseBump,
  type ReleaseClassification,
} from './release.js'
import { markdownProseLines } from './release-markdown.js'
import type { ScheduleApi } from './schedule.js'
import {
  type ArchiveRecord,
  appendJournalEntry,
  type ClaimRecord,
  consumeReviewEvidence,
  type JournalEntry,
  type JournalValue,
  listClaimRecords,
  listIssueBindings,
  type MonitorRecord,
  type PresentationRecord,
  readApproval,
  readClaimRecord,
  readIdentity,
  readJournal,
  readMonitorRecord,
  readPresentation,
  readTaskBinding,
  reconcileExpiration,
  stateDirectory,
  verifyCheckoutLock,
  writeJsonFile,
  writeMonitorRecord,
} from './state.js'

/**
 * The implementation job and the archive path it shares with the monitor. The
 * selection reads the fetched remote target branch's exact tree, composes the
 * capped batch, dispatches the lane worktrees and review starts, opens the one
 * app-authored implementation pull request, and runs the release planning. The
 * archive commit is made here after the agent session ran the standard
 * `openspec archive` shell command through the workflows gate.
 */

/** The implementation target branch. The proposal job uses the same base. */
export const TARGET_BRANCH = 'main'

/** The implementation branch prefix. */
export const IMPLEMENTATION_PREFIX = 'automation/impl/'

/** The release pull-request branch prefix. */
export const RELEASE_PREFIX = 'automation/release/'

/**
 * shortcut: one configured cap covers changes, and the lane cap is fixed here;
 * add a `lanes` registry key when a repository needs another lane bound.
 */
export const LANE_CAP = 4

const CHANGE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const COMMIT = /^[0-9a-f]{40}$/u
const PR_LIST_LIMIT = 1000

/** The assignment-aware status request the workflows engine accepts. */
export interface AssignmentReviewRequest {
  readonly change: string
  readonly worktree?: string
  readonly startingRevision?: string
  readonly kind: 'whole-spec' | 'section' | 'task' | 'integration'
  readonly sectionKey?: string
  readonly headingOrdinal?: number
  readonly taskId?: string
  readonly assignedTaskIds?: readonly string[]
  readonly runId?: string
  readonly reviewedInputsDigest?: string
}

/** The read-only assignment status returned by the workflows engine. */
export interface AssignmentReviewStatus {
  readonly status:
    | 'current-pass'
    | 'current-findings'
    | 'current-error'
    | 'pending'
    | 'missing'
    | 'stale'
  readonly current: boolean
  readonly checkedTaskIds?: readonly string[]
  readonly runId?: string
  readonly reason: string
}

/** The review-status service the workflows engine provides. */
export interface ReviewStatusApi {
  summaries(
    workspace: string,
    changes: readonly string[],
  ): Promise<Readonly<Record<string, unknown>>>
  /** The current integration-review PASS the archive needs; read-only. */
  integrationPass?(workspace: string, change: string): Promise<boolean>
  /** The shared readiness and durable merge state from the workflows service. */
  integrationStatus?(
    workspace: string,
    change: string,
  ): Promise<{
    readonly readiness: {
      readonly ready: boolean
      readonly state: string
      readonly detail: string
      readonly remedy: string
    }
    readonly state: 'ready' | 'review-required'
    readonly conflictAt?: { readonly baseHead: string; readonly branchHead: string }
  }>
  /**
   * The current task-review verdict of the requested tasks.md sections in one
   * workspace. A unit that never settled has no entry.
   */
  sectionVerdicts?(
    workspace: string,
    change: string,
    sections: readonly string[],
  ): Promise<Readonly<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>>
  /** Assignment-aware status bound to the dispatch worktree, revision, section and tasks. */
  assignmentStatus?(
    workspace: string,
    request: AssignmentReviewRequest,
  ): Promise<AssignmentReviewStatus>
}

/** The workflows merge gate service consumed without importing its runtime. */
export interface MergeGateApi {
  authorize(input: {
    readonly workspace: string
    readonly change: string
    readonly branch: string
    readonly base: string
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>
  baseUpdate(input: {
    readonly workspace: string
    readonly change: string
    readonly branch: string
    readonly base: string
    readonly signal?: AbortSignal
  }): Promise<
    | { readonly ok: true; readonly head: string; readonly transition: 'no-op' | 'updated' }
    | {
        readonly ok: false
        readonly reason: string
        readonly conflict?: { readonly baseHead: string; readonly branchHead: string }
      }
  >
}

/** The read-only receipt check and the signing action the workflows Host provides. */
export interface AutomationReceiptApi {
  verify(input: {
    readonly workspace: string
    readonly change: string
    readonly digest?: string
    readonly commit: string
    readonly signal?: AbortSignal
  }): Promise<
    | { readonly ok: true; readonly digest: string; readonly kind: string }
    | { readonly ok: false; readonly reason: string }
  >
  planDigest(input: {
    readonly workspace: string
    readonly change: string
    readonly commit: string
    readonly signal?: AbortSignal
  }): Promise<string | undefined>
  /** The owner-review signing action; the monitor never supplies review facts. */
  issue(input: {
    readonly workspace: string
    readonly change: string
    readonly presentation: { readonly headSha: string; readonly presentedAt: string }
    readonly reviews: readonly {
      readonly id: number | string
      readonly login: string
      readonly state: string
      readonly commitId: string
      readonly submittedAt: string
    }[]
    readonly checks: readonly {
      readonly name: string
      readonly status: string
      readonly conclusion: string | null
    }[]
    readonly ownerLogin: string
    readonly appLogin: string
    readonly signal?: AbortSignal
  }): Promise<
    | { readonly ok: true; readonly digest: string; readonly kind: string }
    | { readonly ok: false; readonly reason: string }
  >
}

function fail(message: string): never {
  throw new Error(`backlog implementation: ${message}`)
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

/** The live time source every safe-point check reads; never a pinned number. */
type Clock = () => number

/** The job that makes every publication this file records. */
const PUBLICATION_JOB = 'implementation'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function valueKind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** The incompatible integrationPass response, or undefined when it is a boolean. */
export function integrationPassContractError(value: unknown): string | undefined {
  return typeof value === 'boolean'
    ? undefined
    : `expected a boolean readiness acknowledgement, got ${valueKind(value)}`
}

/** The incompatible integrationStatus response shape, or undefined when it is coherent. */
export function integrationStatusContractError(value: unknown): string | undefined {
  if (!isRecord(value)) return `expected an object, got ${valueKind(value)}`
  const readiness = value['readiness']
  if (!isRecord(readiness)) return 'readiness must be an object'
  if (typeof readiness['ready'] !== 'boolean') return 'readiness.ready must be a boolean'
  const readinessState = readiness['state']
  if (
    readinessState !== 'ready' &&
    readinessState !== 'incomplete' &&
    readinessState !== 'unverifiable'
  ) {
    return 'readiness.state must be "ready", "incomplete", or "unverifiable"'
  }
  if (typeof readiness['detail'] !== 'string') return 'readiness.detail must be a string'
  if (typeof readiness['remedy'] !== 'string') return 'readiness.remedy must be a string'
  if (readiness['ready'] === true && readinessState !== 'ready') {
    return 'readiness.ready is true only when readiness.state is "ready"'
  }
  if (value['state'] !== 'ready' && value['state'] !== 'review-required') {
    return 'state must be "ready" or "review-required"'
  }
  const conflict = value['conflictAt']
  if (conflict !== undefined) {
    if (
      !isRecord(conflict) ||
      typeof conflict['baseHead'] !== 'string' ||
      typeof conflict['branchHead'] !== 'string' ||
      !COMMIT.test(conflict['baseHead']) ||
      !COMMIT.test(conflict['branchHead'])
    ) {
      return 'conflictAt must name two 40-hex commit ids'
    }
  }
  return undefined
}

/** The incompatible merge-authorization response shape, or undefined when coherent. */
export function mergeAuthorizationContractError(value: unknown): string | undefined {
  if (!isRecord(value)) return `expected an object, got ${valueKind(value)}`
  if (value['ok'] === true) return undefined
  if (value['ok'] === false) {
    return typeof value['reason'] === 'string' && value['reason'].trim() !== ''
      ? undefined
      : 'denial reason must be a non-empty string'
  }
  return 'ok must be a boolean'
}

/** The incompatible merge-gate base-update response shape, or undefined when coherent. */
export function mergeBaseUpdateContractError(value: unknown): string | undefined {
  if (!isRecord(value)) return `expected an object, got ${valueKind(value)}`
  if (value['ok'] === true) {
    if (typeof value['head'] !== 'string' || !COMMIT.test(value['head'])) {
      return 'head must be a 40-hex commit id'
    }
    if (value['transition'] !== 'no-op' && value['transition'] !== 'updated') {
      return 'transition must be "no-op" or "updated"'
    }
    return undefined
  }
  if (value['ok'] === false) {
    if (typeof value['reason'] !== 'string' || value['reason'].trim() === '') {
      return 'denial reason must be a non-empty string'
    }
    const conflict = value['conflict']
    if (conflict === undefined) return undefined
    if (
      !isRecord(conflict) ||
      typeof conflict['baseHead'] !== 'string' ||
      typeof conflict['branchHead'] !== 'string' ||
      !COMMIT.test(conflict['baseHead']) ||
      !COMMIT.test(conflict['branchHead'])
    ) {
      return 'conflict must name baseHead and branchHead as 40-hex commit ids'
    }
    return undefined
  }
  return 'ok must be a boolean'
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return fail(`${what} returned unreadable JSON`)
  }
}

function repositoryPath(path: string): string {
  return `openspec/changes/${path}`
}

/** Read one small JSON record this module owns; an absent file is not an error. */
async function readStateJson<T>(file: string): Promise<T | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  return parseJson(text, file) as T
}

/** One pull-request review as GitHub reports it: the CLI may report a string id. */
export interface OwnerReview {
  readonly id: number | string
  /** The GraphQL review node id when GitHub reports the REST numeric id as `id`. */
  readonly nodeId?: string
  readonly login: string
  readonly state: string
  readonly commitId: string
  readonly submittedAt: string
  readonly body?: string
}

function reviewTime(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

/**
 * The standing owner APPROVED review on the presented head: the owner (never
 * the app) approved the presented commit after its presentation. The monitor
 * decision and the archive authority share this one filter; the archive stage
 * additionally refuses a later changes-requested review.
 */
export function ownerApprovalOnHead(input: {
  readonly reviews: readonly OwnerReview[]
  readonly presentation: PresentationRecord | undefined
  readonly ownerLogin: string
  readonly appLogin: string
}): OwnerReview | undefined {
  const presentation = input.presentation
  const owner = input.ownerLogin.trim()
  const app = input.appLogin.trim()
  if (presentation === undefined || owner === '' || app === '' || owner === app) {
    return undefined
  }
  if (!COMMIT.test(presentation.headSha)) return undefined
  const presentedAt = reviewTime(presentation.presentedAt)
  const authStates = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'])
  const ownerReviews = input.reviews
    .map((review, index) => ({ review, index, at: reviewTime(review.submittedAt) }))
    .filter(({ review, at }) => at > 0 && review.login === owner && !isAppLogin(review.login, app))
  const onHead = ownerReviews
    .filter(
      ({ review }) =>
        review.commitId === presentation.headSha &&
        authStates.has(review.state) &&
        reviewTime(review.submittedAt) > presentedAt,
    )
    .sort((left, right) => left.at - right.at || left.index - right.index)
  const latest = onHead[onHead.length - 1]
  if (latest === undefined || latest.review.state !== 'APPROVED') return undefined
  if (
    ownerReviews.some(({ review, at }) => review.state === 'CHANGES_REQUESTED' && at >= latest.at)
  ) {
    return undefined
  }
  return latest.review
}

/** One file of a change read from the target tree. */
export interface TreeChange {
  readonly change: string
  /** Change-relative slash paths to their text. */
  readonly files: ReadonlyMap<string, string>
  readonly created?: string
  readonly capabilities: readonly string[]
  readonly packages: readonly string[]
  /** tasks.md level-2 sections with at least one unchecked task. */
  readonly lanes: readonly string[]
  readonly complete: boolean
  readonly unchecked: boolean
}

/** Read one commit's change directories without touching the working copy. */
export async function readTargetTree(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly branch?: string
  readonly signal?: AbortSignal
}): Promise<{ readonly sha: string; readonly changes: ReadonlyMap<string, TreeChange> }> {
  const branch = input.branch ?? TARGET_BRANCH
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const fetched = await input.git.run('git', ['fetch', '--quiet', 'origin', branch], options)
  if (fetched.exitCode !== 0) {
    fail(`the target branch could not be fetched: ${firstLine(fetched.stderr)}`)
  }
  const resolved = await input.git.run('git', ['rev-parse', `origin/${branch}`], options)
  const sha = resolved.stdout.trim()
  if (resolved.exitCode !== 0 || !COMMIT.test(sha)) {
    fail(`the fetched target branch has no readable commit: ${firstLine(resolved.stderr)}`)
  }
  const listed = await input.git.run(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'openspec/changes'],
    options,
  )
  if (listed.exitCode !== 0) {
    fail(`the target change tree could not be listed: ${firstLine(listed.stderr)}`)
  }
  const paths = listed.stdout
    .split('\0')
    // The archive is every retired change; the bound counts the active tree only.
    .filter((path) => path !== '' && !path.startsWith('openspec/changes/archive/'))
  const byChange = new Map<string, Map<string, string>>()
  for (const path of paths) {
    const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(path)
    const name = match?.[1]
    const relativePath = match?.[2]
    if (name === undefined || relativePath === undefined) continue
    if (!CHANGE_NAME.test(name)) continue
    if (!byChange.has(name)) byChange.set(name, new Map())
    const files = byChange.get(name)
    if (files === undefined) continue
    const shown = await input.git.run('git', ['show', `${sha}:${path}`], options)
    if (shown.exitCode !== 0) {
      fail(`a target-branch change file could not be read: ${firstLine(shown.stderr)}`)
    }
    files.set(relativePath, shown.stdout)
  }
  const changes = new Map<string, TreeChange>()
  for (const [change, files] of byChange) {
    changes.set(change, describeChange(change, files))
  }
  return { sha, changes }
}

function createdDate(files: ReadonlyMap<string, string>): string | undefined {
  const metadata = files.get('.openspec.yaml') ?? ''
  const match = /^created:\s*(\d{4}-\d{2}-\d{2})\s*$/mu.exec(metadata)
  return match?.[1]
}

/** The tasks.md sections with unchecked work; a section is one lane. */
function lanesOf(markdown: string | undefined): string[] {
  if (markdown === undefined) return []
  const lanes: string[] = []
  let current: string | undefined
  let unchecked = false
  const flush = (): void => {
    if (current !== undefined && unchecked) lanes.push(current)
    current = undefined
    unchecked = false
  }
  for (const line of markdown.split(/\r?\n/u)) {
    const heading = /^##\s+(.+?)\s*$/u.exec(line)
    if (heading?.[1] !== undefined) {
      flush()
      current = heading[1]
      continue
    }
    if (/^\s*[-*+]\s*\[ \]/u.test(line)) unchecked = true
  }
  flush()
  return lanes
}

/** The checked task numbers of a plan; the coverage a review result must name. */
function checkedTaskIds(markdown: string): string[] {
  const ids: string[] = []
  for (const match of markdown.matchAll(
    /^[ \t]*[-*+][ \t]+\[[xX]\][ \t]+(\d+(?:\.\d+)*)[ \t]+\S/gmu,
  )) {
    const id = match[1]
    if (id !== undefined) ids.push(id)
  }
  return ids
}

function describeChange(change: string, files: ReadonlyMap<string, string>): TreeChange {
  const all = [...files.values()].join('\n')
  const capabilities = [...files.keys()].flatMap((path) => {
    const match = /^specs\/([^/]+)\/spec\.md$/u.exec(path)
    return match?.[1] === undefined ? [] : [match[1]]
  })
  const packages = [
    ...new Set(
      [...all.matchAll(/\bpackages\/([A-Za-z0-9._-]+)/gu)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      ),
    ),
  ]
  const tasks = files.get('tasks.md')
  const metadata = files.get('.openspec.yaml') ?? ''
  const specLess = /^skip_specs:\s*true\s*$/mu.test(metadata) || capabilities.length > 0
  const created = createdDate(files)
  const complete =
    files.has('proposal.md') &&
    files.has('design.md') &&
    tasks !== undefined &&
    specLess &&
    created !== undefined
  const unchecked = tasks !== undefined && /^\s*[-*+]\s*\[ \]/mu.test(tasks)
  return {
    change,
    files,
    ...(created === undefined ? {} : { created }),
    capabilities,
    packages,
    lanes: lanesOf(tasks),
    complete,
    unchecked,
  }
}

/** One change eligible for implementation this tick. */
export interface ImplementationCandidate {
  readonly change: string
  readonly created: string
  readonly digest: string
  readonly capabilities: readonly string[]
  readonly packages: readonly string[]
  readonly lanes: readonly string[]
}

export type ImplementationSkipReason =
  | 'incomplete plan'
  | 'no unchecked tasks'
  | 'strict validation'
  | 'receipt'
  | 'open implementation pull request'
  | 'pending publication'
  | 'live claim'
  | 'label-driven wait'

export interface ImplementationSkipped {
  readonly change: string
  readonly reason: ImplementationSkipReason
  readonly detail?: string
}

export interface ImplementationSelection {
  readonly targetBranch: string
  readonly sha: string
  readonly candidates: readonly ImplementationCandidate[]
  readonly skipped: readonly ImplementationSkipped[]
}

export interface SelectionInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly openspec: CommandRunner
  readonly token: string
  readonly receipts: AutomationReceiptApi
  /** The run that holds the checkout lock; selection switches the checkout. */
  readonly runId: string
  readonly now?: number
  /** The live clock the lock re-verification reads; never the pinned `now`. */
  readonly clock?: Clock
  readonly signal?: AbortSignal
}

/** The journal identity of one run's selection of a change at a revision. */
function selectionKey(runId: string, change: string, sha: string): string {
  return `${runId}/${change}/${sha}`
}

/** One open pull-request inventory entry the selection and direct entry reconcile. */
interface OpenPullRequestEntry {
  readonly number: number
  readonly headRefName: string
  readonly body: string
  readonly author?: {
    readonly login?: unknown
    readonly id?: unknown
    readonly type?: unknown
    readonly is_bot?: unknown
  }
}

/**
 * Read every open pull request in complete pages. A list that cannot be read
 * completely or reaches the page bound is never treated as an empty inventory.
 */
async function listOpenPullRequests(input: {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly signal?: AbortSignal
}): Promise<OpenPullRequestEntry[]> {
  const listed = await input.gh.run(
    'gh',
    [
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      String(PR_LIST_LIMIT),
      '--json',
      'number,headRefName,body,author',
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (listed.exitCode !== 0) {
    fail(`the open pull-request list could not be read: ${firstLine(listed.stderr)}`)
  }
  const parsed = parseJson(listed.stdout, 'gh pr list')
  if (!Array.isArray(parsed)) {
    fail('the open pull-request list is incomplete: gh pr list returned no array')
  }
  if (parsed.length >= PR_LIST_LIMIT) {
    fail(
      `the open pull-request inventory reached ${String(PR_LIST_LIMIT)} entries and may be truncated; nothing was selected`,
    )
  }
  const entries: OpenPullRequestEntry[] = []
  for (const entry of parsed) {
    if (!isRecord(entry) || typeof entry.headRefName !== 'string') continue
    if (typeof entry.number !== 'number' || !Number.isSafeInteger(entry.number)) continue
    const author = isRecord(entry.author) ? entry.author : undefined
    entries.push({
      number: entry.number,
      headRefName: entry.headRefName,
      body: typeof entry.body === 'string' ? entry.body : '',
      ...(author === undefined
        ? {}
        : {
            author: {
              ...(typeof author.login === 'string' ? { login: author.login } : {}),
              ...(author.id === undefined ? {} : { id: author.id }),
              ...(author.type === undefined ? {} : { type: author.type }),
              ...(author.is_bot === undefined ? {} : { is_bot: author.is_bot }),
            },
          }),
    })
  }
  return entries
}

/** Whether a publication intent for this change still has no settled outcome. */
function unsettledPublication(
  entries: readonly JournalEntry[],
  change: string,
): JournalEntry | undefined {
  const settled = (entry: JournalEntry): boolean =>
    entries.some(
      (other) =>
        other !== entry &&
        other.kind === 'publication' &&
        other.key === entry.key &&
        (other.owner?.job ?? '') === (entry.owner?.job ?? '') &&
        (other.owner?.runId ?? other.runId ?? '') === (entry.owner?.runId ?? entry.runId ?? '') &&
        (other.attempt ?? '') === (entry.attempt ?? '') &&
        (other.phase === 'confirmed' || other.phase === 'published' || other.phase === 'refused'),
    )
  return entries.find(
    (entry) =>
      entry.kind === 'publication' &&
      entry.phase === 'attempted' &&
      (entry.change === change ||
        entry.key === `implementation-pr/${change}` ||
        entry.key === `implementation-branch/${change}`) &&
      !settled(entry),
  )
}

/** The open implementation pull request of each change. */
async function openImplementationPullRequests(input: SelectionInput): Promise<Map<string, number>> {
  const parsed = await listOpenPullRequests(input)
  const open = new Map<string, number>()
  const identity = await readIdentity(input.root)
  for (const entry of parsed) {
    if (!entry.headRefName.startsWith(IMPLEMENTATION_PREFIX)) continue
    if (identity !== undefined && entry.author !== undefined) {
      const app =
        identity.appAccountId === undefined
          ? identity.appLogin
          : { login: identity.appLogin, id: identity.appAccountId }
      if (!isAppAccount(entry.author, app)) continue
    }
    const change = entry.headRefName.slice(IMPLEMENTATION_PREFIX.length)
    if (change !== '') open.set(change, entry.number)
  }
  return open
}

function liveClaim(records: readonly ClaimRecord[], now: number): Map<string, ClaimRecord> {
  const live = new Map<string, ClaimRecord>()
  for (const record of records) {
    if (record.expiresAt > now) live.set(record.change, record)
  }
  return live
}

/**
 * Select the changes one implementation tick may start. Selection is made from
 * the fetched remote target branch's exact tree, so a local branch behind the
 * remote cannot hide a merged plan; every skipped change is reported.
 */
export async function selectEligibleChanges(
  input: SelectionInput,
): Promise<ImplementationSelection> {
  const now = input.now ?? Date.now()
  // The lock is this run's authority over HEAD: a lost or foreign lock refuses
  // before the fetched tree is read, and it is re-verified before the switch.
  const refused = await checkoutRefusal({
    root: input.root,
    runId: input.runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'selection',
    clock: input.clock,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (refused !== undefined) fail(refused)
  // The owner's main checkout is never a job workspace: a selection that
  // switched HEAD there would write in the checkout the design forbids.
  await requireTaskBinding(input.root)
  const { sha, changes } = await readTargetTree({
    root: input.root,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  // The remote tree is the authority; checkout it so strict validation reads
  // exactly the selected revision and no stale local branch can disagree.
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  // The lock can expire or be taken while the tree is read: verify it again
  // immediately before the switch that moves HEAD.
  const beforeSwitch = await checkoutRefusal({
    root: input.root,
    runId: input.runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'selection switch',
    clock: input.clock,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (beforeSwitch !== undefined) fail(beforeSwitch)
  const switched = await input.git.run('git', ['switch', '--detach', sha], options)
  if (switched.exitCode !== 0) {
    fail(`the selected target revision could not be checked out: ${firstLine(switched.stderr)}`)
  }
  const [openPullRequests, claimRecords] = await Promise.all([
    openImplementationPullRequests(input),
    listClaimRecords(input.root),
  ])
  const issueBindings = await listIssueBindings(input.root)
  const journalEntries = (await readJournal(input.root))?.entries ?? []
  const claims = liveClaim(claimRecords, now)
  const candidates: ImplementationCandidate[] = []
  const skipped: ImplementationSkipped[] = []
  for (const [change, tree] of [...changes].sort(([left], [right]) => left.localeCompare(right))) {
    if (!tree.complete) {
      skipped.push({ change, reason: 'incomplete plan' })
      continue
    }
    if (!tree.unchecked) {
      skipped.push({ change, reason: 'no unchecked tasks' })
      continue
    }
    const pullRequest = openPullRequests.get(change)
    if (pullRequest !== undefined) {
      skipped.push({
        change,
        reason: 'open implementation pull request',
        detail: `#${String(pullRequest)}`,
      })
      continue
    }
    const pendingPublication = unsettledPublication(journalEntries, change)
    if (pendingPublication !== undefined) {
      skipped.push({
        change,
        reason: 'pending publication',
        detail: `${pendingPublication.key} (${pendingPublication.phase})`,
      })
      continue
    }
    const claim = claims.get(change)
    if (claim !== undefined) {
      skipped.push({
        change,
        reason: 'live claim',
        detail: `${claim.runId} until ${new Date(claim.expiresAt).toISOString()}`,
      })
      continue
    }
    const coveredIssues = issuesOf(tree.files.get('proposal.md') ?? '')
    const directAuthorized = (issue: number): boolean =>
      journalEntries.some(
        (entry) =>
          entry.kind === 'reservation' &&
          entry.phase === 'confirmed' &&
          entry.change === change &&
          entry.data?.['kind'] === 'direct-entry' &&
          Array.isArray(entry.data?.['issues']) &&
          entry.data['issues'].some((value) => value === issue),
      )
    const deferred = coveredIssues.find((issue) => {
      const binding = issueBindings.find((entry) => entry.issue === issue)
      if (binding === undefined || binding.participation !== 'label-driven') return false
      if (directAuthorized(issue)) return false
      const applies = binding.stageHistory.filter(
        (entry) => entry.stage === 'apply' && entry.change === change,
      )
      const latest = applies[applies.length - 1]
      return latest === undefined || latest.status === 'failed' || latest.status === 'waiting'
    })
    if (deferred !== undefined) {
      skipped.push({
        change,
        reason: 'label-driven wait',
        detail: `issue #${String(deferred)} awaits the owner's explicit openspec-apply request`,
      })
      continue
    }
    // `openspec` is a Windows `.cmd` shim, so strict validation runs through the
    // same platform invocation the proposal job proved; a direct spawn exits 1.
    const validation = commandInvocation('openspec', ['validate', change, '--strict'])
    const validated = await input.openspec.run(validation.command, validation.args, options)
    if (validated.exitCode !== 0) {
      skipped.push({
        change,
        reason: 'strict validation',
        detail: firstLine(validated.stdout || validated.stderr),
      })
      continue
    }
    const verified = await input.receipts.verify({
      workspace: input.root,
      change,
      commit: sha,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!verified.ok) {
      skipped.push({ change, reason: 'receipt', detail: verified.reason })
      continue
    }
    candidates.push({
      change,
      created: tree.created ?? '9999-12-31',
      digest: verified.digest,
      capabilities: tree.capabilities,
      packages: tree.packages,
      lanes: tree.lanes,
    })
  }
  candidates.sort(
    (left, right) =>
      left.created.localeCompare(right.created) || left.change.localeCompare(right.change),
  )
  // The journal holds this run's confirmed selection: dispatch refuses a change
  // this run never selected, or one it selected at another commit.
  const prior = await readJournal(input.root)
  const keep = new Set(
    candidates.map((candidate) => selectionKey(input.runId, candidate.change, sha)),
  )
  for (const entry of prior?.entries ?? []) {
    if (
      entry.kind === 'reservation' &&
      entry.phase === 'confirmed' &&
      entry.runId === input.runId &&
      entry.change !== undefined &&
      entry.key.startsWith(`${input.runId}/${entry.change}/`) &&
      !keep.has(entry.key)
    ) {
      await appendJournalEntry(input.root, {
        kind: 'reservation',
        key: entry.key,
        phase: 'released',
        runId: input.runId,
        change: entry.change,
        attempt: randomUUID(),
        data: { sha },
      })
    }
  }
  for (const candidate of candidates) {
    await appendJournalEntry(input.root, {
      kind: 'reservation',
      key: selectionKey(input.runId, candidate.change, sha),
      phase: 'confirmed',
      runId: input.runId,
      change: candidate.change,
      attempt: randomUUID(),
      data: { sha },
    })
  }
  return { targetBranch: TARGET_BRANCH, sha, candidates, skipped }
}

// ---------------------------------------------------------------------------
// Batch composition
// ---------------------------------------------------------------------------

export interface BatchPlan {
  /** The batch this tick starts: the oldest capped slot. */
  readonly batch: readonly ImplementationCandidate[]
  /** Eligible changes that wait for a later tick. */
  readonly waiting: readonly ImplementationCandidate[]
}

function overlaps(left: ImplementationCandidate, right: ImplementationCandidate): boolean {
  const packages = new Set(left.packages)
  if (right.packages.some((entry) => packages.has(entry))) return true
  const capabilities = new Set(left.capabilities)
  return right.capabilities.some((entry) => capabilities.has(entry))
}

/**
 * Compose the one batch this tick may start. Candidates are already oldest
 * first; a change sharing a package or a capability never joins a batch, the
 * change cap bounds the batch, and the lane cap counts the tasks.md sections
 * with unchecked work. The rest of the candidates wait for a later tick.
 */
export function composeBatches(
  candidates: readonly ImplementationCandidate[],
  options: { readonly changeCap?: number; readonly laneCap?: number },
): BatchPlan {
  const laneCap = Math.max(1, Math.floor(options.laneCap ?? LANE_CAP))
  const groups: ImplementationCandidate[][] = []
  const deferred: ImplementationCandidate[] = []
  for (const candidate of candidates) {
    const lanes = Math.max(1, candidate.lanes.length)
    if (lanes > laneCap) {
      // A change wider than the lane bound starts as its own group; the skill
      // dispatches its lanes in successive groups of at most laneCap.
      groups.push([candidate])
      continue
    }
    let placed = false
    for (const group of groups) {
      if (group.length === 1 && Math.max(1, group[0]?.lanes.length ?? 0) > laneCap) continue
      const used = group.reduce((total, entry) => total + Math.max(1, entry.lanes.length), 0)
      if (used + lanes > laneCap) continue
      if (group.some((entry) => overlaps(entry, candidate))) continue
      group.push(candidate)
      placed = true
      break
    }
    if (!placed) groups.push([candidate])
  }
  const first = groups[0] ?? []
  return {
    batch: first,
    waiting: [...groups.slice(1).flat(), ...deferred],
  }
}

export interface DirectImplementationInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly token: string
  readonly runId: string
  readonly change: string
  readonly issues: readonly number[]
  readonly now?: () => number
  readonly clock?: Clock
  readonly signal?: AbortSignal
}

interface LabelChange {
  readonly active: boolean
  readonly actor: string
  readonly eventId: string
}

/**
 * The last actual labeled/unlabeled transition of one label across every
 * actor. A later foreign re-label or any removal cancels the owner's request.
 */
function latestLabelChange(events: readonly unknown[], labelName: string): LabelChange | undefined {
  const relevant: Array<{
    readonly event: Record<string, unknown>
    readonly at: number
    readonly order: number
  }> = []
  events.forEach((event, order) => {
    if (!isRecord(event) || (event.event !== 'labeled' && event.event !== 'unlabeled')) return
    const label =
      isRecord(event.label) && typeof event.label.name === 'string' ? event.label.name : ''
    if (label !== labelName) return
    const at =
      typeof event.created_at === 'string' && !Number.isNaN(Date.parse(event.created_at))
        ? Date.parse(event.created_at)
        : 0
    relevant.push({ event, at, order })
  })
  relevant.sort((left, right) => left.at - right.at || left.order - right.order)
  const last = relevant[relevant.length - 1]
  if (last === undefined) return undefined
  const actor =
    isRecord(last.event.actor) && typeof last.event.actor.login === 'string'
      ? last.event.actor.login
      : ''
  const eventId =
    typeof last.event.id === 'number' || typeof last.event.id === 'string'
      ? String(last.event.id)
      : `apply:${typeof last.event.created_at === 'string' ? last.event.created_at : ''}`
  return { active: last.event.event === 'labeled', actor, eventId }
}

/**
 * Record an authenticated owner `openspec-apply` request for an issue without
 * an adopted proposal. The authorization is bound to the event, issues, change,
 * and fetched target revision; it requires no prior receipt and grants no
 * archive or merge authority.
 */
export async function startDirectImplementation(input: DirectImplementationInput): Promise<{
  readonly ok: boolean
  readonly reason?: string
  readonly sha?: string
  readonly change?: string
  readonly issues?: readonly number[]
  readonly events?: Readonly<Record<string, string>>
  readonly branch?: string
  readonly discussions?: Readonly<Record<string, readonly IssueDiscussionComment[]>>
}> {
  if (!CHANGE_NAME.test(input.change)) {
    return { ok: false, reason: `"${input.change}" is not a change name` }
  }
  if (
    input.issues.length === 0 ||
    input.issues.some((issue) => !Number.isSafeInteger(issue) || issue <= 0)
  ) {
    return { ok: false, reason: 'direct entry needs positive covered issue numbers' }
  }
  const runId = input.runId.trim()
  if (runId === '')
    return { ok: false, reason: 'direct entry needs the runId that holds the checkout lock' }
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const refused = await checkoutRefusal({
    root: input.root,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'direct implementation entry',
    ...(input.clock === undefined ? {} : { clock: input.clock }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (refused !== undefined) return { ok: false, reason: refused }
  await requireTaskBinding(input.root)
  const identity = await readIdentity(input.root)
  const owner = identity?.ownerLogin.trim() ?? ''
  if (owner === '') {
    return { ok: false, reason: 'the repository owner identity is not recorded in this checkout' }
  }
  const { sha, changes } = await readTargetTree({
    root: input.root,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (changes.has(input.change)) {
    return {
      ok: false,
      reason: `the change "${input.change}" already exists on ${TARGET_BRANCH}; a merged plan uses the receipt path, not direct entry`,
    }
  }
  const requestedIssues = [...new Set(input.issues)].sort((left, right) => left - right)
  for (const [existingChange, tree] of changes) {
    const covered = issuesOf(tree.files.get('proposal.md') ?? '')
    const overlap = requestedIssues.filter((issue) => covered.includes(issue))
    if (overlap.length > 0) {
      return {
        ok: false,
        reason: `the change "${existingChange}" already on ${TARGET_BRANCH} covers issue #${String(overlap[0])}; a merged plan uses the receipt path, not direct entry`,
      }
    }
  }
  const events: Record<string, string> = {}
  const discussions: Record<string, readonly IssueDiscussionComment[]> = {}
  for (const issue of requestedIssues) {
    const listed = await input.gh.run(
      'gh',
      ['api', '--paginate', '--slurp', `repos/{owner}/{repo}/issues/${String(issue)}/timeline`],
      { ...options, env: appTokenEnv(input.token) },
    )
    if (listed.exitCode !== 0) {
      return {
        ok: false,
        reason: `the owner label events of issue #${String(issue)} could not be read: ${firstLine(listed.stderr)}`,
      }
    }
    const parsed = parseJson(listed.stdout, 'gh api timeline')
    const timeline = Array.isArray(parsed)
      ? parsed.flatMap((page) => (Array.isArray(page) ? page : [page]))
      : []
    const change = latestLabelChange(timeline, input.config.labels.apply)
    const appLogin = identity?.appLogin.trim() ?? ''
    if (
      change === undefined ||
      !change.active ||
      change.actor !== owner ||
      (appLogin !== '' && change.actor === appLogin)
    ) {
      return {
        ok: false,
        reason: `issue #${String(issue)} has no authenticated owner ${input.config.labels.apply} label event; no direct implementation started`,
      }
    }
    events[String(issue)] = change.eventId
    try {
      discussions[String(issue)] = await readIssueDiscussion({
        root: input.root,
        gh: input.gh,
        token: input.token,
        issue,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
    } catch (error) {
      return {
        ok: false,
        reason: `the complete discussion of issue #${String(issue)} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  const branch = implementationBranch(input.change)
  const liveNow = (input.clock ?? input.now ?? Date.now)()
  const openPullRequests = await listOpenPullRequests({
    root: input.root,
    gh: input.gh,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  for (const entry of openPullRequests) {
    const overlap = attributedIssues(entry.body).filter((issue) => requestedIssues.includes(issue))
    if (entry.headRefName === branch || overlap.length > 0) {
      return {
        ok: false,
        reason:
          entry.headRefName === branch
            ? `an implementation pull request already exists for ${branch}; one pull request per change`
            : `open pull request #${String(entry.number)} already references issue #${String(overlap[0])}; reconcile it before direct entry`,
      }
    }
  }
  const journalEntries = (await readJournal(input.root))?.entries ?? []
  const overlappingDirect = journalEntries.filter(
    (entry) =>
      entry.kind === 'reservation' &&
      entry.phase === 'confirmed' &&
      entry.data?.['kind'] === 'direct-entry' &&
      entry.change !== undefined &&
      entry.change !== input.change &&
      Array.isArray(entry.data?.['issues']) &&
      entry.data['issues'].some(
        (value) => typeof value === 'number' && requestedIssues.includes(value),
      ),
  )
  const existingDirect = overlappingDirect[0]
  if (existingDirect?.change !== undefined) {
    return {
      ok: false,
      reason: `an existing direct implementation authorization for "${existingDirect.change}" already covers a requested issue; reconcile it first`,
    }
  }
  const pending =
    unsettledPublication(journalEntries, input.change) ??
    overlappingDirect
      .map((entry) =>
        entry.change === undefined ? undefined : unsettledPublication(journalEntries, entry.change),
      )
      .find((entry) => entry !== undefined)
  if (pending !== undefined) {
    return {
      ok: false,
      reason: `an implementation publication ${pending.key} is still unsettled; reconcile it before direct entry`,
    }
  }
  const claimRecords = await listClaimRecords(input.root)
  const liveClaimFor = claimRecords.find(
    (claim) => claim.expiresAt > liveNow && claim.change === input.change && claim.runId !== runId,
  )
  if (liveClaimFor !== undefined) {
    return {
      ok: false,
      reason: `the change "${input.change}" is claimed by run "${liveClaimFor.runId}"; direct entry uses its own live claim`,
    }
  }
  const beforeSwitch = await checkoutRefusal({
    root: input.root,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'direct implementation branch switch',
    ...(input.clock === undefined ? {} : { clock: input.clock }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (beforeSwitch !== undefined) return { ok: false, reason: beforeSwitch }
  const existingBranch = await input.git.run(
    'git',
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    options,
  )
  const branchTip = existingBranch.stdout.trim()
  const expectedRevision = existingBranch.exitCode === 0 && COMMIT.test(branchTip) ? branchTip : sha
  let workspace: string
  try {
    workspace = await ensureImplementationWorktree({
      root: input.root,
      change: input.change,
      git: input.git,
      guard: async (action) => {
        const refused = await checkoutRefusal({
          root: input.root,
          runId,
          git: input.git,
          job: PUBLICATION_JOB,
          action,
          ...(input.clock === undefined ? {} : { clock: input.clock }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        if (refused !== undefined) fail(refused)
      },
      ...(expectedRevision === sha ? { branchBase: sha } : {}),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  const afterSwitch = await checkoutRefusal({
    root: input.root,
    checkout: workspace,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'direct implementation plan write',
    expectedBranch: branch,
    expectedRevision,
    ...(input.clock === undefined ? {} : { clock: input.clock }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (afterSwitch !== undefined) return { ok: false, reason: afterSwitch }
  const changeDirectory = join(workspace, 'openspec', 'changes', input.change)
  await mkdir(changeDirectory, { recursive: true })
  const metadataFile = join(changeDirectory, '.openspec.yaml')
  const metadataExists = await access(metadataFile).then(
    () => true,
    () => false,
  )
  if (!metadataExists) {
    const created = new Date((input.now ?? Date.now)()).toISOString().slice(0, 10)
    await writeFile(metadataFile, `schema: spec-driven\ncreated: ${created}\n`, 'utf8')
  }
  const proposalFile = join(changeDirectory, 'proposal.md')
  const proposalExists = await access(proposalFile).then(
    () => true,
    () => false,
  )
  if (!proposalExists) {
    const fixes = [...new Set(input.issues)].map((issue) => `Fixes #${String(issue)}`).join('\n')
    await writeFile(proposalFile, `## Why\n\n${fixes}\n`, 'utf8')
  }
  await appendJournalEntry(input.root, {
    kind: 'reservation',
    key: `direct/${input.change}/${sha}/${[...new Set(input.issues)].sort((a, b) => a - b).join(',')}`,
    phase: 'confirmed',
    runId,
    change: input.change,
    data: {
      kind: 'direct-entry',
      sha,
      change: input.change,
      issues: [...new Set(input.issues)],
      events,
      discussions: Object.fromEntries(
        Object.entries(discussions).map(([issue, comments]) => [
          issue,
          comments.map((comment) => ({
            id: String(comment.id),
            author: comment.author,
            body: comment.body,
          })),
        ]),
      ),
      branch,
      authorizedBy: owner,
      targetBranch: TARGET_BRANCH,
      authorizedAt: new Date((input.now ?? Date.now)()).toISOString(),
    },
  })
  return {
    ok: true,
    sha,
    change: input.change,
    issues: [...new Set(input.issues)],
    events,
    branch,
    discussions,
  }
}

/** The successive groups of at most `cap` lanes one wide change dispatches. */
export function laneGroups(lanes: readonly string[], cap: number = LANE_CAP): string[][] {
  const size = Math.max(1, Math.floor(cap))
  const groups: string[][] = []
  for (let index = 0; index < lanes.length; index += size) {
    groups.push(lanes.slice(index, index + size))
  }
  return groups
}

/** The issue numbers named by standalone `Fixes #<n>` lines of a plan. */
function issuesOf(proposal: string): number[] {
  const issues: number[] = []
  for (const line of markdownProseLines(proposal)) {
    const match = /^Fixes #(\d+)$/u.exec(line.trim())
    if (match?.[1] !== undefined) issues.push(Number(match[1]))
  }
  return [...new Set(issues)]
}

// ---------------------------------------------------------------------------
// Lane dispatch and review waits
// ---------------------------------------------------------------------------

/** The lane worktree branch of one change lane. */
export function laneBranch(change: string, lane: number): string {
  return `${IMPLEMENTATION_PREFIX}${change}-lane-${String(lane)}`
}

/** The implementation branch of one change. */
export function implementationBranch(change: string): string {
  return `${IMPLEMENTATION_PREFIX}${change}`
}

/** The workflows lane-handoff record stored in a change worktree. */
export function laneHandoffFile(workspace: string, change: string): string {
  return join(workspace, '.dsh', 'workflows', 'lane-handoff', `${change}.json`)
}

const MAX_SPEC_RECORD_BYTES = 4 * 1024 * 1024

function insideRealPath(root: string, target: string): boolean {
  const rel = relative(root, target)
  return (
    rel === '' ||
    (!isAbsolute(rel) &&
      rel !== '..' &&
      !rel.startsWith(`..${sep}`) &&
      !rel.startsWith('../') &&
      !rel.startsWith('..\\'))
  )
}

/**
 * Carry the automation checkout's current whole-spec PASS into a dedicated
 * change worktree, rebound to its canonical path. Integration records and merge
 * state are never carried; a worktree-local record is never overwritten.
 */
export async function seedChangeSpecPass(input: {
  readonly root: string
  readonly workspace: string
  readonly change: string
  readonly commit: string
  readonly receipts: AutomationReceiptApi
  readonly signal?: AbortSignal
}): Promise<boolean> {
  if (!CHANGE_NAME.test(input.change) || samePath(input.root, input.workspace)) return false
  const rootReal = await realpath(input.root).catch(() => undefined)
  const workspaceReal = await realpath(input.workspace).catch(() => undefined)
  if (rootReal === undefined || workspaceReal === undefined) return false
  const recordPath = ['.dsh', 'workflows', 'records', 'spec-review', input.change, 'spec.json']
  const source = join(rootReal, ...recordPath)
  const target = join(workspaceReal, ...recordPath)
  const sourceReal = await realpath(source).catch(() => undefined)
  if (sourceReal === undefined || !insideRealPath(rootReal, sourceReal)) return false
  const sourceInfo = await stat(sourceReal).catch(() => undefined)
  if (sourceInfo?.isFile() !== true || sourceInfo.size > MAX_SPEC_RECORD_BYTES) return false
  // A worktree-local record, whatever its verdict, is authoritative.
  if ((await lstat(target).catch(() => undefined)) !== undefined) return false
  // Refuse a linked or escaping ancestor before creating anything beneath it.
  let ancestor = workspaceReal
  for (const segment of recordPath.slice(0, -1)) {
    ancestor = join(ancestor, segment)
    const info = await lstat(ancestor).catch(() => undefined)
    if (info === undefined) break
    if (info.isSymbolicLink()) return false
    const real = await realpath(ancestor).catch(() => undefined)
    if (real === undefined || !insideRealPath(workspaceReal, real)) return false
    if ((await stat(real).catch(() => undefined))?.isDirectory() !== true) return false
  }
  let record: unknown
  try {
    record = JSON.parse(await readFile(sourceReal, 'utf8'))
  } catch {
    return false
  }
  const digest = isRecord(record) ? record['digest'] : undefined
  const targetBinding = isRecord(record) ? record['target'] : undefined
  if (
    !isRecord(record) ||
    record['rule'] !== 'spec-review' ||
    record['change'] !== input.change ||
    record['phase'] !== 'spec' ||
    record['scope'] !== 'whole' ||
    record['verdict'] !== 'PASS' ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(digest) ||
    typeof record['time'] !== 'string' ||
    !Array.isArray(record['findings']) ||
    !isRecord(targetBinding) ||
    typeof targetBinding['provider'] !== 'string' ||
    targetBinding['provider'] === ''
  ) {
    return false
  }
  const planDigest = await input.receipts
    .planDigest({
      workspace: rootReal,
      change: input.change,
      commit: input.commit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    .catch(() => undefined)
  if (planDigest !== digest) return false
  const rebound = {
    ...record,
    workspace: workspaceReal,
    reviewedWorktree: workspaceReal,
    reviewedRevision: digest,
  }
  const directory = dirname(target)
  try {
    await mkdir(directory, { recursive: true })
    const directoryReal = await realpath(directory).catch(() => undefined)
    if (directoryReal === undefined || !insideRealPath(workspaceReal, directoryReal)) return false
    const temporary = `${target}.${String(process.pid)}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(rebound, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    })
    try {
      if ((await lstat(target).catch(() => undefined)) !== undefined) {
        await rm(temporary, { force: true })
        return false
      }
      await rename(temporary, target)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  } catch {
    return false
  }
  return true
}

/**
 * Resolve the dedicated change worktree that owns the implementation branch,
 * keeping the automation root for claims, receipts, and monitor records.
 */
interface WorktreeEntry {
  readonly path: string
  readonly branch?: string
}

function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = []
  for (const block of stdout.split(/\r?\n\r?\n/u)) {
    const lines = block.split(/\r?\n/u)
    const path = lines
      .find((line) => line.startsWith('worktree '))
      ?.slice('worktree '.length)
      .trim()
    const branch = lines
      .find((line) => line.startsWith('branch '))
      ?.slice('branch '.length)
      .trim()
    if (path !== undefined && path !== '') {
      entries.push({ path, ...(branch === undefined || branch === '' ? {} : { branch }) })
    }
  }
  return entries
}

function implementationWorktreePath(root: string, change: string): string {
  return join(dirname(root), `${basename(root)}-change-${change}`)
}

export async function resolveChangeWorkspace(input: {
  readonly root: string
  readonly change: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<string> {
  if (!CHANGE_NAME.test(input.change)) fail(`"${input.change}" is not a change name`)
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const listing = await input.git
    .run('git', ['worktree', 'list', '--porcelain'], { cwd: input.root, ...signal })
    .catch(() => undefined)
  if (listing === undefined || listing.exitCode !== 0) {
    fail(
      `the git worktree mapping for "${input.change}" could not be read: ${listing === undefined ? 'git worktree list failed' : firstLine(listing.stderr) || 'git worktree list failed'}`,
    )
  }
  const branch = implementationBranch(input.change)
  const wanted = `refs/heads/${branch}`
  const matches = parseWorktreeList(listing.stdout).filter((entry) => entry.branch === wanted)
  if (matches.length > 1) {
    fail(
      `more than one worktree claims refs/heads/${branch}; reconcile the worktree mapping before continuing`,
    )
  }
  const match = matches[0]
  if (match !== undefined) {
    if (samePath(match.path, input.root)) {
      fail(
        `the shared automation checkout is not a dedicated implementation worktree for ${branch}`,
      )
    }
    return match.path
  }
  fail(
    `no dedicated implementation worktree for ${branch} was found; dispatch the change to create it or repair the git worktree mapping`,
  )
}

async function ensureImplementationWorktree(input: {
  readonly root: string
  readonly change: string
  readonly git: CommandRunner
  readonly guard: (action: string) => Promise<void>
  /** The base commit when the dedicated branch does not exist yet. */
  readonly branchBase?: string
  readonly signal?: AbortSignal
}): Promise<string> {
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const branch = implementationBranch(input.change)
  const wanted = `refs/heads/${branch}`
  const listing = await input.git
    .run('git', ['worktree', 'list', '--porcelain'], { cwd: input.root, ...signal })
    .catch(() => undefined)
  if (listing === undefined || listing.exitCode !== 0) {
    fail(
      `the git worktree mapping for "${input.change}" could not be read: ${listing === undefined ? 'git worktree list failed' : firstLine(listing.stderr) || 'git worktree list failed'}`,
    )
  }
  const matches = parseWorktreeList(listing.stdout).filter((entry) => entry.branch === wanted)
  if (matches.length > 1) {
    fail(
      `more than one worktree claims refs/heads/${branch}; reconcile the worktree mapping before dispatch`,
    )
  }
  const existing = matches[0]
  if (existing !== undefined) {
    if (samePath(existing.path, input.root)) {
      fail(
        `the shared automation checkout is not a dedicated implementation worktree for ${branch}`,
      )
    }
    return existing.path
  }
  const path = implementationWorktreePath(input.root, input.change)
  if (samePath(path, input.root)) {
    fail(`the implementation worktree path must be separate from the automation checkout`)
  }
  const pathExists = await access(path).then(
    () => true,
    () => false,
  )
  if (pathExists) {
    fail(
      `the implementation worktree path ${path} exists without branch ${branch}; local work is preserved and the dispatch stops`,
    )
  }
  const existingBranch = await input.git
    .run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
      cwd: input.root,
      ...signal,
    })
    .catch(() => undefined)
  const hasBranch = existingBranch !== undefined && existingBranch.exitCode === 0
  await input.guard('implementation worktree creation')
  const added =
    !hasBranch && input.branchBase !== undefined
      ? await input.git.run('git', ['worktree', 'add', '-b', branch, path, input.branchBase], {
          cwd: input.root,
          ...signal,
        })
      : await input.git.run('git', ['worktree', 'add', path, branch], {
          cwd: input.root,
          ...signal,
        })
  if (added.exitCode !== 0) {
    fail(`the implementation worktree could not be created: ${firstLine(added.stderr)}`)
  }
  return path
}

/** Record the dispatched lanes and, when readable, their delivered lane heads. */
export async function writeLaneHandoff(input: {
  readonly workspace: string
  readonly change: string
  readonly git: CommandRunner
  readonly lanes: readonly { readonly tag: string; readonly worktree?: string }[]
  readonly signal?: AbortSignal
}): Promise<void> {
  if (!CHANGE_NAME.test(input.change)) return
  const lanes: Array<{ readonly lane: string; readonly head?: string }> = []
  for (const entry of input.lanes) {
    const lane = entry.tag === '' ? undefined : entry.tag
    if (lane === undefined) continue
    let head: string | undefined
    if (entry.worktree !== undefined) {
      const result = await input.git
        .run('git', ['rev-parse', 'HEAD'], {
          cwd: entry.worktree,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        .catch(() => undefined)
      const candidate = result?.exitCode === 0 ? result.stdout.trim() : ''
      if (COMMIT.test(candidate)) head = candidate
    }
    lanes.push({ lane, ...(head === undefined ? {} : { head }) })
  }
  await writeJsonFile(laneHandoffFile(input.workspace, input.change), {
    version: 1,
    change: input.change,
    lanes,
  })
}

export interface LaneDispatch {
  readonly change: string
  readonly lane: number
  readonly title: string
  readonly branch: string
  readonly worktree: string
  /** The tagged worker name and its `lane-tag: <change>#<n>` description. */
  readonly worker: string
  readonly tag: string
  /** A task outside every section is its own individual review unit. */
  readonly kind?: 'section' | 'task'
  readonly taskId?: string
}

export interface DispatchInput {
  readonly root: string
  readonly change: string
  readonly git: CommandRunner
  /** The target commit the selection verified: the branch base and the claim must both name it. */
  readonly sha: string
  /** The lane titles the tasks.md sections name; one lane each. */
  readonly lanes: readonly string[]
  /** The run that owns the claim; only its live, confirmed claim may dispatch. */
  readonly runId: string
  /** The workflows receipt check: dispatch re-verifies the selected revision. */
  readonly receipts: AutomationReceiptApi
  /** The workflows review status: direct plans need a current whole-spec PASS. */
  readonly reviews?: ReviewStatusApi
  /** The OpenSpec validator for a direct plan's committed strict validation. */
  readonly openspec?: CommandRunner
  readonly signal?: AbortSignal
  readonly now?: number
  /** The live clock every pre-write lock check reads; never the pinned `now`. */
  readonly clock?: Clock
}

function worktreePath(root: string, change: string, lane: number): string {
  return join(dirname(root), `${basename(root)}-lane-${change}-${String(lane)}`)
}

/** The lane worktrees one dispatch assigned for a change, as status reads them. */
interface LaneAssignment {
  readonly change: string
  readonly sha: string
  readonly runId: string
  /** The exact claim attempt that dispatched this assignment. */
  readonly claimAttempt?: string
  /** The confirmed journal assignment of each lane this dispatch started. */
  readonly assignments: readonly {
    readonly lane: number
    readonly key: string
    /** The workflows run that was started for this assignment. */
    readonly reviewRunId?: string
  }[]
  readonly lanes: readonly LaneDispatch[]
  /** Units of a wide change waiting for the next bounded group. */
  readonly queued?: readonly QueuedLane[]
}

/** One planned work unit waiting for the lane capacity. */
interface QueuedLane {
  readonly lane: number
  readonly title: string
  readonly kind: 'section' | 'task'
  readonly taskId?: string
}

/** The stable section key the workflows task-review resolver uses. */
function sectionKeyOfTitle(title: string): string {
  const trimmed = title.trim()
  const numbered = /^(\d+(?:\.\d+)*)\.?(?:\s|$)/u.exec(trimmed)
  if (numbered?.[1] !== undefined) return numbered[1]
  const normalized = trimmed.replace(/\s+/gu, ' ')
  return normalized === '' ? 'untitled' : normalized
}

/** The journal identity of one lane assignment; a changed task set is a new one. */
function assignmentKey(
  change: string,
  sha: string,
  lane: number,
  tasks: readonly string[],
): string {
  return `${change}/${sha}/${String(lane)}/${tasks.join('+')}`
}

/** The stable workflows task id of one task's normalized text. */
function stableTaskId(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 16)
}

interface PlanTask {
  readonly number: string
  readonly text: string
  readonly id: string
  readonly checked: boolean
  readonly heading: string | undefined
}

/** Every numbered task of a fixed plan revision, with its section heading. */
function planTasks(markdown: string): PlanTask[] {
  const tasks: PlanTask[] = []
  let heading: string | undefined
  for (const line of markdown.split(/\r?\n/u)) {
    const title = /^##\s+(.+?)\s*$/u.exec(line)
    if (title?.[1] !== undefined) {
      heading = title[1]
      continue
    }
    const task = /^\s*[-*+]\s*\[([ xX])\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/u.exec(line)
    if (task?.[2] === undefined || task[3] === undefined) continue
    tasks.push({
      number: task[2],
      text: task[3],
      id: stableTaskId(task[3]),
      checked: task[1]?.toLowerCase() === 'x',
      heading,
    })
  }
  return tasks
}

function laneAssignmentFile(root: string, change: string): string {
  return join(stateDirectory(root), 'implementation', `${change}.json`)
}

/** The latest confirmed journal fact of one lane assignment. */
function latestAssignmentFact(
  entries: readonly JournalEntry[] | undefined,
  key: string,
  change: string,
): JournalEntry | undefined {
  let latest: JournalEntry | undefined
  for (const entry of entries ?? []) {
    if (
      entry.kind === 'assignment' &&
      entry.phase === 'confirmed' &&
      entry.key === key &&
      entry.change === change &&
      (latest === undefined || entry.seq > latest.seq)
    ) {
      latest = entry
    }
  }
  return latest
}

/**
 * Record the workflows run that belongs to one lane assignment in both the
 * durable assignment file and the journal. Workflow run metadata is pruned
 * after 30 days, so the assignment itself must keep this binding.
 */
async function persistAssignmentReviewRunId(input: {
  readonly root: string
  readonly change: string
  readonly assignment: LaneAssignment
  readonly lane: number
  readonly key: string
  readonly reviewRunId: string
  readonly fact?: JournalEntry
}): Promise<LaneAssignment> {
  const assignments = input.assignment.assignments.map((record) =>
    isRecord(record) && record.lane === input.lane && record.key === input.key
      ? { ...record, reviewRunId: input.reviewRunId }
      : record,
  )
  const updated: LaneAssignment = { ...input.assignment, assignments }
  await writeJsonFile(laneAssignmentFile(input.root, input.change), updated)
  await appendJournalEntry(input.root, {
    kind: 'assignment',
    key: input.key,
    phase: 'confirmed',
    runId: input.assignment.runId,
    change: input.change,
    attempt: `review:${input.reviewRunId}`,
    ...(input.fact?.at === undefined ? {} : { at: input.fact.at }),
    data: { ...(input.fact?.data ?? {}), reviewRunId: input.reviewRunId },
  })
  return updated
}

/**
 * Create the implementation branch and one worktree per lane. The lane workers
 * stay outside the checkout lock; only the integration of their branches later
 * touches the implementation branch.
 */
export async function dispatchLanes(input: DispatchInput): Promise<LaneDispatch[]> {
  if (!CHANGE_NAME.test(input.change)) fail(`"${input.change}" is not a change name`)
  const now = input.now ?? Date.now()
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const branch = implementationBranch(input.change)
  const fetched = await input.git.run('git', ['fetch', '--quiet', 'origin', TARGET_BRANCH], options)
  if (fetched.exitCode !== 0) {
    fail(`the target branch could not be fetched: ${firstLine(fetched.stderr)}`)
  }
  const target = await input.git.run('git', ['rev-parse', `origin/${TARGET_BRANCH}`], options)
  const base = target.stdout.trim()
  if (target.exitCode !== 0 || !COMMIT.test(base)) {
    fail(`the target branch has no readable commit: ${firstLine(target.stderr)}`)
  }
  // The branch is created at the commit the selection verified: a target that
  // moved since then, or a claim of another commit, would implement a tree
  // nobody selected or reserved.
  if (!COMMIT.test(input.sha) || base !== input.sha) {
    fail(
      `the target branch is at ${base}, not the selected commit ${input.sha}; re-select before dispatch`,
    )
  }
  // The claim is the dispatch authority: without this run's live, confirmed
  // claim the branch and worktrees would reserve a change another run owns.
  const claim = await readClaimRecord(input.root, input.change)
  if (claim === undefined) {
    fail(
      `the change "${input.change}" has no claim; claim the change with backlog_claim before dispatch`,
    )
  }
  if (claim.runId !== input.runId && claim.expiresAt > now) {
    fail(
      `the claim of "${input.change}" is held by run "${claim.runId}", not this run; a dispatch needs this run's live claim`,
    )
  }
  if (claim.expiresAt <= now) {
    fail(
      `the claim of "${input.change}" expired at ${new Date(claim.expiresAt).toISOString()}; claim the change again with backlog_claim before dispatch`,
    )
  }
  if (claim.refSha !== input.sha) {
    fail(
      `the claim of "${input.change}" has no confirmed ref at ${input.sha}; claim the change with backlog_claim before dispatch`,
    )
  }
  if (claim.sha !== input.sha) {
    fail(
      `the claim of "${input.change}" does not name the selected commit ${input.sha}; claim the change with backlog_claim before dispatch`,
    )
  }
  // A claim reserves the change; only the run's confirmed selection authorizes
  // this exact revision. Another run's selection, or none, never dispatches.
  const reservations = ((await readJournal(input.root))?.entries ?? [])
    .filter(
      (entry) =>
        entry.kind === 'reservation' &&
        entry.runId === input.runId &&
        entry.change === input.change,
    )
    .sort((left, right) => left.seq - right.seq)
  const reservation = reservations[reservations.length - 1]
  const selectedReservation =
    reservation !== undefined &&
    reservation.phase === 'confirmed' &&
    reservation.key === selectionKey(input.runId, input.change, input.sha)
  const directReservation =
    reservation !== undefined &&
    reservation.phase === 'confirmed' &&
    reservation.key.startsWith(`direct/${input.change}/${input.sha}/`) &&
    reservation.data?.['kind'] === 'direct-entry' &&
    reservation.data?.['change'] === input.change &&
    reservation.data?.['sha'] === input.sha
  const directData = directReservation ? reservation?.data : undefined
  if (!selectedReservation && !directReservation) {
    fail(
      `the change "${input.change}" at ${input.sha} is not this run's confirmed selection; select the change for this run before dispatch`,
    )
  }
  const isDirect = !selectedReservation && directReservation
  // A direct plan has no adoption receipt yet; dispatch verifies its committed
  // plan, strict validation, and whole-spec PASS below instead.
  if (!isDirect) {
    const receipt = await input.receipts.verify({
      workspace: input.root,
      change: input.change,
      commit: input.sha,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!receipt.ok) {
      fail(
        `the receipt of "${input.change}" at ${input.sha} no longer passes: ${receipt.reason}; re-select the change before dispatch`,
      )
    }
  }
  const renewed = await renewClaim({
    root: input.root,
    change: input.change,
    runId: input.runId,
    ttlMs: claim.ttlMs ?? DEFAULT_CLAIM_TTL_MS,
    now,
  })
  if (!renewed.renewed) {
    fail(
      `the claim of "${input.change}" could not be renewed (${renewed.reason}); claim the change again with backlog_claim before dispatch`,
    )
  }
  let preparedRevision = input.sha
  let guardCheckout: string | undefined
  // The lock stays in the shared root; once the dedicated worktree exists, its
  // branch and prepared revision are checked at that worktree, never at the
  // shared checkout's unrelated HEAD.
  const guardRefs = async (action: string): Promise<void> => {
    const refused = await checkoutRefusal({
      root: input.root,
      ...(guardCheckout === undefined
        ? {}
        : { checkout: guardCheckout, expectedBranch: implementationBranch(input.change) }),
      runId: input.runId,
      git: input.git,
      job: PUBLICATION_JOB,
      action,
      expectedRevision: preparedRevision,
      clock: input.clock,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (refused !== undefined) fail(refused)
  }
  const existing = await input.git.run('git', ['rev-parse', '--verify', '--quiet', branch], options)
  let baseRevision = input.sha
  if (existing.exitCode !== 0) {
    await guardRefs('dispatch branch creation')
    const created = await input.git.run('git', ['branch', branch, input.sha], options)
    if (created.exitCode !== 0) {
      fail(`the implementation branch could not be created: ${firstLine(created.stderr)}`)
    }
  } else {
    // A branch left from an earlier attempt is reused only when it descends from
    // the commit the selection verified; another base would implement an
    // unreviewed tree.
    const tip = (
      await input.git.run('git', ['rev-parse', '--verify', branch], options)
    ).stdout.trim()
    const based = await input.git.run(
      'git',
      ['merge-base', '--is-ancestor', input.sha, tip],
      options,
    )
    if (based.exitCode !== 0) {
      fail(
        `the existing implementation branch ${branch} at ${tip} does not contain the selected commit ${input.sha}; re-select the change or remove the branch before dispatch`,
      )
    }
    baseRevision = tip
  }
  // The assembled implementation branch gets its own worktree before any lane
  // assignment; the automation root keeps the lock, claims, and records.
  const workspace = await ensureImplementationWorktree({
    root: input.root,
    change: input.change,
    git: input.git,
    guard: guardRefs,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  await seedChangeSpecPass({
    root: input.root,
    workspace,
    change: input.change,
    commit: baseRevision,
    receipts: input.receipts,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (isDirect) {
    guardCheckout = workspace
    preparedRevision = baseRevision
    const workspaceOptions = {
      cwd: workspace,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }
    const authorizedIssues = Array.isArray(directData?.['issues'])
      ? directData['issues'].filter(
          (value): value is number => typeof value === 'number' && Number.isSafeInteger(value),
        )
      : []
    const head = await input.git.run('git', ['rev-parse', 'HEAD'], workspaceOptions)
    if (head.exitCode !== 0 || head.stdout.trim() !== baseRevision) {
      fail(
        `the direct implementation checkout is not at the prepared branch commit ${baseRevision}; commit the plan on ${branch} before dispatch`,
      )
    }
    const dirty = await input.git.run(
      'git',
      ['status', '--porcelain', '--', `openspec/changes/${input.change}`],
      workspaceOptions,
    )
    if (dirty.exitCode !== 0 || dirty.stdout.trim() !== '') {
      fail(
        `the direct plan of "${input.change}" has uncommitted files; commit the complete plan on ${branch} before dispatch`,
      )
    }
    const listed = await input.git.run(
      'git',
      [
        'ls-tree',
        '-r',
        '-z',
        '--name-only',
        baseRevision,
        '--',
        `openspec/changes/${input.change}`,
      ],
      workspaceOptions,
    )
    if (listed.exitCode !== 0) {
      fail(`the direct plan of "${input.change}" could not be listed at ${baseRevision}`)
    }
    const prefix = `openspec/changes/${input.change}/`
    const files = new Map<string, string>()
    for (const path of listed.stdout.split('\0').filter((entry) => entry !== '')) {
      if (!path.startsWith(prefix)) continue
      const shown = await input.git.run(
        'git',
        ['show', `${baseRevision}:${path}`],
        workspaceOptions,
      )
      if (shown.exitCode !== 0) {
        fail(`the direct plan file ${path} could not be read at ${baseRevision}`)
      }
      files.set(path.slice(prefix.length), shown.stdout)
    }
    const described = describeChange(input.change, files)
    if (!described.complete) {
      fail(
        `the direct plan of "${input.change}" at ${baseRevision} is incomplete; commit proposal.md, design.md, tasks.md, .openspec.yaml, and its specs before dispatch`,
      )
    }
    const planIssues = issuesOf(files.get('proposal.md') ?? '')
    const wantedIssues = [...new Set(authorizedIssues)].sort((left, right) => left - right)
    if (
      planIssues.length !== wantedIssues.length ||
      wantedIssues.some((issue) => !planIssues.includes(issue))
    ) {
      fail(
        `the direct plan of "${input.change}" must carry one standalone Fixes #<n> line for every authorized issue (${wantedIssues.join(', ')})`,
      )
    }
    if (input.reviews === undefined) {
      fail(
        'the workflows review status service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
      )
    }
    const summaries = await input.reviews.summaries(workspace, [input.change])
    const summary = summaries[input.change]
    const spec = isRecord(summary) ? summary.spec : undefined
    if (!isRecord(spec) || spec.current !== true || spec.verdict !== 'PASS') {
      fail(
        `the direct plan of "${input.change}" has no current whole-spec PASS at ${baseRevision}; run the whole-spec review before dispatch`,
      )
    }
    if (input.openspec === undefined) {
      fail(
        'the OpenSpec validation runner is unavailable; direct entry needs strict plan validation',
      )
    }
    const validation = commandInvocation('openspec', ['validate', input.change, '--strict'])
    const validated = await input.openspec.run(
      validation.command,
      validation.args,
      workspaceOptions,
    )
    if (validated.exitCode !== 0) {
      fail(
        `openspec validate ${input.change} --strict failed on the direct plan: ${firstLine(validated.stdout || validated.stderr)}`,
      )
    }
  }
  // The plan is read from the fixed starting revision: a working tasks.md edit
  // at the same HEAD is never the plan this dispatch assigns.
  const shownPlan = await input.git.run(
    'git',
    ['show', `${baseRevision}:openspec/changes/${input.change}/tasks.md`],
    options,
  )
  if (shownPlan.exitCode !== 0 || shownPlan.stdout.trim() === '') {
    fail(
      `the selected plan of "${input.change}" at ${baseRevision} could not be read: ${firstLine(shownPlan.stderr) || 'empty tasks.md'}`,
    )
  }
  const plan = shownPlan.stdout
  const parsedTasks = planTasks(plan)
  const ordinals = new Map<string, number>()
  let ordinal = 0
  for (const line of plan.split(/\r?\n/u)) {
    const heading = /^##\s+(.+?)\s*$/u.exec(line)
    if (heading?.[1] === undefined) continue
    ordinal += 1
    ordinals.set(heading[1], ordinal)
  }
  interface WorkUnit {
    readonly lane: number
    readonly title: string
    readonly kind: 'section' | 'task'
    readonly taskId?: string
    readonly tasks: readonly PlanTask[]
  }
  const looseUnits: WorkUnit[] = parsedTasks
    .filter((task) => !task.checked && task.heading === undefined)
    .map((task, index) => ({
      lane: ordinals.size + index + 1,
      title: `${task.number} ${task.text}`,
      kind: 'task' as const,
      taskId: task.id,
      tasks: [task],
    }))
  let sectionUnits: WorkUnit[]
  if (input.lanes.length > 0) {
    sectionUnits = input.lanes.map((title) => {
      const lane = ordinals.get(title)
      if (lane === undefined) {
        fail(
          `the lane "${title}" is not a level-2 heading of ${input.change}/tasks.md; dispatch the titles the plan names`,
        )
      }
      return {
        lane,
        title,
        kind: 'section' as const,
        tasks: parsedTasks.filter((task) => !task.checked && task.heading === title),
      }
    })
  } else {
    const headings = [...ordinals.keys()].filter((title) =>
      parsedTasks.some((task) => !task.checked && task.heading === title),
    )
    sectionUnits = headings.map((title) => ({
      lane: ordinals.get(title) ?? 0,
      title,
      kind: 'section' as const,
      tasks: parsedTasks.filter((task) => !task.checked && task.heading === title),
    }))
  }
  const units: WorkUnit[] = [...sectionUnits, ...looseUnits]
  if (units.length === 0) {
    fail(
      `no unchecked task or level-2 heading is recorded in ${input.change}/tasks.md at ${baseRevision}; dispatch the titles the plan names`,
    )
  }
  const assignmentPath = laneAssignmentFile(input.root, input.change)
  const priorAssignment = await readStateJson<LaneAssignment>(assignmentPath)
  const sameAssignment =
    priorAssignment !== undefined &&
    priorAssignment.change === input.change &&
    priorAssignment.sha === baseRevision
  const priorLanes: LaneDispatch[] =
    sameAssignment && Array.isArray(priorAssignment?.lanes) ? [...priorAssignment.lanes] : []
  const priorAssignments: Array<{ lane: number; key: string; reviewRunId?: string }> =
    sameAssignment && Array.isArray(priorAssignment?.assignments)
      ? [...priorAssignment.assignments]
      : []
  const unitKeyOf = (unit: {
    readonly kind?: string
    readonly title: string
    readonly taskId?: string
  }): string =>
    unit.kind === 'task' && unit.taskId !== undefined
      ? `task:${unit.taskId}`
      : `section:${unit.title}`
  const priorKeys = new Set(priorLanes.map(unitKeyOf))
  const newUnits = units.filter((unit) => !priorKeys.has(unitKeyOf(unit))).slice(0, LANE_CAP)
  const dispatches: LaneDispatch[] = []
  const assignments: Array<{ lane: number; key: string; reviewRunId?: string }> = []
  for (const unit of newUnits) {
    const { lane, title, kind } = unit
    const worktree = worktreePath(input.root, input.change, lane)
    const laneBranchName = laneBranch(input.change, lane)
    await guardRefs('lane worktree creation')
    const existingBranch = await input.git.run(
      'git',
      ['rev-parse', '--verify', '--quiet', `refs/heads/${laneBranchName}`],
      options,
    )
    const worktreeExists = await access(worktree).then(
      () => true,
      () => false,
    )
    if (existingBranch.exitCode === 0) {
      const tip = existingBranch.stdout.trim()
      if (!COMMIT.test(tip)) {
        fail(
          `the existing lane branch ${laneBranchName} has no readable head; local work is preserved and the dispatch stops`,
        )
      }
      // The lane branch must descend from the prepared implementation commit:
      // a worktree from unrelated history is never accepted for this assignment.
      const based = await input.git.run(
        'git',
        ['merge-base', '--is-ancestor', baseRevision, tip],
        options,
      )
      if (based.exitCode !== 0) {
        fail(
          `the existing lane branch ${laneBranchName} at ${tip} does not contain the prepared commit ${baseRevision}; local work is preserved and the dispatch stops`,
        )
      }
      if (worktreeExists) {
        const head = await input.git.run('git', ['-C', worktree, 'rev-parse', 'HEAD'], options)
        if (head.exitCode !== 0 || head.stdout.trim() !== tip) {
          fail(
            `the existing worktree of lane ${String(lane)} does not belong to branch ${laneBranchName} at ${tip}; local work is preserved and the dispatch stops`,
          )
        }
        const checkedOut = await input.git.run(
          'git',
          ['-C', worktree, 'rev-parse', '--abbrev-ref', 'HEAD'],
          options,
        )
        if (checkedOut.exitCode !== 0 || checkedOut.stdout.trim() !== laneBranchName) {
          fail(
            `the existing worktree of lane ${String(lane)} is checked out on ${checkedOut.stdout.trim() || 'an unknown branch'}, not ${laneBranchName}; local work is preserved and the dispatch stops`,
          )
        }
      } else {
        await guardRefs('lane worktree creation')
        const added = await input.git.run(
          'git',
          ['worktree', 'add', worktree, laneBranchName],
          options,
        )
        if (added.exitCode !== 0) {
          fail(`lane ${String(lane)} worktree could not be reattached: ${firstLine(added.stderr)}`)
        }
      }
    } else {
      if (worktreeExists) {
        fail(
          `the worktree path ${worktree} exists without lane branch ${laneBranchName}; local work is preserved and the dispatch stops`,
        )
      }
      await guardRefs('lane worktree creation')
      const added = await input.git.run(
        'git',
        ['worktree', 'add', '-b', laneBranchName, worktree, branch],
        options,
      )
      if (added.exitCode !== 0) {
        fail(`lane ${String(lane)} worktree could not be created: ${firstLine(added.stderr)}`)
      }
    }
    const tasks = unit.tasks.map((task) => task.number)
    const taskIds = unit.tasks.map((task) => task.id)
    const expectedTaskIds =
      kind === 'task'
        ? taskIds
        : parsedTasks.filter((task) => task.heading === title).map((task) => task.id)
    const sectionKey = kind === 'section' ? sectionKeyOfTitle(title) : undefined
    const key = assignmentKey(input.change, baseRevision, lane, tasks)
    await guardRefs('assignment recording')
    await appendJournalEntry(input.root, {
      kind: 'assignment',
      key,
      phase: 'confirmed',
      runId: input.runId,
      change: input.change,
      data: {
        section: lane,
        heading: title,
        ...(sectionKey === undefined ? {} : { sectionKey }),
        worktree,
        tasks,
        taskIds,
        expectedTaskIds,
        kind,
        ...(unit.taskId === undefined ? {} : { taskId: unit.taskId }),
        revision: baseRevision,
        startingRevision: baseRevision,
        branch: laneBranchName,
        worker: `lane-${input.change}-${String(lane)}`,
        tag: `${input.change}#${String(lane)}`,
      },
    })
    assignments.push({ lane, key })
    dispatches.push({
      change: input.change,
      lane,
      title,
      branch: laneBranchName,
      worktree,
      worker: `lane-${input.change}-${String(lane)}`,
      tag: `${input.change}#${String(lane)}`,
      kind,
      ...(unit.taskId === undefined ? {} : { taskId: unit.taskId }),
    })
  }
  // The review wait reads this assignment: the list index is not the heading
  // position, so a skipped earlier section would read another lane's verdict.
  const allLanes: LaneDispatch[] = [...priorLanes]
  for (const dispatch of dispatches) {
    const key = unitKeyOf(dispatch)
    const existingIndex = allLanes.findIndex((entry) => unitKeyOf(entry) === key)
    if (existingIndex >= 0) allLanes[existingIndex] = dispatch
    else allLanes.push(dispatch)
  }
  const allAssignments = [...priorAssignments]
  for (const record of assignments) {
    if (!allAssignments.some((entry) => entry.key === record.key)) allAssignments.push(record)
  }
  const dispatchedKeys = new Set(allLanes.map(unitKeyOf))
  const queuedMap = new Map<string, QueuedLane>()
  for (const queuedUnit of Array.isArray(priorAssignment?.queued) ? priorAssignment.queued : []) {
    if (typeof queuedUnit?.title !== 'string' || typeof queuedUnit.lane !== 'number') continue
    const key = unitKeyOf(queuedUnit)
    if (!dispatchedKeys.has(key)) {
      queuedMap.set(key, {
        lane: queuedUnit.lane,
        title: queuedUnit.title,
        kind: queuedUnit.kind === 'task' ? 'task' : 'section',
        ...(typeof queuedUnit.taskId === 'string' ? { taskId: queuedUnit.taskId } : {}),
      })
    }
  }
  for (const unit of units) {
    const key = unitKeyOf(unit)
    if (dispatchedKeys.has(key) || queuedMap.has(key)) continue
    queuedMap.set(key, {
      lane: unit.lane,
      title: unit.title,
      kind: unit.kind,
      ...(unit.taskId === undefined ? {} : { taskId: unit.taskId }),
    })
  }
  const queued = [...queuedMap.values()]
  await writeJsonFile(assignmentPath, {
    change: input.change,
    sha: baseRevision,
    runId: input.runId,
    claimAttempt: renewed.claim.attempt,
    assignments: allAssignments,
    lanes: allLanes,
    ...(queued.length === 0 ? {} : { queued }),
  } satisfies LaneAssignment)
  await writeLaneHandoff({
    workspace,
    change: input.change,
    git: input.git,
    lanes: allLanes.map((dispatch) => ({ tag: dispatch.tag })),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  return dispatches
}

/** One explicit `workflows start` the skill must issue for a due unit. */
export interface LaneReviewStart {
  readonly change: string
  readonly definition: 'task-review'
  readonly section?: string
  readonly task?: string
}

/** The explicit review starts for a dispatched set of lanes. */
export function laneReviewStarts(change: string, lanes: readonly string[]): LaneReviewStart[] {
  const titles = lanes.length === 0 ? ['the change'] : lanes
  return titles.map((section) => ({ change, definition: 'task-review' as const, section }))
}

/** Explicit review starts matching what dispatch actually assigned. */
export function laneReviewStartsFor(
  change: string,
  dispatches: readonly LaneDispatch[],
): LaneReviewStart[] {
  return dispatches.map((dispatch) =>
    dispatch.kind === 'task' && dispatch.taskId !== undefined
      ? { change, definition: 'task-review' as const, task: dispatch.taskId }
      : { change, definition: 'task-review' as const, section: dispatch.title },
  )
}

export type LaneVerdict = 'PASS' | 'FINDINGS' | 'ERROR' | 'PENDING'

export interface LaneReview {
  readonly change: string
  readonly unit: string
  readonly verdict: LaneVerdict
}

export interface LaneAdvance {
  readonly done: boolean
  /** The first non-PASS verdict; the run stops and writes no verdict of its own. */
  readonly stop?: LaneReview
  readonly pending: readonly LaneReview[]
}

/**
 * Advance the lane wait. Only a current `PASS` completes a lane; a `FINDINGS`
 * or `ERROR` stops the run with the engine's verdict, and a pending unit keeps
 * the wait. The job never writes a verdict.
 */
export function advanceLanes(reviews: readonly LaneReview[]): LaneAdvance {
  const stop = reviews.find((review) => review.verdict === 'FINDINGS' || review.verdict === 'ERROR')
  if (stop !== undefined) return { done: false, stop, pending: [] }
  const pending = reviews.filter((review) => review.verdict === 'PENDING')
  return { done: pending.length === 0 && reviews.length > 0, pending }
}

/** The start time of one recorded workflows run in a lane worktree, when readable. */
async function reviewRunCreatedAt(worktree: string, runId: string): Promise<number | undefined> {
  if (!/^[A-Za-z0-9._:-]+$/u.test(runId)) return undefined
  const raw = await readFile(
    join(worktree, '.dsh', 'workflows', 'runs', `${runId}.json`),
    'utf8',
  ).catch(() => undefined)
  if (raw === undefined) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed)) return undefined
    const createdAt = parsed.createdAt
    if (typeof createdAt === 'number' && Number.isFinite(createdAt)) return createdAt
    if (typeof createdAt === 'string') {
      const at = Date.parse(createdAt)
      return Number.isNaN(at) ? undefined : at
    }
  } catch {
    return undefined
  }
  return undefined
}

/** The newest task-review run started for this assigned unit after dispatch. */
async function startedReviewRun(input: {
  readonly worktree: string
  readonly change: string
  readonly title: string
  readonly sectionKey?: string
  readonly taskId?: string
  readonly assignedAt: number
}): Promise<string | undefined> {
  if (input.assignedAt <= 0) return undefined
  const names = await readdir(join(input.worktree, '.dsh', 'workflows', 'runs')).catch(() => [])
  let best: { readonly id: string; readonly at: number } | undefined
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -'.json'.length)
    const raw = await readFile(
      join(input.worktree, '.dsh', 'workflows', 'runs', name),
      'utf8',
    ).catch(() => undefined)
    if (raw === undefined) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const definition = isRecord(parsed.definition) ? parsed.definition.id : parsed.definition
    if (definition !== 'task-review' && parsed.reviewRule !== 'task-review') continue
    const context = isRecord(parsed.context) ? parsed.context : undefined
    if (context === undefined || context.name !== input.change) continue
    if (input.taskId !== undefined) {
      if (context.taskId !== input.taskId) continue
    } else if (context.section !== input.sectionKey && context.section !== input.title) {
      continue
    }
    const createdAt =
      typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
        ? parsed.createdAt
        : typeof parsed.createdAt === 'string'
          ? Date.parse(parsed.createdAt)
          : Number.NaN
    if (Number.isNaN(createdAt) || createdAt < input.assignedAt) continue
    if (best === undefined || createdAt > best.at) best = { id, at: createdAt }
  }
  return best?.id
}

/**
 * The verdict of each lane that was actually started, read from that lane's own
 * worktree: only a settled task review has a verdict, and a lane whose unit never
 * settled stays pending. A lane whose worktree the dispatch never created never
 * settles either, so it can never complete the wait.
 */
export async function laneReviews(input: {
  readonly root: string
  readonly change: string
  readonly reviews: ReviewStatusApi
}): Promise<LaneReview[]> {
  const assignmentStatus = input.reviews.assignmentStatus
  if (assignmentStatus === undefined) {
    fail(
      'the workflows review status service cannot report assignment-bound verdicts; update the dsh-studio-workflows row and start a fresh session',
    )
  }
  const initialAssignment = await readStateJson<LaneAssignment>(
    laneAssignmentFile(input.root, input.change),
  )
  if (
    initialAssignment === undefined ||
    !Array.isArray(initialAssignment.lanes) ||
    initialAssignment.lanes.length === 0
  ) {
    fail(
      `no lane assignment is recorded for "${input.change}"; dispatch the change before reading its status`,
    )
  }
  let assignment: LaneAssignment = initialAssignment
  const journal = await readJournal(input.root)
  const verdictOf = (status: AssignmentReviewStatus['status']): LaneVerdict =>
    status === 'current-pass'
      ? 'PASS'
      : status === 'current-findings'
        ? 'FINDINGS'
        : status === 'current-error'
          ? 'ERROR'
          : 'PENDING'
  const reviews: LaneReview[] = []
  for (const assigned of assignment.lanes) {
    const headingOrdinal = assigned.lane
    if (
      !isRecord(assigned) ||
      typeof assigned.title !== 'string' ||
      typeof assigned.worktree !== 'string'
    ) {
      fail(`the lane assignment of "${input.change}" is unreadable; dispatch the change again`)
    }
    // Bind the wait to the confirmed dispatch fact: the lane worktree,
    // revision and stable task ids assigned to this dispatch. A stale PASS
    // from earlier work or a moved worktree never completes it.
    const bound = Array.isArray(assignment.assignments)
      ? assignment.assignments.find((record) => isRecord(record) && record.lane === assigned.lane)
      : undefined
    const key = isRecord(bound) && typeof bound.key === 'string' ? bound.key : undefined
    const fact =
      key === undefined ? undefined : latestAssignmentFact(journal?.entries, key, input.change)
    const data = fact?.data
    const taskIds =
      data !== undefined &&
      Array.isArray(data['taskIds']) &&
      data['taskIds'].length > 0 &&
      data['taskIds'].every((task) => typeof task === 'string')
        ? (data['taskIds'] as string[])
        : undefined
    const expectedTaskIds =
      data !== undefined &&
      Array.isArray(data['expectedTaskIds']) &&
      data['expectedTaskIds'].length > 0 &&
      data['expectedTaskIds'].every((task) => typeof task === 'string')
        ? (data['expectedTaskIds'] as string[])
        : undefined
    const kind = assigned.kind === 'task' ? 'task' : 'section'
    const taskId = typeof assigned.taskId === 'string' ? assigned.taskId : undefined
    if (
      taskIds === undefined ||
      expectedTaskIds === undefined ||
      data?.['worktree'] !== assigned.worktree ||
      data?.['revision'] !== assignment.sha ||
      data?.['section'] !== assigned.lane ||
      data?.['heading'] !== assigned.title ||
      (kind === 'task' && (taskId === undefined || !taskIds.includes(taskId)))
    ) {
      fail(
        `the lane assignment of "${input.change}" (${assigned.title}) is not bound to its confirmed dispatch; dispatch the change again`,
      )
    }
    const startingRevision =
      typeof data?.['startingRevision'] === 'string' ? data['startingRevision'] : assignment.sha
    if (startingRevision !== assignment.sha) {
      fail(
        `the lane assignment of "${input.change}" (${assigned.title}) names another starting revision; dispatch the change again`,
      )
    }
    const sectionKey =
      kind === 'section'
        ? typeof data?.['sectionKey'] === 'string'
          ? data['sectionKey']
          : sectionKeyOfTitle(assigned.title)
        : undefined
    const assignedAt = fact === undefined ? 0 : Date.parse(fact.at)
    const persistedRunId =
      isRecord(bound) && typeof bound.reviewRunId === 'string' ? bound.reviewRunId : undefined
    const legacyRunId = typeof data?.['reviewRunId'] === 'string' ? data['reviewRunId'] : undefined
    const discoveredRunId = await startedReviewRun({
      worktree: assigned.worktree,
      change: input.change,
      title: assigned.title,
      ...(sectionKey === undefined ? {} : { sectionKey }),
      ...(taskId === undefined ? {} : { taskId }),
      assignedAt: Number.isNaN(assignedAt) ? 0 : assignedAt,
    })
    const recordedRunId = discoveredRunId ?? persistedRunId ?? legacyRunId
    if (recordedRunId !== undefined && key !== undefined && recordedRunId !== persistedRunId) {
      assignment = await persistAssignmentReviewRunId({
        root: input.root,
        change: input.change,
        assignment,
        lane: assigned.lane,
        key,
        reviewRunId: recordedRunId,
        ...(fact === undefined ? {} : { fact }),
      })
    }
    const status = await assignmentStatus(
      assigned.worktree,
      kind === 'task' && taskId !== undefined
        ? {
            change: input.change,
            worktree: assigned.worktree,
            startingRevision,
            kind: 'task',
            taskId,
            assignedTaskIds: [taskId],
            ...(recordedRunId === undefined ? {} : { runId: recordedRunId }),
          }
        : {
            change: input.change,
            worktree: assigned.worktree,
            startingRevision,
            kind: 'section',
            sectionKey,
            headingOrdinal,
            assignedTaskIds: expectedTaskIds,
            ...(recordedRunId === undefined ? {} : { runId: recordedRunId }),
          },
    )
    const statusRunAt =
      status.runId === undefined || status.status !== 'current-pass'
        ? undefined
        : await reviewRunCreatedAt(assigned.worktree, status.runId)
    const oldRun =
      statusRunAt !== undefined &&
      !Number.isNaN(assignedAt) &&
      assignedAt > 0 &&
      statusRunAt < assignedAt
    const checked = status.checkedTaskIds ?? []
    const confirmedByHost =
      recordedRunId !== undefined &&
      status.runId === recordedRunId &&
      status.current &&
      taskIds.every((task) => checked.includes(task))
    const verdict =
      status.status === 'current-pass' && !oldRun
        ? confirmedByHost
          ? 'PASS'
          : 'PENDING'
        : oldRun
          ? 'PENDING'
          : verdictOf(status.status)
    reviews.push({ change: input.change, unit: assigned.title, verdict })
  }
  for (const queuedUnit of Array.isArray(assignment.queued) ? assignment.queued : []) {
    if (isRecord(queuedUnit) && typeof queuedUnit.title === 'string') {
      reviews.push({ change: input.change, unit: queuedUnit.title, verdict: 'PENDING' })
    }
  }
  return reviews
}

// ---------------------------------------------------------------------------
// Implementation pull request
// ---------------------------------------------------------------------------

/** The `git push` environment the app installation token travels in, never an argument. */
export function pushEnvironment(
  token: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const authorization = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
  return {
    ...base,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authorization}`,
  }
}

/**
 * The HTTPS GitHub URL every app push uses: the installation token only rides an
 * `https://github.com/` header, so an SSH or foreign origin is never pushed with
 * the machine's own credentials.
 */
export async function appPushUrl(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<string> {
  const remote = await input.git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (remote.exitCode !== 0) {
    fail(`the origin remote could not be read: ${firstLine(remote.stderr)}`)
  }
  const url = githubHttpsUrl(remote.stdout)
  if (url === undefined) {
    fail(
      `the origin remote "${remote.stdout.trim()}" is not a GitHub HTTPS or SSH URL; set an origin the app token can push, for example https://github.com/owner/repo.git`,
    )
  }
  return url
}

/**
 * The automation checkout the bootstrap recorded. The owner's main checkout is
 * never a job workspace, so a mutating action refuses before it writes.
 */
async function requireTaskBinding(root: string): Promise<void> {
  const binding = await readTaskBinding(root)
  if (binding === undefined || !samePath(binding.checkout, root)) {
    fail(
      'run the implementation job in the automation checkout recorded by "backlog_admin" with action "bootstrap"; this working root is not that checkout',
    )
  }
}

/**
 * Why a safe point must not write: this run no longer holds a live checkout
 * lock, or the checkout moved off the branch and revision the operation acts
 * on. Undefined means the operation may proceed.
 */
async function checkoutRefusal(input: {
  readonly root: string
  readonly checkout?: string
  readonly runId: string
  readonly git: CommandRunner
  readonly action: string
  /** The job that acquired the lock; omitted, the run id alone names the owner. */
  readonly job?: string
  readonly expectedBranch?: string
  readonly expectedRevision?: string
  /** The clock is read again after the slow HEAD reads, never pinned here. */
  readonly clock?: Clock
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const ownership = await verifyCheckoutLock({
    root: input.root,
    ...(input.checkout === undefined ? {} : { checkout: input.checkout }),
    runId: input.runId,
    git: input.git,
    ...(input.job === undefined ? {} : { job: input.job }),
    ...(input.expectedBranch === undefined ? {} : { expectedBranch: input.expectedBranch }),
    ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
    now: input.clock ?? Date.now,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (ownership.owned) return undefined
  const state =
    ownership.reason === 'missing'
      ? 'the checkout lock is missing'
      : ownership.reason === 'foreign'
        ? `the checkout lock is foreign (run "${ownership.holder?.runId ?? ''}")`
        : ownership.reason === 'expired'
          ? 'the checkout lock is expired'
          : ownership.reason === 'branch'
            ? `the checkout branch is "${ownership.actual ?? ''}", not "${ownership.expected ?? ''}"`
            : `the checkout revision is "${ownership.actual ?? ''}", not "${ownership.expected ?? ''}"`
  return `${state}; acquire the checkout lock with backlog_lock for run "${input.runId}" before the ${input.action}`
}

/** Where one external publication sits: its stable slot, target, and exact revision. */
interface Publication {
  readonly slot: string
  readonly destination: string
  readonly revision: string
  readonly branch?: string
  readonly change?: string
  readonly issues?: readonly number[]
}

type PublicationClaim =
  | { readonly state: 'confirmed'; readonly entry: JournalEntry }
  | { readonly state: 'attempted'; readonly attempt: string }

/** The destination and revision one recorded publication fact carries. */
function publicationTuple(
  entry: JournalEntry,
): { readonly destination: string; readonly revision: string } | undefined {
  const destination = entry.data?.['destination']
  const revision = entry.data?.['revision']
  if (typeof destination !== 'string' || typeof revision !== 'string') return undefined
  return { destination, revision }
}

/**
 * The confirmed fact of this run's publication slot. A different destination or
 * a different revision under one slot is a second publication of the same
 * intent, so it refuses and names the recorded tuple instead of sending.
 */
async function recordedPublication(
  root: string,
  input: { readonly runId: string } & Publication,
): Promise<JournalEntry | undefined> {
  const journal = await readJournal(root)
  const facts = (journal?.entries ?? []).filter(
    (entry) =>
      entry.kind === 'publication' &&
      entry.key === input.slot &&
      (entry.owner?.job ?? PUBLICATION_JOB) === PUBLICATION_JOB &&
      (entry.owner?.runId ?? entry.runId ?? '') === input.runId,
  )
  for (const fact of facts) {
    const tuple = publicationTuple(fact)
    if (tuple === undefined) continue
    if (tuple.destination === input.destination && tuple.revision === input.revision) continue
    fail(
      `run "${input.runId}" already recorded the publication of "${tuple.destination}" at ${tuple.revision} (${fact.phase}); "${input.destination}" at ${input.revision} is a different destination or revision, so nothing was published — retry the recorded tuple or start a new run`,
    )
  }
  return facts.find((fact) => fact.phase === 'confirmed')
}

/**
 * Record the publication intent before the external action and return its fresh
 * attempt, or the confirmed fact a repeat must not send again. An unconfirmed
 * intent is what a retry resumes.
 */
async function beginPublication(
  root: string,
  input: { readonly runId: string } & Publication,
): Promise<PublicationClaim> {
  const confirmed = await recordedPublication(root, input)
  if (confirmed !== undefined) return { state: 'confirmed', entry: confirmed }
  const attempt = randomUUID()
  await appendJournalEntry(root, {
    kind: 'publication',
    key: input.slot,
    phase: 'attempted',
    runId: input.runId,
    owner: { job: PUBLICATION_JOB, runId: input.runId },
    attempt,
    ...(input.change === undefined ? {} : { change: input.change }),
    data: {
      destination: input.destination,
      revision: input.revision,
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.issues === undefined ? {} : { issues: [...input.issues] }),
    },
  })
  return { state: 'attempted', attempt }
}

/** Confirm the tuple under the same attempt after the action and its read-back succeeded. */
async function confirmPublication(
  root: string,
  input: {
    readonly runId: string
    readonly attempt: string
    readonly number?: number
    readonly url?: string
    readonly issues?: readonly number[]
    readonly meta?: Readonly<Record<string, JournalValue>>
  } & Publication,
): Promise<void> {
  await appendJournalEntry(root, {
    kind: 'publication',
    key: input.slot,
    phase: 'confirmed',
    runId: input.runId,
    owner: { job: PUBLICATION_JOB, runId: input.runId },
    attempt: input.attempt,
    ...(input.change === undefined ? {} : { change: input.change }),
    data: {
      destination: input.destination,
      revision: input.revision,
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.number === undefined ? {} : { number: input.number }),
      ...(input.url === undefined ? {} : { url: input.url }),
      ...(input.issues === undefined ? {} : { issues: [...input.issues] }),
      ...(input.meta ?? {}),
    },
  })
}

/** The pull-request read-back a confirmed implementation publication carries. */
function openedFromPublication(
  entry: JournalEntry,
  branch: string,
  head: string,
): OpenedPullRequest {
  const number = entry.data?.['number']
  const url = entry.data?.['url']
  if (typeof number !== 'number' || typeof url !== 'string') {
    fail(
      `the confirmed publication in slot "${entry.key}" carries no read-back; inspect the journal`,
    )
  }
  const recorded = entry.data?.['issues']
  return {
    number,
    url,
    branch,
    head,
    issues: Array.isArray(recorded)
      ? recorded.filter((issue): issue is number => typeof issue === 'number')
      : [],
  }
}

/** Whether a recorded task-id list is the same coverage in any order. */
function sameTaskIds(value: unknown, ids: readonly string[]): boolean {
  if (!Array.isArray(value) || value.length !== ids.length) return false
  const seen = new Set(value)
  return ids.every((id) => seen.has(id))
}

/**
 * Whether the journal proves this run already consumed exactly this review for
 * this assignment: the retry of a failed publication resumes that intent
 * instead of refusing its own earlier consumption.
 */
async function reviewConsumedFor(input: {
  readonly root: string
  readonly runId: string
  readonly reviewId: string
  readonly assignment: string
  readonly coverage: readonly string[]
}): Promise<boolean> {
  const journal = await readJournal(input.root)
  return (journal?.entries ?? []).some(
    (entry) =>
      entry.kind === 'review' &&
      entry.phase === 'consumed' &&
      entry.key === input.reviewId &&
      (entry.runId ?? '') === input.runId &&
      entry.data?.['assignment'] === input.assignment &&
      sameTaskIds(entry.data?.['coverage'], input.coverage),
  )
}

/** The attempt of this run's unconfirmed intent for the exact publication tuple. */
async function pendingPublication(
  root: string,
  input: { readonly runId: string } & Publication,
): Promise<string | undefined> {
  const journal = await readJournal(root)
  const matching = (journal?.entries ?? []).filter((entry) => {
    if (
      entry.kind !== 'publication' ||
      entry.key !== input.slot ||
      entry.phase !== 'attempted' ||
      (entry.owner?.job ?? PUBLICATION_JOB) !== PUBLICATION_JOB ||
      (entry.owner?.runId ?? entry.runId ?? '') !== input.runId
    ) {
      return false
    }
    const tuple = publicationTuple(entry)
    return tuple?.destination === input.destination && tuple.revision === input.revision
  })
  return matching[matching.length - 1]?.attempt
}

/** The external state one attempted publication is observed in. */
type PublicationObservation =
  | {
      readonly outcome: 'confirmed' | 'published' | 'refused'
      readonly number?: number
      readonly url?: string
    }
  | { readonly outcome: 'unresolved'; readonly detail: string }

/** Parse the owner/name of a normalized GitHub HTTPS remote URL. */
function repositoryOfRemoteUrl(url: string): string | undefined {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/iu.exec(url.trim())
  return match?.[1] !== undefined && match[2] !== undefined ? `${match[1]}/${match[2]}` : undefined
}

/** The repository GitHub must report for this automation checkout. */
async function expectedRepository(input: {
  readonly config: BacklogConfig
  readonly root: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<string> {
  const configured = input.config.repository?.trim() ?? ''
  if (/^[^/\s]+\/[^/\s]+$/u.test(configured)) return configured
  const remote = await input.git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (remote.exitCode !== 0) {
    fail(`the origin remote could not be read: ${firstLine(remote.stderr)}`)
  }
  const url = githubHttpsUrl(remote.stdout)
  const repository = url === undefined ? undefined : repositoryOfRemoteUrl(url)
  if (repository === undefined) {
    fail(
      `the origin remote "${remote.stdout.trim()}" is not a GitHub HTTPS or SSH URL; set an origin the app token can push, for example https://github.com/owner/repo.git`,
    )
  }
  return repository
}

/**
 * One mandatory identity check for a newly created or recovered implementation
 * pull request: app author, exact repository and branch pair, exact commit,
 * stage label, closing-keyword-free body, and every covered issue link.
 */
async function verifyImplementationPullRequest(input: {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly config: BacklogConfig
  readonly number: number
  readonly branch: string
  readonly head: string
  readonly issues: readonly number[]
  readonly repository: string
  readonly signal?: AbortSignal
}): Promise<{ readonly number: number; readonly url: string }> {
  const viewed = await input.gh.run(
    'gh',
    [
      'pr',
      'view',
      String(input.number),
      '--json',
      'number,headRefName,baseRefName,headRefOid,body,state,url,labels,author,headRepository,headRepositoryOwner,baseRepository',
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (viewed.exitCode !== 0) {
    fail(`the implementation pull request could not be read back: ${firstLine(viewed.stderr)}`)
  }
  const read = parseJson(viewed.stdout, 'gh pr view')
  if (!isRecord(read) || read.number !== input.number) {
    fail('the implementation pull request read back another number')
  }
  if (
    read.headRefName !== input.branch ||
    read.baseRefName !== TARGET_BRANCH ||
    read.state !== 'OPEN'
  ) {
    fail('the implementation pull request read back the wrong branch pair or state')
  }
  if (typeof read.headRefOid !== 'string' || read.headRefOid !== input.head) {
    fail(
      `the implementation pull request read back head ${typeof read.headRefOid === 'string' ? read.headRefOid : 'missing'}, not the published commit ${input.head}`,
    )
  }
  const [owner, name] = input.repository.split('/')
  const accountLogin = (value: unknown): string | undefined =>
    isRecord(value) && typeof value.login === 'string' ? value.login : undefined
  const repositoryName = (value: unknown): string | undefined => {
    if (!isRecord(value)) return undefined
    if (typeof value.nameWithOwner === 'string') return value.nameWithOwner
    const repositoryOwner = accountLogin(value.owner)
    if (typeof value.name === 'string' && repositoryOwner !== undefined) {
      return `${repositoryOwner}/${value.name}`
    }
    return undefined
  }
  if (
    read.isCrossRepository === true ||
    accountLogin(read.headRepositoryOwner)?.toLowerCase() !== owner?.toLowerCase() ||
    repositoryName(read.headRepository)?.toLowerCase() !== input.repository.toLowerCase() ||
    repositoryName(read.baseRepository)?.toLowerCase() !== input.repository.toLowerCase()
  ) {
    fail(
      `the implementation pull request is not in the expected repository ${input.repository}; refusing the foreign resource`,
    )
  }
  const labels = Array.isArray(read.labels)
    ? read.labels.flatMap((label) =>
        typeof label === 'string'
          ? [label]
          : isRecord(label) && typeof label.name === 'string'
            ? [label.name]
            : [],
      )
    : undefined
  if (labels === undefined || !labels.includes(input.config.labels.changeApplying)) {
    fail(
      `the implementation pull request is missing the "${input.config.labels.changeApplying}" label`,
    )
  }
  const identity = await readIdentity(input.root)
  if (identity === undefined) {
    fail(
      'the app identity is not recorded in this checkout; refusing the implementation pull request',
    )
  }
  const author = isRecord(read.author) ? read.author : undefined
  const app =
    identity.appAccountId === undefined
      ? identity.appLogin
      : { login: identity.appLogin, id: identity.appAccountId }
  if (!isAppAccount(author, app)) {
    fail(
      `the implementation pull request was not authored by the app ${identity.appLogin}; refusing the foreign resource`,
    )
  }
  const readBody = typeof read.body === 'string' ? read.body : ''
  if (CLOSING_KEYWORD.test(readBody)) {
    fail('the created implementation pull request read back with a GitHub issue-closing keyword')
  }
  const refs = attributedIssues(readBody)
  for (const issue of input.issues) {
    if (!refs.includes(issue)) {
      fail(`the created pull request read back without "Refs #${String(issue)}"`)
    }
  }
  const extra = refs.filter((issue) => !input.issues.includes(issue))
  if (extra.length > 0) {
    fail(
      `the created pull request read back with unexpected issue references (${extra.map((issue) => `#${String(issue)}`).join(', ')})`,
    )
  }
  const url = typeof read.url === 'string' ? read.url.trim() : ''
  const expectedUrl = new RegExp(
    `^https://github\\.com/${(owner ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/${(name ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/pull/${String(input.number)}/?$`,
    'iu',
  )
  if (!expectedUrl.test(url)) {
    fail(
      `the implementation pull request read back without its exact repository URL for ${input.repository}#${String(input.number)}`,
    )
  }
  return { number: input.number, url }
}

/** The command seams the publication confirmer reads the tracker and remote through. */
interface PublicationConfirmer {
  readonly root: string
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly token: () => Promise<string>
  readonly config: BacklogConfig
  readonly signal?: AbortSignal
}

/** Read one attempted publication's external state: its target, not its record. */
async function observePublication(
  input: PublicationConfirmer,
  fact: JournalEntry,
): Promise<PublicationObservation> {
  const tuple = publicationTuple(fact)
  const branch = fact.data?.['branch']
  if (tuple === undefined || typeof branch !== 'string') {
    return {
      outcome: 'unresolved',
      detail: 'the attempt records no destination, revision, and branch',
    }
  }
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  if (tuple.destination.startsWith('pr/')) {
    const token = await input.token()
    const listed = await input.gh.run(
      'gh',
      [
        'pr',
        'list',
        '--state',
        'all',
        '--head',
        branch,
        '--limit',
        String(PR_LIST_LIMIT),
        '--json',
        'number,state',
      ],
      { cwd: input.root, env: appTokenEnv(token), ...signal },
    )
    if (listed.exitCode !== 0) {
      return { outcome: 'unresolved', detail: firstLine(listed.stderr) }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(listed.stdout)
    } catch {
      return { outcome: 'unresolved', detail: 'the pull-request list is unreadable' }
    }
    if (!Array.isArray(parsed) || parsed.length >= PR_LIST_LIMIT) {
      return { outcome: 'unresolved', detail: 'the pull-request inventory is incomplete' }
    }
    if (parsed.length === 0) return { outcome: 'refused' }
    if (parsed.length > 1) {
      return {
        outcome: 'unresolved',
        detail: `branch ${branch} has ${String(parsed.length)} pull requests; the publication is ambiguous`,
      }
    }
    const found = parsed[0]
    if (!isRecord(found) || typeof found.number !== 'number') {
      return { outcome: 'unresolved', detail: 'the pull request carries no readable number' }
    }
    const rawIssues = fact.data?.['issues']
    const issues = Array.isArray(rawIssues)
      ? rawIssues.filter(
          (issue): issue is number =>
            typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0,
        )
      : []
    if (issues.length === 0) {
      return {
        outcome: 'unresolved',
        detail: 'the attempt records no issue references to verify the pull request',
      }
    }
    try {
      const repository = await expectedRepository({
        config: input.config,
        root: input.root,
        git: input.git,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      const verified = await verifyImplementationPullRequest({
        root: input.root,
        gh: input.gh,
        token,
        config: input.config,
        number: found.number,
        branch,
        head: tuple.revision,
        issues,
        repository,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      return { outcome: 'confirmed', number: verified.number, url: verified.url }
    } catch (error) {
      return {
        outcome: 'unresolved',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  }
  if (tuple.destination.startsWith('branch/')) {
    const pushUrl = await appPushUrl({ root: input.root, git: input.git, ...signal }).catch(
      () => undefined,
    )
    if (pushUrl === undefined) {
      return { outcome: 'unresolved', detail: 'the origin remote could not be read' }
    }
    const token = await input.token()
    const remote = await input.git.run('git', ['ls-remote', pushUrl, `refs/heads/${branch}`], {
      cwd: input.root,
      env: pushEnvironment(token),
      ...signal,
    })
    if (remote.exitCode !== 0) {
      return { outcome: 'unresolved', detail: firstLine(remote.stderr) }
    }
    const line = remote.stdout.trim().split('\n')[0]?.trim() ?? ''
    if (line === '') return { outcome: 'refused' }
    const observed = line.split(/\s+/u)[0] ?? ''
    return observed === tuple.revision ? { outcome: 'confirmed' } : { outcome: 'published' }
  }
  return { outcome: 'unresolved', detail: `"${tuple.destination}" is not a known destination` }
}

/**
 * Reconcile the unfinished publications of an expired implementation run with
 * the tracker: each attempt is journaled as confirmed, published, or refused
 * from what the external target shows, so the next owner can take the expired
 * lease instead of being refused for an outcome nobody wrote. A claim stays the
 * claim tool's own confirmation, and an unreadable target stays unresolved.
 */
async function reconcileExpiredPublications(
  input: PublicationConfirmer & { readonly clock?: Clock },
): Promise<void> {
  await reconcileExpiration(input.root, {
    ...(input.clock === undefined ? {} : { clock: input.clock }),
    confirm: async (_fact, unfinished) => {
      let resolved = true
      for (const work of unfinished) {
        const entry = work.entry
        if (work.kind !== 'publication' || entry === undefined) {
          resolved = false
          continue
        }
        const observation = await observePublication(input, entry)
        if (observation.outcome === 'unresolved') {
          resolved = false
          continue
        }
        const tuple = publicationTuple(entry)
        await appendJournalEntry(input.root, {
          kind: 'publication',
          key: entry.key,
          phase: observation.outcome,
          ...(entry.runId === undefined ? {} : { runId: entry.runId }),
          ...(entry.owner === undefined ? {} : { owner: entry.owner }),
          ...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
          ...(entry.change === undefined ? {} : { change: entry.change }),
          ...(entry.issue === undefined ? {} : { issue: entry.issue }),
          data: {
            destination: tuple?.destination ?? '',
            revision: tuple?.revision ?? '',
            ...(observation.number === undefined ? {} : { number: observation.number }),
            ...(observation.url === undefined ? {} : { url: observation.url }),
          },
        })
      }
      return resolved
    },
  })
}

function fixesOf(text: string): number[] {
  const issues: number[] = []
  for (const line of markdownProseLines(text)) {
    const match = /^Fixes #(\d+)$/u.exec(line)
    if (match?.[1] !== undefined) issues.push(Number(match[1]))
  }
  return issues
}

async function changeNames(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

/**
 * The change name an archive directory carries: the creation date prefix is
 * removed exactly once, and the rest must match the change name in full, so
 * `2026-07-03-add-auth` is never the archive of `auth`.
 */
export function archivedChangeName(directory: string): string {
  return directory.replace(/^\d{4}-\d{2}-\d{2}-/u, '')
}

async function fileNames(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
}

function pullRequestNumber(url: string): number {
  const match = /\/pull\/(\d+)\s*$/u.exec(url.trim())
  if (match?.[1] === undefined) fail('the created pull-request number could not be read back')
  return Number(match[1])
}

export interface ImplementationPullRequestInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly change: string
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly token: string
  readonly title: string
  readonly body?: string
  /** The workflows task-review coverage every checked task must pass. */
  readonly reviews: ReviewStatusApi
  /** The run that holds the checkout lock; a lost lock publishes nothing. */
  readonly runId: string
  readonly now?: number
  /** The live clock every pre-write lock check reads; never the pinned `now`. */
  readonly clock?: Clock
  readonly signal?: AbortSignal
}

export interface OpenedPullRequest {
  readonly number: number
  readonly url: string
  readonly branch: string
  readonly head: string
  readonly issues: readonly number[]
}

/**
 * Open the one app-authored implementation pull request for a change after the
 * lane integration. The plan stays under `openspec/changes/<name>/` (never
 * archived), the shared version is unchanged, every task is checked with its
 * committed review record, and the body uses `Refs #<n>` only.
 */
async function verifyIntegratedReviews(input: {
  readonly root: string
  readonly workspace: string
  readonly assembledHead: string
  readonly change: string
  readonly assignment: LaneAssignment
  readonly reviews: ReviewStatusApi
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<void> {
  const assignmentStatus = input.reviews.assignmentStatus
  if (assignmentStatus === undefined) {
    fail(
      'the workflows review status service cannot report assignment-bound verdicts; update the dsh-studio-workflows row and start a fresh session',
    )
  }
  const journal = await readJournal(input.root)
  let assignment = input.assignment
  for (const assigned of assignment.lanes) {
    if (
      !isRecord(assigned) ||
      typeof assigned.title !== 'string' ||
      typeof assigned.worktree !== 'string'
    ) {
      fail(`the lane assignment of "${input.change}" is unreadable; dispatch the change again`)
    }
    const bound = Array.isArray(assignment.assignments)
      ? assignment.assignments.find((record) => isRecord(record) && record.lane === assigned.lane)
      : undefined
    const key = isRecord(bound) && typeof bound.key === 'string' ? bound.key : undefined
    const fact =
      key === undefined ? undefined : latestAssignmentFact(journal?.entries, key, input.change)
    const data = fact?.data
    const taskIds =
      data !== undefined &&
      Array.isArray(data['taskIds']) &&
      data['taskIds'].length > 0 &&
      data['taskIds'].every((task) => typeof task === 'string')
        ? (data['taskIds'] as string[])
        : undefined
    const expectedTaskIds =
      data !== undefined &&
      Array.isArray(data['expectedTaskIds']) &&
      data['expectedTaskIds'].length > 0 &&
      data['expectedTaskIds'].every((task) => typeof task === 'string')
        ? (data['expectedTaskIds'] as string[])
        : undefined
    const kind = assigned.kind === 'task' ? 'task' : 'section'
    const taskId = typeof assigned.taskId === 'string' ? assigned.taskId : undefined
    if (
      taskIds === undefined ||
      expectedTaskIds === undefined ||
      data?.['worktree'] !== assigned.worktree ||
      data?.['revision'] !== input.assignment.sha ||
      data?.['section'] !== assigned.lane ||
      data?.['heading'] !== assigned.title ||
      (kind === 'task' && (taskId === undefined || !taskIds.includes(taskId)))
    ) {
      fail(
        `the lane assignment of "${input.change}" (${assigned.title}) is not bound to its confirmed dispatch; dispatch the change again`,
      )
    }
    const startingRevision =
      typeof data?.['startingRevision'] === 'string'
        ? data['startingRevision']
        : input.assignment.sha
    const sectionKey =
      kind === 'section'
        ? typeof data?.['sectionKey'] === 'string'
          ? data['sectionKey']
          : sectionKeyOfTitle(assigned.title)
        : undefined
    const assignedAt = fact === undefined ? 0 : Date.parse(fact.at)
    const persistedRunId =
      isRecord(bound) && typeof bound.reviewRunId === 'string' ? bound.reviewRunId : undefined
    const legacyRunId = typeof data?.['reviewRunId'] === 'string' ? data['reviewRunId'] : undefined
    const discoveredRunId = await startedReviewRun({
      worktree: assigned.worktree,
      change: input.change,
      title: assigned.title,
      ...(sectionKey === undefined ? {} : { sectionKey }),
      ...(taskId === undefined ? {} : { taskId }),
      assignedAt: Number.isNaN(assignedAt) ? 0 : assignedAt,
    })
    const recordedRunId = discoveredRunId ?? persistedRunId ?? legacyRunId
    if (recordedRunId !== undefined && key !== undefined && recordedRunId !== persistedRunId) {
      assignment = await persistAssignmentReviewRunId({
        root: input.root,
        change: input.change,
        assignment,
        lane: assigned.lane,
        key,
        reviewRunId: recordedRunId,
        ...(fact === undefined ? {} : { fact }),
      })
    }
    const status = await assignmentStatus(
      assigned.worktree,
      kind === 'task' && taskId !== undefined
        ? {
            change: input.change,
            worktree: assigned.worktree,
            startingRevision,
            kind: 'task',
            taskId,
            assignedTaskIds: [taskId],
            ...(recordedRunId === undefined ? {} : { runId: recordedRunId }),
          }
        : {
            change: input.change,
            worktree: assigned.worktree,
            startingRevision,
            kind: 'section',
            sectionKey,
            headingOrdinal: assigned.lane,
            assignedTaskIds: expectedTaskIds,
            ...(recordedRunId === undefined ? {} : { runId: recordedRunId }),
          },
    )
    const checked = status.checkedTaskIds ?? []
    if (
      status.status !== 'current-pass' ||
      !status.current ||
      recordedRunId === undefined ||
      status.runId !== recordedRunId ||
      !taskIds.every((task) => checked.includes(task))
    ) {
      fail(
        `the integrated inputs of "${input.change}" (${assigned.title}) do not match a current task-review PASS (${status.reason}); run the affected task review again before publication`,
      )
    }
  }
  // The assembled branch must include every delivered lane head recorded in
  // the shared handoff; a local review record in another worktree is never
  // required here.
  const handoff = await readStateJson<{
    readonly lanes?: readonly { readonly lane?: unknown; readonly head?: unknown }[]
  }>(laneHandoffFile(input.workspace, input.change))
  const delivered = new Map<string, string>()
  for (const lane of handoff?.lanes ?? []) {
    if (
      isRecord(lane) &&
      typeof lane.lane === 'string' &&
      typeof lane.head === 'string' &&
      COMMIT.test(lane.head)
    ) {
      delivered.set(lane.lane, lane.head)
    }
  }
  for (const assigned of assignment.lanes) {
    if (!isRecord(assigned) || typeof assigned.tag !== 'string') continue
    const head = delivered.get(assigned.tag)
    if (head === undefined) {
      fail(
        `the lane handoff of "${input.change}" carries no readable delivered head for ${assigned.tag}; deliver the lane commits before publication`,
      )
    }
    const included = await input.git.run(
      'git',
      ['merge-base', '--is-ancestor', head, input.assembledHead],
      {
        cwd: input.workspace,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
    )
    if (included.exitCode !== 0) {
      fail(
        `the delivered lane head ${head} of ${assigned.tag} is not included in the assembled branch ${input.assembledHead}; merge the lane before publication`,
      )
    }
  }
}

export async function openImplementationPullRequest(
  input: ImplementationPullRequestInput,
): Promise<OpenedPullRequest> {
  const change = input.change.trim()
  if (!CHANGE_NAME.test(change)) fail(`"${change}" is not a change name`)
  const runId = input.runId.trim()
  if (runId === '') {
    fail('an implementation pull request needs the run that holds the checkout lock')
  }
  const branch = implementationBranch(change)
  const workspace = await resolveChangeWorkspace({
    root: input.root,
    change,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const options = {
    cwd: workspace,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  // The lock is the publication authority: a run that lost the shared checkout
  // publishes nothing, and the checkout must still be on the branch it pushes.
  const refused = await checkoutRefusal({
    root: input.root,
    checkout: workspace,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'implementation pull request',
    expectedBranch: branch,
    clock: input.clock,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (refused !== undefined) fail(refused)
  // The revision the operation publishes is read once here and verified again
  // before every external write, never re-read at the write itself.
  const headRead = await input.git.run('git', ['rev-parse', 'HEAD'], options)
  if (headRead.exitCode !== 0) {
    fail(`the implementation branch head could not be read: ${firstLine(headRead.stderr)}`)
  }
  const baseHead = headRead.stdout.trim()
  if (!COMMIT.test(baseHead)) fail('the implementation branch carries no commit to publish')
  const clock = input.clock ?? (() => input.now ?? Date.now())
  const assignmentPath = laneAssignmentFile(input.root, change)
  const assignmentBeforeClaim = await readStateJson<LaneAssignment>(assignmentPath)
  const requireClaim = async (action: string): Promise<void> => {
    const claim = await readClaimRecord(input.root, change)
    if (claim === undefined) {
      fail(
        `the change "${change}" has no claim; claim the change with backlog_claim before ${action}`,
      )
    }
    if (claim.runId !== runId) {
      fail(
        `the claim of "${change}" is held by run "${claim.runId}", not this run; only its owner may ${action}`,
      )
    }
    if (claim.refSha === undefined || claim.refSha !== claim.sha) {
      fail(
        `the claim of "${change}" has no confirmed ref at ${claim.sha}; claim the change again with backlog_claim before ${action}`,
      )
    }
    if (claim.expiresAt <= clock()) {
      fail(
        `the claim of "${change}" expired at ${new Date(claim.expiresAt).toISOString()}; renew it with backlog_claim before ${action}`,
      )
    }
    const dispatchedAttempt = assignmentBeforeClaim?.claimAttempt
    if (dispatchedAttempt !== undefined && claim.attempt !== dispatchedAttempt) {
      fail(
        `the claim of "${change}" is attempt "${claim.attempt}", not the attempt that dispatched the change; only its owner may ${action}`,
      )
    }
    const renewed = await renewClaim({
      root: input.root,
      change,
      runId,
      attempt: claim.attempt,
      ttlMs: claim.ttlMs ?? DEFAULT_CLAIM_TTL_MS,
      now: clock(),
    })
    if (!renewed.renewed) {
      fail(
        `the claim of "${change}" could not be renewed (${renewed.reason}); only its live owner may ${action}`,
      )
    }
  }
  await requireClaim('open the implementation pull request')
  const slot = `implementation-pr/${change}`
  const destination = `pr/implementation/${change}`
  const confirmed = await recordedPublication(input.root, {
    runId,
    slot,
    destination,
    revision: baseHead,
    branch,
    change,
  })
  if (confirmed !== undefined) {
    // A confirmed tuple never sends the external action again: the recorded
    // read-back is the answer, and a moved head was refused above.
    return openedFromPublication(confirmed, branch, baseHead)
  }
  const status = await input.git.run('git', ['status', '--porcelain'], options)
  if (status.exitCode !== 0)
    fail(`the working-tree status could not be read: ${firstLine(status.stderr)}`)
  if (status.stdout.trim() !== '') {
    fail(
      'the implementation branch has uncommitted files; commit the code and generated files first',
    )
  }
  const changeDirectory = join(workspace, 'openspec', 'changes', change)
  const proposal = await readFile(join(changeDirectory, 'proposal.md'), 'utf8').catch(() =>
    fail(`the implementation branch carries no plan for "${change}"`),
  )
  const tasks = await readFile(join(changeDirectory, 'tasks.md'), 'utf8').catch(() =>
    fail(`the implementation branch carries no tasks for "${change}"`),
  )
  if (/^\s*[-*+]\s*\[ \]/mu.test(tasks)) {
    fail('the implementation pull request still has unchecked tasks; finish and tick every lane')
  }
  const reviews = await fileNames(join(changeDirectory, 'reviews'))
  if (reviews.length === 0) {
    fail('the implementation pull request carries no committed task-review records')
  }
  // A non-empty reviews directory is not evidence: every checked task needs the
  // current PASS the workflows status reports, so a FINDINGS, missing, or
  // partial record stops the push and the pull request.
  const summary = await input.reviews.summaries(workspace, [change])
  const coverage = isRecord(summary[change]) ? summary[change].tasks : undefined
  if (
    !isRecord(coverage) ||
    typeof coverage.checked !== 'number' ||
    typeof coverage.passed !== 'number' ||
    !Array.isArray(coverage.missing)
  ) {
    fail(
      `the workflows task-review coverage of "${change}" could not be read; the implementation pull request needs a current PASS for every checked task`,
    )
  }
  if (coverage.missing.length > 0 || coverage.passed !== coverage.checked) {
    const missing = coverage.missing.map((entry) => String(entry))
    fail(
      `the checked tasks${missing.length === 0 ? '' : ` ${missing.join(', ')}`} of "${change}" have no current task-review PASS; the implementation pull request opens only after every checked task passes`,
    )
  }
  const archived = (await changeNames(join(workspace, 'openspec', 'changes', 'archive'))).filter(
    (name) => archivedChangeName(name) === change,
  )
  if (archived.length > 0) {
    fail('the implementation pull request already carries the archive; it opens before the archive')
  }
  const fetched = await input.git.run('git', ['fetch', '--quiet', 'origin', TARGET_BRANCH], {
    cwd: workspace,
    env: pushEnvironment(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (fetched.exitCode !== 0) {
    fail(`the target branch could not be fetched: ${firstLine(fetched.stderr)}`)
  }
  const version = await input.git.run(
    'git',
    ['show', `origin/${TARGET_BRANCH}:package.json`],
    options,
  )
  if (version.exitCode !== 0)
    fail(`the target package.json could not be read: ${firstLine(version.stderr)}`)
  const localVersion = await readFile(join(workspace, 'package.json'), 'utf8')
  const versionOf = (text: string): unknown => {
    try {
      const parsed = JSON.parse(text) as unknown
      return isRecord(parsed) ? parsed.version : undefined
    } catch {
      return undefined
    }
  }
  if (versionOf(localVersion) !== versionOf(version.stdout)) {
    fail('the implementation pull request must not change the shared version; a release does that')
  }
  const issues = fixesOf(proposal)
  if (issues.length === 0) {
    fail('the plan names no resolved issue; the pull-request body needs at least one Refs line')
  }
  const title = input.title.trim()
  if (title === '') fail('an implementation pull-request title is required')
  const body = input.body?.trim() ?? ''
  if (CLOSING_KEYWORD.test(body)) {
    fail(
      'the pull-request body must not contain a GitHub issue-closing keyword (Fixes, Closes, Resolves); it uses "Refs #<n>"',
    )
  }
  const repository = await expectedRepository({
    config: input.config,
    root: input.root,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const verifyPullRequest = (number: number): Promise<{ number: number; url: string }> =>
    verifyImplementationPullRequest({
      root: input.root,
      gh: input.gh,
      token: input.token,
      config: input.config,
      number,
      branch,
      head: baseHead,
      issues,
      repository,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
  const openInventory = await listOpenPullRequests({
    root: input.root,
    gh: input.gh,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const existingList = openInventory.filter((entry) => entry.headRefName === branch)
  if (existingList.length > 1) {
    fail(
      `${branch} has ${String(existingList.length)} open implementation pull requests; one pull request per change`,
    )
  }
  if (existingList.length === 1) {
    const listed = existingList[0]
    const number = listed?.number
    // A create whose read-back was lost is not a second pull request: this
    // run's journaled intent for the same tuple is confirmed by reading the one
    // that exists, so an interrupted publication is reconciled, not blocked.
    const attempt =
      typeof number === 'number'
        ? await pendingPublication(input.root, {
            runId,
            slot,
            destination,
            revision: baseHead,
            branch,
            change,
          })
        : undefined
    if (typeof number === 'number' && attempt !== undefined) {
      const recovered = await verifyPullRequest(number)
      await confirmPublication(input.root, {
        runId,
        attempt,
        slot,
        destination,
        revision: baseHead,
        branch,
        change,
        number,
        url: recovered.url,
        issues,
      })
      return { number, url: recovered.url, branch, head: baseHead, issues }
    }
    fail(`an implementation pull request already exists for ${branch}; one pull request per change`)
  }
  const pushUrl = await appPushUrl(input)
  // The executor's own advance completes the dispatched assignment: a PASS
  // recorded anywhere but that lane's worktree never opens this pull request.
  const assignment = await readStateJson<LaneAssignment>(laneAssignmentFile(input.root, change))
  if (
    assignment === undefined ||
    !Array.isArray(assignment.lanes) ||
    assignment.lanes.length === 0
  ) {
    fail(
      `no lane assignment is recorded for "${change}"; dispatch the change before opening its pull request`,
    )
  }
  if (assignment.runId !== runId) {
    fail(
      `the lane assignment of "${change}" belongs to run "${assignment.runId}", not "${runId}"; only the run that dispatched the change opens its pull request`,
    )
  }
  if (
    !Array.isArray(assignment.assignments) ||
    assignment.assignments.length !== assignment.lanes.length
  ) {
    fail(
      `the lane assignment of "${change}" carries no journal record; dispatch the change again before opening its pull request`,
    )
  }
  if (Array.isArray(assignment.queued) && assignment.queued.length > 0) {
    fail(
      `the change "${change}" still has queued lanes (${assignment.queued.map((lane) => lane.title).join(', ')}); dispatch the whole set before opening its pull request`,
    )
  }
  const advance = advanceLanes(
    await laneReviews({ root: input.root, change, reviews: input.reviews }),
  )
  if (advance.stop !== undefined) {
    fail(
      `the ${advance.stop.unit} task review of "${change}" reported ${advance.stop.verdict}; the implementation pull request stays closed`,
    )
  }
  if (!advance.done) {
    fail(
      `the task reviews of "${change}" are still pending (${advance.pending.map((review) => review.unit).join(', ')}); the implementation pull request opens only after every dispatched lane passes`,
    )
  }
  // The integrated branch is what the owner reviews: every assigned unit must
  // still match its review evidence on these inputs, not only in the lane
  // worktree it was dispatched to originally.
  await writeLaneHandoff({
    workspace,
    change,
    git: input.git,
    lanes: assignment.lanes.map((lane) => ({
      tag: lane.tag,
      worktree: lane.worktree,
    })),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const currentAssignment =
    (await readStateJson<LaneAssignment>(laneAssignmentFile(input.root, change))) ?? assignment
  await verifyIntegratedReviews({
    root: input.root,
    workspace,
    assembledHead: baseHead,
    change,
    assignment: currentAssignment,
    reviews: input.reviews,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  // Consumed evidence binds this PASS to the journal's confirmed assignment:
  // an earlier PASS never completes a later one.
  const reviewAt = typeof coverage.at === 'string' && coverage.at !== '' ? coverage.at : undefined
  if (reviewAt === undefined) {
    fail(
      `the task-review coverage of "${change}" carries no review time; the assignment cannot be consumed`,
    )
  }
  const covered = checkedTaskIds(tasks)
  for (const assigned of assignment.assignments) {
    if (
      !isRecord(assigned) ||
      typeof assigned.lane !== 'number' ||
      typeof assigned.key !== 'string'
    ) {
      fail(`the lane assignment of "${change}" is unreadable; dispatch the change again`)
    }
    const reviewId = `${change}/${String(assigned.lane)}@${reviewAt}`
    // A retry of this same publication resumes the review it already consumed
    // for this exact assignment instead of refusing its own earlier write.
    if (
      await reviewConsumedFor({
        root: input.root,
        runId,
        reviewId,
        assignment: assigned.key,
        coverage: covered,
      })
    ) {
      continue
    }
    const consumed = await consumeReviewEvidence(input.root, {
      runId,
      reviewId,
      assignment: assigned.key,
      coverage: covered,
      result: 'PASS',
    })
    if (!consumed.consumed) {
      fail(`the task review of "${change}" cannot complete this assignment: ${consumed.detail}`)
    }
  }
  // The branch push is one publication of the exact revision read above: a
  // confirmed tuple is never pushed again, and a retry resumes its intent.
  const branchPublication = {
    slot: `implementation-branch/${change}`,
    destination: `branch/implementation/${change}`,
    revision: baseHead,
    branch,
    change,
  } as const
  const beforePush = await checkoutRefusal({
    root: input.root,
    checkout: workspace,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'implementation branch push',
    expectedBranch: branch,
    expectedRevision: baseHead,
    clock: input.clock,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (beforePush !== undefined) fail(beforePush)
  await requireClaim('push the implementation branch')
  const branchClaim = await beginPublication(input.root, { runId, ...branchPublication })
  if (branchClaim.state === 'attempted') {
    const pushed = await input.git.run(
      'git',
      ['push', pushUrl, `refs/heads/${branch}:refs/heads/${branch}`],
      {
        ...options,
        env: pushEnvironment(input.token),
      },
    )
    if (pushed.exitCode !== 0) {
      fail(`the implementation branch could not be pushed: ${firstLine(pushed.stderr)}`)
    }
    await confirmPublication(input.root, {
      runId,
      attempt: branchClaim.attempt,
      ...branchPublication,
    })
  }
  const refs = issues.map((issue) => `Refs #${String(issue)}`).join('\n')
  const pullRequestBody = body === '' ? `${refs}\n` : `${body}\n\n${refs}\n`
  const beforeCreate = await checkoutRefusal({
    root: input.root,
    checkout: workspace,
    runId,
    git: input.git,
    job: PUBLICATION_JOB,
    action: 'implementation pull request',
    expectedBranch: branch,
    expectedRevision: baseHead,
    clock: input.clock,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (beforeCreate !== undefined) fail(beforeCreate)
  await requireClaim('open the implementation pull request')
  const prClaim = await beginPublication(input.root, {
    runId,
    slot,
    destination,
    revision: baseHead,
    branch,
    change,
    issues,
  })
  if (prClaim.state === 'confirmed') {
    return openedFromPublication(prClaim.entry, branch, baseHead)
  }
  const created = await input.gh.run(
    'gh',
    [
      'pr',
      'create',
      '--base',
      TARGET_BRANCH,
      '--head',
      branch,
      '--title',
      title,
      '--body',
      pullRequestBody,
      '--label',
      input.config.labels.automation,
      '--label',
      input.config.labels.changeApplying,
    ],
    {
      cwd: workspace,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (created.exitCode !== 0) {
    fail(`the implementation pull request could not be created: ${firstLine(created.stderr)}`)
  }
  const number = pullRequestNumber(created.stdout)
  const recovered = await verifyPullRequest(number)
  // The read-back confirmed the tuple: the publication is recorded as
  // confirmed under the attempt its intent opened.
  await confirmPublication(input.root, {
    runId,
    attempt: prClaim.attempt,
    slot,
    destination,
    revision: baseHead,
    branch,
    change,
    number,
    url: recovered.url,
    issues,
  })
  return { number, url: recovered.url, branch, head: baseHead, issues }
}

// ---------------------------------------------------------------------------
// Archive path shared with the monitor
// ---------------------------------------------------------------------------

export interface ArchiveIo {
  readonly root: string
  readonly change: string
  readonly pullRequest: number
  readonly git: CommandRunner
  /** The GitHub seam: the archive stages read the pull request's live head. */
  readonly gh: CommandRunner
  readonly receipts: AutomationReceiptApi
  /**
   * The workflows integration-review status. The implementation tool always
   * supplies it; a caller that omits it has already gated the archive in its own
   * plan (the monitor reads `integrationPass` before it plans the archive).
   */
  readonly reviews?: ReviewStatusApi
  /** The shared managed merge/base-update service, when the host provides it. */
  readonly mergeGate?: MergeGateApi
  readonly runId: string
  /** The app installation token for the ordinary push. */
  readonly token: string
  /**
   * The job that acquired the checkout lock. The implementation tool names it;
   * the monitor's shared path leaves it to the run id alone.
   */
  readonly job?: string
  readonly now?: number
  /** The live clock every pre-write lock check reads; never the pinned `now`. */
  readonly clock?: Clock
  /** Required checks on H1 for an adoption issuance when verification is missing. */
  readonly checks?: readonly {
    readonly name: string
    readonly status: string
    readonly conclusion: string | null
  }[]
  readonly signal?: AbortSignal
}

/** The lock's verdict reason, or undefined when this run still owns the checkout. */
async function lockRefusal(
  input: ArchiveIo,
  action: string,
  expected?: { readonly branch?: string; readonly revision?: string },
  checkout?: string,
): Promise<string | undefined> {
  return checkoutRefusal({
    root: input.root,
    ...(checkout === undefined ? {} : { checkout }),
    runId: input.runId,
    git: input.git,
    ...(input.job === undefined ? {} : { job: input.job }),
    action,
    ...(expected?.branch === undefined ? {} : { expectedBranch: expected.branch }),
    ...(expected?.revision === undefined ? {} : { expectedRevision: expected.revision }),
    // shortcut: the monitor shares this path and supplies only a pinned time;
    // the implementation tool always passes its live clock.
    clock: input.clock ?? ((): number => input.now ?? Date.now()),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
}

async function requireLock(input: ArchiveIo, checkout?: string): Promise<void> {
  const refused = await lockRefusal(input, 'archive work', undefined, checkout)
  if (refused !== undefined) fail(refused)
}

/** The preparation record that ties an H2 commit to this pull request's H1. */
export interface ArchivePreparation {
  readonly change: string
  readonly pullRequest: number
  readonly h1: string
  readonly reviewId: number | string
  readonly digest: string
  readonly preparedAt: string
}

function archivePreparationFile(root: string, pullRequest: number): string {
  return join(stateDirectory(root), 'archives', `${String(pullRequest)}.json`)
}

/** The saved archive preparation binding for one pull request, when readable. */
export async function readArchivePreparation(
  root: string,
  pullRequest: number,
): Promise<ArchivePreparation | undefined> {
  return await readStateJson<ArchivePreparation>(archivePreparationFile(root, pullRequest))
}

/** Recursively list files relative to one directory. */
async function relativeFiles(directory: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory())
      files.push(...(await relativeFiles(join(directory, entry.name), relative)))
    else if (entry.isFile()) files.push(relative)
  }
  return files.sort()
}

/** Read one file at a revision; undefined when the path does not exist there. */
async function gitFileAt(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly revision: string
  readonly path: string
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const shown = await input.git.run('git', ['show', `${input.revision}:${input.path}`], {
    cwd: input.workspace,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  return shown.exitCode === 0 ? shown.stdout : undefined
}

/** Every file path recorded at one revision below a prefix. */
async function gitFilesAt(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly revision: string
  readonly prefix: string
  readonly signal?: AbortSignal
}): Promise<string[] | undefined> {
  const listed = await input.git.run(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', input.revision, '--', input.prefix],
    {
      cwd: input.workspace,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (listed.exitCode !== 0) return undefined
  return listed.stdout
    .split('\0')
    .map((path) => path.trim())
    .filter((path) => path !== '')
}

function normalizedBlock(lines: readonly string[]): string {
  return lines.join('\n').trim().replace(/\s+/gu, ' ')
}

/** The `### Requirement: <name>` blocks of one text, keyed by requirement name. */
function requirementBlocks(text: string): Map<string, string> {
  const blocks = new Map<string, string>()
  let name: string | undefined
  let buffer: string[] = []
  const flush = (): void => {
    if (name !== undefined) blocks.set(name, normalizedBlock(buffer))
    name = undefined
    buffer = []
  }
  for (const line of text.split(/\r?\n/u)) {
    const requirement = /^###\s+Requirement:\s*(.+?)\s*$/u.exec(line)
    if (requirement?.[1] !== undefined) {
      flush()
      name = requirement[1]
      buffer = [line]
      continue
    }
    if (/^#{1,2}\s+/u.test(line)) {
      flush()
      continue
    }
    if (name !== undefined) buffer.push(line)
  }
  flush()
  return blocks
}

interface DeltaRequirements {
  readonly added: Map<string, string>
  readonly modified: Map<string, string>
  readonly removed: Set<string>
}

/** The ADDED, MODIFIED, and REMOVED requirement blocks of one delta spec. */
function deltaRequirements(delta: string): DeltaRequirements {
  const added = new Map<string, string>()
  const modified = new Map<string, string>()
  const removed = new Set<string>()
  let section: 'added' | 'modified' | 'removed' | undefined
  let current = ''
  const flush = (): void => {
    if (section === undefined || current.trim() === '') return
    if (section === 'removed') {
      for (const name of requirementBlocks(current).keys()) removed.add(name)
    } else {
      const target = section === 'added' ? added : modified
      for (const [name, block] of requirementBlocks(current)) target.set(name, block)
    }
    current = ''
  }
  for (const line of delta.split(/\r?\n/u)) {
    const heading = /^##\s+(ADDED|MODIFIED|REMOVED)\s+Requirements\s*$/u.exec(line.trim())
    if (heading?.[1] !== undefined) {
      flush()
      section = heading[1].toLowerCase() as 'added' | 'modified' | 'removed'
      continue
    }
    if (/^##\s+/u.test(line)) {
      flush()
      section = undefined
      continue
    }
    if (section !== undefined) current += `${line}\n`
  }
  flush()
  return { added, modified, removed }
}

/** The main-spec requirements expected after applying one delta to H1's spec. */
function expectedSpecRequirements(
  base: string | undefined,
  delta: string,
): Map<string, string> | undefined {
  const expected = requirementBlocks(base ?? '')
  const operations = deltaRequirements(delta)
  for (const [name, block] of operations.added) expected.set(name, block)
  for (const [name, block] of operations.modified) expected.set(name, block)
  for (const name of operations.removed) expected.delete(name)
  return expected
}

function sameRequirements(left: Map<string, string>, right: Map<string, string>): boolean {
  if (left.size !== right.size) return false
  for (const [name, block] of left) {
    if (right.get(name) !== block) return false
  }
  return true
}

/** Everything outside `### Requirement:` blocks, normalized for line endings and edge whitespace. */
function specOutsideRequirements(text: string): string {
  const outside: string[] = []
  let inRequirement = false
  for (const line of text.split(/\r?\n/u)) {
    if (/^###\s+Requirement:\s*/u.test(line)) {
      inRequirement = true
      continue
    }
    if (inRequirement && /^#{1,2}\s+/u.test(line)) inRequirement = false
    if (!inRequirement) outside.push(line.replace(/\s+$/u, ''))
  }
  return outside.join('\n').trim()
}

/**
 * Whether one main spec is exactly the delta synchronization of its base:
 * requirement blocks match the delta operations and every other part of the
 * file (title, Purpose, headings, prose) is unchanged.
 */
function specSynchronizationMatches(
  base: string | undefined,
  delta: string,
  actual: string,
): boolean {
  const expected = expectedSpecRequirements(base, delta)
  if (expected === undefined) return false
  if (!sameRequirements(expected, requirementBlocks(actual))) return false
  // A newly created capability spec has no pre-archive file; its header may be
  // generated by OpenSpec, while every requirement must still match the delta.
  if (base === undefined) return true
  return specOutsideRequirements(base) === specOutsideRequirements(actual)
}

/** The added and removed lines of one spec diff, without hunk positions or context. */
/**
 * Whether the restored spec is exactly the result of reverse-applying the
 * H1 -> H2 archive transition onto the parent state. A three-way merge keeps
 * the independent context of neighboring scenarios instead of matching only
 * added and removed lines.
 */
async function reverseSpecTransitionMatches(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly h1: string
  readonly h2: string
  readonly path: string
  readonly parent: string
  readonly actual: string
  readonly signal?: AbortSignal
}): Promise<boolean> {
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const original = await gitFileAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h1,
    path: input.path,
    ...signal,
  })
  const archived = await gitFileAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h2,
    path: input.path,
    ...signal,
  })
  const before = await gitFileAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.parent,
    path: input.path,
    ...signal,
  })
  if (original === undefined || archived === undefined || before === undefined) return false
  const directory = await mkdtemp(join(tmpdir(), 'dsh-unarchive-spec-'))
  try {
    const ours = join(directory, 'parent')
    const base = join(directory, 'archived')
    const theirs = join(directory, 'original')
    await writeFile(ours, before, 'utf8')
    await writeFile(base, archived, 'utf8')
    await writeFile(theirs, original, 'utf8')
    try {
      const merged = execFileSync('git', ['merge-file', '-p', ours, base, theirs], {
        cwd: input.workspace,
        encoding: 'utf8',
        windowsHide: true,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      return merged === input.actual
    } catch {
      return false
    }
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

interface ArchiveDelta {
  readonly capability: string
  readonly delta: string
}

/** The change's delta specs at H1, one per capability. */
async function archiveDeltas(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly h1: string
  readonly change: string
  readonly signal?: AbortSignal
}): Promise<Array<ArchiveDelta> | undefined> {
  const prefix = `openspec/changes/${input.change}/specs`
  const files = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h1,
    prefix,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (files === undefined) return undefined
  const deltas: ArchiveDelta[] = []
  for (const path of files) {
    const match = /^openspec\/changes\/[^/]+\/specs\/([^/]+)\/spec\.md$/u.exec(path)
    if (match?.[1] === undefined) continue
    const delta = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (delta === undefined) return undefined
    deltas.push({ capability: match[1], delta })
  }
  return deltas.sort((left, right) => left.capability.localeCompare(right.capability))
}

/** The exact paths one archive H1 -> H2 transform may touch. */
function archiveAllowedPaths(
  change: string,
  archiveDirectory: string,
  deltas: readonly ArchiveDelta[],
): string[] {
  return [
    `openspec/changes/${change}`,
    `openspec/changes/archive/${archiveDirectory}`,
    ...deltas.map((entry) => `openspec/specs/${entry.capability}/spec.md`),
  ]
}

/** Parse `git status --porcelain` path names, including quoted and renamed entries. */
function statusPaths(stdout: string): string[] {
  const paths: string[] = []
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    let path = line.slice(3).trim().replace(/^"|"$/gu, '')
    const rename = ' -> '
    if (path.includes(rename)) path = path.slice(path.indexOf(rename) + rename.length).trim()
    if (path !== '') paths.push(path)
  }
  return paths
}

function withinArchivePath(path: string, allowed: readonly string[]): boolean {
  return allowed.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/** Verify the working tree's moved archive files and synchronized main specs. */
async function verifyArchiveTransform(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly h1: string
  readonly change: string
  readonly archiveDirectory: string
  readonly deltas: readonly ArchiveDelta[]
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const prefix = `openspec/changes/${input.change}`
  const files = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h1,
    prefix,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (files === undefined || files.length === 0) {
    return {
      ok: false,
      reason: `the approved change files of "${input.change}" at h1 ${input.h1} could not be read; nothing was committed`,
    }
  }
  const expectedArchive = new Map<string, string>()
  for (const path of files) {
    const relative = path.slice(prefix.length + 1)
    const content = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (relative === '' || content === undefined) {
      return {
        ok: false,
        reason: `the approved change file ${path} could not be read; nothing was committed`,
      }
    }
    expectedArchive.set(relative, content)
  }
  const archiveRoot = join(
    input.workspace,
    'openspec',
    'changes',
    'archive',
    input.archiveDirectory,
  )
  const actualFiles = await relativeFiles(archiveRoot)
  if (
    actualFiles.length !== expectedArchive.size ||
    actualFiles.some((relative) => !expectedArchive.has(relative))
  ) {
    return {
      ok: false,
      reason:
        'the archive directory does not carry exactly the changed files of the approved h1 tree; nothing was committed',
    }
  }
  for (const relative of actualFiles) {
    const actual = await readFile(join(archiveRoot, relative), 'utf8').catch(() => undefined)
    if (actual !== expectedArchive.get(relative)) {
      return {
        ok: false,
        reason: `the archived file ${relative} differs from the approved h1 change; nothing was committed`,
      }
    }
  }
  for (const entry of input.deltas) {
    const specPath = `openspec/specs/${entry.capability}/spec.md`
    const base = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path: specPath,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const actualText = await readFile(join(input.workspace, specPath), 'utf8').catch(
      () => undefined,
    )
    if (actualText === undefined || !specSynchronizationMatches(base, entry.delta, actualText)) {
      return {
        ok: false,
        reason: `the main spec ${specPath} does not match the synchronization of the approved deltas; nothing was committed`,
      }
    }
  }
  return { ok: true }
}

/** Verify one committed archive H2 relative to H1 using its Git tree. */
export async function verifyArchiveCommit(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly h1: string
  readonly h2: string
  readonly change: string
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const parents = await input.git.run('git', ['rev-list', '--parents', '-n', '1', input.h2], {
    cwd: input.workspace,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const ids = parents.stdout
    .trim()
    .split(/\s+/u)
    .filter((value) => value !== '')
  if (parents.exitCode !== 0 || ids.length !== 2 || ids[0] !== input.h2 || ids[1] !== input.h1) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} is not the sole child of h1 ${input.h1}; nothing was published`,
    }
  }
  const prefix = `openspec/changes/${input.change}`
  const h1Files = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h1,
    prefix,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (h1Files === undefined || h1Files.length === 0) {
    return {
      ok: false,
      reason: `the approved h1 change files could not be read; nothing was published`,
    }
  }
  const h2Active = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h2,
    prefix: `openspec/changes/${input.change}/`,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (h2Active === undefined || h2Active.length > 0) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} still carries the active change; nothing was published`,
    }
  }
  const archived = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h2,
    prefix: 'openspec/changes/archive',
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (archived === undefined) {
    return {
      ok: false,
      reason: `the archive tree of ${input.h2} could not be listed; nothing was published`,
    }
  }
  const archiveDirs = new Set<string>()
  for (const path of archived) {
    const match = /^openspec\/changes\/archive\/([^/]+)\//u.exec(path)
    if (match?.[1] !== undefined && archivedChangeName(match[1]) === input.change)
      archiveDirs.add(match[1])
  }
  if (archiveDirs.size !== 1) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} does not carry exactly one "${input.change}" archive; nothing was published`,
    }
  }
  const archiveDirectory = [...archiveDirs][0] as string
  const archivePrefix = `openspec/changes/archive/${archiveDirectory}/`
  const h2Archive = archived
    .filter((path) => path.startsWith(archivePrefix))
    .map((path) => path.slice(archivePrefix.length))
    .sort()
  const expectedRelative = h1Files.map((path) => path.slice(prefix.length + 1)).sort()
  if (
    h2Archive.length !== expectedRelative.length ||
    h2Archive.some((relative, index) => relative !== expectedRelative[index])
  ) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} does not carry exactly the approved change files; nothing was published`,
    }
  }
  for (const relative of expectedRelative) {
    const before = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path: `${prefix}/${relative}`,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const after = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h2,
      path: `${archivePrefix}${relative}`,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (before === undefined || after === undefined || before !== after) {
      return {
        ok: false,
        reason: `the archived file ${relative} of ${input.h2} differs from the approved h1 change; nothing was published`,
      }
    }
  }
  // The complete H1 -> H2 difference may contain only the exact archive
  // movement of the change files and the main-spec files of its delta specs.
  const changed = await input.git.run(
    'git',
    ['diff', '--name-status', '--find-renames=100%', input.h1, input.h2],
    { cwd: input.workspace, ...(input.signal === undefined ? {} : { signal: input.signal }) },
  )
  if (changed.exitCode !== 0) {
    return {
      ok: false,
      reason: `the H1-to-H2 archive difference of ${input.h2} could not be read; nothing was published`,
    }
  }
  const moved = new Set<string>()
  const specFiles = new Set<string>()
  for (const line of changed.stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const parts = line.split('\t')
    const status = parts[0] ?? ''
    if (status.startsWith('R100') && parts.length === 3) {
      const oldPath = parts[1] ?? ''
      const newPath = parts[2] ?? ''
      const relative = oldPath.startsWith(`${prefix}/`)
        ? oldPath.slice(prefix.length + 1)
        : undefined
      if (relative === undefined || newPath !== `${archivePrefix}${relative}`) {
        return {
          ok: false,
          reason: `the archive commit ${input.h2} moves an unexpected path (${oldPath} -> ${newPath}); nothing was published`,
        }
      }
      moved.add(relative)
      continue
    }
    if ((status === 'M' || status === 'A') && parts.length === 2) {
      const path = parts[1] ?? ''
      if (/^openspec\/specs\/[^/]+\/spec\.md$/u.test(path)) {
        specFiles.add(path)
        continue
      }
    }
    return {
      ok: false,
      reason: `the archive commit ${input.h2} changes an unexpected path (${line.trim()}); nothing was published`,
    }
  }
  if (
    moved.size !== expectedRelative.length ||
    expectedRelative.some((relative) => !moved.has(relative))
  ) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} does not move every approved change file into its archive directory; nothing was published`,
    }
  }
  const deltas = await archiveDeltas({
    git: input.git,
    workspace: input.workspace,
    h1: input.h1,
    change: input.change,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (deltas === undefined) {
    return {
      ok: false,
      reason: `the delta specs at h1 ${input.h1} could not be read; nothing was published`,
    }
  }
  const allowedSpecs = new Set(deltas.map((entry) => `openspec/specs/${entry.capability}/spec.md`))
  if ([...specFiles].some((path) => !allowedSpecs.has(path))) {
    return {
      ok: false,
      reason: `the archive commit ${input.h2} changes a main spec outside the approved deltas; nothing was published`,
    }
  }
  for (const entry of deltas) {
    const specPath = `openspec/specs/${entry.capability}/spec.md`
    const base = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path: specPath,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const actual = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h2,
      path: specPath,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (actual === undefined || !specSynchronizationMatches(base, entry.delta, actual)) {
      return {
        ok: false,
        reason: `the archive commit ${input.h2} main spec ${specPath} does not match the approved delta synchronization; nothing was published`,
      }
    }
  }
  return { ok: true }
}

/** Verify that one head is the restoration of the recorded archive commit. */
async function verifyRestorationCommit(input: {
  readonly git: CommandRunner
  readonly workspace: string
  readonly h1: string
  readonly h2: string
  readonly head: string
  readonly change: string
  readonly deltas: readonly ArchiveDelta[]
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const prefix = `openspec/changes/${input.change}`
  const h1Files = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h1,
    prefix,
    ...signal,
  })
  const archivedFiles = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.h2,
    prefix: 'openspec/changes/archive',
    ...signal,
  })
  if (h1Files === undefined || h1Files.length === 0 || archivedFiles === undefined) {
    return {
      ok: false,
      reason: 'the recorded archive trees could not be read; the archive record is preserved',
    }
  }
  const dirs = new Set<string>()
  for (const path of archivedFiles) {
    const match = /^openspec\/changes\/archive\/([^/]+)\//u.exec(path)
    if (match?.[1] !== undefined && archivedChangeName(match[1]) === input.change)
      dirs.add(match[1])
  }
  if (dirs.size !== 1) {
    return {
      ok: false,
      reason: `the recorded archive commit does not carry exactly one "${input.change}" archive; the archive record is preserved`,
    }
  }
  const archivePrefix = `openspec/changes/archive/${[...dirs][0] as string}/`
  const expected = h1Files.map((path) => path.slice(prefix.length + 1)).sort()
  const h2Archived = archivedFiles
    .filter((path) => path.startsWith(archivePrefix))
    .map((path) => path.slice(archivePrefix.length))
    .sort()
  const headActive = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.head,
    prefix,
    ...signal,
  })
  if (headActive === undefined || headActive.length === 0) {
    return {
      ok: false,
      reason: `the restored head ${input.head} does not carry the active change directory; the archive record is preserved`,
    }
  }
  const actual = headActive.map((path) => path.slice(prefix.length + 1)).sort()
  if (
    expected.length !== h2Archived.length ||
    expected.some((relative, index) => relative !== h2Archived[index]) ||
    expected.length !== actual.length ||
    expected.some((relative, index) => relative !== actual[index])
  ) {
    return {
      ok: false,
      reason: `the restored head ${input.head} does not carry the exact archived change files; the archive record is preserved`,
    }
  }
  for (const relative of expected) {
    const original = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path: `${prefix}/${relative}`,
      ...signal,
    })
    const restored = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.head,
      path: `${prefix}/${relative}`,
      ...signal,
    })
    if (original === undefined || restored === undefined || original !== restored) {
      return {
        ok: false,
        reason: `the restored file ${relative} differs from the approved h1 change; the archive record is preserved`,
      }
    }
  }
  const headArchived = await gitFilesAt({
    git: input.git,
    workspace: input.workspace,
    revision: input.head,
    prefix: 'openspec/changes/archive',
    ...signal,
  })
  if (headArchived === undefined) {
    return {
      ok: false,
      reason: 'the restored archive tree could not be read; the archive record is preserved',
    }
  }
  if (
    headArchived.some((path) => {
      const match = /^openspec\/changes\/archive\/([^/]+)\//u.exec(path)
      return match?.[1] !== undefined && archivedChangeName(match[1]) === input.change
    })
  ) {
    return {
      ok: false,
      reason: `the restored head ${input.head} still carries the archive directory; the archive record is preserved`,
    }
  }
  for (const entry of input.deltas) {
    const specPath = `openspec/specs/${entry.capability}/spec.md`
    const base = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.h1,
      path: specPath,
      ...signal,
    })
    const current = await gitFileAt({
      git: input.git,
      workspace: input.workspace,
      revision: input.head,
      path: specPath,
      ...signal,
    })
    if (base === undefined) {
      if (current !== undefined) {
        return {
          ok: false,
          reason: `the restored main spec ${specPath} at ${input.head} should not exist before the archive created it; the archive record is preserved`,
        }
      }
      continue
    }
    const reversed =
      current === undefined
        ? false
        : await reverseSpecTransitionMatches({
            git: input.git,
            workspace: input.workspace,
            h1: input.h1,
            h2: input.h2,
            path: specPath,
            parent: `${input.head}^`,
            actual: current,
            ...signal,
          })
    if (!reversed) {
      return {
        ok: false,
        reason: `the restored main spec ${specPath} at ${input.head} does not reverse only the verified archive synchronization; the archive record is preserved`,
      }
    }
  }
  return { ok: true }
}

/** The current remote branch head of the app push URL, or undefined when unreadable. */
async function remoteBranchHead(input: {
  readonly root: string
  readonly workspace: string
  readonly git: CommandRunner
  readonly token: string
  readonly branch: string
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const pushUrl = await appPushUrl({
    root: input.root,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }).catch(() => undefined)
  if (pushUrl === undefined) return undefined
  const listed = await input.git.run('git', ['ls-remote', pushUrl, `refs/heads/${input.branch}`], {
    cwd: input.workspace,
    env: pushEnvironment(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (listed.exitCode !== 0) return undefined
  const hash = listed.stdout.trim().split(/\s+/u)[0] ?? ''
  return COMMIT.test(hash) ? hash : undefined
}

/** Fetch owner discussion/inline comments and reject any substantive one after approval. */
async function ownerRemarksAfter(input: {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly pullRequest: number
  readonly ownerLogin: string
  readonly appLogin: string
  readonly after: string
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const approvalTime = reviewTime(input.after)
  for (const kind of ['issues', 'pulls'] as const) {
    const listed = await input.gh.run(
      'gh',
      [
        'api',
        '--paginate',
        '--slurp',
        `repos/{owner}/{repo}/${kind}/${String(input.pullRequest)}/comments`,
      ],
      {
        cwd: input.root,
        env: appTokenEnv(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
    )
    if (listed.exitCode !== 0) {
      return {
        ok: false,
        reason: `the discussion of pull request #${String(input.pullRequest)} could not be read; archive nothing`,
      }
    }
    if (listed.stdout.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(listed.stdout)
    } catch {
      return {
        ok: false,
        reason: `the discussion of pull request #${String(input.pullRequest)} returned unreadable JSON; archive nothing`,
      }
    }
    const pages = Array.isArray(parsed) ? parsed : [parsed]
    for (const page of pages) {
      const entries = Array.isArray(page) ? page : [page]
      for (const entry of entries) {
        if (!isRecord(entry)) continue
        const user = isRecord(entry.user)
          ? entry.user
          : isRecord(entry.author)
            ? entry.author
            : undefined
        const login = user !== undefined && typeof user.login === 'string' ? user.login : ''
        if (login !== input.ownerLogin || isAppLogin(login, input.appLogin)) continue
        const body = typeof entry.body === 'string' ? entry.body.trim() : ''
        if (body === '') continue
        const at =
          typeof entry.updated_at === 'string'
            ? entry.updated_at
            : typeof entry.created_at === 'string'
              ? entry.created_at
              : typeof entry.updatedAt === 'string'
                ? entry.updatedAt
                : typeof entry.createdAt === 'string'
                  ? entry.createdAt
                  : ''
        if (reviewTime(at) > approvalTime) {
          return {
            ok: false,
            reason: `the owner left a new remark on pull request #${String(input.pullRequest)} after approving h1; archive nothing until it is answered`,
          }
        }
      }
    }
  }
  return { ok: true }
}

/**
 * The current integration-review PASS, read again immediately before the stage
 * that publishes the archive. A caller without the service falls back to its
 * own gate; the monitor plans no archive without the PASS.
 */
async function requireIntegrationPass(
  input: ArchiveIo,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const reviews = input.reviews
  if (reviews === undefined) return { ok: true }
  if (reviews.integrationPass === undefined) {
    return {
      ok: false,
      reason:
        'the workflows integration review status is unavailable; enable the dsh-studio-workflows row and start a fresh session',
    }
  }
  const workspace = await resolveChangeWorkspace({
    root: input.root,
    change: input.change,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  let pass: unknown
  try {
    pass = await reviews.integrationPass(workspace, input.change)
  } catch (error) {
    return {
      ok: false,
      reason: `the integration review of "${input.change}" could not be verified: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const contractError = integrationPassContractError(pass)
  if (contractError !== undefined) {
    return {
      ok: false,
      reason: `the workflows integrationPass response is incompatible (${contractError}); no archive may proceed`,
    }
  }
  if (pass !== true) {
    return {
      ok: false,
      reason: `the integration review of "${input.change}" has no current PASS; start it and wait for the PASS before archiving`,
    }
  }
  return { ok: true }
}

async function checkoutImplementationBranch(input: ArchiveIo, checkout?: string): Promise<string> {
  const branch = implementationBranch(input.change)
  // The switch moves HEAD: the lock and its owner are verified immediately
  // before it, never from a reading taken when the stage started.
  const refused = await lockRefusal(input, 'archive checkout', undefined, checkout)
  if (refused !== undefined) fail(refused)
  const switched = await input.git.run('git', ['switch', branch], {
    cwd: checkout ?? input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (switched.exitCode !== 0) {
    fail(`the implementation branch could not be checked out: ${firstLine(switched.stderr)}`)
  }
  const head = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: checkout ?? input.root })
  return head.stdout.trim()
}

/** The owner/name of the GitHub origin remote of this checkout. */
async function originRepository(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const remote = await input.git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (remote.exitCode !== 0) return undefined
  const url = githubHttpsUrl(remote.stdout)
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\.git$/u.exec(url ?? '')
  return match?.[1] !== undefined && match[2] !== undefined ? `${match[1]}/${match[2]}` : undefined
}

/** Whether the live pull-request check rollup reported by gh is non-empty and green. */
function archiveChecksGreen(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false
  return value.every((entry) => {
    if (!isRecord(entry)) return false
    if (
      entry.__typename === 'StatusContext' ||
      (entry.state !== undefined && entry.status === undefined)
    ) {
      return String(entry.state).toUpperCase() === 'SUCCESS'
    }
    return (
      String(entry.status).toUpperCase() === 'COMPLETED' &&
      ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(String(entry.conclusion).toUpperCase())
    )
  })
}

/**
 * The one H1 binding both archive stages require: the owner's review on the
 * presented head, the local head, the live GitHub head, and the receipt at that
 * commit. Every source is read again on each call, so a moved branch, a dismissed
 * review, or a replaced receipt refuses the stage.
 */
async function confirmArchiveHead(
  input: ArchiveIo & { readonly h1: string; readonly recoveringHead?: string },
  checkout?: string,
): Promise<
  | {
      readonly ok: true
      readonly head: string
      readonly issued?: boolean
      readonly liveHead?: string
      readonly reviewId: number | string
      readonly digest: string
    }
  | { readonly ok: false; readonly reason: string }
> {
  const approval = await readApproval(input.root, input.pullRequest)
  const presentation = await readPresentation(input.root, input.pullRequest)
  if (approval === undefined || presentation === undefined) {
    return { ok: false, reason: 'the owner has not approved a presented implementation head' }
  }
  if (approval.commitSha !== input.h1 || presentation.headSha !== input.h1) {
    return {
      ok: false,
      reason: `the owner approval and the presented head do not both name h1 ${input.h1}`,
    }
  }
  const local = await input.git.run('git', ['rev-parse', 'HEAD'], {
    cwd: checkout ?? input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const head = local.stdout.trim()
  if (
    local.exitCode !== 0 ||
    (head !== input.h1 && (input.recoveringHead === undefined || head !== input.recoveringHead))
  ) {
    return {
      ok: false,
      reason: `the implementation branch is at ${head}, not the owner-approved head ${input.h1}; archive nothing`,
    }
  }
  const viewed = await input.gh.run(
    'gh',
    [
      'pr',
      'view',
      String(input.pullRequest),
      '--json',
      'headRefName,headRefOid,baseRefName,state,reviews,author,headRepository,headRepositoryOwner,statusCheckRollup',
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  const live = viewed.exitCode === 0 ? parseJson(viewed.stdout, 'gh pr view') : undefined
  if (!isRecord(live) || typeof live.headRefOid !== 'string' || live.state !== 'OPEN') {
    return {
      ok: false,
      reason: `implementation pull request #${String(input.pullRequest)} could not be read as an open pull request; archive nothing`,
    }
  }
  if (live.headRefName !== implementationBranch(input.change)) {
    return {
      ok: false,
      reason: `pull request #${String(input.pullRequest)} is not the ${implementationBranch(input.change)} pull request; archive nothing`,
    }
  }
  if (live.headRefOid !== input.h1 && live.headRefOid !== input.recoveringHead) {
    return {
      ok: false,
      reason: `the implementation pull request head is ${live.headRefOid}, not the owner-approved head ${input.h1}; archive nothing`,
    }
  }
  // The live pull request must still be the app's own pull request against the
  // expected repository pair and target branch, with green checks. A changed
  // base branch or foreign repository never inherits the H1 approval.
  const identity = await readIdentity(input.root)
  if (identity === undefined) {
    return {
      ok: false,
      reason: 'the app and owner identities are not recorded; the owner review cannot be verified',
    }
  }
  const expectedRepository = await originRepository(input)
  const [expectedOwner = '', expectedName = ''] = (expectedRepository ?? '')
    .toLowerCase()
    .split('/')
  const authorAccount = isRecord(live.author) ? (live.author as GithubAccount) : undefined
  if (
    expectedOwner === '' ||
    expectedName === '' ||
    authorAccount === undefined ||
    typeof authorAccount.login !== 'string' ||
    !isAppAccount(
      authorAccount,
      {
        login: identity.appLogin,
        ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
      },
      { isBot: authorAccount.is_bot === true || authorAccount.type === 'Bot' },
    )
  ) {
    return {
      ok: false,
      reason: `implementation pull request #${String(input.pullRequest)} is not the configured app's pull request in the verified repository; archive nothing`,
    }
  }
  const headRepo =
    isRecord(live.headRepository) && typeof live.headRepository.nameWithOwner === 'string'
      ? live.headRepository.nameWithOwner.toLowerCase()
      : typeof live.headRepository === 'string'
        ? live.headRepository.toLowerCase()
        : undefined
  const headOwner =
    isRecord(live.headRepositoryOwner) && typeof live.headRepositoryOwner.login === 'string'
      ? live.headRepositoryOwner.login.toLowerCase()
      : undefined
  const baseRepo =
    isRecord(live.baseRepository) && typeof live.baseRepository.nameWithOwner === 'string'
      ? live.baseRepository.nameWithOwner.toLowerCase()
      : undefined
  if (
    headOwner !== expectedOwner ||
    headRepo !== `${expectedOwner}/${expectedName}` ||
    (baseRepo !== undefined && baseRepo !== `${expectedOwner}/${expectedName}`)
  ) {
    return {
      ok: false,
      reason: `implementation pull request #${String(input.pullRequest)} does not belong to the repository pair of ${expectedRepository ?? ''}; archive nothing`,
    }
  }
  if (live.baseRefName !== TARGET_BRANCH) {
    return {
      ok: false,
      reason: `implementation pull request #${String(input.pullRequest)} targets "${String(live.baseRefName ?? '')}", not the expected "${TARGET_BRANCH}" branch; archive nothing`,
    }
  }
  if (!archiveChecksGreen(live.statusCheckRollup)) {
    return {
      ok: false,
      reason: `implementation pull request #${String(input.pullRequest)} has no green check set; archive nothing`,
    }
  }
  // The local approval record is not the authority: the owner may have dismissed
  // the H1 review after the monitor recorded it. Both archive stages ask GitHub
  // for the reviews of the presented head on every call.
  const reviews: OwnerReview[] = []
  if (Array.isArray(live.reviews)) {
    for (const entry of live.reviews) {
      if (!isRecord(entry)) continue
      const author = isRecord(entry.author) ? entry.author.login : undefined
      const commit = isRecord(entry.commit) ? entry.commit.oid : undefined
      const rawId =
        typeof entry.id === 'number' || typeof entry.id === 'string'
          ? entry.id
          : typeof entry.node_id === 'string'
            ? entry.node_id
            : undefined
      if (
        rawId === undefined ||
        typeof author !== 'string' ||
        typeof entry.state !== 'string' ||
        typeof commit !== 'string' ||
        typeof entry.submittedAt !== 'string'
      ) {
        continue
      }
      const nodeId =
        typeof entry.node_id === 'string'
          ? entry.node_id
          : typeof entry.id === 'string' && !/^\d+$/u.test(entry.id)
            ? entry.id
            : undefined
      reviews.push({
        id: rawId,
        ...(nodeId === undefined ? {} : { nodeId }),
        login: author,
        state: entry.state,
        commitId: commit,
        submittedAt: entry.submittedAt,
        ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
      })
    }
  }
  // The saved approval is a specific review identity: a dismissed review is
  // never replaced by an older APPROVED review still present in the history.
  const savedIds = new Set([
    String(approval.reviewId),
    ...(approval.nodeId === undefined ? [] : [String(approval.nodeId)]),
  ])
  const saved = reviews.find(
    (review) =>
      (savedIds.has(String(review.id)) ||
        (review.nodeId !== undefined && savedIds.has(String(review.nodeId)))) &&
      review.login === identity.ownerLogin &&
      !isAppLogin(review.login, identity.appLogin) &&
      review.state === 'APPROVED' &&
      review.commitId === input.h1 &&
      (Number.isNaN(Date.parse(approval.approvedAt))
        ? true
        : reviewTime(review.submittedAt) === reviewTime(approval.approvedAt)),
  )
  if (saved === undefined) {
    return {
      ok: false,
      reason: `the saved owner approval has no standing APPROVED review on h1 ${input.h1}; a dismissed, moved, or superseded review archives nothing`,
    }
  }
  const approvalAt = reviewTime(saved.submittedAt)
  // A later changes-requested or substantive commented review supersedes it,
  // even when the earlier APPROVED row is still listed.
  if (
    reviews.some(
      (review) =>
        review.login === identity.ownerLogin &&
        !isAppLogin(review.login, identity.appLogin) &&
        (review.state === 'CHANGES_REQUESTED' ||
          ((review.state === 'COMMENTED' || review.state === 'APPROVED') &&
            (review.body ?? '').trim() !== '')) &&
        reviewTime(review.submittedAt) > approvalAt,
    )
  ) {
    return {
      ok: false,
      reason: `the owner left a new remark after approving h1 ${input.h1}; the standing approval is superseded`,
    }
  }
  const remarks = await ownerRemarksAfter({
    root: input.root,
    gh: input.gh,
    token: input.token,
    pullRequest: input.pullRequest,
    ownerLogin: identity.ownerLogin,
    appLogin: identity.appLogin,
    after: saved.submittedAt,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!remarks.ok) return remarks
  // The H1 adoption receipt and whole-spec PASS live in the dedicated change
  // worktree, never in the automation root that holds the monitor records.
  const receiptWorkspace =
    checkout ??
    (await resolveChangeWorkspace({
      root: input.root,
      change: input.change,
      git: input.git,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }))
  const receipt = await input.receipts.verify({
    workspace: receiptWorkspace,
    change: input.change,
    commit: input.h1,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!receipt.ok) {
    // Directly introduced and revised implementation plans obtain their first
    // adoption receipt at H1 through the workflows Host; only the live owner
    // review on the presented H1 and its checks are supplied, never a digest.
    const issued = await input.receipts.issue({
      workspace: receiptWorkspace,
      change: input.change,
      presentation: {
        headSha: input.h1,
        presentedAt: presentation.presentedAt,
      },
      reviews,
      checks: input.checks ?? [],
      ownerLogin: identity.ownerLogin,
      appLogin: identity.appLogin,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!issued.ok) {
      return {
        ok: false,
        reason: `the archive-time receipt check refused: ${receipt.reason}; adoption issuance refused: ${issued.reason}`,
      }
    }
    await appendJournalEntry(input.root, {
      kind: 'archive',
      key: `adoption/${input.change}/${input.h1}`,
      phase: 'confirmed',
      change: input.change,
      data: {
        head: input.h1,
        digest: issued.digest,
        kind: issued.kind,
        source: 'issued-at-h1',
        runId: input.runId,
      },
    })
    return {
      ok: true,
      head: input.h1,
      issued: true,
      liveHead: live.headRefOid,
      reviewId: approval.reviewId,
      digest: issued.digest,
    }
  }
  return {
    ok: true,
    head: input.h1,
    liveHead: live.headRefOid,
    reviewId: approval.reviewId,
    digest: receipt.digest,
  }
}

/**
 * Verify the H1 approval, the live GitHub head, the local head, and the
 * archive-time receipt digest, then leave the standard archive command to the
 * agent session so the workflows pre-execute gate applies. Nothing is committed
 * here.
 */
export async function prepareArchive(input: ArchiveIo): Promise<{
  readonly ok: boolean
  readonly reason?: string
  readonly h1?: string
  readonly branch?: string
  readonly command?: string
}> {
  if (!CHANGE_NAME.test(input.change))
    return { ok: false, reason: `"${input.change}" is not a change name` }
  await requireLock(input)
  const workspace = await resolveChangeWorkspace({
    root: input.root,
    change: input.change,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const approval = await readApproval(input.root, input.pullRequest)
  const presentation = await readPresentation(input.root, input.pullRequest)
  if (approval === undefined || presentation === undefined) {
    return { ok: false, reason: 'the owner has not approved a presented implementation head' }
  }
  if (approval.commitSha !== presentation.headSha) {
    return { ok: false, reason: 'the presented head and the owner approval name different commits' }
  }
  await checkoutImplementationBranch(input, workspace)
  const confirmed = await confirmArchiveHead({ ...input, h1: approval.commitSha }, workspace)
  if (!confirmed.ok) return confirmed
  const integration = await requireIntegrationPass(input)
  if (!integration.ok) return integration
  // Committed task-review evidence: every checked task in the approved commit
  // must be covered by a current PASS before archive publication.
  const shownTasks = await input.git.run(
    'git',
    ['show', `HEAD:openspec/changes/${input.change}/tasks.md`],
    { cwd: workspace },
  )
  const tasksText =
    shownTasks.exitCode === 0
      ? shownTasks.stdout
      : await readFile(
          join(workspace, 'openspec', 'changes', input.change, 'tasks.md'),
          'utf8',
        ).catch(() => '')
  const checkedTasks = tasksText
    .split(/\r?\n/u)
    .filter((line) => /^\s*[-*+]\s*\[[xX]\]/u.test(line))
  if (checkedTasks.length > 0) {
    if (input.reviews !== undefined) {
      const summary = await input.reviews.summaries(workspace, [input.change])
      const coverage = isRecord(summary[input.change])
        ? (summary[input.change] as { readonly tasks?: unknown }).tasks
        : undefined
      if (
        !isRecord(coverage) ||
        typeof coverage.checked !== 'number' ||
        typeof coverage.passed !== 'number' ||
        !Array.isArray(coverage.missing) ||
        coverage.missing.length > 0 ||
        coverage.checked !== coverage.passed ||
        coverage.checked < checkedTasks.length
      ) {
        return {
          ok: false,
          reason: `the committed task-review evidence of "${input.change}" is missing or not a current PASS for every checked task`,
        }
      }
    } else {
      const reviews = await readdir(
        join(workspace, 'openspec', 'changes', input.change, 'reviews'),
      ).catch(() => [])
      if (reviews.filter((name) => name.endsWith('.json')).length === 0) {
        return {
          ok: false,
          reason: `the committed task-review evidence of "${input.change}" is missing for its checked tasks`,
        }
      }
    }
  }
  // The issue closeout plan names every issue the change resolves; archive
  // publication is withheld until that plan is complete and readable.
  const shown = await input.git.run(
    'git',
    ['show', `HEAD:openspec/changes/${input.change}/proposal.md`],
    { cwd: workspace },
  )
  const proposal =
    shown.exitCode === 0
      ? shown.stdout
      : await readFile(
          join(workspace, 'openspec', 'changes', input.change, 'proposal.md'),
          'utf8',
        ).catch(() => undefined)
  if (proposal === undefined) {
    return {
      ok: false,
      reason: `the active change "${input.change}" has no readable proposal.md; the issue closeout plan cannot be verified`,
    }
  }
  const closeout = await readStateJson<{
    readonly change: string
    readonly issues: readonly number[]
  }>(closeoutPlanFile(input.root, input.change))
  const required = issuesOf(proposal)
  const missingCloseout = required.filter((issue) => closeout?.issues.includes(issue) !== true)
  if (
    closeout === undefined ||
    closeout.change !== input.change ||
    !Array.isArray(closeout.issues) ||
    missingCloseout.length > 0
  ) {
    return {
      ok: false,
      reason: `the issue closeout plan for "${input.change}" is missing or incomplete${missingCloseout.length === 0 ? '' : ` (issues ${missingCloseout.join(', ')})`}; record it before archiving`,
    }
  }
  // The approval and remarks are read once more after every slow prerequisite:
  // a dismissal or a new owner remark during integration checks stops the command.
  const rechecked = await confirmArchiveHead({ ...input, h1: approval.commitSha }, workspace)
  if (!rechecked.ok) return rechecked
  if (
    rechecked.digest !== confirmed.digest ||
    String(rechecked.reviewId) !== String(confirmed.reviewId)
  ) {
    return {
      ok: false,
      reason: `the owner approval or receipt of "${input.change}" changed while the archive was prepared; run archive-prepare again`,
    }
  }
  // H2 publication is the normal archive path: the preparation binds this
  // pull request and H1, so a direct commit without it publishes nothing.
  await writeJsonFile(archivePreparationFile(input.root, input.pullRequest), {
    change: input.change,
    pullRequest: input.pullRequest,
    h1: confirmed.head,
    reviewId: rechecked.reviewId,
    digest: rechecked.digest,
    preparedAt: new Date(input.now ?? Date.now()).toISOString(),
  } satisfies ArchivePreparation)
  return {
    ok: true,
    h1: confirmed.head,
    branch: implementationBranch(input.change),
    command: `openspec archive ${input.change} --yes`,
  }
}

export interface ArchiveCommitInput extends ArchiveIo {
  /** The owner-approved pre-archive head; the archive is made on it. */
  readonly h1: string
}

/**
 * Commit and push the archive the agent session produced with the standard
 * `openspec archive` command. The change directory must have moved under
 * `openspec/changes/archive/` and the working tree must contain no other staged
 * change; the archive commit is the H2 the owner reviews before the merge.
 */
export async function commitArchive(input: ArchiveCommitInput): Promise<{
  readonly ok: boolean
  readonly reason?: string
  readonly h2?: string
  readonly record?: ArchiveRecord
}> {
  await requireLock(input)
  const workspace = await resolveChangeWorkspace({
    root: input.root,
    change: input.change,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const branch = implementationBranch(input.change)
  const current = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: workspace,
  })
  if (current.exitCode !== 0 || current.stdout.trim() !== branch) {
    return { ok: false, reason: `the checkout is not on ${branch}; archive nothing` }
  }
  const preparation = await readArchivePreparation(input.root, input.pullRequest)
  if (
    preparation === undefined ||
    preparation.change !== input.change ||
    preparation.pullRequest !== input.pullRequest ||
    preparation.h1 !== input.h1
  ) {
    return {
      ok: false,
      reason: `no confirmed archive preparation of "${input.change}" at h1 ${input.h1} for pull request #${String(input.pullRequest)}; run archive-prepare before archive-commit`,
    }
  }
  const integration = await requireIntegrationPass(input)
  if (!integration.ok) return integration
  // Recover an uncertain archive publication: a previous attempt already
  // created the exact H2 commit and possibly pushed it, but lost the push
  // confirmation or the local record. Never create a second archive commit.
  const initialHeadRead = await input.git.run('git', ['rev-parse', 'HEAD'], {
    cwd: workspace,
  })
  const initialHead = initialHeadRead.stdout.trim()
  let recoveringHead: string | undefined
  if (initialHeadRead.exitCode === 0 && COMMIT.test(initialHead) && initialHead !== input.h1) {
    // Recovery is allowed only for the exact publication intent this run
    // recorded: an arbitrary child commit carrying an archive directory is
    // never accepted as a verified H2.
    const journal = await readJournal(input.root)
    const intent = (journal?.entries ?? []).find(
      (entry) =>
        entry.kind === 'publication' &&
        (entry.phase === 'attempted' || entry.phase === 'confirmed') &&
        entry.key === `archive/${String(input.pullRequest)}` &&
        entry.change === input.change &&
        entry.data?.['destination'] === `branch/archive/${input.change}` &&
        entry.data?.['revision'] === initialHead &&
        entry.data?.['branch'] === branch &&
        (entry.owner?.job ?? PUBLICATION_JOB) === PUBLICATION_JOB &&
        (entry.owner?.runId ?? entry.runId ?? '') === input.runId,
    )
    if (intent === undefined) {
      return {
        ok: false,
        reason: `the local head ${initialHead} has no recorded archive publication intent for h1 ${input.h1}; refusing to publish an unverified archive commit`,
      }
    }
    const verified = await verifyArchiveCommit({
      git: input.git,
      workspace,
      h1: input.h1,
      h2: initialHead,
      change: input.change,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!verified.ok) return verified
    const activePresent = await access(join(workspace, 'openspec', 'changes', input.change)).then(
      () => true,
      () => false,
    )
    const archivedNow = (
      await changeNames(join(workspace, 'openspec', 'changes', 'archive'))
    ).filter((name) => archivedChangeName(name) === input.change)
    if (!activePresent && archivedNow.length === 1) {
      const recoveryStatus = await input.git.run('git', ['status', '--porcelain'], {
        cwd: workspace,
      })
      if (recoveryStatus.exitCode !== 0 || recoveryStatus.stdout.trim() !== '') {
        return {
          ok: false,
          reason:
            'the existing archive commit has unrelated local edits; nothing was pushed and no second archive commit was created',
        }
      }
      recoveringHead = initialHead
    }
  }
  // The H1 binding is read again immediately before the commit: the archive
  // command ran in between, and a branch that moved, a dismissed review, or a
  // receipt replaced since the preparation must publish nothing.
  const confirmed = await confirmArchiveHead(
    {
      ...input,
      h1: input.h1,
      ...(recoveringHead === undefined ? {} : { recoveringHead }),
    },
    workspace,
  )
  if (!confirmed.ok) return confirmed
  if (
    String(confirmed.reviewId) !== String(preparation.reviewId) ||
    confirmed.digest !== preparation.digest
  ) {
    return {
      ok: false,
      reason: `the confirmed archive preparation of "${input.change}" no longer matches the saved approval or receipt; run archive-prepare again`,
    }
  }
  let h2: string
  if (recoveringHead !== undefined) {
    h2 = recoveringHead
  } else {
    const present = await changeNames(join(workspace, 'openspec', 'changes'))
    if (present.includes(input.change)) {
      return {
        ok: false,
        reason: `openspec/changes/${input.change}/ still exists; the archive command did not move it, so nothing was committed`,
      }
    }
    const archived = (await changeNames(join(workspace, 'openspec', 'changes', 'archive'))).filter(
      (name) => archivedChangeName(name) === input.change,
    )
    if (archived.length !== 1) {
      return {
        ok: false,
        reason: `the archive directory does not name exactly one "${input.change}" archive; nothing was committed`,
      }
    }
    const status = await input.git.run('git', ['status', '--porcelain'], { cwd: workspace })
    if (status.exitCode !== 0) {
      return {
        ok: false,
        reason: `the archive status could not be read: ${firstLine(status.stderr)}`,
      }
    }
    const archiveDirectory = archived[0] as string
    const deltas = await archiveDeltas({
      git: input.git,
      workspace,
      h1: input.h1,
      change: input.change,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (deltas === undefined) {
      return {
        ok: false,
        reason: `the delta specs of "${input.change}" at h1 ${input.h1} could not be read; nothing was committed`,
      }
    }
    const allowed = archiveAllowedPaths(input.change, archiveDirectory, deltas)
    const changed = statusPaths(status.stdout)
    if (changed.some((path) => !withinArchivePath(path, allowed))) {
      return {
        ok: false,
        reason:
          'the archive left unrelated edits outside the expected change movement and main-spec synchronization; nothing was committed',
      }
    }
    const transform = await verifyArchiveTransform({
      git: input.git,
      workspace,
      h1: input.h1,
      change: input.change,
      archiveDirectory,
      deltas,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!transform.ok) return transform
    // The index and the commit are written only while this run still owns the
    // checkout on the owner-approved H1 the archive is made on.
    const beforeCommit = await lockRefusal(
      input,
      'archive commit',
      { branch, revision: input.h1 },
      workspace,
    )
    if (beforeCommit !== undefined) return { ok: false, reason: beforeCommit }
    // The standard archive removes the active directory; staging all verified
    // paths avoids a git add pathspec that no longer exists.
    const staged = await input.git.run('git', ['add', '-A', '--', '.'], {
      cwd: workspace,
    })
    if (staged.exitCode !== 0) return { ok: false, reason: firstLine(staged.stderr) }
    const committed = await input.git.run(
      'git',
      ['commit', '-m', `chore(openspec): archive ${input.change}`],
      { cwd: workspace },
    )
    if (committed.exitCode !== 0) return { ok: false, reason: firstLine(committed.stderr) }
    const head = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: workspace })
    h2 = head.stdout.trim()
    if (!COMMIT.test(h2) || h2 === input.h1) {
      return {
        ok: false,
        reason: 'the archive commit did not produce a new head; nothing was pushed',
      }
    }
    const parents = await input.git.run('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], {
      cwd: workspace,
    })
    const parentIds = parents.stdout
      .trim()
      .split(/\s+/u)
      .filter((entry) => entry !== '')
    if (
      parents.exitCode !== 0 ||
      parentIds.length !== 2 ||
      parentIds[0] !== h2 ||
      parentIds[1] !== input.h1
    ) {
      return {
        ok: false,
        reason: `the prepared archive commit does not have h1 ${input.h1} as its sole parent; nothing was pushed`,
      }
    }
  }
  // The push publishes H2 only while the H1 approval still stands: the review
  // is read again after local commit creation and immediately before the push.
  const beforePublish = await confirmArchiveHead(
    { ...input, h1: input.h1, recoveringHead: h2 },
    workspace,
  )
  if (!beforePublish.ok) return beforePublish
  if (
    String(beforePublish.reviewId) !== String(preparation.reviewId) ||
    beforePublish.digest !== preparation.digest
  ) {
    return {
      ok: false,
      reason: `the owner approval or receipt of "${input.change}" changed before the archive push; nothing was pushed`,
    }
  }
  // The push publishes H2 under one journal tuple: the intent is recorded
  // before the external action, and a confirmed tuple is never pushed again.
  const publication = {
    slot: `archive/${String(input.pullRequest)}`,
    destination: `branch/archive/${input.change}`,
    revision: h2,
    branch,
    change: input.change,
  } as const
  const beforePush = await lockRefusal(input, 'archive push', { branch, revision: h2 }, workspace)
  if (beforePush !== undefined) return { ok: false, reason: beforePush }
  const pushedClaim = await beginPublication(input.root, { runId: input.runId, ...publication })
  if (pushedClaim.state === 'attempted') {
    if (beforePublish.liveHead !== h2) {
      const pushed = await input.git.run(
        'git',
        ['push', await appPushUrl(input), `refs/heads/${branch}:refs/heads/${branch}`],
        {
          cwd: workspace,
          env: pushEnvironment(input.token),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        },
      )
      if (pushed.exitCode !== 0) {
        return {
          ok: false,
          reason: `the archive commit could not be pushed: ${firstLine(pushed.stderr)}`,
        }
      }
    }
  }
  const observedHead = await remoteBranchHead({
    root: input.root,
    workspace,
    git: input.git,
    token: input.token,
    branch,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (observedHead !== h2) {
    return {
      ok: false,
      reason: `the remote branch ${branch} is ${observedHead ?? 'unreadable'}, not the verified archive h2 ${h2}; the archive record was not written`,
    }
  }
  if (pushedClaim.state === 'attempted') {
    await confirmPublication(input.root, {
      runId: input.runId,
      attempt: pushedClaim.attempt,
      ...publication,
    })
  }
  const record: ArchiveRecord & {
    readonly reviewId: number | string
    readonly digest: string
    readonly transform: string
  } = {
    change: input.change,
    pullRequest: input.pullRequest,
    h1: input.h1,
    h2,
    reviewId: preparation.reviewId,
    digest: preparation.digest,
    transform: 'verified-archive-sync',
    archivedAt: new Date(input.now ?? Date.now()).toISOString(),
    verified: true,
    ...(confirmed.digest === undefined ? {} : { planDigest: confirmed.digest }),
  }
  const previous = await readMonitorRecord(input.root, input.pullRequest)
  await writeMonitorRecord(input.root, input.pullRequest, {
    ...previous,
    archive: record,
  })
  return { ok: true, h2, record }
}

/**
 * The unarchive path: a remark after the archive commit cancels the pending
 * merge, restores the change under `openspec/changes/<name>/`, and pushes a new
 * head. The affected reviews re-run and a new approval is required.
 */
export async function unarchiveChange(input: ArchiveIo): Promise<{
  readonly ok: boolean
  readonly reason?: string
  readonly head?: string
  readonly resumed?: boolean
}> {
  await requireLock(input)
  const workspace = await resolveChangeWorkspace({
    root: input.root,
    change: input.change,
    git: input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const monitor: MonitorRecord | undefined = await readMonitorRecord(input.root, input.pullRequest)
  const archive = monitor?.archive
  if (archive === undefined)
    return { ok: false, reason: 'the change was not archived; nothing to restore' }
  if (archive.change !== input.change || archive.pullRequest !== input.pullRequest) {
    return {
      ok: false,
      reason: `pull request #${String(input.pullRequest)} archived "${archive.change}", not "${input.change}"; nothing was restored`,
    }
  }
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const branch = implementationBranch(input.change)
  const current = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: workspace,
  })
  if (current.exitCode !== 0 || current.stdout.trim() !== branch) {
    return { ok: false, reason: `the checkout is not on ${branch}; nothing was restored` }
  }
  const headRead = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: workspace })
  if (headRead.exitCode !== 0) return { ok: false, reason: firstLine(headRead.stderr) }
  const baseHead = headRead.stdout.trim()
  if (!COMMIT.test(baseHead)) {
    return { ok: false, reason: 'the checkout carries no readable head; nothing was restored' }
  }
  // The recorded H2 must be the verified archive-only child of H1 and an
  // ancestor of the current branch head before anything is restored.
  const h2Verified = await verifyArchiveCommit({
    git: input.git,
    workspace,
    h1: archive.h1,
    h2: archive.h2,
    change: input.change,
    ...signal,
  })
  if (!h2Verified.ok) return h2Verified
  const reachable = await input.git.run(
    'git',
    ['merge-base', '--is-ancestor', archive.h2, baseHead],
    { cwd: workspace, ...signal },
  )
  if (reachable.exitCode !== 0) {
    return {
      ok: false,
      reason: `the recorded archive commit ${archive.h2} is not an ancestor of ${baseHead}; the archive record is preserved`,
    }
  }
  const deltas = await archiveDeltas({
    git: input.git,
    workspace,
    h1: archive.h1,
    change: input.change,
    ...signal,
  })
  if (deltas === undefined) {
    return {
      ok: false,
      reason: `the delta specs at h1 ${archive.h1} could not be read; the archive record is preserved`,
    }
  }
  const clean = await input.git.run('git', ['status', '--porcelain'], { cwd: workspace, ...signal })
  if (clean.exitCode !== 0) return { ok: false, reason: firstLine(clean.stderr) }
  if (clean.stdout.trim() !== '') {
    return {
      ok: false,
      reason:
        'the interrupted restoration has uncommitted edits; commit or resolve them before resuming',
    }
  }
  const archived = (await changeNames(join(workspace, 'openspec', 'changes', 'archive'))).filter(
    (name) => archivedChangeName(name) === input.change,
  )
  const activePresent = await access(join(workspace, 'openspec', 'changes', input.change)).then(
    () => true,
    () => false,
  )
  const finishPublication = async (
    revision: string,
    publication: {
      readonly slot: string
      readonly destination: string
      readonly revision: string
      readonly branch: string
      readonly change: string
    },
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> => {
    const beforePush = await lockRefusal(input, 'unarchive push', { branch, revision }, workspace)
    if (beforePush !== undefined) return { ok: false, reason: beforePush }
    const pushedClaim = await beginPublication(input.root, { runId: input.runId, ...publication })
    if (pushedClaim.state === 'attempted') {
      const pushed = await input.git.run(
        'git',
        ['push', await appPushUrl(input), `refs/heads/${branch}:refs/heads/${branch}`],
        { cwd: workspace, env: pushEnvironment(input.token), ...signal },
      )
      if (pushed.exitCode !== 0) {
        return {
          ok: false,
          reason: `the restored head could not be pushed: ${firstLine(pushed.stderr)}`,
        }
      }
    }
    const observed = await remoteBranchHead({
      root: input.root,
      workspace,
      git: input.git,
      token: input.token,
      branch,
      ...signal,
    })
    if (observed !== revision) {
      return {
        ok: false,
        reason: `the remote branch ${branch} is ${observed ?? 'unreadable'}, not the restored head ${revision}; the archive record is preserved`,
      }
    }
    if (pushedClaim.state === 'attempted') {
      await confirmPublication(input.root, {
        runId: input.runId,
        attempt: pushedClaim.attempt,
        ...publication,
      })
    }
    return { ok: true }
  }
  if (activePresent && archived.length === 0) {
    // Resume only a restoration this run recorded: an arbitrary clean head with
    // the active directory restored never clears the archive record.
    const publication = {
      slot: `unarchive/${String(input.pullRequest)}`,
      destination: `branch/unarchive/${input.change}`,
      revision: baseHead,
      branch,
      change: input.change,
    } as const
    const journal = await readJournal(input.root)
    const intent = (journal?.entries ?? []).find(
      (entry) =>
        entry.kind === 'publication' &&
        (entry.phase === 'attempted' || entry.phase === 'confirmed') &&
        entry.key === publication.slot &&
        entry.change === input.change &&
        entry.data?.['destination'] === publication.destination &&
        entry.data?.['revision'] === baseHead &&
        entry.data?.['branch'] === branch &&
        (entry.owner?.job ?? PUBLICATION_JOB) === PUBLICATION_JOB &&
        (entry.owner?.runId ?? entry.runId ?? '') === input.runId,
    )
    if (intent === undefined) {
      return {
        ok: false,
        reason: `the interrupted restoration at ${baseHead} has no recorded publication intent; the archive record is preserved`,
      }
    }
    const restored = await verifyRestorationCommit({
      git: input.git,
      workspace,
      h1: archive.h1,
      h2: archive.h2,
      head: baseHead,
      change: input.change,
      deltas,
      ...signal,
    })
    if (!restored.ok) return restored
    const published = await finishPublication(baseHead, publication)
    if (!published.ok) return published
    await writeMonitorRecord(input.root, input.pullRequest, {
      ...monitor,
      archive: undefined,
      failures: 0,
    })
    return { ok: true, head: baseHead, resumed: true }
  }
  if (activePresent || archived.length !== 1 || archived[0] === undefined) {
    return {
      ok: false,
      reason: `the archive directory does not name exactly one "${input.change}" archive`,
    }
  }
  const archivedDirectory = archived[0]
  const diff = await input.git.run(
    'git',
    ['diff', archive.h1, archive.h2, '--full-index', '--', 'openspec/specs'],
    { cwd: workspace, ...signal },
  )
  if (diff.exitCode !== 0) {
    return {
      ok: false,
      reason: `the archive commit's spec changes could not be read: ${firstLine(diff.stderr)}`,
    }
  }
  const beforeMove = await lockRefusal(
    input,
    'unarchive',
    { branch, revision: baseHead },
    workspace,
  )
  if (beforeMove !== undefined) return { ok: false, reason: beforeMove }
  const moved = await input.git.run(
    'git',
    ['mv', repositoryPath(`archive/${archivedDirectory}`), repositoryPath(input.change)],
    { cwd: workspace },
  )
  if (moved.exitCode !== 0) return { ok: false, reason: firstLine(moved.stderr) }
  if (diff.stdout.trim() !== '') {
    const patch = join(
      input.root,
      '.dsh',
      'backlog',
      `unarchive-${String(input.pullRequest)}.patch`,
    )
    const beforeApply = await lockRefusal(
      input,
      'unarchive',
      { branch, revision: baseHead },
      workspace,
    )
    if (beforeApply !== undefined) return { ok: false, reason: beforeApply }
    await writeFile(patch, diff.stdout, 'utf8')
    // A three-way reverse apply keeps independent edits beside the archived
    // hunk (for example a renamed sibling scenario) and still reverses only
    // the H1 -> H2 spec synchronization; the verification below rechecks it.
    const applied = await input.git.run('git', ['apply', '--reverse', '--3way', '--index', patch], {
      cwd: workspace,
    })
    await rm(patch, { force: true })
    if (applied.exitCode !== 0) {
      if (deltas.length > 0) {
        await input.git.run(
          'git',
          [
            'checkout',
            'HEAD',
            '--',
            ...deltas.map((entry) => `openspec/specs/${entry.capability}/spec.md`),
          ],
          { cwd: workspace },
        )
      }
      await input.git.run(
        'git',
        ['mv', repositoryPath(input.change), repositoryPath(`archive/${archivedDirectory}`)],
        { cwd: workspace },
      )
      return {
        ok: false,
        reason: `the specs the archive synchronized could not be restored: ${firstLine(applied.stderr)}`,
      }
    }
  }
  // The restored working tree must carry the archived change files and the
  // pre-archive main specs before the restoration is committed.
  for (const entry of deltas) {
    const specPath = `openspec/specs/${entry.capability}/spec.md`
    const base = await gitFileAt({
      git: input.git,
      workspace,
      revision: archive.h1,
      path: specPath,
      ...signal,
    })
    const currentSpec = await readFile(join(workspace, specPath), 'utf8').catch(() => undefined)
    if (base === undefined) {
      if (currentSpec !== undefined) {
        return {
          ok: false,
          reason: `the restored main spec ${specPath} should not exist before the archive created it; the archive record is preserved`,
        }
      }
      continue
    }
    const reversed =
      currentSpec === undefined
        ? false
        : await reverseSpecTransitionMatches({
            git: input.git,
            workspace,
            h1: archive.h1,
            h2: archive.h2,
            path: specPath,
            parent: baseHead,
            actual: currentSpec,
            ...signal,
          })
    if (!reversed) {
      return {
        ok: false,
        reason: `the restored main spec ${specPath} does not reverse only the verified archive synchronization; the archive record is preserved`,
      }
    }
  }
  const beforeCommit = await lockRefusal(
    input,
    'unarchive',
    { branch, revision: baseHead },
    workspace,
  )
  if (beforeCommit !== undefined) return { ok: false, reason: beforeCommit }
  const committed = await input.git.run(
    'git',
    ['commit', '-m', `fix(openspec): restore ${input.change} after the owner remark`],
    { cwd: workspace },
  )
  if (committed.exitCode !== 0) return { ok: false, reason: firstLine(committed.stderr) }
  const head = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: workspace })
  const restored = head.stdout.trim()
  if (!COMMIT.test(restored) || restored === baseHead) {
    return { ok: false, reason: 'the restoration did not produce a new head; nothing was pushed' }
  }
  const publication = {
    slot: `unarchive/${String(input.pullRequest)}`,
    destination: `branch/unarchive/${input.change}`,
    revision: restored,
    branch,
    change: input.change,
  } as const
  const beforeShip = await finishPublication(restored, publication)
  if (!beforeShip.ok) return beforeShip
  await writeMonitorRecord(input.root, input.pullRequest, {
    ...monitor,
    archive: undefined,
    failures: 0,
  })
  return { ok: true, head: restored }
}

/** The durable issue closeout plan required before an archive is published. */
export function closeoutPlanFile(root: string, change: string): string {
  return join(stateDirectory(root), 'closeouts', `${change}.json`)
}

/** Record the closeout plan naming every issue an archived change resolves. */
export async function writeCloseoutPlan(
  root: string,
  change: string,
  issues: readonly number[],
): Promise<void> {
  if (!CHANGE_NAME.test(change)) fail(`"${change}" is not a change name`)
  await writeJsonFile(closeoutPlanFile(root, change), {
    change,
    issues: [...new Set(issues)],
    recordedAt: new Date().toISOString(),
  })
}

// ---------------------------------------------------------------------------
// Release planning
// ---------------------------------------------------------------------------

export type { ReleaseBump } from './release.js'
export { nextVersion } from './release.js'

export interface ReleasePlan {
  readonly action: 'none' | 'open' | 'update' | 'stop'
  readonly reason: string
  readonly merged: readonly number[]
  readonly head?: string
  readonly baseline?: ReleaseBaseline
  readonly classification?: ReleaseClassification
  readonly issues?: readonly number[]
  readonly excludedIssues?: readonly number[]
  readonly bump?: ReleaseBump
  readonly version?: string
  readonly major?: string
  readonly deferred?: boolean
  readonly competingReleasePullRequest?: number
}

export interface ReleaseInput {
  readonly root: string
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly token: string
  readonly runner?: CommandRunner
  readonly now?: number
  readonly signal?: AbortSignal
}

/**
 * Recompute the batched release plan through the shared daily release planner:
 * the same published window, classification, issue attribution, and version
 * decision the daily job uses. A major change stops for the owner; an open
 * release pull request is updated in place by the owner-controlled path.
 */
export async function planRelease(input: ReleaseInput): Promise<ReleasePlan> {
  const identity = await readIdentity(input.root)
  const window = await planReleaseWindow({
    root: input.root,
    git: input.git,
    gh: input.gh,
    token: input.token,
    appLogin: identity?.appLogin ?? '',
    ...(identity?.appAccountId === undefined ? {} : { appAccountId: identity.appAccountId }),
    runner: input.runner ?? input.git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const merged = window.pullRequests
    .filter((pullRequest) => pullRequest.automation)
    .map((pullRequest) => pullRequest.number)
  const shared = {
    ...(window.baseline === undefined ? {} : { baseline: window.baseline }),
    classification: window.classification,
    issues: window.issues,
    excludedIssues: window.excludedIssues,
  }
  if (window.decision === 'no_changes') {
    return { action: 'none', reason: window.reason, merged: [], head: window.head, ...shared }
  }
  if (window.decision === 'blocked') {
    return {
      action: 'stop',
      reason: window.reason,
      merged,
      head: window.head,
      ...shared,
      ...(window.classification === 'breaking' && window.blockers.length > 0
        ? { major: window.blockers.join('; ') }
        : {}),
    }
  }
  if (window.dependencyOnly === true) {
    return {
      action: 'none',
      reason: window.reason,
      merged,
      head: window.head,
      ...shared,
      ...(window.bump === undefined ? {} : { bump: window.bump }),
      ...(window.version === undefined ? {} : { version: window.version }),
    }
  }
  return {
    action: window.competingReleasePullRequest === undefined ? 'open' : 'update',
    reason: window.reason,
    merged,
    head: window.head,
    ...shared,
    ...(window.bump === undefined ? {} : { bump: window.bump }),
    ...(window.version === undefined ? {} : { version: window.version }),
    ...(window.deferred ? { deferred: true } : {}),
    ...(window.competingReleasePullRequest === undefined
      ? {}
      : { competingReleasePullRequest: window.competingReleasePullRequest }),
  }
}

export interface ReleasePullRequestInput extends ReleaseInput {
  readonly config: BacklogConfig
  readonly version: string
  readonly body: string
  /** The run that holds the checkout lock; a lost lock publishes nothing. */
  readonly runId: string
  /** The live clock every pre-write lock check reads; never the pinned `now`. */
  readonly clock?: Clock
  /** Fresh token provider; every external write asks it again. */
  readonly tokenProvider?: () => Promise<string>
}

/** Open or update the one app-authored release pull request; the owner merges it. */
export async function openReleasePullRequest(
  input: ReleasePullRequestInput,
): Promise<{ readonly ok: boolean; readonly reason?: string; readonly number?: number }> {
  if (!/^\d+\.\d+\.\d+$/u.test(input.version)) {
    return { ok: false, reason: `"${input.version}" is not an X.Y.Z version` }
  }
  if (input.config.jobs.some((job) => job.kind === 'release' && job.enabled)) {
    return {
      ok: false,
      reason:
        'the daily release job is enabled; owner release pull-request creation is rejected and releases run through backlog_release prepare and publish',
    }
  }
  const runId = input.runId.trim()
  if (runId === '') {
    return {
      ok: false,
      reason: 'the release pull request needs the run that holds the checkout lock',
    }
  }
  const currentToken = async (): Promise<string> =>
    input.tokenProvider === undefined ? input.token : input.tokenProvider()
  const signal = input.signal === undefined ? {} : { signal: input.signal }
  const describedBody = (merged: readonly number[]): string => {
    const summary = input.body.trim()
    const lines = merged.map((number) => `- #${String(number)}`).join('\n')
    return lines === ''
      ? `${summary}\n`
      : `${summary}\n\nConfirmed merged implementations:\n${lines}\n`
  }
  const releaseRefusal = (expected?: {
    readonly branch: string
    readonly revision: string
  }): Promise<string | undefined> =>
    checkoutRefusal({
      root: input.root,
      runId,
      git: input.git,
      job: PUBLICATION_JOB,
      action: 'release pull request',
      ...(expected === undefined
        ? {}
        : { expectedBranch: expected.branch, expectedRevision: expected.revision }),
      clock: input.clock,
      ...signal,
    })
  const refused = await releaseRefusal()
  if (refused !== undefined) return { ok: false, reason: refused }
  const identity = await readIdentity(input.root)
  const appLogin = identity?.appLogin.trim() ?? ''
  if (identity === undefined || appLogin === '') {
    return {
      ok: false,
      reason:
        'the app identity is not recorded in this checkout; the release pull request is not opened',
    }
  }

  // Classify and confirm the release decision before preparing the tree: a
  // removed requirement stops before any version edit, and an owner release PR
  // requires at least one confirmed app-authored implementation merge.
  const plan = await planRelease({ ...input, token: await currentToken(), ...signal })
  if (plan.action === 'none' || plan.action === 'stop') {
    return {
      ok: false,
      reason: `the current release plan is "${plan.action}"${plan.reason === '' ? '' : ` (${plan.reason})`}; no release pull request was published`,
    }
  }
  if (plan.merged.length === 0) {
    return {
      ok: false,
      reason:
        'no confirmed app-authored implementation merge exists after the last release; the owner release pull request is not opened',
    }
  }
  if (plan.version !== input.version) {
    return {
      ok: false,
      reason: `the current release plan version is ${plan.version ?? ''}, not the prepared ${input.version}; prepare the release again before publishing`,
    }
  }
  const action = plan.action
  const readerToken = await currentToken()
  const repository = await input.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
    cwd: input.root,
    env: appTokenEnv(readerToken),
    ...signal,
  })
  const parsedRepository =
    repository.exitCode === 0 ? parseJson(repository.stdout, 'gh repo view') : undefined
  const repositoryName =
    isRecord(parsedRepository) && typeof parsedRepository.nameWithOwner === 'string'
      ? parsedRepository.nameWithOwner
      : ''
  if (repository.exitCode !== 0 || !/^[^/]+\/[^/]+$/u.test(repositoryName)) {
    return {
      ok: false,
      reason: 'the repository identity could not be read; no release pull request was published',
    }
  }
  const repositoryOwner = repositoryName.split('/')[0] as string
  const authoredByApp = (pr: Record<string, unknown>): boolean => {
    if (!isRecord(pr.author) || typeof pr.author.login !== 'string') return false
    if (!isAppLogin(pr.author.login, appLogin)) return false
    if (
      identity.appAccountId !== undefined &&
      pr.author.id !== undefined &&
      pr.author.id !== null &&
      String(pr.author.id) !== String(identity.appAccountId)
    ) {
      return false
    }
    return true
  }
  const open = await input.gh.run(
    'gh',
    [
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number,headRefName,baseRefName,author,state,url,headRepositoryOwner,headRefOid,title,body',
    ],
    { cwd: input.root, env: appTokenEnv(readerToken), ...signal },
  )
  if (open.exitCode !== 0) {
    return {
      ok: false,
      reason: `the open release pull request could not be listed: ${firstLine(open.stderr)}`,
    }
  }
  const openList = parseJson(open.stdout, 'gh pr list')
  if (!Array.isArray(openList)) {
    return { ok: false, reason: 'the open release pull request list is unreadable' }
  }
  const releasePullRequests = openList.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      typeof entry.headRefName === 'string' &&
      entry.headRefName.startsWith(RELEASE_PREFIX),
  )
  const checkReleasePr = (
    pr: Record<string, unknown>,
    options: {
      readonly number?: number
      readonly branch?: string
      readonly head?: string
      readonly title?: string
      readonly body?: string
    },
  ): string | undefined => {
    if (typeof pr.number !== 'number' || pr.number <= 0)
      return 'the pull request number is unreadable'
    if (options.number !== undefined && pr.number !== options.number)
      return 'the pull request number differs'
    if (pr.state !== 'OPEN') return 'the pull request is not open'
    if (pr.baseRefName !== TARGET_BRANCH)
      return `the pull request base is ${String(pr.baseRefName ?? '')}, not ${TARGET_BRANCH}`
    if (typeof pr.headRefName !== 'string' || !pr.headRefName.startsWith(RELEASE_PREFIX))
      return 'the pull request head is not a release branch'
    if (options.branch !== undefined && pr.headRefName !== options.branch)
      return 'the pull request head branch differs'
    const owner = isRecord(pr.headRepositoryOwner) ? pr.headRepositoryOwner.login : undefined
    if (typeof owner !== 'string' || owner.toLowerCase() !== repositoryOwner.toLowerCase())
      return 'the pull request comes from another repository'
    if (!authoredByApp(pr)) return 'the pull request is not authored by the app'
    if (options.head !== undefined && pr.headRefOid !== options.head)
      return `the pull request head is ${String(pr.headRefOid ?? '')}, not ${options.head}`
    if (options.title !== undefined && pr.title !== options.title)
      return 'the pull request title differs'
    if (options.body !== undefined && pr.body !== options.body)
      return 'the pull request body differs'
    return undefined
  }
  let existing: Record<string, unknown> | undefined
  if (action === 'update') {
    const wanted = plan.competingReleasePullRequest
    existing = releasePullRequests.find((entry) => wanted === undefined || entry.number === wanted)
    if (existing === undefined) {
      return {
        ok: false,
        reason: 'the release plan expects an open release pull request, but none was found',
      }
    }
    const invalid = checkReleasePr(existing, {})
    if (invalid !== undefined) {
      return {
        ok: false,
        reason: `release pull request #${String(existing.number)} ${invalid} and is left untouched`,
      }
    }
  } else if (releasePullRequests.length > 0) {
    return { ok: false, reason: 'a release pull request is already open; one release per batch' }
  }
  const branch =
    action === 'update' && existing !== undefined
      ? (existing.headRefName as string)
      : `${RELEASE_PREFIX}${input.version}`
  const currentBranch = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: input.root,
    ...signal,
  })
  if (currentBranch.exitCode !== 0 || currentBranch.stdout.trim() !== branch) {
    return {
      ok: false,
      reason: `the checkout is on "${currentBranch.stdout.trim()}", not the release branch ${branch}; nothing was prepared`,
    }
  }
  const headRead = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: input.root, ...signal })
  if (headRead.exitCode !== 0) return { ok: false, reason: firstLine(headRead.stderr) }
  const initialHead = headRead.stdout.trim()
  if (!COMMIT.test(initialHead)) {
    return { ok: false, reason: 'the release branch carries no commit to publish' }
  }
  const initialStatus = await input.git.run('git', ['status', '--porcelain'], {
    cwd: input.root,
    ...signal,
  })
  if (initialStatus.exitCode !== 0) {
    return {
      ok: false,
      reason: `the release branch status could not be read: ${firstLine(initialStatus.stderr)}; nothing was prepared`,
    }
  }
  if (initialStatus.stdout.trim() !== '') {
    return {
      ok: false,
      reason:
        'the release branch has uncommitted files; commit them before preparing the release pull request',
    }
  }
  const slot = `release-pr/${input.version}`
  const destination = `pr/release/${input.version}`
  const confirmed = await recordedPublication(input.root, {
    runId,
    slot,
    destination,
    revision: initialHead,
    branch,
  })
  if (confirmed !== undefined) {
    const number = confirmed.data?.['number']
    const recordedMerged = Array.isArray(confirmed.data?.['merged'])
      ? confirmed.data['merged'].filter((entry): entry is number => typeof entry === 'number')
      : []
    const recordedHead = typeof confirmed.data?.['head'] === 'string' ? confirmed.data['head'] : ''
    const sameMerges =
      recordedMerged.length === plan.merged.length &&
      recordedMerged.every((entry, index) => entry === plan.merged[index])
    if (typeof number === 'number' && recordedHead === (plan.head ?? '') && sameMerges) {
      return { ok: true, number }
    }
  }
  // The existing release branch may predate newer merged fixes on the target.
  // Include the current target by an ordinary history update before preparing
  // the version files, so an unchanged version never confirms a stale branch.
  let preparationBase = initialHead
  if (action === 'update') {
    const target = plan.head ?? ''
    if (!COMMIT.test(target)) {
      return {
        ok: false,
        reason:
          'the target revision of the existing release branch could not be read; nothing was prepared',
      }
    }
    const contains = await input.git.run('git', ['merge-base', '--is-ancestor', target, 'HEAD'], {
      cwd: input.root,
      ...signal,
    })
    if (contains.exitCode !== 0) {
      const merged = await input.git.run('git', ['merge', '--no-edit', target], {
        cwd: input.root,
        ...signal,
      })
      if (merged.exitCode !== 0) {
        await input.git.run('git', ['merge', '--abort'], { cwd: input.root, ...signal })
        return {
          ok: false,
          reason: `the current target ${target.slice(0, 12)} could not be included in the existing release branch ${branch} by a normal merge: ${firstLine(merged.stderr)}; nothing was published`,
        }
      }
    }
    const afterMerge = await input.git.run('git', ['rev-parse', 'HEAD'], {
      cwd: input.root,
      ...signal,
    })
    const afterHead = afterMerge.stdout.trim()
    if (afterMerge.exitCode !== 0 || !COMMIT.test(afterHead)) {
      return {
        ok: false,
        reason:
          'the release branch head could not be read after including the target; nothing was prepared',
      }
    }
    preparationBase = afterHead
  }
  const beforePrepare = await releaseRefusal({ branch, revision: preparationBase })
  if (beforePrepare !== undefined) return { ok: false, reason: beforePrepare }
  // Recompute and write the shared version through the repository's own
  // release preparation, then commit only its prepared files on this branch.
  const releaseRunner = withTimeout(input.git, RELEASE_TIMEOUT_MS)
  const prepared = await releaseRunner.run(
    process.execPath,
    [
      join(input.root, 'scripts', 'release-prepare.ts'),
      '--version',
      input.version,
      ...(plan.baseline === undefined ? [] : ['--from', plan.baseline.tag]),
    ],
    { cwd: input.root, ...signal },
  )
  if (prepared.exitCode !== 0) {
    return {
      ok: false,
      reason: `the release preparation failed: ${firstLine(prepared.stderr)}`,
    }
  }
  const statusAfter = await input.git.run('git', ['status', '--porcelain'], {
    cwd: input.root,
    ...signal,
  })
  if (statusAfter.exitCode !== 0) {
    return {
      ok: false,
      reason: `the prepared release status could not be read: ${firstLine(statusAfter.stderr)}; nothing was committed`,
    }
  }
  const changedPaths = statusPaths(statusAfter.stdout)
  const allowedPrepared = (path: string): boolean =>
    path === 'package.json' ||
    path === 'pnpm-lock.yaml' ||
    path === 'packages/setup/package.json' ||
    path === 'packages/setup/cordis.patch.yml' ||
    /^packages\/[^/]+\/package\.json$/u.test(path) ||
    /^packages\/[^/]+\/cordis\.patch\.yml$/u.test(path) ||
    path.startsWith('packages/setup/node_modules/')
  const unexpected = changedPaths.find((path) => !allowedPrepared(path))
  if (unexpected !== undefined) {
    return {
      ok: false,
      reason: `the release preparation changed unrelated path ${unexpected}; nothing was committed`,
    }
  }
  const validationInvocation = commandInvocation('pnpm', ['validate'])
  const validated = await releaseRunner.run(
    validationInvocation.command,
    validationInvocation.args,
    {
      cwd: input.root,
      ...signal,
    },
  )
  if (validated.exitCode !== 0) {
    return {
      ok: false,
      reason: `the prepared release tree did not pass validation: ${firstLine(validated.stdout || validated.stderr)}; nothing was committed`,
    }
  }
  const beforeStage = await releaseRefusal({ branch, revision: preparationBase })
  if (beforeStage !== undefined) return { ok: false, reason: beforeStage }
  if (changedPaths.length > 0) {
    const staged = await input.git.run('git', ['add', '--', ...changedPaths], {
      cwd: input.root,
      ...signal,
    })
    if (staged.exitCode !== 0) {
      return {
        ok: false,
        reason: `the prepared release files could not be staged: ${firstLine(staged.stderr)}`,
      }
    }
    const beforeCommit = await releaseRefusal({ branch, revision: preparationBase })
    if (beforeCommit !== undefined) return { ok: false, reason: beforeCommit }
    const committed = await input.git.run('git', ['commit', '-m', `Release v${input.version}`], {
      cwd: input.root,
      ...signal,
    })
    if (committed.exitCode !== 0) {
      return {
        ok: false,
        reason: `the prepared release files could not be committed: ${firstLine(committed.stderr)}`,
      }
    }
  }
  const preparedHeadRead = await input.git.run('git', ['rev-parse', 'HEAD'], {
    cwd: input.root,
    ...signal,
  })
  const preparedHead = preparedHeadRead.stdout.trim()
  if (preparedHeadRead.exitCode !== 0 || !COMMIT.test(preparedHead)) {
    return { ok: false, reason: 'the prepared release branch carries no commit to publish' }
  }
  for (const manifest of ['package.json', 'packages/setup/package.json']) {
    const shown = await input.git.run('git', ['show', `${preparedHead}:${manifest}`], {
      cwd: input.root,
      ...signal,
    })
    if (shown.exitCode !== 0) {
      return {
        ok: false,
        reason: `the prepared release commit manifest ${manifest} could not be read: ${firstLine(shown.stderr)}; nothing was published`,
      }
    }
    let version: unknown
    try {
      const parsed = JSON.parse(shown.stdout) as unknown
      version = isRecord(parsed) ? parsed.version : undefined
    } catch {
      version = undefined
    }
    if (version !== input.version) {
      return {
        ok: false,
        reason: `the prepared release commit carries version ${String(version ?? 'none')} in ${manifest}, not ${input.version}; nothing was published`,
      }
    }
  }
  const finalStatus = await input.git.run('git', ['status', '--porcelain'], {
    cwd: input.root,
    ...signal,
  })
  if (finalStatus.exitCode !== 0) {
    return {
      ok: false,
      reason: `the release status could not be read: ${firstLine(finalStatus.stderr)}`,
    }
  }
  if (finalStatus.stdout.trim() !== '') {
    return {
      ok: false,
      reason: 'the release branch has uncommitted files after preparation; nothing was published',
    }
  }
  const plannedTarget = plan.head ?? ''
  const preparedContainsTarget = await input.git.run(
    'git',
    ['merge-base', '--is-ancestor', plannedTarget, preparedHead],
    { cwd: input.root, ...signal },
  )
  if (!COMMIT.test(plannedTarget) || preparedContainsTarget.exitCode !== 0) {
    return {
      ok: false,
      reason: `the prepared release head ${preparedHead} does not contain the planned target ${plannedTarget}; nothing was published`,
    }
  }
  const beforePublish = await releaseRefusal({ branch, revision: preparedHead })
  if (beforePublish !== undefined) return { ok: false, reason: beforePublish }
  // A target change during preparation invalidates the planned version and merge set.
  const freshPlan = await planRelease({ ...input, token: await currentToken(), ...signal })
  const sameMerges =
    freshPlan.merged.length === plan.merged.length &&
    freshPlan.merged.every((entry, index) => entry === plan.merged[index])
  if (
    freshPlan.action !== action ||
    freshPlan.version !== input.version ||
    freshPlan.head !== plan.head ||
    freshPlan.merged.length === 0 ||
    !sameMerges
  ) {
    return {
      ok: false,
      reason: `the release plan changed while preparing the release (${freshPlan.action}: ${freshPlan.reason}); nothing was published`,
    }
  }
  if (action === 'update' && existing !== undefined) {
    const number = existing.number as number
    if (freshPlan.competingReleasePullRequest !== number) {
      return {
        ok: false,
        reason: `the competing release pull request changed to #${String(freshPlan.competingReleasePullRequest)}; the older pull request is not edited`,
      }
    }
    const publication = {
      slot: `release-update/${String(number)}/${input.version}`,
      destination: `branch/release-update/${input.version}`,
      revision: preparedHead,
      branch,
    } as const
    const claim = await beginPublication(input.root, { runId, ...publication })
    if (claim.state === 'attempted') {
      const token = await currentToken()
      const pushed = await input.git.run(
        'git',
        ['push', await appPushUrl(input), `HEAD:refs/heads/${branch}`],
        { cwd: input.root, env: pushEnvironment(token), ...signal },
      )
      if (pushed.exitCode !== 0) {
        return {
          ok: false,
          reason: `the updated release branch could not be pushed: ${firstLine(pushed.stderr)}`,
        }
      }
    }
    const observed = await remoteBranchHead({
      root: input.root,
      workspace: input.root,
      git: input.git,
      token: await currentToken(),
      branch,
      ...signal,
    })
    if (observed !== preparedHead) {
      return {
        ok: false,
        reason: `the remote release branch ${branch} is ${observed ?? 'unreadable'}, not ${preparedHead}; the pull request was not updated`,
      }
    }
    const publishedContainsTarget = await input.git.run(
      'git',
      ['merge-base', '--is-ancestor', plannedTarget, observed],
      { cwd: input.root, ...signal },
    )
    if (publishedContainsTarget.exitCode !== 0) {
      return {
        ok: false,
        reason: `the published release head ${observed} does not contain the planned target ${plannedTarget}; the pull request was not confirmed`,
      }
    }
    const title = `Release v${input.version}`
    const body = describedBody(plan.merged)
    const beforeEdit = await releaseRefusal({ branch, revision: preparedHead })
    if (beforeEdit !== undefined) return { ok: false, reason: beforeEdit }
    const edited = await input.gh.run(
      'gh',
      ['pr', 'edit', String(number), '--title', title, '--body', body],
      { cwd: input.root, env: appTokenEnv(await currentToken()), ...signal },
    )
    if (edited.exitCode !== 0) {
      return {
        ok: false,
        reason: `the open release pull request could not be updated: ${firstLine(edited.stderr)}`,
      }
    }
    const verified = await input.gh.run(
      'gh',
      [
        'pr',
        'view',
        String(number),
        '--json',
        'number,title,body,state,headRefName,baseRefName,author,headRepositoryOwner,headRefOid,url',
      ],
      { cwd: input.root, env: appTokenEnv(await currentToken()), ...signal },
    )
    const viewed = verified.exitCode === 0 ? parseJson(verified.stdout, 'gh pr view') : undefined
    const invalid = isRecord(viewed)
      ? checkReleasePr(viewed, {
          number,
          branch,
          head: preparedHead,
          title,
          body,
        })
      : 'the pull request could not be read back'
    if (invalid !== undefined) {
      return {
        ok: false,
        reason: `the updated release pull request #${String(number)} could not be verified: ${invalid}`,
      }
    }
    if (claim.state === 'attempted') {
      await confirmPublication(input.root, {
        runId,
        attempt: claim.attempt,
        ...publication,
        meta: {
          merged: [...plan.merged],
          head: plan.head ?? '',
          number,
          ...(isRecord(viewed) && typeof viewed.url === 'string' ? { url: viewed.url } : {}),
        },
      })
    }
    return { ok: true, number }
  }
  const publication = {
    slot: `release/${input.version}`,
    destination: `branch/release/${input.version}`,
    revision: preparedHead,
    branch,
  } as const
  const pushedClaim = await beginPublication(input.root, { runId, ...publication })
  if (pushedClaim.state === 'attempted') {
    const token = await currentToken()
    const pushed = await input.git.run(
      'git',
      ['push', await appPushUrl(input), `refs/heads/${branch}:refs/heads/${branch}`],
      { cwd: input.root, env: pushEnvironment(token), ...signal },
    )
    if (pushed.exitCode !== 0) {
      return {
        ok: false,
        reason: `the release branch could not be pushed: ${firstLine(pushed.stderr)}`,
      }
    }
  }
  const observed = await remoteBranchHead({
    root: input.root,
    workspace: input.root,
    git: input.git,
    token: await currentToken(),
    branch,
    ...signal,
  })
  if (observed !== preparedHead) {
    return {
      ok: false,
      reason: `the remote release branch ${branch} is ${observed ?? 'unreadable'}, not ${preparedHead}; the release pull request was not created`,
    }
  }
  const publishedContainsTarget = await input.git.run(
    'git',
    ['merge-base', '--is-ancestor', plannedTarget, observed],
    { cwd: input.root, ...signal },
  )
  if (publishedContainsTarget.exitCode !== 0) {
    return {
      ok: false,
      reason: `the published release head ${observed} does not contain the planned target ${plannedTarget}; the release pull request was not confirmed`,
    }
  }
  if (pushedClaim.state === 'attempted') {
    await confirmPublication(input.root, {
      runId,
      attempt: pushedClaim.attempt,
      ...publication,
      meta: { merged: [...plan.merged], head: plan.head ?? '' },
    })
  }
  const title = `Release v${input.version}`
  const body = describedBody(plan.merged)
  const beforeCreate = await releaseRefusal({ branch, revision: preparedHead })
  if (beforeCreate !== undefined) return { ok: false, reason: beforeCreate }
  const prClaim = await beginPublication(input.root, {
    runId,
    slot,
    destination,
    revision: preparedHead,
    branch,
  })
  if (prClaim.state === 'confirmed') {
    const recorded = prClaim.entry.data?.['number']
    if (typeof recorded === 'number') return { ok: true, number: recorded }
  }
  const created = await input.gh.run(
    'gh',
    [
      'pr',
      'create',
      '--base',
      TARGET_BRANCH,
      '--head',
      branch,
      '--title',
      title,
      '--body',
      body,
      '--label',
      input.config.labels.automation,
    ],
    { cwd: input.root, env: appTokenEnv(await currentToken()), ...signal },
  )
  if (created.exitCode !== 0) {
    return {
      ok: false,
      reason: `the release pull request could not be created: ${firstLine(created.stderr)}`,
    }
  }
  const number = pullRequestNumber(created.stdout)
  const verification = await input.gh.run(
    'gh',
    [
      'pr',
      'view',
      String(number),
      '--json',
      'number,title,body,state,headRefName,baseRefName,author,headRepositoryOwner,headRefOid,url',
    ],
    { cwd: input.root, env: appTokenEnv(await currentToken()), ...signal },
  )
  const viewed =
    verification.exitCode === 0 ? parseJson(verification.stdout, 'gh pr view') : undefined
  const invalid = isRecord(viewed)
    ? checkReleasePr(viewed, {
        number,
        branch,
        head: preparedHead,
        title,
        body,
      })
    : 'the pull request could not be read back'
  if (invalid !== undefined) {
    return {
      ok: false,
      reason: `the created release pull request #${String(number)} could not be verified: ${invalid}`,
    }
  }
  if (prClaim.state === 'attempted') {
    await confirmPublication(input.root, {
      runId,
      attempt: prClaim.attempt,
      slot,
      destination,
      revision: preparedHead,
      branch,
      number,
      ...(isRecord(viewed) && typeof viewed.url === 'string' ? { url: viewed.url } : {}),
      meta: { merged: [...plan.merged], head: plan.head ?? '' },
    })
  }
  return { ok: true, number }
}

// ---------------------------------------------------------------------------
// Host tool
// ---------------------------------------------------------------------------

export interface ImplementationToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly openspec: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  readonly reviews: () => ReviewStatusApi | undefined
  readonly mergeGate?: () => MergeGateApi | undefined
  readonly receipts: () => AutomationReceiptApi | undefined
  /** Delivers the published result to bound persistent issue sessions. */
  readonly sessions?: () => IssueSessionApi | undefined
  /** Establishes missing persistent issue tasks for the published issues. */
  readonly schedule?: () => ScheduleApi | undefined
  /** The calling Host session, so its own issue is not prompted twice. */
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  readonly readConfig?: (root: string) => BacklogConfig
  readonly now?: () => number
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

/** Every action that writes state, refs, commits, or an external publication. */
const MUTATING_ACTIONS: ReadonlySet<string> = new Set([
  'select',
  'plan',
  'direct-apply',
  'dispatch',
  'open',
  'open-release',
  'archive-prepare',
  'archive-commit',
  'unarchive',
])

function requireReceipts(deps: ImplementationToolDeps): AutomationReceiptApi {
  const receipts = deps.receipts()
  if (receipts === undefined) {
    fail(
      'the workflows automation receipt service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
    )
  }
  return receipts
}

function requireReviews(deps: ImplementationToolDeps): ReviewStatusApi {
  const reviews = deps.reviews()
  if (reviews === undefined) {
    fail(
      'the workflows review status service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
    )
  }
  return reviews
}

function laneTitles(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    : []
}

/**
 * The implementation job tool: select, plan, dispatch, status, open, release,
 * and the archive path shared with the monitor. Every GitHub and command call
 * goes through a seam, and the Host never writes a review verdict.
 */
export function buildImplementationTool(deps: ImplementationToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_implementation',
    description:
      'Run the implementation job steps. "select" resolves the fetched remote target branch SHA and its exact tree and reports the eligible changes (approved receipt, unchecked tasks, strict validation, no open implementation pull request, no live claim) plus every skipped change; "plan" composes the capped batch; "dispatch" creates the implementation branch at the verified target sha under this run\'s live confirmed claim and one lane worktree per lane, records the assignment, and returns the explicit review starts; "status" reads the current task-review verdict of each assigned lane from that lane\'s own worktree; "open" opens the one app-authored implementation pull request with a Refs-only body after a current PASS for every checked task; "release" plans the batched release pull request from the fetched target tree; "archive-prepare"/"archive-commit"/"unarchive" run the archive path after the standard shell `openspec archive` command and the owner approvals. It never writes a review verdict and never force-pushes.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'select',
          'plan',
          'direct-apply',
          'dispatch',
          'status',
          'open',
          'release',
          'open-release',
          'archive-prepare',
          'archive-commit',
          'unarchive',
        ],
        description: 'Which implementation step to run.',
      },
      runId: { type: 'string', description: 'The run that holds the checkout lock.' },
      change: { type: 'string', description: 'OpenSpec change name.' },
      sha: {
        type: 'string',
        description: 'The target commit the selection verified (dispatch); the branch base.',
      },
      lanes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Lane titles (dispatch); one worktree and one worker each.',
      },
      issues: {
        type: 'array',
        items: { type: 'integer' },
        description: 'Covered issue numbers (direct-apply).',
      },
      title: { type: 'string', description: 'Pull-request title (open/release).' },
      body: {
        type: 'string',
        description: 'Pull-request body (open/release); Refs lines are appended.',
      },
      pullRequest: {
        type: 'integer',
        description: 'Implementation pull-request number (archive path).',
      },
      h1: { type: 'string', description: 'The owner-approved pre-archive head (archive-commit).' },
      version: {
        type: 'string',
        description: 'The release version the release branch carries (open-release).',
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      if (!isRecord(args)) throw new Error('backlog implementation: arguments must be an object')
      const action = typeof args.action === 'string' ? args.action : ''
      const root = deps.resolveRoot(exec)
      // Every mutating action runs only in the automation checkout the
      // bootstrap recorded; the owner's main checkout is never a job workspace.
      if (MUTATING_ACTIONS.has(action)) await requireTaskBinding(root)
      const config = readConfig(root)
      const signal = exec.signal
      const token = () => deps.token(root, signal)
      if (action === 'direct-apply') {
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          throw new Error(
            'backlog implementation: direct-apply needs the runId that holds the checkout lock',
          )
        }
        const change = typeof args.change === 'string' ? args.change : ''
        const issues = Array.isArray(args.issues)
          ? args.issues.filter(
              (entry): entry is number =>
                typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0,
            )
          : []
        return startDirectImplementation({
          root,
          config,
          git: deps.git,
          gh: deps.gh,
          token: await token(),
          runId,
          change,
          issues,
          ...(deps.now === undefined ? {} : { now: deps.now, clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      if (action === 'select') {
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '')
          throw new Error(
            'backlog implementation: select needs the runId that holds the checkout lock',
          )
        // An interrupted publication of the previous run is reconciled with the
        // tracker before this selection writes: the expired lease is released
        // only once its external outcome is readable.
        await reconcileExpiredPublications({
          root,
          git: deps.git,
          gh: deps.gh,
          token,
          config,
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        return selectEligibleChanges({
          root,
          config,
          git: deps.git,
          gh: deps.gh,
          openspec: deps.openspec,
          token: await token(),
          receipts: requireReceipts(deps),
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      if (action === 'plan') {
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '')
          throw new Error(
            'backlog implementation: plan needs the runId that holds the checkout lock',
          )
        const selection = await selectEligibleChanges({
          root,
          config,
          git: deps.git,
          gh: deps.gh,
          openspec: deps.openspec,
          token: await token(),
          receipts: requireReceipts(deps),
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        const job = config.jobs.find((entry) => entry.id === 'implementation')
        const plan = composeBatches(selection.candidates, { changeCap: job?.cap ?? 2 })
        return { ...plan, selection }
      }
      if (action === 'dispatch') {
        const change = typeof args.change === 'string' ? args.change : ''
        if (!CHANGE_NAME.test(change))
          throw new Error('backlog implementation: dispatch needs a change name')
        const sha = typeof args.sha === 'string' ? args.sha.trim() : ''
        if (!COMMIT.test(sha)) {
          throw new Error(
            'backlog implementation: dispatch needs the target sha the selection verified',
          )
        }
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          throw new Error(
            'backlog implementation: dispatch needs the runId that holds the change claim',
          )
        }
        const lanes = laneTitles(args.lanes)
        const dispatches = await dispatchLanes({
          root,
          change,
          git: deps.git,
          sha,
          lanes,
          runId,
          receipts: requireReceipts(deps),
          reviews: requireReviews(deps),
          openspec: deps.openspec,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        return {
          change,
          sha,
          lanes: dispatches,
          reviewStarts: laneReviewStartsFor(change, dispatches),
        }
      }
      if (action === 'status') {
        const change = typeof args.change === 'string' ? args.change : ''
        if (!CHANGE_NAME.test(change))
          throw new Error('backlog implementation: status needs a change name')
        const perLane = await laneReviews({ root, change, reviews: requireReviews(deps) })
        return { change, reviews: perLane, advance: advanceLanes(perLane) }
      }
      if (action === 'open') {
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          throw new Error(
            'backlog implementation: open needs the runId that holds the checkout lock',
          )
        }
        // A create whose confirmation was lost is reconciled before this run
        // publishes again; an unconfirmed intent is resumed, never duplicated.
        await reconcileExpiredPublications({
          root,
          git: deps.git,
          gh: deps.gh,
          token,
          config,
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        const change = typeof args.change === 'string' ? args.change : ''
        const opened = await openImplementationPullRequest({
          root,
          config,
          change,
          git: deps.git,
          gh: deps.gh,
          token: await token(),
          title: typeof args.title === 'string' ? args.title : '',
          reviews: requireReviews(deps),
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(typeof args.body === 'string' ? { body: args.body } : {}),
          ...(signal === undefined ? {} : { signal }),
        })
        const session = deps.sessions?.()
        if (session === undefined) {
          return { ...opened, deliveryError: ISSUE_SESSION_SERVICE_UNAVAILABLE }
        }
        let repository: string
        try {
          repository = await expectedRepository({
            config,
            root,
            git: deps.git,
            ...(signal === undefined ? {} : { signal }),
          })
        } catch (error) {
          return {
            ...opened,
            deliveryError: error instanceof Error ? error.message : String(error),
          }
        }
        try {
          const caller = deps.callerSessionId?.(exec)
          const schedule = deps.schedule?.()
          const delivered = await deliverPublishedChange({
            root,
            repository,
            change,
            issues: opened.issues,
            ...(schedule === undefined ? {} : { schedule }),
            stage: 'implementation-result',
            participation: 'nightly',
            event: `implementation-pull-request:${String(opened.number)}@${opened.head}`,
            session,
            promptForIssue: (binding) =>
              `Implementation pull request #${String(opened.number)} (${opened.url}) was published for change "${change}", which covers issue #${String(binding.issue)}. The owner reviews the implementation on the pull request; wait for further requests.`,
            ...(caller === undefined ? {} : { excludeSessionId: caller }),
            ...(deps.now === undefined ? {} : { now: deps.now }),
            ...(signal === undefined ? {} : { signal }),
          })
          return delivered.deliveries.length === 0 && delivered.errors.length === 0
            ? opened
            : {
                ...opened,
                deliveries: delivered.deliveries.map((entry) => ({
                  issue: entry.issue,
                  status: entry.result.status,
                  repeated: entry.result.repeated,
                })),
                ...(delivered.errors.length === 0 ? {} : { bindingErrors: delivered.errors }),
              }
        } catch (error) {
          return {
            ...opened,
            deliveryError: error instanceof Error ? error.message : String(error),
          }
        }
      }
      if (action === 'release') {
        return planRelease({
          root,
          git: deps.git,
          gh: deps.gh,
          token: await token(),
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      if (action === 'open-release') {
        const version = typeof args.version === 'string' ? args.version.trim() : ''
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          throw new Error(
            'backlog implementation: open-release needs the runId that holds the checkout lock',
          )
        }
        const opened = await openReleasePullRequest({
          root,
          config,
          version,
          body: typeof args.body === 'string' ? args.body : '',
          git: deps.git,
          gh: deps.gh,
          token: await token(),
          tokenProvider: token,
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        if (!opened.ok) return opened
        const packageFile = await readFile(join(root, 'package.json'), 'utf8').catch(() => '')
        let local = ''
        try {
          const parsed = JSON.parse(packageFile) as unknown
          local = isRecord(parsed) && typeof parsed.version === 'string' ? parsed.version : ''
        } catch {
          local = ''
        }
        if (local !== version) {
          return {
            ok: false,
            reason: `the release preparation left package.json at ${local === '' ? 'no version' : local}, not ${version}`,
          }
        }
        return opened
      }
      if (action === 'archive-prepare' || action === 'archive-commit' || action === 'unarchive') {
        const change = typeof args.change === 'string' ? args.change : ''
        const pullRequest = typeof args.pullRequest === 'number' ? args.pullRequest : 0
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (!CHANGE_NAME.test(change) || !Number.isSafeInteger(pullRequest) || pullRequest <= 0) {
          throw new Error(
            'backlog implementation: the archive path needs a change name and pull-request number',
          )
        }
        if (runId === '')
          throw new Error(
            'backlog implementation: the archive path needs the runId that holds the checkout lock',
          )
        const io = {
          root,
          change,
          pullRequest,
          git: deps.git,
          gh: deps.gh,
          receipts: requireReceipts(deps),
          runId,
          job: PUBLICATION_JOB,
          token: await token(),
          ...(action === 'unarchive' ? {} : { reviews: requireReviews(deps) }),
          ...(deps.mergeGate?.() === undefined ? {} : { mergeGate: deps.mergeGate?.() }),
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(deps.now === undefined ? {} : { clock: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        }
        if (action === 'archive-prepare') return prepareArchive(io)
        if (action === 'unarchive') return unarchiveChange(io)
        const h1 = typeof args.h1 === 'string' ? args.h1 : ''
        if (!COMMIT.test(h1)) {
          throw new Error(
            'backlog implementation: archive-commit needs the owner-approved h1 commit',
          )
        }
        return commitArchive({ ...io, h1 })
      }
      throw new Error(
        'backlog implementation: action must be select, plan, dispatch, status, open, release, open-release, archive-prepare, archive-commit, or unarchive',
      )
    },
  }
}

/** Re-exported for the monitor; the archive record is written by `commitArchive`. */
export type { ArchiveRecord, MonitorRecord }
