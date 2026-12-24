import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import { type CommandRunner, commandInvocation } from './command.js'
import { type BacklogConfig, jobById, readBacklogConfig, trackerBoundaryError } from './config.js'
import { type AppAccount, appTokenEnv, type GithubAccount, isAppAccount } from './github.js'
import {
  assignSharedChange,
  deliverPublishedChange,
  ISSUE_SESSION_SERVICE_UNAVAILABLE,
  type IssueSessionApi,
} from './issue-delivery.js'
import { transitionIssueLabels } from './publisher.js'
import { markdownProseLines } from './release-markdown.js'
import type { ScheduleApi } from './schedule.js'
import {
  type IdentityRecord,
  listIssueBindings,
  type PendingProposalPublication,
  type ProposalRunRecord,
  readCheckoutLock,
  readIdentity,
  readIssueBinding,
  readProposalRun,
  readSelection,
  readTaskBinding,
  updateIssueBinding,
  writeProposalRun,
  writeSelection,
} from './state.js'

/**
 * The proposal job: approved-only issue selection, change artifact creation on
 * a proposal branch, and the app-authored plan pull request. Every selection
 * exclusion, the per-run cap, and the `Fixes`/`Refs` split live here so two
 * runs can never disagree about what the automation is allowed to propose.
 */

/**
 * shortcut: the proposal target branch is `main`; make it a registry key when a
 * repository needs another base branch.
 */
export const TARGET_BRANCH = 'main'

/** Most open issues one selection may read; a full page means absence is not proven. */
const ISSUE_LIMIT = 1000

/** Most open pull requests one selection may read. */
const PR_LIMIT = 500

/** Most change proposals one target-branch read may walk. */
const CHANGE_FILE_LIMIT = 600

const ACTIVE_PROPOSAL = /^openspec\/changes\/([^/]+)\/proposal\.md$/u
const ARCHIVED_PROPOSAL = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u

const CHANGE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const FIXES_LINE = /^Fixes #(\d+)$/u
const REFS_OR_FIXES = /\b(?:Refs|Fixes)\s+#(\d+)\b/giu
/** A GitHub issue-closing keyword: a pull-request body must carry none of them. */
export const CLOSING_KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b/iu
/** The release closeout's comment marker and the archived change it names. */
const CLOSEOUT_MARKER = /<!-- dsh-(?:studio|setup):closed-by=[^>]*-->/u
const CLOSEOUT_CHANGE = /`(openspec\/changes\/archive\/[^`]+)`/u

/** One GitHub issue as the selection reads it. */
export interface ProposalIssue {
  readonly number: number
  readonly title: string
  readonly labels: readonly string[]
}

/** Why one approved (or waiting) issue produced no candidate. */
export type ProposalSkipReason =
  | 'approval'
  | 'live proposal'
  | 'active change'
  | 'archived unreleased'
  | 'already proposed'
  | 'owner authorization'
  | 'explicit request'
  | 'label-driven wait'

export interface ProposalCandidate {
  readonly issue: number
  readonly title: string
  readonly request?: 'explore' | 'propose' | 'apply'
  readonly requestEventId?: string
}

export interface ProposalSkipped {
  readonly issue: number
  readonly title: string
  readonly reason: ProposalSkipReason
  readonly detail?: string
}

export interface ProposalSelection {
  readonly targetBranch: string
  readonly candidates: readonly ProposalCandidate[]
  readonly skipped: readonly ProposalSkipped[]
}

export interface SelectionInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly token: string
  /** The run this selection belongs to; `prepare` and `open` answer to it. */
  readonly runId: string
  /** The clock the run authority is checked against; tests pin it. */
  readonly now?: () => number
  readonly signal?: AbortSignal
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

function fail(message: string): never {
  throw new Error(`backlog proposal: ${message}`)
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return fail(`${what} returned unreadable JSON`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function labelsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    isRecord(entry) && typeof entry.name === 'string' ? [entry.name] : [],
  )
}

function numberField(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${what} has no readable issue or pull-request number`)
  }
  return value
}

/** The fields a `gh` read needs; every proposal step carries them. */
interface GhInput {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly signal?: AbortSignal
}

