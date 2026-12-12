import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, jobById, readBacklogConfig } from './config.js'
import { appTokenEnv } from './github.js'
import { type IdentityRecord, readCheckoutLock, readIdentity } from './state.js'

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

/** Most change files one target-branch read may walk. */
const CHANGE_FILE_LIMIT = 600

const CHANGE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const FIXES_LINE = /^Fixes #(\d+)$/u
const REFS_OR_FIXES = /\b(?:Refs|Fixes)\s+#(\d+)\b/gu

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
  | 'cap'

export interface ProposalCandidate {
  readonly issue: number
  readonly title: string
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

async function gh(
  input: SelectionInput,
  args: readonly string[],
): Promise<{ stdout: string; exitCode: number; stderr: string }> {
  return input.gh.run('gh', args, {
    cwd: input.root,
    env: appTokenEnv(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
}

async function readOpenIssues(input: SelectionInput): Promise<ProposalIssue[]> {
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
async function readLiveProposals(input: SelectionInput): Promise<Map<number, number>> {
  const listed = await gh(input, [
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    String(PR_LIMIT),
    '--json',
    'number,headRefName,body',
  ])
  if (listed.exitCode !== 0) {
    fail(`the open pull-request list could not be read: ${firstLine(listed.stderr)}`)
  }
  const parsed = parseJson(listed.stdout, 'gh pr list')
  if (!Array.isArray(parsed)) fail('gh pr list returned a non-array')
  const live = new Map<number, number>()
  for (const entry of parsed) {
    if (!isRecord(entry)) continue
    const head = typeof entry.headRefName === 'string' ? entry.headRefName : ''
    if (!head.startsWith('automation/change/')) continue
    const number = numberField(entry.number, 'an open pull request')
    const body = typeof entry.body === 'string' ? entry.body : ''
    for (const match of body.matchAll(REFS_OR_FIXES)) {
      const issue = Number(match[1])
      if (Number.isSafeInteger(issue) && issue > 0 && !live.has(issue)) live.set(issue, number)
    }
  }
  return live
}

export interface TargetChanges {
  readonly active: ReadonlyMap<number, string>
  readonly archived: ReadonlyMap<number, string>
}

function fixesOf(text: string): number[] {
  const issues: number[] = []
  for (const line of text.split(/\r?\n/u)) {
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
 * so a local branch behind the remote cannot hide an owner.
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
  const paths = listed.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (paths.length > CHANGE_FILE_LIMIT) {
    fail(
      `the target branch names more than ${String(CHANGE_FILE_LIMIT)} change files; nothing was selected`,
    )
  }
  const active = new Map<number, string>()
  const archived = new Map<number, string>()
  for (const path of paths) {
    const activeMatch = /^openspec\/changes\/([^/]+)\/proposal\.md$/u.exec(path)
    const archivedMatch = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u.exec(path)
    if (activeMatch === null && archivedMatch === null) continue
    const shown = await git.run('git', ['show', `origin/${targetBranch}:${path}`], options)
    if (shown.exitCode !== 0) {
      fail(`a target-branch proposal could not be read: ${firstLine(shown.stderr)}`)
    }
    const name = changeNameOf(activeMatch?.[1] ?? archivedMatch?.[1] ?? '')
    for (const issue of fixesOf(shown.stdout)) {
      if (activeMatch !== null) {
        if (!active.has(issue)) active.set(issue, name)
      } else if (!archived.has(issue)) {
        archived.set(issue, name)
      }
    }
  }
  return { active, archived }
}

/**
 * Select the approved issues one proposal run may propose. Every approved issue
 * that produces no candidate is reported with the exclusion that stopped it.
 */
export async function selectProposalCandidates(input: SelectionInput): Promise<ProposalSelection> {
  const job = jobById(input.config, 'proposal')
  if (job === undefined) fail('the registry has no "proposal" job')
  const cap = Math.max(1, job.cap)
  const approval = input.config.labels.approval.trim().toLowerCase()
  const [issues, live, changes] = await Promise.all([
    readOpenIssues(input),
    readLiveProposals(input),
    readTargetChanges(input.git, input.root, TARGET_BRANCH, input.signal),
  ])
  const candidates: ProposalCandidate[] = []
  const skipped: ProposalSkipped[] = []
  for (const issue of issues) {
    const approved = issue.labels.some((label) => label.trim().toLowerCase() === approval)
    if (!approved) {
      skipped.push({ issue: issue.number, title: issue.title, reason: 'approval' })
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
    const archivedChange = changes.archived.get(issue.number)
    if (archivedChange !== undefined) {
      skipped.push({
        issue: issue.number,
        title: issue.title,
        reason: 'archived unreleased',
        detail: archivedChange,
      })
      continue
    }
    if (candidates.length >= cap) {
      skipped.push({ issue: issue.number, title: issue.title, reason: 'cap' })
      continue
    }
    candidates.push({ issue: issue.number, title: issue.title })
  }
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
  readonly runId: string
  readonly now?: number
  readonly signal?: AbortSignal
}

export interface PreparedChange {
  readonly change: string
  readonly branch: string
  readonly created: string
}

/**
 * Create the proposal branch from the fetched target branch and write the plan's
 * created date. The skill holds the checkout lock for the run, so a branch
 * switch cannot land in the middle of another session's HEAD work.
 */
export async function prepareChange(input: PrepareInput): Promise<PreparedChange> {
  const name = assertChangeName(input.name)
  const now = input.now ?? Date.now()
  const lock = await readCheckoutLock(input.root)
  if (lock === undefined || lock.runId !== input.runId || lock.expiresAt <= now) {
    fail(
      'acquire the checkout lock with backlog_lock for this run before creating a change; no live lock of this run was found',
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
  const switched = await input.git.run(
    'git',
    ['switch', '-c', branch, `origin/${TARGET_BRANCH}`],
    options,
  )
  if (switched.exitCode !== 0) {
    fail(`the proposal branch could not be created: ${firstLine(switched.stderr)}`)
  }
  const created = createdDate(now)
  const directory = join(input.root, 'openspec', 'changes', name)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, '.openspec.yaml'),
    `schema: spec-driven\ncreated: ${created}\n`,
    'utf8',
  )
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
  readonly reviews?: ReviewStatusApi
  readonly identity?: IdentityRecord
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

function isAppLogin(login: string, appLogin: string): boolean {
  const slug = appLogin.endsWith('[bot]') ? appLogin.slice(0, -5) : appLogin
  return (
    login === appLogin || login === `app/${slug}` || (appLogin.endsWith('[bot]') && login === slug)
  )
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

function prNumber(url: string): number {
  const match = /\/pull\/(\d+)\s*$/u.exec(url.trim())
  if (match?.[1] === undefined) fail('the created pull-request number could not be read back')
  return Number(match[1])
}

/**
 * Verify the committed plan, run the strict OpenSpec validation and the current
 * whole-spec `PASS` gate, then push the branch and open the one app-authored
 * `Refs`-only pull request for this change.
 */
export async function openProposal(input: OpenProposalInput): Promise<OpenedProposal> {
  const name = assertChangeName(input.name)
  const issues = [...new Set(input.issues)]
  if (issues.length === 0 || issues.some((issue) => !Number.isSafeInteger(issue) || issue <= 0)) {
    fail('the proposal must name the positive issue numbers it resolves')
  }
  const title = input.title.trim()
  if (title === '') fail('a pull-request title is required')
  const body = input.body?.trim() ?? ''
  if (/\bFixes\b/iu.test(body)) {
    fail('the pull-request body must not contain the "Fixes" keyword; it uses "Refs #<n>"')
  }
  const branch = proposalBranch(name)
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
  const wanted = new Set(issues)
  if (fixes.length !== wanted.size || fixes.some((issue) => !wanted.has(issue))) {
    fail(
      `proposal.md must carry exactly one "Fixes #<n>" line per resolved issue (${issues.join(', ')})`,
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
  // The pull request is plan-only: every committed change on the branch stays
  // inside this change directory, so no code, archive, or version change rides along.
  const diff = await input.git.run(
    'git',
    ['diff', '--name-only', `origin/${TARGET_BRANCH}...HEAD`],
    options,
  )
  if (diff.exitCode !== 0) {
    fail(`the proposal branch diff could not be read: ${firstLine(diff.stderr)}`)
  }
  const prefix = `openspec/changes/${name}/`
  for (const path of diff.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')) {
    if (!path.startsWith(prefix) || path.includes('/archive/')) {
      fail(
        `the proposal branch changes ${path} outside ${prefix}; a proposal pull request carries only plan artifacts, no code, archive, or version change`,
      )
    }
  }
  const validated = await input.openspec.run('openspec', ['validate', name, '--strict'], options)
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
  const identity = input.identity ?? (await readIdentity(input.root))
  if (identity === undefined) {
    fail(
      'the app identity is not recorded in this checkout; run `backlog_admin` with action "bootstrap" from the main checkout',
    )
  }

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

  const pushed = await input.git.run(
    'git',
    ['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`],
    { ...options, env: pushEnvironment(input.token) },
  )
  if (pushed.exitCode !== 0) {
    fail(`the proposal branch could not be pushed: ${firstLine(pushed.stderr)}`)
  }
  const refs = issues.map((issue) => `Refs #${String(issue)}`).join('\n')
  const pullRequestBody = body === '' ? `${refs}\n` : `${body}\n\n${refs}\n`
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
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (created.exitCode !== 0) {
    fail(`the proposal pull request could not be created: ${firstLine(created.stderr)}`)
  }
  const number = prNumber(created.stdout)
  const readBack = await input.gh.run(
    'gh',
    [
      'pr',
      'view',
      String(number),
      '--json',
      'number,headRefName,baseRefName,body,labels,author,state',
    ],
    {
      cwd: input.root,
      env: appTokenEnv(input.token),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (readBack.exitCode !== 0) {
    fail(`the created pull request could not be read back: ${firstLine(readBack.stderr)}`)
  }
  const viewed = parseJson(readBack.stdout, 'gh pr view')
  if (!isRecord(viewed) || numberField(viewed.number, 'the created pull request') !== number) {
    fail('the created pull request read back another number')
  }
  if (viewed.headRefName !== branch || viewed.baseRefName !== TARGET_BRANCH) {
    fail(`the created pull request read back the wrong branch pair`)
  }
  if (viewed.state !== 'OPEN') fail('the created pull request read back not open')
  const labels = labelsOf(viewed.labels)
  if (!labels.includes(input.config.labels.automation)) {
    fail(`the created pull request read back without the "${input.config.labels.automation}" label`)
  }
  const readBody = typeof viewed.body === 'string' ? viewed.body : ''
  if (/\bFixes\b/iu.test(readBody)) {
    fail('the created pull request read back with a "Fixes" keyword')
  }
  for (const issue of issues) {
    if (!readBody.includes(`Refs #${String(issue)}`)) {
      fail(`the created pull request read back without "Refs #${String(issue)}"`)
    }
  }
  const author = isRecord(viewed.author) ? viewed.author.login : undefined
  if (typeof author !== 'string' || !isAppLogin(author, identity.appLogin)) {
    fail(
      `the created pull request was not authored by the app ${identity.appLogin}; close it and check the app token`,
    )
  }
  return { number, url: created.stdout.trim(), branch, head: branch }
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

/** The proposal job tool: select, prepare, and open. */
export function buildProposalTool(deps: ProposalToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_proposal',
    description:
      'Run the proposal job steps. "select" reads open issues and reports the approved candidates plus every skipped issue with its exclusion; "prepare" creates the automation/change/<name> branch from the fetched target branch and writes the change created date under the run\'s checkout lock; "open" verifies the committed plan, runs `openspec validate <name> --strict` and the current whole-spec PASS gate, pushes the branch with the app token, and opens the one app-authored proposal pull request with the automation label and a Refs-only body. It never sets the approval label and never writes a Fixes line into the pull-request body.',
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
          'Public plan summary for the pull-request body (open); the tool appends one Refs #<n> line per resolved issue and refuses a Fixes keyword.',
      },
      issues: {
        type: 'array',
        items: { type: 'number' },
        description: 'The resolved issue numbers this change fixes (open).',
      },
      runId: {
        type: 'string',
        description: 'The run identity that holds the checkout lock (prepare).',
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
      const signal = exec.signal
      if (action === 'select') {
        const token = await deps.token(root, signal)
        return selectProposalCandidates({
          root,
          config,
          gh: deps.gh,
          git: deps.git,
          token,
          ...(signal === undefined ? {} : { signal }),
        })
      }
      if (action === 'prepare') {
        const name = typeof args.name === 'string' ? args.name : ''
        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          throw new Error('backlog proposal: prepare needs the runId that holds the checkout lock')
        }
        return prepareChange({
          root,
          name,
          git: deps.git,
          runId,
          ...(deps.now === undefined ? {} : { now: deps.now() }),
          ...(signal === undefined ? {} : { signal }),
        })
      }
      const token = await deps.token(root, signal)
      const reviews = deps.reviews()
      return openProposal({
        root,
        config,
        name: typeof args.name === 'string' ? args.name : '',
        issues: stringArray(args.issues),
        title: typeof args.title === 'string' ? args.title : '',
        ...(typeof args.body === 'string' ? { body: args.body } : {}),
        gh: deps.gh,
        git: deps.git,
        openspec: deps.openspec,
        token,
        ...(reviews === undefined ? {} : { reviews }),
        ...(signal === undefined ? {} : { signal }),
      })
    },
  }
}
