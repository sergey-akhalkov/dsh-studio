import { createHash } from 'node:crypto'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, jobById, readBacklogConfig } from './config.js'
import { appTokenEnv } from './github.js'
import {
  emptyPublication,
  ensureStateDirectory,
  type IdentityRecord,
  type PublicationRecord,
  readIdentity,
  readPublication,
  writePublication,
} from './state.js'

/**
 * The Host-owned issue publisher. The job proposes one finding; the publisher
 * sanitizes it, deduplicates by a hidden stable fingerprint, creates or
 * comments as the app, applies the configured labels, keeps a deterministic
 * per-job cap, and reads every write back. It never edits a body, deletes an
 * issue, or sets the approval label.
 */

export type SanitizerRule = 'secret' | 'machine path' | 'session identifier' | 'session quote'

export class PublicationRejectedError extends Error {
  readonly rule: SanitizerRule

  constructor(rule: SanitizerRule) {
    super(`backlog publish: the draft was rejected by the "${rule}" rule; nothing was sent`)
    this.name = 'PublicationRejectedError'
    this.rule = rule
  }
}

// The marker is split so this source file itself never carries one.
const PRIVATE_KEY_MARKER = new RegExp(
  ['-----BEGIN ', '(?:RSA |EC |DSA |OPENSSH )?', 'PRIVATE KEY-----'].join(''),
  'u',
)

const SECRET_PATTERNS = [
  PRIVATE_KEY_MARKER,
  // Proven patterns from scripts/session-retro.ts: tokens and credential fields.
  // `ghr_` is the GitHub refresh-token prefix; dropping it let one reach a body.
  /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/iu,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd)\b["']?\s*[:=]\s*["']?[^\s"',;]{1,}/iu,
]