async function gh(
  input: GhInput,
  args: readonly string[],
): Promise<{ stdout: string; exitCode: number; stderr: string }> {
  return input.gh.run('gh', args, {
    cwd: input.root,
    env: appTokenEnv(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
}

async function readOpenIssues(input: GhInput): Promise<ProposalIssue[]> {
  const listed = await gh(input, [
    'issue',
    'list',
    '--state',
    'open',
    '--limit',
    String(ISSUE_LIMIT),
    '--json',
    'number,title,labels,author',
  ])
  if (listed.exitCode !== 0) {
    fail(`the open issue list could not be read: ${firstLine(listed.stderr)}`)
  }
  const parsed = parseJson(listed.stdout, 'gh issue list')
  if (!Array.isArray(parsed)) fail('gh issue list returned a non-array')
  const issues: ProposalIssue[] = []
  for (const entry of parsed) {
    if (!isRecord(entry)) continue
    issues.push({
      number: numberField(entry.number, 'an open issue'),
      title: typeof entry.title === 'string' ? entry.title : '',
      labels: labelsOf(entry.labels),
    })
  }
  if (issues.length >= ISSUE_LIMIT) {
    fail(
      `the open issue list reached its ${String(ISSUE_LIMIT)}-issue bound without proving absence; nothing was selected`,
    )
  }
  return issues.sort((left, right) => left.number - right.number)
}

/** Issues named by an open proposal pull request's body, with that pull request. */
async function readLiveProposals(input: GhInput): Promise<Map<number, number>> {
  const listed = await gh(input, [
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    String(PR_LIMIT),
    '--json',
    'number,headRefName,body,author',
  ])
  if (listed.exitCode !== 0) {
    fail(`the open pull-request list could not be read: ${firstLine(listed.stderr)}`)
  }
  const parsed = parseJson(listed.stdout, 'gh pr list')
  if (!Array.isArray(parsed)) fail('gh pr list returned a non-array')
  // A full page cannot prove that a later pull request does not name the issue.
  if (parsed.length >= PR_LIMIT) {
    fail(
      `the open pull-request list reached its ${String(PR_LIMIT)}-pull-request bound without proving absence; nothing was selected`,
    )
  }
  const live = new Map<number, number>()
  const identity = await readIdentity(input.root)
  const expectedApp =
    identity === undefined
      ? undefined
      : {
          login: identity.appLogin,
          ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
        }
  for (const entry of parsed) {
    if (!isRecord(entry)) continue
    const head = typeof entry.headRefName === 'string' ? entry.headRefName : ''
    if (!head.startsWith('automation/change/')) continue
    const authorAccount = isRecord(entry.author) ? (entry.author as GithubAccount) : undefined
    if (
      authorAccount !== undefined &&
      expectedApp !== undefined &&
      !isAppAccount(authorAccount, expectedApp, {
        isBot: authorAccount.is_bot === true || authorAccount.type === 'Bot',
      })
    ) {
      continue
    }
    const number = numberField(entry.number, 'an open pull request')
    const body = typeof entry.body === 'string' ? entry.body : ''
    for (const match of body.matchAll(REFS_OR_FIXES)) {
      const issue = Number(match[1])
      if (Number.isSafeInteger(issue) && issue > 0 && !live.has(issue)) live.set(issue, number)
    }
  }
  return live
}

/** One archived change that names an issue, with its target-branch directory. */
export interface ArchivedOwner {
  readonly name: string
  readonly path: string
}

export interface TargetChanges {
  readonly active: ReadonlyMap<number, string>
  readonly archived: ReadonlyMap<number, readonly ArchivedOwner[]>
}

function fixesOf(text: string): number[] {
  const issues: number[] = []
  for (const line of markdownProseLines(text)) {
    const issue = FIXES_LINE.exec(line)?.[1]
    if (issue !== undefined) issues.push(Number(issue))
  }
  return issues
}

function changeNameOf(directory: string): string {
  return directory.replace(/^\d{4}-\d{2}-\d{2}-/u, '')
}

/**
 * Read the change directories on the fetched target branch and the issues their
 * active and archived `Fixes #<n>` lines name. The remote tree is the authority,
 * so a local branch behind the remote cannot hide an owner. Only the proposal
 * paths count against the bound: a repository with many change files but few
 * proposals must still be selectable.
 */
export async function readTargetChanges(
  git: CommandRunner,
  root: string,
  targetBranch: string = TARGET_BRANCH,
  signal?: AbortSignal,
): Promise<TargetChanges> {
  const options = { cwd: root, ...(signal === undefined ? {} : { signal }) }
  const fetched = await git.run('git', ['fetch', '--quiet', 'origin', targetBranch], options)
  if (fetched.exitCode !== 0) {
    fail(
      `the target branch could not be fetched: git exit ${String(fetched.exitCode)}: ${firstLine(fetched.stderr)}`,
    )
  }
  const listed = await git.run(
    'git',
    ['ls-tree', '-r', '--name-only', `origin/${targetBranch}`, '--', 'openspec/changes'],
    options,
  )
  if (listed.exitCode !== 0) {
    fail(`the target branch change tree could not be listed: ${firstLine(listed.stderr)}`)
  }
  const proposals = listed.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => ACTIVE_PROPOSAL.test(line) || ARCHIVED_PROPOSAL.test(line))
  if (proposals.length > CHANGE_FILE_LIMIT) {
    fail(
      `the target branch names more than ${String(CHANGE_FILE_LIMIT)} change proposals; nothing was selected`,
    )
  }
  const active = new Map<number, string>()
  const archived = new Map<number, ArchivedOwner[]>()
  for (const path of proposals) {
    const activeMatch = ACTIVE_PROPOSAL.exec(path)
    const archivedMatch = ARCHIVED_PROPOSAL.exec(path)
    const directory = activeMatch?.[1] ?? archivedMatch?.[1] ?? ''
    const shown = await git.run('git', ['show', `origin/${targetBranch}:${path}`], options)
    if (shown.exitCode !== 0) {
      fail(`a target-branch proposal could not be read: ${firstLine(shown.stderr)}`)
    }
    const name = changeNameOf(directory)
    for (const issue of fixesOf(shown.stdout)) {
      if (activeMatch !== null) {
        if (!active.has(issue)) active.set(issue, name)
        continue
      }
      const owners = archived.get(issue) ?? []
      const ownerPath = `openspec/changes/archive/${directory}`
      if (!owners.some((owner) => owner.path === ownerPath)) {
        owners.push({ name, path: ownerPath })
      }
      archived.set(issue, owners)
    }
  }
  return { active, archived }
}

/** Flatten the page arrays `gh api --paginate --slurp` prints into one event list. */
function timelineEvents(parsed: unknown): unknown[] {
  if (!Array.isArray(parsed)) return []
  const events: unknown[] = []
  for (const entry of parsed) {
    if (Array.isArray(entry)) events.push(...entry)
    else events.push(entry)
  }
  return events
}

/** The earliest timestamp after `after`, or undefined when none follows. */
function firstAfter(times: readonly string[], after: string): string | undefined {
  return times.filter((time) => time > after).sort()[0]
}

/**
 * The archived change paths a release closeout already closed this issue for.
 * A closeout comment alone is no proof: the publisher comments and then closes,
 * so a failed close leaves the issue open with the comment. Released therefore
 * needs the release close (a `completed` close is the one the closeout performs)
 * after the comment and a reopen after that close, which is what an open issue
 * the release actually shipped and the owner reopened shows. A manual close with
 * another reason is the owner's own action and proves nothing about a release.
 */
async function closeoutReleased(input: GhInput, issue: number): Promise<ReadonlySet<string>> {
  const released = new Set<string>()
  // shortcut: the timeline is read with gh's page slurp; a release issue with
  // more history than that bound is reported as unreleased (the safe side).
  const listed = await gh(input, [
    'api',
    '--paginate',
    '--slurp',
    `repos/{owner}/{repo}/issues/${String(issue)}/timeline`,
  ])
  if (listed.exitCode !== 0) return released
  const events = timelineEvents(parseJson(listed.stdout, 'gh api timeline'))
  const comments: Array<{ path: string; at: string }> = []
  const closes: string[] = []
  const reopens: string[] = []
  for (const event of events) {
    if (!isRecord(event)) continue
    const at = typeof event.created_at === 'string' ? event.created_at : ''
    if (event.event === 'closed' && at !== '') {
      if (event.state_reason === 'completed') closes.push(at)
      continue
    }
    if (event.event === 'reopened' && at !== '') {
      reopens.push(at)
      continue
    }
    if (event.event !== 'commented' || typeof event.body !== 'string') continue
    if (!CLOSEOUT_MARKER.test(event.body)) continue
    const change = CLOSEOUT_CHANGE.exec(event.body)?.[1]
    if (change !== undefined) comments.push({ path: change, at })
  }
  for (const comment of comments) {
    const closedAt = firstAfter(closes, comment.at)
    if (closedAt === undefined || firstAfter(reopens, closedAt) === undefined) continue
    released.add(comment.path)
  }
  return released
}

/**
 * Select the approved issues one proposal run may propose. Every approved issue
 * that produces no candidate is reported with the exclusion that stopped it.
 */
export async function selectProposalCandidates(input: SelectionInput): Promise<ProposalSelection> {
  const job = jobById(input.config, 'proposal')
  if (job === undefined) fail('the registry has no "proposal" job')
  const runId = input.runId.trim()
  if (runId === '') {
    fail('a run id is required for select; pass the run that holds the checkout lock')
  }
  const approval = input.config.labels.approval.trim().toLowerCase()
  const identity = await readIdentity(input.root)
  const ownerLogin = identity?.ownerLogin.trim() ?? ''
  const requestLabels = {
    explore: input.config.labels.explore,
    propose: input.config.labels.propose,
    apply: input.config.labels.apply,
  } as const
  const requestKind = (label: string): 'explore' | 'propose' | 'apply' | undefined => {
    for (const [kind, name] of Object.entries(requestLabels)) {
      if (name === label) return kind as 'explore' | 'propose' | 'apply'
    }
    return undefined
  }
  const rank = { explore: 1, propose: 2, apply: 3 } as const
  const readRequests = async (
    issue: ProposalIssue,
  ): Promise<{
    readonly present: readonly ('explore' | 'propose' | 'apply')[]
    readonly authorized: readonly ('explore' | 'propose' | 'apply')[]
    readonly eventId?: string
  }> => {
    const present = issue.labels
      .map((label) => requestKind(label.trim()))
      .filter((kind): kind is 'explore' | 'propose' | 'apply' => kind !== undefined)
    if (present.length === 0) return { present: [], authorized: [] }
    const timeline = await gh(input, [
      'api',
      '--paginate',
      '--slurp',
      `repos/{owner}/{repo}/issues/${String(issue.number)}/timeline`,
    ])
    if (timeline.exitCode !== 0) {
      fail(
        `the owner label events of issue #${String(issue.number)} could not be read: ${firstLine(timeline.stderr)}`,
      )
    }
    const events = timelineEvents(parseJson(timeline.stdout, 'gh api timeline'))
    const active = new Map<'explore' | 'propose' | 'apply', string>()
    for (const event of events) {
      if (!isRecord(event) || (event.event !== 'labeled' && event.event !== 'unlabeled')) continue
      const label =
        isRecord(event.label) && typeof event.label.name === 'string' ? event.label.name : ''
      const kind = requestKind(label)
      if (kind === undefined) continue
      const actor =
        isRecord(event.actor) && typeof event.actor.login === 'string' ? event.actor.login : ''
      if (ownerLogin === '' || actor !== ownerLogin) continue
      if (event.event === 'labeled') {
        const id =
          typeof event.id === 'number' || typeof event.id === 'string'
            ? String(event.id)
            : `${kind}:${typeof event.created_at === 'string' ? event.created_at : ''}`
        active.set(kind, id)
      } else {
        active.delete(kind)
      }
    }
    const authorized = [...active.keys()].filter((kind) => present.includes(kind))
    authorized.sort((left, right) => rank[right] - rank[left])
    const highest = authorized[0]
    return {
      present,
      authorized,
      ...(highest === undefined ? {} : { eventId: active.get(highest) }),
    }
  }
  const run: RunAuthority = {
    root: input.root,
    runId,
    approval,
    now: input.now ?? Date.now,
    gh: input.gh,
    git: input.git,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  // The lock is verified before any read and again right before the write: a
  // run that never took it, or lost it while reading, saves no selection.
  await requireRunAuthority(run)
  const [issues, live, changes] = await Promise.all([
    readOpenIssues(input),
    readLiveProposals(input),
    readTargetChanges(input.git, input.root, TARGET_BRANCH, input.signal),
  ])
  const bindings = new Map(
    (await listIssueBindings(input.root)).map((binding) => [binding.issue, binding]),
  )
  const usage = await readProposalRun(input.root, runId)
  const used = new Set(usage?.used ?? [])
  const candidates: ProposalCandidate[] = []
  const skipped: ProposalSkipped[] = []
  for (const issue of issues) {
    const approved = issue.labels.some((label) => label.trim().toLowerCase() === approval)
    const requests = await readRequests(issue)
    const explicit = requests.authorized[0]
    if (explicit === undefined && requests.present.length > 0 && !approved) {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'owner authorization',
        detail: 'no authenticated owner label event requests a stage for this issue',
      })
      continue
    }
    if (explicit !== undefined && explicit !== 'propose') {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'explicit request',
        detail: explicit,
      })
      continue
    }
    if (!approved && explicit === undefined) {
      skipped.push({ issue: issue.number, title: issue.title, reason: 'approval' })
      continue
    }
    if (explicit === undefined && bindings.get(issue.number)?.participation === 'label-driven') {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'label-driven wait',
        detail: `issue #${String(issue.number)} awaits the owner's next explicit stage request`,
      })
      continue
    }
    const livePullRequest = live.get(issue.number)
    if (livePullRequest !== undefined) {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'live proposal',
        detail: `#${String(livePullRequest)}`,
      })
      continue
    }
    const activeChange = changes.active.get(issue.number)
    if (activeChange !== undefined) {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'active change',
        detail: activeChange,
      })
      continue
    }
    const archivedOwners = changes.archived.get(issue.number)
    if (archivedOwners !== undefined) {
      // A closeout comment alone proves nothing: the close may have failed. The
      // issue counts as shipped only when the close after the comment and a
      // later reopen are recorded; an owner still pending blocks the issue.
      const released = await closeoutReleased(input, issue.number)
      const pending = archivedOwners.filter((owner) => !released.has(owner.path))
      if (pending.length > 0) {
        skipped.push({
          issue: issue.number,
          title: issue.title,
          reason: 'archived unreleased',
          detail: pending[0]?.name,
        })
        continue
      }
    }
    if (used.has(issue.number)) {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'already proposed',
        detail: `run "${runId}" already proposed it`,
      })
      continue
    }
    candidates.push({
      issue: issue.number,
      title: issue.title,
      ...(explicit === undefined
        ? {}
        : {
            request: explicit,
            ...(requests.eventId === undefined ? {} : { requestEventId: requests.eventId }),
          }),
    })
  }
  // The selected issue set is the only set this run may later pass to `open`,
  // and every selected issue must still carry the approval label to be saved.
  await requireRunAuthority(
    run,
    candidates.map((candidate) => candidate.issue),
    new Set(
      candidates
        .filter((candidate) => candidate.request === 'propose')
        .map((candidate) => candidate.issue),
    ),
  )
  await writeSelection(input.root, {
    runId,
    candidates: candidates.map((candidate) => candidate.issue),
    ...(candidates.some((candidate) => candidate.request !== undefined)
      ? {
          requests: Object.fromEntries(
            candidates.flatMap((candidate) =>
              candidate.request === undefined
                ? []
                : [[String(candidate.issue), candidate.request] as const],
            ),
          ),
        }
      : {}),
  })
  return { targetBranch: TARGET_BRANCH, candidates, skipped }
}