const MACHINE_PATH_PATTERNS = [
  // A drive-letter absolute path with either separator. Any non-word character
  // is a boundary: a diagnostic prints the path after `cwd=`, `cwd:` or
  // `/out:`, while a URL scheme stays excluded because its letter follows a
  // word character (`https:/` never matches on `s`).
  /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:[\\/]/u,
  /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/u,
  /(?:^|[\s`([{"'=>])~[\\/]/u,
  /\/Users\/[A-Za-z0-9._-]+\//u,
  /\/home\/[A-Za-z0-9._-]+\//u,
  /(?:^|[\s`([{"'=>])\/(?:root|tmp|var|opt|etc|srv|usr)\//u,
]

const SESSION_ID_PATTERNS = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu,
  /\b(?:session|ses)[-_: ]+(?:id[-:= ]*)?[A-Za-z0-9][A-Za-z0-9_-]{7,}\b/iu,
]

const SESSION_QUOTE_PATTERNS = [
  /^\s*>\s*(?:user|assistant|system|tool)\s*:/imu,
  // A plain session line (`user: ...`), the form the proven retro rule refuses.
  /^\s*(?:user|assistant|system|tool)\s*:/imu,
]

/** Reject a draft that would publish a secret, a machine path, or session material. */
export function sanitizePublicContent(
  text: string,
): { ok: true } | { ok: false; rule: SanitizerRule } {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return { ok: false, rule: 'secret' }
  if (MACHINE_PATH_PATTERNS.some((pattern) => pattern.test(text))) {
    return { ok: false, rule: 'machine path' }
  }
  if (SESSION_ID_PATTERNS.some((pattern) => pattern.test(text))) {
    return { ok: false, rule: 'session identifier' }
  }
  if (SESSION_QUOTE_PATTERNS.some((pattern) => pattern.test(text))) {
    return { ok: false, rule: 'session quote' }
  }
  return { ok: true }
}

/** The stable fingerprint of one finding: the job plus its normalized title. */
export function fingerprintOf(job: string, title: string): string {
  const normalized = title.trim().replace(/\s+/gu, ' ').toLowerCase()
  return createHash('sha256').update(`${job}\n${normalized}`).digest('hex').slice(0, 16)
}

const MARKER = /<!-- dsh-studio:backlog job=([^ ]+) fingerprint=([0-9a-f]+) -->/u

function issueMarker(job: string, fingerprint: string): string {
  return `<!-- dsh-studio:backlog job=${job} fingerprint=${fingerprint} -->`
}

function commentMarker(job: string, fingerprint: string, occurrence: string): string {
  // The occurrence never appears publicly: only its irreversible digest does,
  // so a run id, window id, session id, or credential cannot leak through it.
  const digest = createHash('sha256').update(occurrence).digest('hex').slice(0, 16)
  return `<!-- dsh-studio:backlog-comment job=${job} fingerprint=${fingerprint} occurrence=${digest} -->`
}

interface GithubLabel {
  readonly name?: unknown
}

interface GithubAuthor {
  readonly login?: unknown
  readonly is_bot?: unknown
}

interface GithubIssue {
  readonly number?: unknown
  readonly title?: unknown
  readonly body?: unknown
  readonly state?: unknown
  readonly labels?: readonly GithubLabel[]
  readonly author?: GithubAuthor
  readonly comments?: readonly { readonly body?: unknown }[]
}

const APP_SUFFIX = '[bot]'

/** Whether the author is the configured GitHub App in the CLI's response format. */
function isAppAuthor(issue: GithubIssue, identity: IdentityRecord): boolean {
  const login = issue.author?.login
  if (typeof login !== 'string') return false
  const slug = identity.appLogin.endsWith(APP_SUFFIX)
    ? identity.appLogin.slice(0, -APP_SUFFIX.length)
    : identity.appLogin
  // `gh` serializes an app bot as `app/<slug>` with `is_bot: true`; older
  // responses use `<slug>[bot]`, which is why both forms are accepted.
  const expected =
    login === identity.appLogin ||
    login === `app/${slug}` ||
    (identity.appLogin.endsWith(APP_SUFFIX) && login === slug)
  return expected && issue.author?.is_bot === true
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`backlog publish: ${what} returned unreadable JSON`)
  }
}

function labelNames(labels: readonly GithubLabel[] | undefined): string[] {
  return (labels ?? [])
    .map((label) => (typeof label.name === 'string' ? label.name : ''))
    .filter((name) => name !== '')
}

function matchingIssues(
  issues: readonly GithubIssue[],
  job: string,
  fingerprint: string,
  identity: IdentityRecord,
): GithubIssue[] {
  return issues.filter((issue) => {
    const match = typeof issue.body === 'string' ? MARKER.exec(issue.body) : null
    if (match === null || match[1] !== job || match[2] !== fingerprint) return false
    // A copied marker is not a publication: only the app's own issue counts.
    return isAppAuthor(issue, identity)
  })
}

function issueNumberOf(createOutput: string): number {
  const match = /\/issues\/(\d+)\s*$/u.exec(createOutput.trim())
  if (match === null) {
    throw new Error('backlog publish: the created issue number could not be read back')
  }
  return Number(match[1])
}

function numberOf(issue: GithubIssue): number {
  if (typeof issue.number === 'number' && Number.isSafeInteger(issue.number) && issue.number > 0) {
    return issue.number
  }
  throw new Error('backlog publish: the canonical issue has no readable number')
}

/**
 * One label argument GitHub may apply. `gh --label` parses its value as CSV, so
 * a comma or a quote can smuggle a second label (the approval included) past a
 * raw-string comparison; every label, the fallback included, goes through this
 * one check before any `gh` call. The owner's approval label is never applied.
 */
function labelArgument(raw: string, approval: string): string | undefined {
  const label = raw.trim()
  if (label === '') return undefined
  if (label.includes(',') || label.includes('"')) {
    throw new Error(
      `backlog publish: the label ${JSON.stringify(label)} contains a comma or quote; pass one plain label per entry because gh would split it`,
    )
  }
  if (label.toLowerCase() === approval) return undefined
  return label
}

function labelsForJob(
  config: BacklogConfig,
  jobId: string,
  draftLabels: readonly string[],
): string[] {
  const approval = config.labels.approval.trim().toLowerCase()
  const defaults: string[] = []
  if (jobId === 'exploratory') defaults.push(config.labels.exploratory)
  if (jobId === 'refactoring') defaults.push(config.labels.refactoring)
  const labels: string[] = []
  for (const raw of [...defaults, ...draftLabels]) {
    const label = labelArgument(raw, approval)
    if (label !== undefined) labels.push(label)
  }
  const unique = [...new Set(labels)]
  if (unique.length > 0) return unique
  // The fallback label is checked by the same rule: the automation never
  // approves, even when the configured automation label names the approval.
  const fallback = labelArgument(config.labels.automation, approval)
  return fallback === undefined ? [] : [fallback]
}

/** The final guard: nothing the create sends may be the owner's approval label. */
function assertNoApprovalLabel(labels: readonly string[], approval: string): void {
  const wanted = approval.trim().toLowerCase()
  for (const label of labels) {
    if (label.toLowerCase() === wanted) {
      throw new Error(
        `backlog publish: the label "${label}" is the owner's approval label; the automation never sets it`,
      )
    }
  }
}

export interface PublishInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly jobId: string
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence?: string
  readonly runId?: string
  readonly cap?: number
  readonly token: string
  readonly gh: CommandRunner
  readonly identity?: IdentityRecord
  readonly now?: string
  readonly signal?: AbortSignal
}

export interface PublishResult {
  readonly action: 'created' | 'commented' | 'reopened' | 'unchanged' | 'capped'
  readonly issue?: number
  readonly fingerprint: string
}

function ghResult(
  gh: CommandRunner,
  args: readonly string[],
  token: string,
  root: string,
  signal?: AbortSignal,
): ReturnType<CommandRunner['run']> {
  return gh.run('gh', args, {
    cwd: root,
    env: appTokenEnv(token),
    ...(signal === undefined ? {} : { signal }),
  })
}

function ensureSuccess(
  result: { readonly exitCode: number; readonly stderr: string },
  action: string,
): void {
  if (result.exitCode === 0) return
  throw new Error(
    `backlog publish: ${action} failed (gh exit ${String(result.exitCode)}): ${result.stderr.trim().slice(0, 300)}`,
  )
}

async function readBackIssue(
  input: PublishInput,
  number: number,
  options: { readonly expectState?: string; readonly commentMarker?: string },
): Promise<GithubIssue> {
  const fields =
    options.commentMarker === undefined
      ? 'number,title,body,state,labels,author'
      : 'number,state,comments'
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(number), '--json', fields],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading back issue #${String(number)}`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('backlog publish: the issue read-back was not an object')
  }
  const issue = parsed as GithubIssue
  if (issue.number !== number) {
    throw new Error(
      `backlog publish: the read-back of issue #${String(number)} reported another number`,
    )
  }
  if (options.expectState !== undefined && issue.state !== options.expectState) {
    throw new Error(
      `backlog publish: issue #${String(number)} was read back in state "${String(issue.state)}", expected "${options.expectState}"`,
    )
  }
  if (options.commentMarker !== undefined) {
    const markerText = options.commentMarker
    const seen = (issue.comments ?? []).some(
      (comment) => typeof comment.body === 'string' && comment.body.includes(markerText),
    )
    if (!seen) {
      throw new Error(
        `backlog publish: the comment at issue #${String(number)} could not be read back`,
      )
    }
  }
  return issue
}