// ---------------------------------------------------------------------------
// Change artifact creation and the proposal pull request
// ---------------------------------------------------------------------------

/** The proposal branch of one change. */
export function proposalBranch(name: string): string {
  return `automation/change/${name}`
}

function assertChangeName(name: string): string {
  if (!CHANGE_NAME.test(name)) {
    fail(`"${name}" is not an OpenSpec change name`)
  }
  return name
}

async function requireFile(path: string, what: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    return fail(`the change has no readable ${what} (${messageOf(error)})`)
  }
}

async function deltaSpecs(directory: string): Promise<number> {
  let count = 0
  const walk = async (path: string): Promise<void> => {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) await walk(child)
      else if (entry.isFile() && entry.name === 'spec.md') count += 1
    }
  }
  await walk(join(directory, 'specs'))
  return count
}

/** Today's date in the `.openspec.yaml` `created` form. */
function createdDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

export interface PrepareInput {
  readonly root: string
  readonly name: string
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly token: string
  /** The approval label every selected issue must still carry. */
  readonly approval: string
  readonly runId: string
  readonly now?: () => number
  readonly signal?: AbortSignal
}

export interface PreparedChange {
  readonly change: string
  readonly branch: string
  readonly created: string
}

/**
 * Create the proposal branch from the fetched target branch and write the plan's
 * created date. The run gate holds the checkout lock and the current approval
 * label for the whole step, so a branch switch cannot land in the middle of
 * another session's HEAD work and a revoked issue creates no branch. A change
 * that already exists on the target branch or in the working copy is refused
 * before the switch, and the metadata is created exclusively so it is never
 * overwritten.
 */
export async function prepareChange(input: PrepareInput): Promise<PreparedChange> {
  const name = assertChangeName(input.name)
  const now = input.now ?? Date.now
  const run: RunAuthority = {
    root: input.root,
    runId: input.runId,
    approval: input.approval,
    now,
    gh: input.gh,
    git: input.git,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  await requireRunAuthority(run)
  const selection = await readSelection(input.root)
  if (
    selection === undefined ||
    selection.runId !== input.runId ||
    selection.candidates.length === 0
  ) {
    fail(
      `run the select step for run "${input.runId}" before creating a change; a change may only resolve the issues that selection recorded`,
    )
  }
  const branch = proposalBranch(name)
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const existing = await input.git.run(
    'git',
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    options,
  )
  if (existing.exitCode === 0) {
    fail(`the branch ${branch} already exists; a proposal branch is never reused`)
  }
  const fetched = await input.git.run('git', ['fetch', '--quiet', 'origin', TARGET_BRANCH], options)
  if (fetched.exitCode !== 0) {
    fail(`the target branch could not be fetched: ${firstLine(fetched.stderr)}`)
  }
  const onTarget = await input.git.run(
    'git',
    ['cat-file', '-e', `origin/${TARGET_BRANCH}:openspec/changes/${name}`],
    options,
  )
  if (onTarget.exitCode === 0) {
    fail(`the change ${name} already exists on ${TARGET_BRANCH}; a proposal never reuses a change`)
  }
  const directory = join(input.root, 'openspec', 'changes', name)
  const exists = await access(directory).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
  if (exists) {
    fail(
      `the change name ${name} already exists in this working copy; a proposal never reuses or overwrites an existing plan`,
    )
  }
  // The gate runs again immediately before the branch switch: the selection
  // this run could write while approved may have been revoked by now. Issues
  // this run already published belong to their existing pull request, so they
  // are excluded: a second change of the same run only owns the issues that
  // remain, and a run with nothing left selects again.
  const usage = await readProposalRun(input.root, input.runId)
  const used = new Set(usage?.used ?? [])
  const remaining = selection.candidates.filter((issue) => !used.has(issue))
  if (remaining.length === 0) {
    fail(
      `run "${input.runId}" already published a proposal pull request for every selected issue; select again before preparing another change`,
    )
  }
  await requireRunAuthority(run, remaining)
  const switched = await input.git.run(
    'git',
    ['switch', '-c', branch, `origin/${TARGET_BRANCH}`],
    options,
  )
  if (switched.exitCode !== 0) {
    fail(`the proposal branch could not be created: ${firstLine(switched.stderr)}`)
  }
  const created = createdDate(now())
  await mkdir(directory, { recursive: true })
  try {
    await writeFile(
      join(directory, '.openspec.yaml'),
      `schema: spec-driven\ncreated: ${created}\n`,
      { encoding: 'utf8', flag: 'wx' },
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      fail(`the change ${name} already has a .openspec.yaml; a proposal never overwrites metadata`)
    }
    throw error
  }
  return { change: name, branch, created }
}

/** The optional review-status service the workflows engine provides. */
export interface ReviewStatusApi {
  summaries(
    workspace: string,
    changes: readonly string[],
  ): Promise<Readonly<Record<string, unknown>>>
}

export interface OpenProposalInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly name: string
  readonly issues: readonly number[]
  readonly title: string
  readonly body?: string
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly openspec: CommandRunner
  readonly token: string
  /** The run that holds the checkout lock and recorded the selection. */
  readonly runId: string
  readonly reviews?: ReviewStatusApi
  readonly identity?: IdentityRecord
  /** The clock the run authority is checked against; tests pin it. */
  readonly now?: () => number
  readonly signal?: AbortSignal
}

export interface OpenedProposal {
  readonly number: number
  readonly url: string
  readonly branch: string
  readonly head: string
}

function wholeSpecGate(
  summary: unknown,
  name: string,
): { ok: true } | { ok: false; reason: string } {
  if (!isRecord(summary)) return { ok: false, reason: 'no whole-spec review record exists' }
  const spec = summary.spec
  if (!isRecord(spec)) return { ok: false, reason: 'no whole-spec review record exists' }
  const verdict = typeof spec.verdict === 'string' ? spec.verdict : 'unknown'
  if (spec.current !== true) {
    return {
      ok: false,
      reason: `the whole-spec record is stale for the current ${name} artifacts (${verdict})`,
    }
  }
  if (verdict !== 'PASS') {
    const findings =
      typeof spec.findings === 'number' ? ` with ${String(spec.findings)} findings` : ''
    return { ok: false, reason: `the whole-spec review settled ${verdict}${findings}` }
  }
  return { ok: true }
}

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

const GITHUB_REMOTE: readonly RegExp[] = [
  /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u,
  /^(?:ssh:\/\/)?git@github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u,
  /^git:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u,
]

/**
 * The HTTPS URL of a GitHub origin, whatever transport the clone used. The app
 * token only rides an `https://github.com/` header, so an SSH origin must never
 * be pushed directly with the machine's SSH credentials.
 */
export function githubHttpsUrl(remote: string): string | undefined {
  const url = remote
    .trim()
    .replace(/[\\/]+$/u, '')
    .replace(/\.git$/u, '')
  for (const pattern of GITHUB_REMOTE) {
    const match = pattern.exec(url)
    if (match?.[1] !== undefined && match[2] !== undefined) {
      return `https://github.com/${match[1]}/${match[2]}.git`
    }
  }
  return undefined
}

/** The configured repository, or the owner/name of the GitHub origin remote. */
async function repositoryFromOrigin(
  root: string,
  git: CommandRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const remote = await git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  if (remote.exitCode !== 0) return undefined
  const url = githubHttpsUrl(remote.stdout)
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\.git$/u.exec(url ?? '')
  return match?.[1] !== undefined && match[2] !== undefined ? `${match[1]}/${match[2]}` : undefined
}

/** The checkout, lock, and approval state a proposal step must still hold when it writes. */
interface RunAuthority {
  readonly root: string
  readonly runId: string
  readonly approval: string
  readonly now: () => number
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly token: string
  readonly signal?: AbortSignal
}

/** Stop unless the working root is the automation checkout bootstrap recorded. */
async function requireAutomationCheckout(root: string): Promise<void> {
  const binding = await readTaskBinding(root)
  if (binding === undefined || !samePath(binding.checkout, root)) {
    fail(
      'run the proposal job in the automation checkout recorded by "backlog_admin" with action "bootstrap"; this working root is not that checkout',
    )
  }
}

/** Stop unless this run still owns the live proposal checkout lock. */
async function requireProposalLock(root: string, runId: string, now: number): Promise<void> {
  const lock = await readCheckoutLock(root)
  if (
    lock === undefined ||
    lock.runId !== runId ||
    lock.job !== 'proposal' ||
    lock.expiresAt <= now
  ) {
    fail(
      `acquire the checkout lock with backlog_lock for run "${runId}" before this step; no live proposal lock of this run was found`,
    )
  }
}

/** Stop unless every issue is open and still carries the approval label. */
async function requireCurrentApproval(
  input: GhInput & { readonly approval: string },
  issues: readonly number[],
  explicitRequests: ReadonlySet<number> = new Set(),
): Promise<void> {
  const approval = input.approval.trim().toLowerCase()
  for (const issue of new Set(issues)) {
    const viewed = await gh(input, ['issue', 'view', String(issue), '--json', 'state,labels'])
    if (viewed.exitCode !== 0) {
      fail(
        `the current approval state of issue #${String(issue)} could not be read: ${firstLine(viewed.stderr)}`,
      )
    }
    const parsed = parseJson(viewed.stdout, 'gh issue view')
    if (!isRecord(parsed)) fail('gh issue view returned an unreadable issue')
    const approved = labelsOf(parsed.labels).some(
      (label) => label.trim().toLowerCase() === approval,
    )
    if (parsed.state !== 'OPEN' || (!approved && !explicitRequests.has(issue))) {
      fail(
        `issue #${String(issue)} no longer carries the "${input.approval.trim()}" approval label or an authenticated explicit request on an open issue; a proposal may only resolve currently approved or explicitly requested issues`,
      )
    }
  }
}

/**
 * Stop unless no active target-branch change and no open proposal pull request
 * already owns an issue about to be named. The target branch is fetched again,
 * so an owner that appeared after the selection cannot become a second proposal
 * for the same issue.
 */
async function requireUnownedIssues(run: RunAuthority, issues: readonly number[]): Promise<void> {
  const changes = await readTargetChanges(run.git, run.root, TARGET_BRANCH, run.signal)
  const live = await readLiveProposals(run)
  for (const issue of new Set(issues)) {
    const active = changes.active.get(issue)
    if (active !== undefined) {
      fail(
        `issue #${String(issue)} is named by the active change "${active}" on ${TARGET_BRANCH}; a proposal may not resolve an issue an active change already fixes`,
      )
    }
    const pullRequest = live.get(issue)
    if (pullRequest !== undefined) {
      fail(
        `issue #${String(issue)} is already named by the open proposal pull request #${String(pullRequest)}; one issue gets one proposal`,
      )
    }
  }
}

/**
 * The one authority gate for the whole proposal run: the recorded automation
 * checkout, the live proposal lock, the current approval label, and the current
 * owner facts of every issue about to be named. Each step calls it immediately
 * before its write, so the lock, the approval, or an owner this run read past
 * cannot drift into a selection, a branch, a push, or a pull request.
 */
async function requireRunAuthority(
  run: RunAuthority,
  issues: readonly number[] = [],
  extraExplicit: ReadonlySet<number> = new Set(),
): Promise<void> {
  await requireAutomationCheckout(run.root)
  await requireProposalLock(run.root, run.runId, run.now())
  const selection = issues.length === 0 ? undefined : await readSelection(run.root)
  const explicitRequests = new Set(
    Object.entries(selection?.runId === run.runId ? (selection.requests ?? {}) : {})
      .filter(([, request]) => request === 'propose')
      .map(([issue]) => Number(issue)),
  )
  for (const issue of extraExplicit) explicitRequests.add(issue)
  for (const issue of new Set(issues)) {
    if (explicitRequests.has(issue)) continue
    const binding = await readIssueBinding(run.root, issue)
    if (binding?.participation === 'label-driven') {
      fail(
        `issue #${String(issue)} awaits the owner's explicit OpenSpec stage request; the nightly proposal job leaves its label-driven wait unchanged`,
      )
    }
  }
  await requireCurrentApproval(run, issues, explicitRequests)
  if (issues.length > 0) await requireUnownedIssues(run, issues)
  // The approval and ownership checks are GitHub reads; the lock can expire
  // while they run, so it is checked again immediately before the caller's
  // branch switch, push, or create.
  await requireProposalLock(run.root, run.runId, run.now())
}

/** Stop unless the issues are exactly the candidates the run's selection recorded. */
async function requireSelection(
  root: string,
  runId: string,
  issues: readonly number[],
): Promise<void> {
  const selection = await readSelection(root)
  if (selection === undefined || selection.runId !== runId) {
    fail(
      `run the select step for run "${runId}" before opening a pull request; no selection of this run was found`,
    )
  }
  const selected = new Set(selection.candidates)
  for (const issue of issues) {
    if (!selected.has(issue)) {
      fail(
        `issue #${String(issue)} was not selected by run "${runId}"; a proposal may only name the approved candidates that run selected`,
      )
    }
  }
}

/** Whether one changed path is one of the change's plan artifacts. */
function isPlanArtifact(name: string, path: string): boolean {
  const prefix = `openspec/changes/${name}/`
  if (!path.startsWith(prefix)) return false
  const relative = path.slice(prefix.length)
  if (
    relative === '.openspec.yaml' ||
    relative === 'proposal.md' ||
    relative === 'design.md' ||
    relative === 'tasks.md'
  ) {
    return true
  }
  return /^specs\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*\/spec\.md$/u.test(relative)
}