function assertCreateReadBack(
  issue: GithubIssue,
  identity: IdentityRecord,
  number: number,
  title: string,
  marker: string,
  labels: readonly string[],
): void {
  if (issue.title !== title) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} read back a different title`,
    )
  }
  if (typeof issue.body !== 'string' || !issue.body.includes(marker)) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} read back without its marker`,
    )
  }
  const seen = labelNames(issue.labels)
  for (const label of labels) {
    if (!seen.includes(label)) {
      throw new Error(
        `backlog publish: the created issue #${String(number)} read back without the label "${label}"`,
      )
    }
  }
  if (!isAppAuthor(issue, identity)) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} was not authored by the app ${identity.appLogin}`,
    )
  }
}

function recordOf(record: PublicationRecord | undefined): PublicationRecord {
  return record ?? emptyPublication()
}

const LIST_PAGE = 100
const LIST_MAX = 1000

interface IssueList {
  readonly issues: GithubIssue[]
  /** False when the bound was reached on a full page, so an older match may exist. */
  readonly complete: boolean
}

/** Read every labelled issue, growing the `gh` limit so a page boundary cannot hide a match. */
async function listIssues(input: PublishInput, label: string): Promise<IssueList> {
  let issues: GithubIssue[] = []
  let limit = LIST_PAGE
  for (;;) {
    const listed = await ghResult(
      input.gh,
      [
        'issue',
        'list',
        '--label',
        label,
        '--state',
        'all',
        '--limit',
        String(limit),
        '--json',
        'number,title,body,state,labels,author',
      ],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(listed, 'listing the canonical issues')
    const parsed = parseJson(listed.stdout, 'gh issue list')
    issues = Array.isArray(parsed) ? (parsed as GithubIssue[]) : []
    if (issues.length < limit) return { issues, complete: true }
    if (limit >= LIST_MAX) return { issues, complete: false }
    limit = Math.min(limit * 2, LIST_MAX)
  }
}

/** The recorded canonical issue, checked before any list can page it away. */
async function storedIssueOf(
  input: PublishInput,
  record: PublicationRecord,
  job: string,
  fingerprint: string,
  identity: IdentityRecord,
): Promise<GithubIssue | undefined> {
  const stored = record.findings[fingerprint]?.issue
  if (stored === undefined) return undefined
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(stored), '--json', 'number,title,body,state,labels,author'],
    input.token,
    input.root,
    input.signal,
  )
  if (view.exitCode !== 0) {
    // The local record names this issue, so an unreadable read leaves its true
    // state unknown; creating anything now could duplicate it.
    throw new Error(
      `backlog publish: the recorded canonical issue #${String(stored)} could not be read (gh exit ${String(view.exitCode)}): ${view.stderr.trim().slice(0, 300)}; nothing was sent`,
    )
  }
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(
      'backlog publish: the recorded issue read-back was not an object; nothing was sent',
    )
  }
  const issue = parsed as GithubIssue
  if (issue.number !== stored) {
    throw new Error(
      `backlog publish: the read-back of the recorded issue #${String(stored)} reported another number; nothing was sent`,
    )
  }
  const marker = typeof issue.body === 'string' ? MARKER.exec(issue.body) : null
  if (marker === null || marker[1] !== job || marker[2] !== fingerprint) return undefined
  if (!isAppAuthor(issue, identity)) return undefined
  return issue
}