function prNumber(url: string): number {
  const match = /\/pull\/(\d+)\s*$/u.exec(url.trim())
  if (match?.[1] === undefined) fail('the created pull-request number could not be read back')
  return Number(match[1])
}

/** The app identity every automation pull request of this run must be authored by. */
async function appAccountOf(input: {
  readonly root: string
  readonly identity?: IdentityRecord
}): Promise<AppAccount> {
  const identity = input.identity ?? (await readIdentity(input.root))
  if (identity === undefined) {
    fail(
      'the app identity is not recorded in this checkout; run `backlog_admin` with action "bootstrap" from the main checkout',
    )
  }
  return {
    login: identity.appLogin,
    ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
  }
}

interface ConfirmProposalInput extends GhInput {
  readonly number: number
  readonly branch: string
  readonly issues: readonly number[]
  readonly label: string
  readonly stageLabel?: string
  readonly app: AppAccount
  readonly repository: string
}

/**
 * Read one created pull request back and verify every public fact the create
 * claimed. The run journal already counts it, so a failed confirmation errors and
 * the next `open` resolves that same pull request instead of creating another.
 */
async function confirmProposalPullRequest(input: ConfirmProposalInput): Promise<OpenedProposal> {
  const readBack = await gh(input, [
    'pr',
    'view',
    String(input.number),
    '--json',
    'number,url,headRefName,baseRefName,body,labels,author,state,headRepository,headRepositoryOwner',
  ])
  if (readBack.exitCode !== 0) {
    fail(`the created pull request could not be read back: ${firstLine(readBack.stderr)}`)
  }
  const viewed = parseJson(readBack.stdout, 'gh pr view')
  if (
    !isRecord(viewed) ||
    numberField(viewed.number, 'the created pull request') !== input.number
  ) {
    fail('the created pull request read back another number')
  }
  if (viewed.headRefName !== input.branch || viewed.baseRefName !== TARGET_BRANCH) {
    fail('the created pull request read back the wrong branch pair')
  }
  if (viewed.state !== 'OPEN') fail('the created pull request read back not open')
  // Ownership is checked before any repair or edit: a foreign pull request on
  // the same branch is never modified, even to add its missing backlink.
  const authorAccount = isRecord(viewed.author) ? (viewed.author as GithubAccount) : undefined
  if (
    authorAccount === undefined ||
    typeof authorAccount.login !== 'string' ||
    !isAppAccount(authorAccount, input.app, {
      isBot: authorAccount.is_bot === true || authorAccount.type === 'Bot',
    })
  ) {
    fail(
      `the created pull request was not authored by the app ${input.app.login}; close it and check the app token`,
    )
  }
  const [expectedOwner = '', expectedName = ''] = input.repository.toLowerCase().split('/')
  const repoNameOf = (value: unknown): string | undefined =>
    isRecord(value) && typeof value.nameWithOwner === 'string'
      ? value.nameWithOwner.toLowerCase()
      : typeof value === 'string'
        ? value.toLowerCase()
        : undefined
  const headRepo = repoNameOf(viewed.headRepository)
  const headOwner =
    isRecord(viewed.headRepositoryOwner) && typeof viewed.headRepositoryOwner.login === 'string'
      ? viewed.headRepositoryOwner.login.toLowerCase()
      : undefined
  if (
    expectedOwner === '' ||
    expectedName === '' ||
    headOwner !== expectedOwner ||
    headRepo !== `${expectedOwner}/${expectedName}` ||
    (viewed.baseRepository !== undefined &&
      repoNameOf(viewed.baseRepository) !== `${expectedOwner}/${expectedName}`)
  ) {
    fail(
      `the created pull request does not belong to the repository pair of ${input.repository}; it is left untouched`,
    )
  }
  const labels = labelsOf(viewed.labels)
  if (!labels.includes(input.label)) {
    fail(`the created pull request read back without the "${input.label}" label`)
  }
  if (input.stageLabel !== undefined && !labels.includes(input.stageLabel)) {
    fail(`the created pull request read back without the "${input.stageLabel}" label`)
  }
  let readBody = typeof viewed.body === 'string' ? viewed.body : ''
  if (CLOSING_KEYWORD.test(readBody)) {
    fail('the created pull request read back with a GitHub issue-closing keyword')
  }
  const missingRefs = (body: string): number[] =>
    input.issues.filter(
      (issue) => !body.split(/\r?\n/u).some((line) => line.trim() === `Refs #${String(issue)}`),
    )
  let missing = missingRefs(readBody)
  if (missing.length > 0) {
    // A body that already names another issue is a mismatched backlink, not a
    // missing one: refuse it. Only a wholly absent backlink block is repaired.
    if (readBody.split(/\r?\n/u).some((line) => /^Refs #\d+$/u.test(line.trim()))) {
      fail(`the created pull request read back without "Refs #${String(missing[0])}"`)
    }
    const repaired = await repairProposalBacklink({
      root: input.root,
      gh: input.gh,
      token: input.token,
      number: input.number,
      issues: input.issues,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    readBody = repaired.body
    missing = missingRefs(readBody)
    if (missing.length > 0) {
      fail(`the created pull request read back without "Refs #${String(missing[0])}"`)
    }
  }
  const url = typeof viewed.url === 'string' ? viewed.url.trim() : ''
  if (url === '') fail('the created pull request read back without its URL')
  return { number: input.number, url, branch: input.branch, head: input.branch }
}

/**
 * Resolve the journal's unfinished publication from the tracker. A retry that
 * finds the pull request confirms it and counts the publication exactly once; a
 * retry that finds none proves the create never landed and clears the intent so
 * the ordinary path can create it.
 */
async function resolvePendingPublication(
  input: OpenProposalInput,
  run: RunAuthority,
  pending: PendingProposalPublication,
  repository: string,
): Promise<OpenedProposal | undefined> {
  const listed = await gh(input, [
    'pr',
    'list',
    '--state',
    'all',
    '--head',
    pending.branch,
    '--json',
    'number',
  ])
  if (listed.exitCode !== 0) {
    fail(
      `the pull requests of ${pending.branch} could not be read while resolving the unfinished publication: ${firstLine(listed.stderr)}`,
    )
  }
  const parsed = parseJson(listed.stdout, 'gh pr list')
  if (!Array.isArray(parsed)) fail('gh pr list returned a non-array')
  const numbers = parsed.flatMap((entry) =>
    isRecord(entry) ? [numberField(entry.number, 'the unfinished publication')] : [],
  )
  if (numbers.length === 0) {
    // No pull request exists from the journaled attempt: the create never landed.
    await writeProposalRun(input.root, {
      runId: run.runId,
      used: pending.usedBefore,
      published: pending.publishedBefore,
    })
    return undefined
  }
  const number = numbers[0]
  if (numbers.length > 1 || number === undefined) {
    fail(
      `branch ${pending.branch} has ${String(numbers.length)} pull requests; the unfinished proposal publication of run "${run.runId}" needs an owner decision`,
    )
  }
  const confirmed = await confirmProposalPullRequest({
    root: input.root,
    gh: input.gh,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    number,
    branch: pending.branch,
    issues: pending.issues,
    label: input.config.labels.automation,
    stageLabel: input.config.labels.changeProposal,
    app: await appAccountOf(input),
    repository,
  })
  await finalizeProposalIssues(input, confirmed, pending.issues)
  await writeProposalRun(input.root, {
    runId: run.runId,
    used: [...new Set([...pending.usedBefore, ...pending.issues])],
    published: pending.publishedBefore + 1,
  })
  return confirmed
}

/**
 * Repair any missing issue backlink and complete the explicit proposal request
 * transition on every covered issue before the run records completion.
 */
async function finalizeProposalIssues(
  input: Pick<OpenProposalInput, 'root' | 'gh' | 'token' | 'config' | 'signal'>,
  opened: OpenedProposal,
  issues: readonly number[],
): Promise<void> {
  await repairProposalBacklink({
    root: input.root,
    gh: input.gh,
    token: input.token,
    number: opened.number,
    issues,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const change = opened.branch.replace(/^automation\/change\//u, '')
  for (const issue of issues) {
    const viewed = await input.gh.run(
      'gh',
      ['issue', 'view', String(issue), '--json', 'number,labels'],
      {
        cwd: input.root,
        env: appTokenEnv(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
    )
    let labels: string[] = []
    if (viewed.exitCode === 0) {
      try {
        const parsed = JSON.parse(viewed.stdout) as unknown
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          Array.isArray((parsed as { labels?: unknown }).labels)
        ) {
          labels = ((parsed as { labels: unknown[] }).labels ?? []).flatMap((entry) =>
            typeof entry === 'string'
              ? [entry]
              : typeof entry === 'object' &&
                  entry !== null &&
                  typeof (entry as { name?: unknown }).name === 'string'
                ? [(entry as { name: string }).name]
                : [],
          )
        }
      } catch {
        labels = []
      }
    }
    if (labels.includes(input.config.labels.propose)) {
      await transitionIssueLabels({
        root: input.root,
        issue,
        add: [input.config.labels.proposeDone],
        remove: [input.config.labels.propose],
        token: input.token,
        gh: input.gh,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
    }
    const binding = await readIssueBinding(input.root, issue)
    if (binding !== undefined) {
      const at = new Date().toISOString()
      const event = `pull-request:${String(opened.number)}`
      await updateIssueBinding(input.root, issue, (current) => ({
        ...current,
        change,
        stage: 'propose',
        stageHistory: current.stageHistory.some(
          (entry) => entry.stage === 'propose' && entry.event === event,
        )
          ? current.stageHistory
          : [
              ...current.stageHistory,
              {
                stage: 'propose',
                event,
                status: 'completed',
                at,
                change,
                pullRequest: opened.number,
              },
            ],
        updatedAt: at,
      }))
    }
  }
  if (issues.length > 1) {
    const bindings = await Promise.all(issues.map((issue) => readIssueBinding(input.root, issue)))
    if (bindings.every((binding) => binding?.sessionId !== undefined)) {
      const coordinatorIssue = [...issues].sort((left, right) => left - right)[0]
      if (coordinatorIssue !== undefined) {
        await assignSharedChange({
          root: input.root,
          change,
          issues,
          coordinatorIssue,
        })
      }
    }
  }
}

/**
 * Verify the committed plan, run the strict OpenSpec validation and the current
 * whole-spec `PASS` gate, then push the branch and open the one app-authored
 * `Refs`-only pull request for this change.
 */
export async function openProposal(input: OpenProposalInput): Promise<OpenedProposal> {
  const name = assertChangeName(input.name)
  const runId = input.runId.trim()
  if (runId === '') fail('a run id is required for open; pass the run that holds the checkout lock')
  const issues = [...new Set(input.issues)]
  if (issues.length === 0 || issues.some((issue) => !Number.isSafeInteger(issue) || issue <= 0)) {
    fail('the proposal must name the positive issue numbers it resolves')
  }
  const wanted = new Set(issues)
  const approval = input.config.labels.approval.trim().toLowerCase()
  const run: RunAuthority = {
    root: input.root,
    runId,
    approval,
    now: input.now ?? Date.now,
    gh: input.gh,
    git: input.git,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  // The gate is checked before any HEAD or index work, so a run outside the
  // recorded checkout or one that lost the lock cannot validate, push, or
  // publish anything.
  await requireRunAuthority(run)
  // The run journal answers for the cap and the used issues. An unfinished
  // publication is resolved from the tracker before the cap, the selection, or a
  // fresh create can answer, so a retry confirms the pull request this run
  // already created instead of creating a second one.
  let usage = await readProposalRun(input.root, runId)
  const branch = proposalBranch(name)
  const pending = usage?.pending
  if (pending !== undefined) {
    if (
      pending.branch !== branch ||
      pending.issues.length !== issues.length ||
      pending.issues.some((issue) => !wanted.has(issue))
    ) {
      fail(
        `run "${runId}" has an unfinished proposal publication on ${pending.branch} for issue(s) ${pending.issues.join(', ')}; resolve it with the same open call before opening ${branch}`,
      )
    }
    const expectedRepository =
      input.config.repository ?? (await repositoryFromOrigin(input.root, input.git, input.signal))
    if (expectedRepository === undefined) {
      fail(
        'the repository identity of this checkout could not be verified; no unfinished proposal publication was confirmed',
      )
    }
    const resolved = await resolvePendingPublication(input, run, pending, expectedRepository)
    if (resolved !== undefined) return resolved
    usage = await readProposalRun(input.root, runId)
  }
  await requireSelection(input.root, runId, issues)
  // A second proposal of the same run may not reuse an issue, whichever branch
  // it would open from; legacy change caps no longer restrict the run.
  if (usage !== undefined) {
    const reused = issues.filter((issue) => usage.used.includes(issue))
    if (reused.length > 0) {
      fail(
        `run "${runId}" already opened a proposal pull request for issue #${String(reused[0])}; one run proposes an issue once`,
      )
    }
  }
  const title = input.title.trim()
  if (title === '') fail('a pull-request title is required')
  const body = input.body?.trim() ?? ''
  if (CLOSING_KEYWORD.test(body)) {
    fail(
      'the pull-request body must not contain a GitHub issue-closing keyword (Fixes, Closes, Resolves); it uses "Refs #<n>"',
    )
  }
  // The tool emits the Refs lines itself. Extra user text may not tie an issue
  // this change does not resolve to the pull request, because a live proposal
  // is read back from every Refs in its body.
  for (const match of body.matchAll(REFS_OR_FIXES)) {
    const referenced = Number(match[1])
    if (!wanted.has(referenced)) {
      fail(
        `the pull-request body references issue #${String(referenced)}, which this change does not resolve; the tool emits one "Refs #<n>" line per resolved issue`,
      )
    }
  }
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const current = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], options)
  if (current.exitCode !== 0 || current.stdout.trim() !== branch) {
    fail(`the checkout is on "${current.stdout.trim()}", not the proposal branch ${branch}`)
  }
  const directory = join(input.root, 'openspec', 'changes', name)
  const proposal = await requireFile(join(directory, 'proposal.md'), 'proposal.md')
  await requireFile(join(directory, 'design.md'), 'design.md')
  await requireFile(join(directory, 'tasks.md'), 'tasks.md')
  const metadata = await requireFile(join(directory, '.openspec.yaml'), '.openspec.yaml')
  if (!/^created:\s*\d{4}-\d{2}-\d{2}\s*$/mu.test(metadata)) {
    fail('the change .openspec.yaml carries no created date')
  }
  if (/skip_specs/u.test(metadata)) {
    fail('a proposal change must carry a delta spec, not skip_specs')
  }
  if ((await deltaSpecs(directory)) === 0) {
    fail('the change carries no delta spec under specs/')
  }
  const fixes = fixesOf(proposal)
  // Two lines for one issue would hide a missing one: the set must be unique and
  // exactly the claimed set.
  if (
    new Set(fixes).size !== fixes.length ||
    new Set(fixes).size !== wanted.size ||
    fixes.some((issue) => !wanted.has(issue))
  ) {
    fail(
      `proposal.md must carry exactly one "Fixes #<n>" line per resolved issue (${issues.join(', ')}) and no duplicate issue`,
    )
  }
  const status = await input.git.run(
    'git',
    ['status', '--porcelain', '--', `openspec/changes/${name}`],
    options,
  )
  if (status.exitCode !== 0) {
    fail(`the proposal change status could not be read: ${firstLine(status.stderr)}`)
  }
  if (status.stdout.trim() !== '') {
    fail('the proposal change has uncommitted files; commit the plan on the branch first')
  }
  // The pull request is plan-only: every committed change on the branch is one
  // of this change's plan artifacts, so no code, archive, or version change rides
  // along. `--no-renames` is required because a bare name-only diff prints only
  // the destination of a rename, which would hide an archive deletion.
  const diff = await input.git.run(
    'git',
    ['diff', '--name-only', '--no-renames', `origin/${TARGET_BRANCH}...HEAD`],
    options,
  )
  if (diff.exitCode !== 0) {
    fail(`the proposal branch diff could not be read: ${firstLine(diff.stderr)}`)
  }
  for (const path of diff.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')) {
    if (!isPlanArtifact(name, path)) {
      fail(
        `the proposal branch changes ${path}, which is not a plan artifact of openspec/changes/${name}; a proposal pull request carries only .openspec.yaml, proposal.md, design.md, tasks.md, and specs/<capability>/spec.md`,
      )
    }
  }
  // `openspec` is a Windows `.cmd` shim, so the validator runs through the same
  // platform invocation as the preflight; a direct spawn exits 1 with no stderr.
  const validation = commandInvocation('openspec', ['validate', name, '--strict'])
  const validated = await input.openspec.run(validation.command, validation.args, options)
  if (validated.exitCode !== 0) {
    fail(
      `openspec validate ${name} --strict failed: ${firstLine(validated.stdout || validated.stderr)}`,
    )
  }
  if (input.reviews === undefined) {
    fail(
      'the workflow review status service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
    )
  }
  const summaries = await input.reviews.summaries(input.root, [name])
  const gate = wholeSpecGate(summaries[name], name)
  if (!gate.ok) fail(`${gate.reason}; no pull request was opened`)
  const app = await appAccountOf(input)

  const existing = await input.gh.run(
    'gh',
    ['pr', 'list', '--state', 'open', '--head', branch, '--json', 'number'],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (existing.exitCode !== 0) {
    fail(`the open pull requests for ${branch} could not be read: ${firstLine(existing.stderr)}`)
  }
  const existingList = parseJson(existing.stdout, 'gh pr list')
  if (Array.isArray(existingList) && existingList.length > 0) {
    fail(`a proposal pull request already exists for ${branch}; one pull request per change`)
  }

  // The whole gate runs again immediately before publishing: a lock or an
  // approval this run lost while it validated must not push or open anything.
  await requireRunAuthority(run, issues)
  const remote = await input.git.run('git', ['remote', 'get-url', 'origin'], options)
  if (remote.exitCode !== 0) {
    fail(`the proposal checkout origin could not be read: ${firstLine(remote.stderr)}`)
  }
  const pushUrl = githubHttpsUrl(remote.stdout)
  if (pushUrl === undefined) {
    fail(
      `the origin remote "${remote.stdout.trim()}" is not a GitHub HTTPS or SSH URL; set an origin the app token can push, for example https://github.com/owner/repo.git; no pull request was opened`,
    )
  }
  const pushed = await input.git.run(
    'git',
    ['push', pushUrl, `refs/heads/${branch}:refs/heads/${branch}`],
    { ...options, env: pushEnvironment(input.token) },
  )
  if (pushed.exitCode !== 0) {
    fail(`the proposal branch could not be pushed: ${firstLine(pushed.stderr)}`)
  }
  const refs = issues.map((issue) => `Refs #${String(issue)}`).join('\n')
  const pullRequestBody = body === '' ? `${refs}\n` : `${body}\n\n${refs}\n`
  // The run journal is ordered around the create: the intent is written before
  // the external write, the cap and the issue numbers immediately after a
  // successful create and before the read-back, and the intent is cleared only
  // once the pull request is confirmed. A failed check at any later point leaves
  // a journal the retry resolves from the tracker, so no attempt can spend the
  // cap twice or create a second pull request.
  const usedBefore = usage?.used ?? []
  const publishedBefore = usage?.published ?? 0
  const intent: PendingProposalPublication = {
    change: name,
    branch,
    issues,
    usedBefore,
    publishedBefore,
    startedAt: run.now(),
  }
  await writeProposalRun(input.root, {
    runId,
    used: usedBefore,
    published: publishedBefore,
    pending: intent,
  })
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
      input.config.labels.changeProposal,
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (created.exitCode !== 0) {
    // shortcut: a non-zero exit can follow a real create (a lost response, a
    // network error); the intent stays and the retry resolves it from the
    // tracker instead of opening a second pull request. Upgrade when the
    // runner reports a transport failure distinctly.
    fail(`the proposal pull request could not be created: ${firstLine(created.stderr)}`)
  }
  const counted: ProposalRunRecord = {
    runId,
    used: [...new Set([...usedBefore, ...issues])],
    published: publishedBefore + 1,
    pending: intent,
  }
  await writeProposalRun(input.root, counted)
  const pushedRepository = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\.git$/u.exec(pushUrl)
  const repository =
    input.config.repository ??
    (pushedRepository?.[1] === undefined || pushedRepository[2] === undefined
      ? undefined
      : `${pushedRepository[1]}/${pushedRepository[2]}`)
  if (repository === undefined) {
    fail('the repository identity of the pushed origin could not be verified')
  }
  const confirmed = await confirmProposalPullRequest({
    root: input.root,
    gh: input.gh,
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    number: prNumber(created.stdout),
    branch,
    issues,
    label: input.config.labels.automation,
    stageLabel: input.config.labels.changeProposal,
    app,
    repository,
  })
  // The confirmed pull request is the only one this run will ever open for these
  // issues; the intent may go now that the read-back agrees with it.
  await writeProposalRun(input.root, {
    runId,
    used: counted.used,
    published: counted.published,
  })
  await finalizeProposalIssues(input, confirmed, issues)
  return confirmed
}

/** One comment from an issue discussion, read across every GitHub page. */
export interface IssueDiscussionComment {
  readonly id: number | string
  readonly author: string
  readonly body: string
  readonly createdAt?: string
}

/**
 * Read the complete issue discussion, including exploration reports on later
 * pages. An unreadable page fails closed instead of preparing a plan from
 * partial context.
 */
export async function readIssueDiscussion(input: {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly issue: number
  readonly signal?: AbortSignal
}): Promise<readonly IssueDiscussionComment[]> {
  const listed = await input.gh.run(
    'gh',
    ['api', '--paginate', '--slurp', `repos/{owner}/{repo}/issues/${String(input.issue)}/comments`],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (listed.exitCode !== 0) {
    fail(
      `the discussion of issue #${String(input.issue)} could not be read: ${firstLine(listed.stderr)}`,
    )
  }
  const parsed = parseJson(listed.stdout, 'gh api issue comments')
  if (!Array.isArray(parsed)) fail('gh api issue comments returned a non-array')
  const comments: IssueDiscussionComment[] = []
  for (const page of parsed) {
    const entries = Array.isArray(page) ? page : [page]
    for (const entry of entries) {
      if (!isRecord(entry)) continue
      const body = typeof entry.body === 'string' ? entry.body : ''
      const author = isRecord(entry.user)
        ? typeof entry.user.login === 'string'
          ? entry.user.login
          : ''
        : isRecord(entry.author) && typeof entry.author.login === 'string'
          ? entry.author.login
          : ''
      const id =
        typeof entry.id === 'number' || typeof entry.id === 'string'
          ? entry.id
          : comments.length + 1
      comments.push({
        id,
        author,
        body,
        ...(typeof entry.created_at === 'string' ? { createdAt: entry.created_at } : {}),
      })
    }
  }
  return comments
}

/**
 * Repair a proposal pull request's missing issue backlink before the issue's
 * transition records completion. The edited body is read back and must carry
 * one exact standalone `Refs #<n>` line per covered issue.
 */
export async function repairProposalBacklink(input: {
  readonly root: string
  readonly gh: CommandRunner
  readonly token: string
  readonly number: number
  readonly issues: readonly number[]
  readonly signal?: AbortSignal
}): Promise<{ readonly action: 'repaired' | 'unchanged'; readonly body: string }> {
  const options = {
    cwd: input.root,
    env: appTokenEnv(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const view = await input.gh.run(
    'gh',
    ['pr', 'view', String(input.number), '--json', 'number,body'],
    options,
  )
  if (view.exitCode !== 0) {
    fail(
      `the pull request #${String(input.number)} body could not be read: ${firstLine(view.stderr)}`,
    )
  }
  const viewed = parseJson(view.stdout, 'gh pr view')
  if (!isRecord(viewed) || viewed.number !== input.number) {
    fail('the pull request backlink read-back reported another pull request')
  }
  const body = typeof viewed.body === 'string' ? viewed.body : ''
  const lines = body.split(/\r?\n/u).map((line) => line.trim())
  const missing = input.issues.filter((issue) => !lines.includes(`Refs #${String(issue)}`))
  if (missing.length === 0) return { action: 'unchanged', body }
  if (CLOSING_KEYWORD.test(body)) {
    fail(
      'the pull-request body contains a GitHub issue-closing keyword; the backlink is not repaired',
    )
  }
  const repaired = `${body.trimEnd()}\n\n${missing.map((issue) => `Refs #${String(issue)}`).join('\n')}\n`
  const edited = await input.gh.run(
    'gh',
    ['pr', 'edit', String(input.number), '--body', repaired],
    options,
  )
  if (edited.exitCode !== 0) {
    fail(`the pull request backlink could not be repaired: ${firstLine(edited.stderr)}`)
  }
  const verified = await input.gh.run(
    'gh',
    ['pr', 'view', String(input.number), '--json', 'number,body'],
    options,
  )
  if (verified.exitCode !== 0) {
    fail(`the repaired pull request body could not be read back: ${firstLine(verified.stderr)}`)
  }
  const after = parseJson(verified.stdout, 'gh pr view')
  const afterBody = isRecord(after) && typeof after.body === 'string' ? after.body : ''
  const afterLines = afterBody.split(/\r?\n/u).map((line) => line.trim())
  for (const issue of input.issues) {
    if (!afterLines.includes(`Refs #${String(issue)}`)) {
      fail(`the repaired pull request read back without "Refs #${String(issue)}"`)
    }
  }
  return { action: 'repaired', body: afterBody }
}

// ---------------------------------------------------------------------------
// Host tool
// ---------------------------------------------------------------------------

export interface ProposalToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly git: CommandRunner
  readonly openspec: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  readonly reviews: () => ReviewStatusApi | undefined
  /** Delivers the published result to bound persistent issue sessions. */
  readonly sessions?: () => IssueSessionApi | undefined
  /** Establishes missing persistent issue tasks for the published issues. */
  readonly schedule?: () => ScheduleApi | undefined
  /** The calling Host session, so its own issue is not prompted twice. */
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  /** Registry reader used by the tool; tests replace it. */
  readonly readConfig?: (root: string) => BacklogConfig
  readonly now?: () => number
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

function stringArray(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (entry): entry is number =>
      typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0,
  )
}

/**
 * Keep a published proposal recoverable when its issue-session delivery did
 * not settle: the next open resolves the same pull request through the
 * existing pending-publication path, then retries the idempotent delivery.
 */
async function retainProposalDelivery(input: {
  readonly root: string
  readonly runId: string
  readonly change: string
  readonly opened: OpenedProposal
  readonly issues: readonly number[]
  readonly now: () => number
}): Promise<void> {
  const run = await readProposalRun(input.root, input.runId)
  if (run === undefined) return
  await writeProposalRun(input.root, {
    runId: input.runId,
    used: run.used,
    published: run.published,
    pending: {
      change: input.change,
      branch: input.opened.branch,
      issues: [...input.issues],
      usedBefore: run.used.filter((issue) => !input.issues.includes(issue)),
      publishedBefore: Math.max(0, run.published - 1),
      startedAt: input.now(),
    },
  })
}

/** The proposal job tool: select, prepare, and open. */
export function buildProposalTool(deps: ProposalToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_proposal',
    description:
      'Run the proposal job steps in the automation checkout that `backlog_admin` bootstrap recorded, under one run gate: the live proposal checkout lock and, before every write, the current approval label or authenticated explicit request of the issues. "select" reads open issues and reports every eligible candidate (the approval label or an authenticated owner openspec-propose request, with no per-run change cap) plus every skipped issue with its exclusion, including saved label-driven waits, and records the selected issue set for this run; "prepare" creates the automation/change/<name> branch from the fetched target branch and writes the change created date, refusing a name that already exists; "open" verifies the run\'s gate and selection, the committed plan, runs `openspec validate <name> --strict` through the platform invocation and the current whole-spec PASS gate, pushes the branch over the GitHub HTTPS URL with the app token, and opens the one app-authored proposal pull request with the automation label and a Refs-only body. It records used issues so an issue is proposed once per run, never sets the approval label, and never writes a Fixes, Closes, or Resolves line into the pull-request body.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['select', 'prepare', 'open'],
        description: 'Which proposal step to run.',
      },
      name: {
        type: 'string',
        description: 'OpenSpec change name (prepare and open).',
      },
      title: {
        type: 'string',
        description: 'Proposal pull-request title (open).',
      },
      body: {
        type: 'string',
        description:
          'Public plan summary for the pull-request body (open); the tool appends one Refs #<n> line per resolved issue, refuses a GitHub issue-closing keyword, and refuses a Refs to an issue this change does not resolve.',
      },
      issues: {
        type: 'array',
        items: { type: 'number' },
        description:
          'The resolved issue numbers this change fixes (open); each must be in the selection this run recorded.',
      },
      runId: {
        type: 'string',
        required: true,
        description:
          'The run identity that holds the checkout lock and owns the selection (select, prepare, and open).',
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      if (!isRecord(args)) throw new Error('backlog proposal: arguments must be an object')
      const action = typeof args.action === 'string' ? args.action : ''
      if (action !== 'select' && action !== 'prepare' && action !== 'open') {
        throw new Error('backlog proposal: action must be select, prepare, or open')
      }
      const root = deps.resolveRoot(exec)
      const config = readConfig(root)
      const trackerError = trackerBoundaryError(config)
      if (trackerError !== undefined) throw new Error(trackerError)
      const signal = exec.signal
      const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
      if (runId === '') {
        throw new Error(
          'backlog proposal: pass the runId of the run that holds the checkout lock; select, prepare, and open answer to it',
        )
      }
      if (action === 'select') {
        const token = await deps.token(root, signal)
        return selectProposalCandidates({
          root,
          config,
          gh: deps.gh,
          git: deps.git,
          token,
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      if (action === 'prepare') {
        const token = await deps.token(root, signal)
        return prepareChange({
          root,
          name: typeof args.name === 'string' ? args.name : '',
          git: deps.git,
          gh: deps.gh,
          token,
          approval: config.labels.approval,
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      const token = await deps.token(root, signal)
      const reviews = deps.reviews()
      const issues = stringArray(args.issues)
      const name = typeof args.name === 'string' ? args.name : ''
      const opened = await openProposal({
        root,
        config,
        name,
        issues,
        title: typeof args.title === 'string' ? args.title : '',
        ...(typeof args.body === 'string' ? { body: args.body } : {}),
        gh: deps.gh,
        git: deps.git,
        openspec: deps.openspec,
        token,
        runId,
        ...(reviews === undefined ? {} : { reviews }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(signal === undefined ? {} : { signal }),
      })
      const session = deps.sessions?.()
      const schedule = deps.schedule?.()
      const bindings = schedule === undefined ? await listIssueBindings(root) : []
      const retainsDelivery =
        schedule !== undefined || bindings.some((binding) => issues.includes(binding.issue))
      const deliveryError = async (message: string): Promise<Record<string, unknown>> => {
        if (retainsDelivery) {
          await retainProposalDelivery({
            root,
            runId,
            change: name,
            opened,
            issues,
            now: deps.now ?? Date.now,
          })
        }
        return { ...opened, deliveryError: message }
      }
      if (session === undefined) {
        return deliveryError(ISSUE_SESSION_SERVICE_UNAVAILABLE)
      }
      const repository = config.repository ?? (await repositoryFromOrigin(root, deps.git, signal))
      if (repository === undefined) {
        return deliveryError(
          'the repository identity of this checkout could not be verified; the published proposal pull request result was not delivered',
        )
      }
      try {
        const delivered = await deliverPublishedChange({
          root,
          repository,
          change: name,
          issues,
          ...(schedule === undefined ? {} : { schedule }),
          stage: 'proposal-result',
          stageRecord: { stage: 'propose', pullRequest: opened.number },
          participation: 'nightly',
          event: `proposal-pull-request:${String(opened.number)}@${opened.head}`,
          session,
          promptForIssue: (binding) =>
            `Proposal pull request #${String(opened.number)} (${opened.url}) was published for change "${name}", which covers issue #${String(binding.issue)}. The owner reviews the plan on the pull request; wait for further requests.`,
          ...(deps.callerSessionId?.(exec) === undefined
            ? {}
            : { excludeSessionId: deps.callerSessionId?.(exec) }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(signal === undefined ? {} : { signal }),
        })
        const deliveries = delivered.deliveries
        return deliveries.length === 0 && delivered.errors.length === 0
          ? opened
          : {
              ...opened,
              deliveries: deliveries.map((entry) => ({
                issue: entry.issue,
                status: entry.result.status,
                repeated: entry.result.repeated,
              })),
              ...(delivered.errors.length === 0 ? {} : { bindingErrors: delivered.errors }),
            }
      } catch (error) {
        return deliveryError(error instanceof Error ? error.message : String(error))
      }
    },
  }
}