/** Read an issue's state and comment bodies; a failure means no comment is sent. */
async function readIssueComments(
  input: PublishInput,
  number: number,
): Promise<{ readonly state?: unknown; readonly comments: readonly string[] }> {
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(number), '--json', 'number,state,comments'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading issue #${String(number)}`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('backlog publish: the issue read-back was not an object')
  }
  const issue = parsed as GithubIssue
  if (issue.number !== number) {
    throw new Error(
      `backlog publish: the read-back of issue #${String(number)} reported another number`,
    )
  }
  return {
    state: issue.state,
    comments: (issue.comments ?? []).map((comment) =>
      typeof comment.body === 'string' ? comment.body : '',
    ),
  }
}

/**
 * Publish one draft: sanitize, deduplicate, create or comment, read back, and
 * only then commit the local publication record.
 */
export async function publishDraft(input: PublishInput): Promise<PublishResult> {
  const job = jobById(input.config, input.jobId)
  if (job === undefined) {
    throw new Error(
      `backlog publish: "${input.jobId}" is not a registry job; use one of ${input.config.jobs.map((entry) => entry.id).join(', ')}`,
    )
  }
  const title = input.title.trim()
  if (title === '') throw new Error('backlog publish: an issue title is required')
  if (input.body.trim() === '') throw new Error('backlog publish: an issue body is required')
  // The author check is the only thing that separates our canonical issue from
  // a copied marker, so publication stops when the app identity is unknown.
  const identity = input.identity ?? (await readIdentity(input.root))
  if (identity === undefined) {
    throw new Error(
      'backlog publish: the app identity is not recorded in this checkout; run `backlog_admin` with action "bootstrap" from the main checkout to record it',
    )
  }
  const sanitized = sanitizePublicContent(`${title}\n${input.body}`)
  if (!sanitized.ok) throw new PublicationRejectedError(sanitized.rule)

  const fingerprint = fingerprintOf(job.id, title)
  const marker = issueMarker(job.id, fingerprint)
  // A run without an explicit occurrence still gets a stable event id: a new
  // run is a new occurrence, so a closed recurrence reopens.
  const occurrence = input.occurrence?.trim() || input.runId?.trim() || 'manual'
  const labels = labelsForJob(input.config, job.id, input.labels ?? [])
  assertNoApprovalLabel(labels, input.config.labels.approval)
  const primaryLabel = labels[0]
  if (primaryLabel === undefined) {
    // An unlabelled issue sits outside the public record scope design.md sets,
    // so a repeat could adopt what an earlier run published; stop before any
    // read, write, or record with the configuration as the remedy.
    throw new Error(
      `backlog publish: no label remains for job "${job.id}" after the owner's approval label "${input.config.labels.approval}" is excluded; configure a job or automation label other than the approval label; nothing was sent`,
    )
  }
  // The calling tool can lower the cap but never raise the registry's cap.
  const cap = Math.max(1, Math.min(input.cap ?? job.cap, job.cap))
  const runId = input.runId?.trim() || occurrence
  const now = input.now ?? new Date().toISOString()

  await ensureStateDirectory(input.root)
  const record = recordOf(await readPublication(input.root, job.id))
  let canonical = await storedIssueOf(input, record, job.id, fingerprint, identity)
  if (canonical !== undefined) {
    // A canonical issue that lost the configured label left the public record
    // scope design.md sets; stop with a private diagnostic instead of reopening
    // an unlabeled issue or creating a duplicate.
    const seen = labelNames(canonical.labels)
    if (!seen.includes(primaryLabel)) {
      throw new Error(
        `backlog publish: the canonical issue #${String(numberOf(canonical))} no longer carries the label "${primaryLabel}"; re-add the label or remove the saved publication record, nothing was sent`,
      )
    }
  }
  if (canonical === undefined) {
    const listed = await listIssues(input, primaryLabel)
    const matches = matchingIssues(listed.issues, job.id, fingerprint, identity)
    canonical = matches.find((issue) => issue.state === 'OPEN') ?? matches[0]
    if (canonical === undefined && !listed.complete) {
      // A full page at the bound means an older match may exist outside it:
      // absence is not proven, so no create may run.
      throw new Error(
        `backlog publish: the labelled issue search reached its ${String(LIST_MAX)}-issue bound without proving absence; nothing was sent`,
      )
    }
  }

  if (canonical === undefined) {
    const used = record.runs[runId] ?? 0
    if (used >= cap) return { action: 'capped', fingerprint }
    const body = `${input.body}\n\n${marker}`
    // The final public content is checked as it will be sent, not just its parts.
    const rejection = sanitizePublicContent(`${title}\n${body}`)
    if (!rejection.ok) throw new PublicationRejectedError(rejection.rule)
    const created = await ghResult(
      input.gh,
      [
        'issue',
        'create',
        '--title',
        title,
        '--body',
        body,
        ...labels.flatMap((label) => ['--label', label]),
      ],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(created, 'creating the issue')
    const number = issueNumberOf(created.stdout)
    const readBack = await readBackIssue(input, number, { expectState: 'OPEN' })
    assertCreateReadBack(readBack, identity, number, title, marker, labels)
    const next: PublicationRecord = {
      findings: {
        ...record.findings,
        [fingerprint]: { issue: number, lastOccurrence: occurrence, updatedAt: now },
      },
      runs: { ...record.runs, [runId]: used + 1 },
    }
    await writePublication(input.root, job.id, next)
    return { action: 'created', issue: number, fingerprint }
  }

  const number = numberOf(canonical)
  const finding = record.findings[fingerprint]
  if (finding?.lastOccurrence === occurrence) {
    return { action: 'unchanged', issue: number, fingerprint }
  }
  const markerText = commentMarker(job.id, fingerprint, occurrence)
  // Compare the event marker with the already published comments before
  // re-sending: a retry after an indeterminate write must not comment twice.
  const current = await readIssueComments(input, number)
  let reopened = false
  if (current.state !== 'OPEN') {
    const reopenedResult = await ghResult(
      input.gh,
      ['issue', 'reopen', String(number)],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(reopenedResult, `reopening issue #${String(number)}`)
    reopened = true
  }
  const next: PublicationRecord = {
    findings: {
      ...record.findings,
      [fingerprint]: { issue: number, lastOccurrence: occurrence, updatedAt: now },
    },
    runs: record.runs,
  }
  if (current.comments.some((comment) => comment.includes(markerText))) {
    // The comment landed earlier; confirm the issue is open and still carries
    // the marker before recording the occurrence. An indeterminate read throws
    // and records nothing, so a retry re-compares instead of skipping it.
    await readBackIssue(input, number, { expectState: 'OPEN', commentMarker: markerText })
    await writePublication(input.root, job.id, next)
    return { action: 'unchanged', issue: number, fingerprint }
  }
  const commentBody = `${input.body}\n\n${markerText}`
  const rejection = sanitizePublicContent(commentBody)
  if (!rejection.ok) throw new PublicationRejectedError(rejection.rule)
  const commented = await ghResult(
    input.gh,
    ['issue', 'comment', String(number), '--body', commentBody],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(commented, `commenting on issue #${String(number)}`)
  // Record the occurrence only after the read-back confirms both the open
  // state and the comment marker: a failed verification is not a publication,
  // and a retry re-checks them before it can comment again.
  await readBackIssue(input, number, {
    expectState: 'OPEN',
    commentMarker: markerText,
  })
  await writePublication(input.root, job.id, next)
  return { action: reopened ? 'reopened' : 'commented', issue: number, fingerprint }
}

export interface PublishToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  /** Registry reader used by the tool; tests replace it. */
  readonly readConfig?: (root: string) => BacklogConfig
}

const OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      issue: { type: 'number' },
      fingerprint: { type: 'string' },
    },
    required: ['action', 'fingerprint'],
    additionalProperties: false,
  },
  render: (_args: unknown, value: unknown) => {
    const output =
      typeof value === 'object' && value !== null
        ? (value as { action?: unknown; issue?: unknown })
        : {}
    const issue = typeof output.issue === 'number' ? ` #${String(output.issue)}` : ''
    return [
      {
        type: 'text' as const,
        text: `backlog publish: ${String(output.action ?? 'unknown')}${issue}`,
      },
    ]
  },
} satisfies ToolDefinition['output']

/** The publication tool; the only Host path that creates issues or comments. */
export function buildPublishTool(deps: PublishToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_publish',
    description:
      'Sanitize and publish one backlog finding as an app-authored issue, or add one comment to its canonical issue. Refuses secrets, machine paths, session identifiers, and session quotes; deduplicates by a hidden stable fingerprint; reopens a closed recurrence; keeps the per-job cap; reads every write back. It never edits an issue body, deletes an issue, or sets the approval label.',
    parameters: {
      job: {
        type: 'string',
        required: true,
        description: 'Registry job id the finding belongs to.',
      },
      title: { type: 'string', required: true, description: 'Public issue title.' },
      body: {
        type: 'string',
        required: true,
        description: 'Public issue body without private material.',
      },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Additional configured labels, one label per entry; the job label is added automatically.',
      },
      occurrence: {
        type: 'string',
        description:
          'Occurrence identity of this publication (for example a window or run key). A replay of the same occurrence sends no second comment.',
      },
      runId: {
        type: 'string',
        description: 'Run identity for the per-job cap; defaults to the occurrence.',
      },
      cap: {
        type: 'integer',
        description: 'Lower the per-job cap for this call; the registry cap is never exceeded.',
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      if (typeof args !== 'object' || args === null) {
        throw new Error('backlog publish: arguments must be an object')
      }
      const record = args as Record<string, unknown>
      const root = deps.resolveRoot(exec)
      const config = readConfig(root)
      const token = await deps.token(root, exec.signal)
      const labels = Array.isArray(record.labels)
        ? record.labels.filter((label): label is string => typeof label === 'string')
        : undefined
      return publishDraft({
        root,
        config,
        jobId: typeof record.job === 'string' ? record.job : '',
        title: typeof record.title === 'string' ? record.title : '',
        body: typeof record.body === 'string' ? record.body : '',
        ...(labels === undefined ? {} : { labels }),
        ...(typeof record.occurrence === 'string' ? { occurrence: record.occurrence } : {}),
        ...(typeof record.runId === 'string' ? { runId: record.runId } : {}),
        ...(typeof record.cap === 'number' ? { cap: record.cap } : {}),
        token,
        gh: deps.gh,
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
      })
    },
  }
}
