import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { type CommandRunner, defaultCommandRunner } from './command.js'
import { appTokenEnv, isAppAccount } from './github.js'
import { IMPLEMENTATION_PREFIX, RELEASE_PREFIX, TARGET_BRANCH } from './implementation.js'
import { markdownProseLines } from './release-markdown.js'
import { observeRelease, type ReleaseObservation } from './release-status.js'
import { readIdentity } from './state.js'

/**
 * The daily release window and version decision.
 *
 * The planner fixes one immutable window: the previous published stable GitHub
 * Release tag and the pinned `origin/main` commit. It reads the commits, merged
 * pull requests, archived changes, changed files, and completed issues inside
 * that window, then selects patch, minor, or a blocker. It never writes: the
 * preparation and publication guards live in their own modules.
 */

/** A version the repository releases; the shared root manifest is authoritative. */
const VERSION_TEXT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u
const STABLE_TAG = /^v(\d+\.\d+\.\d+)$/u
const SHA = /^[0-9a-f]{40}$/u
const CHANGE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const ARCHIVED_PROPOSAL = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u

/** Labels that exclude a completed issue from the eligible set. Keep in step with `scripts/lib/release-window.ts`. */
const DECISION_LABELS = ['wontfix', 'invalid'] as const

/** A window longer than this narrows its file summary instead of flooding its consumer. */
const MAX_CHANGED_FILES = 500

export type ReleaseBump = 'patch' | 'minor'
export type ReleaseClassification = 'empty' | 'breaking' | 'feature' | 'maintenance'
export type ReleaseDecision = 'no_changes' | 'planned' | 'blocked'
export type ContributionPath = 'direct' | 'pull-request' | 'automation'

/** The verified lower boundary of the release window. */
export interface ReleaseBaseline {
  readonly tag: string
  readonly commit: string
  readonly version: string
}

export interface ReleaseCommit {
  readonly sha: string
  readonly subject: string
  readonly path: ContributionPath
}

export interface ReleasePullRequest {
  readonly number: number
  readonly title: string
  /** The change an automation implementation pull request carries. */
  readonly change?: string
  readonly automation: boolean
}

/** One archived change the window adds, with the issues its proposal fixes. */
export interface ReleaseChange {
  readonly name: string
  readonly directory: string
  readonly issues: readonly number[]
  /** A bounded summary of the archived proposal for the release-note skill. */
  readonly summary: string
}

export interface ReleaseWindowPlan {
  readonly decision: ReleaseDecision
  readonly reason: string
  readonly classification: ReleaseClassification
  readonly head: string
  readonly baseline?: ReleaseBaseline
  readonly commits: readonly ReleaseCommit[]
  readonly pullRequests: readonly ReleasePullRequest[]
  readonly changes: readonly ReleaseChange[]
  readonly changedFiles: readonly string[]
  readonly filesTruncated: boolean
  readonly issues: readonly number[]
  readonly excludedIssues: readonly number[]
  readonly blockers: readonly string[]
  /** A competing open release pull request defers publication, never the plan. */
  readonly deferred: boolean
  /** The window carries only merged dependency maintenance. */
  readonly dependencyOnly?: boolean
  readonly competingReleasePullRequest?: number
  readonly bump?: ReleaseBump
  readonly version?: string
  /** An unfinished previous release that blocks a new release. */
  readonly recovery?: ReleaseRecovery
}

/** The read-only recovery state of the previous release, without persisting or escalating. */
export interface ReleaseRecovery {
  readonly phase: ReleaseObservation['phase']
  readonly reason: string
  readonly recoveryStage?: ReleaseObservation['recoveryStage']
  readonly incident?: string
  readonly version?: string
  readonly tag?: string
}

export interface ReleasePlannerInput {
  readonly root: string
  readonly git: CommandRunner
  /** The GitHub CLI seam for published releases, pull requests, and issue labels. */
  readonly gh?: CommandRunner
  readonly token?: string
  /** The GitHub App identity whose authored merges are confirmed implementation merges. */
  readonly appLogin?: string
  readonly appAccountId?: number | string
  /** The repository script seam; the real command runner by default. */
  readonly runner?: CommandRunner
  /** Compatibility concerns the Host recorded for this window; each one blocks the release. */
  readonly concerns?: readonly string[]
  readonly signal?: AbortSignal
}

function fail(message: string): never {
  throw new Error(`backlog release: ${message}`)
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

interface PaginatedGhInput {
  readonly gh: CommandRunner
  readonly root: string
  readonly tokenOptions: {
    readonly cwd: string
    readonly env?: NodeJS.ProcessEnv
    readonly signal?: AbortSignal
  }
  readonly endpoint: string
  readonly what: string
}

/** Every page `gh api --paginate --slurp` prints must be an array; no page means no proof. */
function pageArrays(parsed: unknown, what: string): unknown[][] {
  if (!Array.isArray(parsed)) fail(`${what} did not return a list`)
  if (parsed.length === 0) fail(`${what} did not return a list of pages`)
  const pages: unknown[][] = []
  for (const page of parsed) {
    if (!Array.isArray(page)) fail(`${what} returned a malformed page`)
    pages.push(page)
  }
  return pages
}

/** Flatten the page arrays `gh api --paginate --slurp` prints into one list. */
function flattenedPages(parsed: unknown, what: string): unknown[] {
  return pageArrays(parsed, what).flat()
}

/** A complete GitHub Release record as the Releases list prints it. */
export interface GitHubReleaseEntry {
  readonly tag_name: string
  readonly draft: boolean
  readonly prerelease: boolean
  readonly published_at: string | null
}

/** A tag name `git check-ref-format refs/tags/<name>` accepts. */
function validGitTagName(tagName: string): boolean {
  if (tagName === '' || /\s/u.test(tagName)) return false
  for (const character of tagName) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f || '~^:?*[\\'.includes(character)) return false
  }
  if (tagName.startsWith('/') || tagName.endsWith('/') || tagName.endsWith('.')) return false
  if (tagName.includes('//') || tagName.includes('..') || tagName.includes('@{')) return false
  return tagName
    .split('/')
    .every((component) => !component.startsWith('.') && !component.endsWith('.lock'))
}

/** A GitHub Release timestamp is a real ISO 8601 date-time, or null for an unpublished draft. */
function validPublishedAt(value: unknown): value is string | null {
  if (value === null) return true
  if (typeof value !== 'string') return false
  const match = ISO_DATE_TIME.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > (monthDays[month - 1] ?? 0) ||
    Number(match[4]) > 23 ||
    Number(match[5]) > 59 ||
    Number(match[6]) > 59
  ) {
    return false
  }
  return !Number.isNaN(Date.parse(value))
}

function isGitHubReleaseEntry(entry: unknown): entry is GitHubReleaseEntry {
  if (
    !isRecord(entry) ||
    typeof entry.tag_name !== 'string' ||
    !validGitTagName(entry.tag_name) ||
    typeof entry.draft !== 'boolean' ||
    typeof entry.prerelease !== 'boolean' ||
    !validPublishedAt(entry.published_at) ||
    (entry.name !== undefined && entry.name !== null && typeof entry.name !== 'string')
  ) {
    return false
  }
  return true
}

function parseReleasePages(parsed: unknown, what: string): GitHubReleaseEntry[] {
  const releases: GitHubReleaseEntry[] = []
  for (const page of pageArrays(parsed, what)) {
    for (const entry of page) {
      if (!isGitHubReleaseEntry(entry)) fail(`${what} returned a malformed release entry`)
      releases.push(entry)
    }
  }
  return releases
}

async function paginatedGh<T>(
  input: PaginatedGhInput,
  parse: (parsed: unknown, what: string) => T,
): Promise<T> {
  const result = await input.gh.run(
    'gh',
    ['api', '--paginate', '--slurp', input.endpoint],
    input.tokenOptions,
  )
  if (result.timedOut === true) fail(`${input.what} timed out`)
  if (result.exitCode !== 0) {
    fail(`${input.what} could not be read: ${firstLine(result.stderr)}`)
  }
  return parse(parseJson(result.stdout, input.what), input.what)
}

export function paginatedGhApi(input: PaginatedGhInput): Promise<unknown[]> {
  return paginatedGh(input, flattenedPages)
}

export function paginatedReleases(input: PaginatedGhInput): Promise<GitHubReleaseEntry[]> {
  return paginatedGh(input, parseReleasePages)
}

/** The next version for a bump; a prerelease releases its own core version on a patch batch. */
export function nextVersion(current: string, bump: ReleaseBump): string {
  const match = VERSION_TEXT.exec(current.trim())
  if (match === null) fail(`the root version "${current}" is not a semver version`)
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (bump === 'minor') return `${String(major)}.${String(minor + 1)}.0`
  // A prerelease resolves to its own core version on a patch batch.
  return match[4] === undefined
    ? `${String(major)}.${String(minor)}.${String(patch + 1)}`
    : `${String(major)}.${String(minor)}.${String(patch)}`
}

/** Every section body of one heading, up to the next heading of the same or a higher level. */
function headingSection(text: string, heading: string): string {
  const lines = markdownProseLines(text)
  const level = /^#+/u.exec(heading)?.[0].length ?? 3
  const bodies: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() !== heading) continue
    const body: string[] = []
    for (const next of lines.slice(index + 1)) {
      const nextLevel = /^(#{1,6})\s+/u.exec(next)?.[1]?.length ?? 0
      if (nextLevel !== 0 && nextLevel <= level) break
      body.push(next)
    }
    bodies.push(body.join('\n'))
  }
  return bodies.join('\n')
}

const MAX_CHANGE_SUMMARY = 1200

/** A bounded plain-text summary of one archived proposal for release notes. */
export function proposalSummary(text: string): string {
  return markdownProseLines(text)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== '' &&
        !line.startsWith('#') &&
        !/^(?:Fixes|Refs) #\d+$/u.test(line) &&
        !/^[-*]\s+(?:none|n\/a)\.?$/iu.test(line),
    )
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_CHANGE_SUMMARY)
}

/** Explicit unresolved compatibility concerns recorded in commit or proposal text. */
function compatibilityConcerns(text: string): string[] {
  const rawLines = text.split(/\r?\n/u)
  const lines = markdownProseLines(text)
  const continuation = declarationContinuation(rawLines, lines)
  const concerns: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const match = /^(?:unresolved\s+)?compatibility concern:\s*(.*)$/iu.exec(declarationLine(line))
    if (match === null) continue
    const listMarker = LIST_MARKER.exec(line)
    const listIndent = listMarker === null ? undefined : (listMarker[1] ?? '').length
    const concern = continuation(index, match[1] ?? '', listIndent).trim()
    if (concern !== '') concerns.push(concern)
  }
  return concerns
}

/** Whether a section carries substantive content; a blank, comment-only, or "None." template does not. */
function hasContent(text: string): boolean {
  return markdownProseLines(text).some((line) => {
    const trimmed = line.trim().replace(/^[-*]\s+/u, '')
    return trimmed !== '' && !/^(?:none|n\/a)\.?$/iu.test(trimmed)
  })
}

export interface ChangeClassification {
  readonly addsCapability: boolean
  /** An explicit substantive breaking declaration, when the text carries one. */
  readonly breaking?: boolean
  /** The removed capability or requirement, when the change removes one. */
  readonly removal?: string
}

function negatedBreaking(text: string): boolean {
  const normalized = text.replace(/^[\s:;,.—–-]+/u, '').trim()
  if (normalized === '') return true
  return (
    /^(?:none|n\/a|nothing)(?:\s*$|\s*[.;:,!—–-])/iu.test(normalized) ||
    /^no\s+(?:breaking|incompatib)/iu.test(normalized) ||
    /^not\s+(?:an?\s+)?(?:breaking|incompatible)\b/iu.test(normalized) ||
    /^non[- ]?breaking\b/iu.test(normalized)
  )
}

const LIST_MARKER = /^(\s*)(?:[-*+]|\d+[.)])\s+/u
const BREAKING_DECLARATION =
  /^BREAKING(?:\s+CHANGE|[ -]CHANGE)?\b\s*(?:\([^)]*\))?\s*(?:[:—–-]\s*)?(.*)$/iu

/** Markdown prose with list and emphasis markers removed for declaration parsing. */
function declarationProse(text: string): string {
  return text.replace(/[*_]+/gu, '').trim()
}

/** One declaration line with its list marker and Markdown emphasis removed. */
function declarationLine(line: string): string {
  return declarationProse(line.replace(LIST_MARKER, ''))
}

/** Extends an empty declaration with prose from the following lines of the same list item. */
function declarationContinuation(
  rawLines: readonly string[],
  lines: readonly string[],
): (index: number, initial: string, listIndent?: number) => string {
  return (index, initial, listIndent) => {
    let combined = initial
    if (combined.replace(/^[\s:;,.—–-]+/u, '').trim() !== '') return combined
    for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
      const next = lines[nextIndex] ?? ''
      const trimmed = next.trim()
      if (trimmed === '') {
        // A masked comment or fenced line ends the declaration, unlike a real blank line.
        if ((rawLines[nextIndex] ?? '').trim() !== '') break
        continue
      }
      if (/^#/u.test(trimmed)) break
      const sibling = listIndent === undefined ? null : LIST_MARKER.exec(next)
      if (sibling !== null && listIndent !== undefined && (sibling[1] ?? '').length <= listIndent)
        break
      combined += ` ${declarationLine(trimmed)}`
      if (combined.replace(/^[\s:;,.—–-]+/u, '').trim() !== '') break
    }
    return combined
  }
}

/** Whether text carries an explicit non-negated BREAKING declaration. */
function hasBreakingDeclaration(text: string): boolean {
  const rawLines = text.split(/\r?\n/u)
  const lines = markdownProseLines(text)
  const continuation = declarationContinuation(rawLines, lines)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const listMarker = LIST_MARKER.exec(line)
    const content = declarationLine(line)
    const declaration = BREAKING_DECLARATION.exec(content)
    if (declaration === null) continue
    const listIndent = listMarker === null ? undefined : (listMarker[1] ?? '').length
    const remainder = continuation(index, declaration[1] ?? '', listIndent)
    if (!negatedBreaking(remainder)) return true
  }
  return false
}

/**
 * Classify one completed change from its proposal and delta specs. An empty
 * template section or negated declaration is not evidence; a removed
 * capability, removed requirement, or explicit BREAKING declaration is a major
 * decision the owner makes.
 */
export function classifyChangeText(text: string): ChangeClassification {
  const newCapabilities = headingSection(text, '### New Capabilities')
  const removed = headingSection(text, '### Removed Capabilities')
  const added = headingSection(text, '## ADDED Requirements')
  const removedRequirements = headingSection(text, '## REMOVED Requirements')
  const addsCapability = hasContent(newCapabilities) || hasContent(added)
  const breaking = hasBreakingDeclaration(text)
  const removal = hasContent(removed)
    ? 'a removed capability'
    : hasContent(removedRequirements)
      ? 'a removed requirement'
      : undefined
  return {
    addsCapability,
    ...(breaking ? { breaking: true } : {}),
    ...(removal === undefined ? {} : { removal }),
  }
}

/** Capability names the proposal declares under its capability headings. */
function declaredCapabilities(proposal: string): string[] {
  const names = new Set<string>()
  for (const heading of [
    '### New Capabilities',
    '### Modified Capabilities',
    '### Removed Capabilities',
  ]) {
    for (const line of headingSection(proposal, heading).split(/\r?\n/u)) {
      const match = /^\s*-\s+`([a-z][a-z0-9]*(?:-[a-z0-9]+)*)`/u.exec(line)
      if (match?.[1] !== undefined) names.add(match[1])
    }
  }
  return [...names]
}

/** Whether `.openspec.yaml` explicitly declares the boolean `skip_specs: true`. */
function declaresSkipSpecs(text: string): boolean {
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return false
    const value: unknown = document.toJS()
    return isRecord(value) && value.skip_specs === true
  } catch {
    return false
  }
}

/**
 * An explicit classification a commit message declares outside OpenSpec:
 * conventional `feat:` describes a feature, and any `!` or substantive
 * BREAKING declaration describes a breaking change.
 */
export function declaredClassification(
  subject: string,
  body: string,
): 'breaking' | 'feature' | undefined {
  const title = subject.trim()
  const breaking =
    /^[a-z]+(?:\([^)]*\))?!:?/iu.test(title) || hasBreakingDeclaration(`${title}\n${body}`)
  if (breaking) return 'breaking'
  return /^(?:feat|feature)(?:\([^)]*\))?:/iu.test(title) ? 'feature' : undefined
}

interface WindowState {
  readonly head: string
  baseline?: ReleaseBaseline
  commits: ReleaseCommit[]
  pullRequests: ReleasePullRequest[]
  changes: ReleaseChange[]
  changedFiles: string[]
  filesTruncated: boolean
  issues: number[]
  excludedIssues: number[]
  competingReleasePullRequest?: number
  dependencyOnly?: boolean
  recovery?: ReleaseRecovery
  recoveryBlocker?: string
}

interface WindowOutcome {
  readonly decision: ReleaseDecision
  readonly reason: string
  readonly classification: ReleaseClassification
  readonly blockers?: readonly string[]
  readonly bump?: ReleaseBump
  readonly version?: string
  readonly deferred?: boolean
}

function finishPlan(state: WindowState, outcome: WindowOutcome): ReleaseWindowPlan {
  const recoveryBlocker = state.recoveryBlocker
  const blockers = [
    ...new Set([
      ...(outcome.blockers ?? []),
      ...(recoveryBlocker === undefined ? [] : [recoveryBlocker]),
    ]),
  ]
  const decision: ReleaseDecision = recoveryBlocker === undefined ? outcome.decision : 'blocked'
  const reason =
    recoveryBlocker === undefined
      ? outcome.reason
      : outcome.decision === 'blocked'
        ? `${outcome.reason}; ${recoveryBlocker}`
        : `${recoveryBlocker}; ${outcome.reason}`
  return {
    decision,
    reason,
    classification: outcome.classification,
    head: state.head,
    ...(state.baseline === undefined ? {} : { baseline: state.baseline }),
    commits: state.commits,
    pullRequests: state.pullRequests,
    changes: state.changes,
    changedFiles: state.changedFiles,
    filesTruncated: state.filesTruncated,
    issues: state.issues,
    excludedIssues: state.excludedIssues,
    blockers,
    deferred: outcome.deferred ?? false,
    ...(state.dependencyOnly === true ? { dependencyOnly: true } : {}),
    ...(state.competingReleasePullRequest === undefined
      ? {}
      : { competingReleasePullRequest: state.competingReleasePullRequest }),
    ...(decision === 'blocked'
      ? {}
      : {
          ...(outcome.bump === undefined ? {} : { bump: outcome.bump }),
          ...(outcome.version === undefined ? {} : { version: outcome.version }),
        }),
    ...(state.recovery === undefined ? {} : { recovery: state.recovery }),
  }
}

/** The previous release blocks a new plan while it is unfinished, failed, or inconsistent. */
function priorReleaseRecovery(observation: ReleaseObservation): ReleaseRecovery | undefined {
  if (!observation.found || observation.phase === 'none') return undefined
  const phase = observation.phase
  if (phase === 'completed' || phase === 'no_changes' || phase === 'deferred') return undefined
  const active =
    phase === 'prepared' ||
    phase === 'push_pending' ||
    phase === 'ci_pending' ||
    phase === 'published' ||
    phase === 'closing_issues'
  if (!active && observation.recoveryStage === undefined && observation.incident === undefined) {
    return undefined
  }
  return {
    phase,
    reason: observation.reason,
    ...(observation.recoveryStage === undefined
      ? {}
      : { recoveryStage: observation.recoveryStage }),
    ...(observation.incident === undefined ? {} : { incident: observation.incident }),
    ...(observation.state?.version === undefined || observation.state.version === ''
      ? {}
      : { version: observation.state.version }),
    ...(observation.tag === undefined ? {} : { tag: observation.tag.name }),
  }
}

function recoveryBlockerOf(recovery: ReleaseRecovery): string {
  const release = recovery.tag ?? (recovery.version === undefined ? '' : `v${recovery.version}`)
  const stage =
    recovery.recoveryStage === undefined ? '' : ` (recovery stage: ${recovery.recoveryStage})`
  return `the previous release${release === '' ? '' : ` ${release}`} is unfinished in phase ${recovery.phase}${stage}: ${recovery.reason}; reconcile it with backlog_release status before preparing another release`
}

/** One commit log record: `%H%x1f%s%x1e` or `%H%x1f%b%x1e`. */
function logRecords(text: string): Array<{ sha: string; text: string }> {
  const records: Array<{ sha: string; text: string }> = []
  for (const record of text.split('\u001e')) {
    const trimmed = record.replace(/^\n+/u, '')
    if (trimmed.trim() === '') continue
    const separator = trimmed.indexOf('\u001f')
    if (separator === -1) continue
    records.push({ sha: trimmed.slice(0, separator), text: trimmed.slice(separator + 1) })
  }
  return records
}

function manifestVersion(text: string, what: string): string {
  const parsed = parseJson(text, what)
  if (!isRecord(parsed) || typeof parsed.version !== 'string' || parsed.version.trim() === '') {
    fail(`${what} carries no package version`)
  }
  return parsed.version.trim()
}

interface PullRequestEntry {
  readonly number: number
  readonly headRefName: string
  readonly baseRefName?: string
  readonly title: string
  readonly body: string
  readonly mergeCommit?: string
  readonly authorLogin?: string
  readonly authorId?: number | string
  readonly headRepositoryOwner?: string
}

function parsePullRequests(value: unknown, what: string): PullRequestEntry[] {
  if (!Array.isArray(value)) fail(`${what} did not return a list`)
  const entries: PullRequestEntry[] = []
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.number !== 'number' ||
      typeof entry.headRefName !== 'string' ||
      typeof entry.title !== 'string'
    ) {
      fail(`${what} returned a malformed pull request entry`)
    }
    const mergeCommit = isRecord(entry.mergeCommit) ? entry.mergeCommit.oid : undefined
    const author = isRecord(entry.author) ? entry.author : undefined
    const owner = isRecord(entry.headRepositoryOwner) ? entry.headRepositoryOwner : undefined
    entries.push({
      number: entry.number,
      headRefName: entry.headRefName,
      title: entry.title,
      body: typeof entry.body === 'string' ? entry.body : '',
      ...(typeof mergeCommit === 'string' && SHA.test(mergeCommit) ? { mergeCommit } : {}),
      ...(typeof entry.baseRefName === 'string' ? { baseRefName: entry.baseRefName } : {}),
      ...(typeof author?.login === 'string' ? { authorLogin: author.login } : {}),
      ...(typeof author?.id === 'number' || typeof author?.id === 'string'
        ? { authorId: author.id }
        : {}),
      ...(typeof owner?.login === 'string' ? { headRepositoryOwner: owner.login } : {}),
    })
  }
  return entries
}

function normalizePullRequest(entry: unknown): unknown {
  if (!isRecord(entry)) return entry
  const head = isRecord(entry.head) ? entry.head : undefined
  const base = isRecord(entry.base) ? entry.base : undefined
  const author = isRecord(entry.user) ? entry.user : undefined
  const headRepo = head !== undefined && isRecord(head.repo) ? head.repo : undefined
  const owner = headRepo !== undefined && isRecord(headRepo.owner) ? headRepo.owner : undefined
  return {
    number: entry.number,
    headRefName: head?.ref,
    baseRefName: base?.ref,
    title: entry.title,
    body: entry.body,
    ...(typeof entry.merge_commit_sha === 'string' && entry.merge_commit_sha !== ''
      ? { mergeCommit: { oid: entry.merge_commit_sha } }
      : {}),
    ...(author === undefined ? {} : { author: { login: author.login, id: author.id } }),
    ...(owner === undefined ? {} : { headRepositoryOwner: { login: owner.login } }),
  }
}

export async function competingReleasePullRequest(input: {
  readonly gh: CommandRunner
  readonly root: string
  readonly tokenOptions: {
    readonly cwd: string
    readonly env?: NodeJS.ProcessEnv
    readonly signal?: AbortSignal
  }
}): Promise<number | undefined> {
  const openList = (
    await paginatedGhApi({
      gh: input.gh,
      root: input.root,
      tokenOptions: input.tokenOptions,
      endpoint: 'repos/{owner}/{repo}/pulls?state=open&per_page=100',
      what: 'the open pull requests',
    })
  ).map(normalizePullRequest)
  for (const entry of openList) {
    if (
      !isRecord(entry) ||
      typeof entry.number !== 'number' ||
      typeof entry.headRefName !== 'string'
    ) {
      fail('the open pull requests returned a malformed pull request entry')
    }
    if (!entry.headRefName.startsWith(RELEASE_PREFIX)) continue
    return entry.number
  }
  return undefined
}

/** The issues one pull request body names with a standalone `Refs` line in Markdown prose. */
export function attributedIssues(body: string): number[] {
  const found = new Set<number>()
  for (const line of markdownProseLines(body)) {
    const match = /^Refs #(\d+)$/u.exec(line.trim())
    if (match?.[1] !== undefined) found.add(Number(match[1]))
  }
  return [...found]
}

/** The labels one issue carries, when the caller read them. */
function decisionLabelOf(labels: readonly string[]): (typeof DECISION_LABELS)[number] | undefined {
  return DECISION_LABELS.find((label) => labels.includes(label))
}

interface CanonicalWindow {
  readonly changes: ReadonlyMap<string, readonly number[]>
  readonly issues: readonly number[]
}

/**
 * Read the canonical archived-proposal window through the repository script:
 * the installed plugin never imports repository source outside its package.
 */
async function canonicalWindow(
  input: ReleasePlannerInput,
  baselineTag: string,
  head: string,
): Promise<{ ok: true; value: CanonicalWindow } | { ok: false; reason: string }> {
  const runner = input.runner ?? defaultCommandRunner
  const script = join(input.root, 'scripts', 'release-window.ts')
  const result = await runner.run(
    process.execPath,
    [script, '--json', '--from', baselineTag, '--to', head],
    {
      cwd: input.root,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  )
  if (result.exitCode !== 0) {
    return {
      ok: false,
      reason: `the canonical release window could not be read: ${firstLine(result.stderr)}`,
    }
  }
  const parsed = parseJson(result.stdout, 'the release-window script')
  if (!isRecord(parsed) || !Array.isArray(parsed.changes) || !Array.isArray(parsed.issues)) {
    return { ok: false, reason: 'the release-window script returned no window' }
  }
  const changes = new Map<string, readonly number[]>()
  for (const entry of parsed.changes) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !Array.isArray(entry.fixes)) continue
    const fixes = entry.fixes.filter((issue): issue is number => typeof issue === 'number')
    changes.set(entry.name, fixes)
  }
  const issues = new Set<number>()
  for (const entry of parsed.issues) {
    if (isRecord(entry) && typeof entry.issue === 'number') issues.add(entry.issue)
  }
  return { ok: true, value: { changes, issues: [...issues].sort((left, right) => left - right) } }
}

async function readRevisionFile(
  git: CommandRunner,
  revision: string,
  what: string,
  options: { readonly cwd: string; readonly signal?: AbortSignal },
): Promise<string> {
  const shown = await git.run('git', ['show', `${revision}:${what}`], options)
  if (shown.exitCode !== 0)
    fail(`${what} at ${revision} could not be read: ${firstLine(shown.stderr)}`)
  return shown.stdout
}

/** The manifest version a release tag carries, or undefined when the tag cannot prove it. */
async function tagManifestVersion(
  git: CommandRunner,
  tag: string,
  path: string,
  options: { readonly cwd: string; readonly signal?: AbortSignal },
): Promise<string | undefined> {
  const shown = await git.run('git', ['show', `${tag}:${path}`], options)
  if (shown.exitCode !== 0) return undefined
  try {
    const parsed: unknown = JSON.parse(shown.stdout)
    if (!isRecord(parsed) || typeof parsed.version !== 'string') return undefined
    const version = parsed.version.trim()
    return version === '' ? undefined : version
  } catch {
    return undefined
  }
}

/**
 * The release plan for the pinned `origin/main` head.
 *
 * A command that cannot read its input fails loudly; a history that cannot
 * establish a consistent baseline, a breaking change, and a missing attribution
 * return a blocked plan, which preparation refuses.
 */
export async function planReleaseWindow(input: ReleasePlannerInput): Promise<ReleaseWindowPlan> {
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const storedIdentity = input.appLogin === undefined ? await readIdentity(input.root) : undefined
  const appLogin = (input.appLogin ?? storedIdentity?.appLogin ?? '').trim()
  const appAccountId = input.appAccountId ?? storedIdentity?.appAccountId
  const tokenOptions =
    input.token === undefined ? options : { ...options, env: appTokenEnv(input.token) }
  const fetched = await input.git.run(
    'git',
    ['fetch', '--quiet', '--tags', 'origin', TARGET_BRANCH],
    options,
  )
  if (fetched.exitCode !== 0) {
    fail(`the remote ${TARGET_BRANCH} branch could not be fetched: ${firstLine(fetched.stderr)}`)
  }
  const headResult = await input.git.run('git', ['rev-parse', `origin/${TARGET_BRANCH}`], options)
  if (headResult.exitCode !== 0) {
    fail(`origin/${TARGET_BRANCH} could not be read: ${firstLine(headResult.stderr)}`)
  }
  const head = headResult.stdout.trim()
  if (!SHA.test(head)) fail(`origin/${TARGET_BRANCH} did not resolve to a commit`)
  const state: WindowState = {
    head,
    commits: [],
    pullRequests: [],
    changes: [],
    changedFiles: [],
    filesTruncated: false,
    issues: [],
    excludedIssues: [],
  }
  let repositoryOwner = ''
  if (input.gh !== undefined) {
    const repository = await input.gh.run(
      'gh',
      ['repo', 'view', '--json', 'nameWithOwner'],
      tokenOptions,
    )
    const parsedRepository =
      repository.exitCode === 0 ? parseJson(repository.stdout, 'gh repo view') : undefined
    const repositoryName =
      isRecord(parsedRepository) && typeof parsedRepository.nameWithOwner === 'string'
        ? parsedRepository.nameWithOwner
        : ''
    if (repository.exitCode !== 0 || !/^[^/]+\/[^/]+$/u.test(repositoryName)) {
      fail('the repository identity could not be read; no implementation merge can be confirmed')
    }
    repositoryOwner = repositoryName.split('/')[0] as string
  }
  if (input.gh !== undefined && input.token !== undefined) {
    const observation = await observeRelease({
      root: input.root,
      git: input.git,
      gh: input.gh,
      token: input.token,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const recovery = priorReleaseRecovery(observation)
    if (recovery !== undefined) {
      state.recovery = recovery
      state.recoveryBlocker = recoveryBlockerOf(recovery)
    }
  }

  /** Every published stable release tag the checkout carries whose target is on `head` history. */
  const applicableTags: Array<{ tag: string; version: string }> = []
  if (input.gh === undefined) {
    const listed = await input.git.run(
      'git',
      ['tag', '--merged', head, '--sort=-v:refname', '--list', 'v*'],
      options,
    )
    if (listed.exitCode !== 0) {
      fail(`the release tags could not be read: ${firstLine(listed.stderr)}`)
    }
    for (const line of listed.stdout.split(/\r?\n/u)) {
      const version = STABLE_TAG.exec(line.trim())?.[1]
      if (version !== undefined) applicableTags.push({ tag: `v${version}`, version })
    }
  } else {
    const parsed = await paginatedReleases({
      gh: input.gh,
      root: input.root,
      tokenOptions,
      endpoint: 'repos/{owner}/{repo}/releases?per_page=100',
      what: 'the published releases',
    })
    const published: Array<{ tag: string; version: string; publishedAt: string }> = []
    for (const entry of parsed) {
      if (entry.draft || entry.prerelease) continue
      const version = STABLE_TAG.exec(entry.tag_name)?.[1]
      if (version === undefined) continue
      published.push({
        tag: entry.tag_name,
        version,
        publishedAt: entry.published_at ?? '',
      })
    }
    published.sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
    for (const release of published)
      applicableTags.push({ tag: release.tag, version: release.version })
  }

  let baseline: ReleaseBaseline | undefined
  for (const candidate of applicableTags) {
    const resolved = await input.git.run(
      'git',
      ['rev-parse', `refs/tags/${candidate.tag}^{commit}`],
      options,
    )
    const commit = resolved.stdout.trim()
    if (resolved.exitCode !== 0 || !SHA.test(commit)) continue
    const ancestor = await input.git.run(
      'git',
      ['merge-base', '--is-ancestor', commit, head],
      options,
    )
    if (ancestor.exitCode !== 0) continue
    baseline = { tag: candidate.tag, commit, version: candidate.version }
    break
  }
  if (baseline === undefined) {
    return finishPlan(state, {
      decision: 'blocked',
      classification: 'maintenance',
      reason: `no published stable release is on the history of origin/${TARGET_BRANCH}; reconcile the release baseline before preparing a release`,
    })
  }
  state.baseline = baseline

  for (const [path, label] of [
    ['package.json', 'package'],
    ['packages/setup/package.json', 'setup package'],
  ] as const) {
    const version = await tagManifestVersion(input.git, baseline.tag, path, options)
    if (version === undefined) {
      const reason = `the release tag ${baseline.tag} carries no readable ${path}; reconcile the published release before preparing another`
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason,
        blockers: [reason],
      })
    }
    if (version !== baseline.version) {
      const reason = `the release tag ${baseline.tag} points at ${label} version ${version}; reconcile the published release before preparing another`
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason,
        blockers: [reason],
      })
    }
  }
  const headVersion = manifestVersion(
    await readRevisionFile(input.git, head, 'package.json', options),
    `origin/${TARGET_BRANCH} package.json`,
  )
  const setupVersion = manifestVersion(
    await readRevisionFile(input.git, head, 'packages/setup/package.json', options),
    `origin/${TARGET_BRANCH} packages/setup/package.json`,
  )
  if (headVersion !== setupVersion) {
    return finishPlan(state, {
      decision: 'blocked',
      classification: 'maintenance',
      reason: `the root version ${headVersion} and the setup version ${setupVersion} disagree on origin/${TARGET_BRANCH}; reconcile the shared version first`,
    })
  }
  if (head === baseline.commit) {
    if (input.gh !== undefined) {
      const competing = await competingReleasePullRequest({
        gh: input.gh,
        root: input.root,
        tokenOptions,
      })
      if (competing !== undefined) state.competingReleasePullRequest = competing
    }
    const competing = state.competingReleasePullRequest
    return finishPlan(state, {
      decision: 'no_changes',
      classification: 'empty',
      reason:
        `origin/${TARGET_BRANCH} equals the published release ${baseline.tag}; no unpublished change is eligible` +
        (competing === undefined
          ? ''
          : `; the open release pull request #${String(competing)} defers publication`),
      ...(competing === undefined ? {} : { deferred: true }),
    })
  }
  if (headVersion !== baseline.version) {
    return finishPlan(state, {
      decision: 'blocked',
      classification: 'maintenance',
      reason: `origin/${TARGET_BRANCH} already carries version ${headVersion} while the last published release is ${baseline.tag}; reconcile the unfinished release before preparing a new one`,
    })
  }

  const range = `${baseline.tag}..${head}`
  const log = await input.git.run('git', ['log', '--format=%H%x1f%s%x1e', range], options)
  if (log.exitCode !== 0) fail(`the release commits could not be read: ${firstLine(log.stderr)}`)
  const bodies = await input.git.run('git', ['log', '--format=%H%x1f%b%x1e', range], options)
  if (bodies.exitCode !== 0) {
    fail(`the release commit bodies could not be read: ${firstLine(bodies.stderr)}`)
  }
  const bodyByCommit = new Map<string, string>()
  for (const record of logRecords(bodies.stdout)) bodyByCommit.set(record.sha, record.text)
  const changes = await input.git.run(
    'git',
    [
      'log',
      '--diff-filter=A',
      '--name-only',
      '--format=',
      range,
      '--',
      'openspec/changes/archive/',
    ],
    options,
  )
  if (changes.exitCode !== 0) {
    fail(`the archived changes of the window could not be read: ${firstLine(changes.stderr)}`)
  }
  const archived = new Set<string>()
  for (const line of changes.stdout.split(/\r?\n/u)) {
    const directory = ARCHIVED_PROPOSAL.exec(line.trim())?.[1]
    if (directory !== undefined) archived.add(`openspec/changes/archive/${directory}`)
  }
  const files = await input.git.run('git', ['diff', '--name-only', range], options)
  if (files.exitCode !== 0) fail(`the changed files could not be read: ${firstLine(files.stderr)}`)
  const changedFiles = files.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .sort()
  state.filesTruncated = changedFiles.length > MAX_CHANGED_FILES
  state.changedFiles = changedFiles.slice(0, MAX_CHANGED_FILES)

  const window = await canonicalWindow(input, baseline.tag, head)
  if (!window.ok) {
    return finishPlan(state, {
      decision: 'blocked',
      classification: 'maintenance',
      reason: window.reason,
    })
  }
  state.issues = [...window.value.issues]

  let mergedPullRequests: PullRequestEntry[] = []
  if (input.gh !== undefined) {
    const mergedParsed = (
      await paginatedGhApi({
        gh: input.gh,
        root: input.root,
        tokenOptions,
        endpoint: 'repos/{owner}/{repo}/pulls?state=closed&per_page=100',
        what: 'the merged pull requests',
      })
    )
      .filter((entry) => !isRecord(entry) || entry.merged_at !== null)
      .map(normalizePullRequest)
    mergedPullRequests = parsePullRequests(mergedParsed, 'the merged pull requests')
    const competing = await competingReleasePullRequest({
      gh: input.gh,
      root: input.root,
      tokenOptions,
    })
    if (competing !== undefined) state.competingReleasePullRequest = competing
  }
  const confirmedAutomation = (entry: PullRequestEntry): boolean => {
    if (!entry.headRefName.startsWith(IMPLEMENTATION_PREFIX)) return false
    const changeName = entry.headRefName.slice(IMPLEMENTATION_PREFIX.length)
    if (!CHANGE_NAME.test(changeName)) return false
    if (entry.baseRefName !== TARGET_BRANCH) return false
    if (
      entry.headRepositoryOwner === undefined ||
      entry.headRepositoryOwner.toLowerCase() !== repositoryOwner.toLowerCase()
    ) {
      return false
    }
    if (entry.authorLogin === undefined || appLogin === '') return false
    return isAppAccount(
      {
        login: entry.authorLogin,
        ...(entry.authorId === undefined ? {} : { id: entry.authorId }),
      },
      {
        login: appLogin,
        ...(appAccountId === undefined ? {} : { id: appAccountId }),
      },
    )
  }

  const rawLog = logRecords(log.stdout)
  const windowShas = new Set(rawLog.map((record) => record.sha))
  const inWindow = mergedPullRequests.filter(
    (entry) => entry.mergeCommit !== undefined && windowShas.has(entry.mergeCommit),
  )
  // Every confirmed automation implementation merge must map to exactly one
  // archived change in the target tree with complete readable artifacts,
  // independent of any Refs line in its description.
  const confirmedChanges = new Map<number, string>()
  for (const entry of inWindow) {
    if (!confirmedAutomation(entry)) continue
    confirmedChanges.set(entry.number, entry.headRefName.slice(IMPLEMENTATION_PREFIX.length))
  }
  if (confirmedChanges.size > 0) {
    const tree = await input.git.run(
      'git',
      ['ls-tree', '-r', '--name-only', head, '--', 'openspec/changes/archive'],
      options,
    )
    if (tree.exitCode !== 0) {
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason: `the archived changes of ${head.slice(0, 12)} could not be listed: ${firstLine(tree.stderr)}; the release class requires complete artifacts`,
      })
    }
    const dirsByChange = new Map<string, string[]>()
    for (const line of tree.stdout.split(/\r?\n/u)) {
      const match = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u.exec(line.trim())
      if (match?.[1] === undefined) continue
      const directory = `openspec/changes/archive/${match[1]}`
      const name = match[1].replace(/^\d{4}-\d{2}-\d{2}-/u, '')
      const list = dirsByChange.get(name) ?? []
      list.push(directory)
      dirsByChange.set(name, list)
    }
    for (const [number, changeName] of confirmedChanges) {
      const dirs = dirsByChange.get(changeName) ?? []
      if (dirs.length !== 1 || dirs[0] === undefined) {
        return finishPlan(state, {
          decision: 'blocked',
          classification: 'maintenance',
          reason: `the implementation pull request #${String(number)} (${changeName}) has ${dirs.length === 0 ? 'no' : String(dirs.length)} archived ${dirs.length === 0 ? 'change' : 'changes'} with a proposal.md in ${head.slice(0, 12)}; the release class requires complete artifacts`,
        })
      }
      const directory = dirs[0]
      const listedSpecs = await input.git.run(
        'git',
        ['ls-tree', '-r', '--name-only', head, '--', `${directory}/specs`],
        options,
      )
      const deltaPaths =
        listedSpecs.exitCode === 0
          ? listedSpecs.stdout
              .split(/\r?\n/u)
              .map((line) => line.trim())
              .filter((line) => line.endsWith('/spec.md'))
          : []
      if (deltaPaths.length === 0) {
        const metadata = await input.git.run(
          'git',
          ['show', `${head}:${directory}/.openspec.yaml`],
          options,
        )
        if (metadata.exitCode !== 0 || !declaresSkipSpecs(metadata.stdout)) {
          return finishPlan(state, {
            decision: 'blocked',
            classification: 'maintenance',
            reason: `the archived change ${directory} of implementation pull request #${String(number)} has no readable delta spec and no explicit skip_specs: true marker in ${head.slice(0, 12)}; the release class cannot be decided`,
          })
        }
      }
      archived.add(directory)
    }
  }

  const classifications = new Map<string, ChangeClassification>()
  const recordedConcerns: string[] = []
  let archivedFeature = false
  let archivedBreaking = false
  const archivedBlockers: string[] = []
  for (const directory of [...archived].sort()) {
    const proposal = await readRevisionFile(input.git, head, `${directory}/proposal.md`, options)
    recordedConcerns.push(...compatibilityConcerns(proposal))
    const supportingTexts: string[] = []
    for (const artifact of ['design.md', 'tasks.md']) {
      const shownArtifact = await input.git.run(
        'git',
        ['show', `${head}:${directory}/${artifact}`],
        options,
      )
      if (shownArtifact.exitCode !== 0) {
        return finishPlan(state, {
          decision: 'blocked',
          classification: 'maintenance',
          reason: `the archived change ${directory} is incomplete: ${artifact} is missing from ${head}`,
        })
      }
      recordedConcerns.push(...compatibilityConcerns(shownArtifact.stdout))
      supportingTexts.push(shownArtifact.stdout)
    }
    const listed = await input.git.run(
      'git',
      ['ls-tree', '-r', '--name-only', head, '--', `${directory}/specs`],
      options,
    )
    if (listed.exitCode !== 0) {
      fail(`the delta specs of ${directory} could not be listed: ${firstLine(listed.stderr)}`)
    }
    const deltaTexts = new Map<string, string>()
    for (const path of listed.stdout.split(/\r?\n/u).map((line) => line.trim())) {
      if (!path.endsWith('/spec.md')) continue
      const capability = /\/specs\/([^/]+)\/spec\.md$/u.exec(path)?.[1]
      if (capability === undefined) continue
      const shown = await input.git.run('git', ['show', `${head}:${path}`], options)
      if (shown.exitCode !== 0) {
        // A listed delta that cannot be read must not classify as absent.
        return finishPlan(state, {
          decision: 'blocked',
          classification: 'maintenance',
          reason: `the delta spec ${path} of ${directory} could not be read from ${head}; the release class cannot be decided`,
        })
      }
      deltaTexts.set(capability, shown.stdout)
      recordedConcerns.push(...compatibilityConcerns(shown.stdout))
    }
    const declared = declaredCapabilities(proposal)
    const missing = declared.filter((capability) => !deltaTexts.has(capability))
    if (missing.length > 0) {
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason: `the archived change ${directory} declares capabilit${missing.length === 1 ? 'y' : 'ies'} ${missing.join(', ')} without a delta spec; the archived change is incomplete`,
      })
    }
    const name = directory.slice(directory.lastIndexOf('/') + 1).replace(/^\d{4}-\d{2}-\d{2}-/u, '')
    // Each delta is classified on its own, and removal wins unconditionally
    // over an addition in another delta: no joined text can hide a removal.
    let addsCapability = false
    let breaking = supportingTexts.some((text) => hasBreakingDeclaration(text))
    let removal: string | undefined
    for (const text of [proposal, ...deltaTexts.values()]) {
      const classified = classifyChangeText(text)
      if (classified.addsCapability) addsCapability = true
      if (classified.breaking === true) breaking = true
      if (classified.removal !== undefined && removal === undefined) removal = classified.removal
    }
    classifications.set(name, {
      addsCapability,
      ...(breaking ? { breaking: true } : {}),
      ...(removal === undefined ? {} : { removal }),
    })
    if (breaking) {
      archivedBreaking = true
      archivedBlockers.push(`the archived change ${name} declares a breaking change`)
    }
    if (removal !== undefined) {
      archivedBreaking = true
      archivedBlockers.push(`the archived change ${name} removes ${removal}`)
    }
    if (addsCapability) archivedFeature = true
    state.changes.push({
      name,
      directory,
      issues: window.value.changes.get(name) ?? [],
      summary: proposalSummary(proposal),
    })
  }

  const dependencyMerges = inWindow.filter((entry) =>
    entry.headRefName.startsWith('automation/dependencies/'),
  )
  const dependencyShas = new Set<string>()
  const dependencyCommitOwners = new Map<string, PullRequestEntry>()
  for (const entry of dependencyMerges) {
    if (entry.mergeCommit === undefined) continue
    const merge = entry.mergeCommit
    dependencyShas.add(merge)
    dependencyCommitOwners.set(merge, entry)
    // A two-parent dependency merge brings its own branch commits into the
    // unreleased window; a single-parent squash merge carries its change in
    // the commit itself. Record the merge and its branch commits, when any,
    // as compatible maintenance contributions of that pull request.
    const inspected = await input.git.run(
      'git',
      ['rev-list', '--parents', '-n', '1', merge],
      options,
    )
    if (inspected.exitCode !== 0) {
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason: `the dependency merge ${merge} could not be resolved to its parents; the release window cannot be classified`,
      })
    }
    const parents = inspected.stdout
      .trim()
      .split(/\s+/u)
      .slice(1)
      .filter((sha) => sha !== '')
    if (parents.length < 2) continue
    const branch = await input.git.run(
      'git',
      ['rev-list', `${merge}^2`, '--not', `${merge}^1`],
      options,
    )
    if (branch.exitCode !== 0) {
      return finishPlan(state, {
        decision: 'blocked',
        classification: 'maintenance',
        reason: `the dependency merge ${merge} could not be resolved to its branch commits; the release window cannot be classified`,
      })
    }
    for (const line of branch.stdout.split(/\r?\n/u)) {
      const sha = line.trim()
      if (sha !== '') {
        dependencyShas.add(sha)
        dependencyCommitOwners.set(sha, entry)
      }
    }
  }
  const mergedByCommit = new Map<string, PullRequestEntry>()
  for (const entry of inWindow) {
    if (entry.mergeCommit !== undefined) mergedByCommit.set(entry.mergeCommit, entry)
  }
  for (const [sha, entry] of dependencyCommitOwners) mergedByCommit.set(sha, entry)
  for (const record of rawLog) {
    const entry = mergedByCommit.get(record.sha)
    const automation = entry !== undefined && confirmedAutomation(entry)
    const path: ContributionPath =
      entry === undefined ? 'direct' : automation ? 'automation' : 'pull-request'
    state.commits.push({ sha: record.sha, subject: record.text.trim(), path })
  }
  state.pullRequests = inWindow
    .map((entry) => {
      const automation = confirmedAutomation(entry)
      const changeName = automation ? entry.headRefName.slice(IMPLEMENTATION_PREFIX.length) : ''
      return {
        number: entry.number,
        title: entry.title,
        automation,
        ...(CHANGE_NAME.test(changeName) ? { change: changeName } : {}),
      }
    })
    .sort((left, right) => left.number - right.number)

  state.dependencyOnly =
    dependencyMerges.length > 0 &&
    rawLog.every((record) => dependencyShas.has(record.sha)) &&
    state.changes.length === 0 &&
    state.issues.length === 0

  // Eligibility: a completed issue the tracker closed as wontfix or invalid is
  // not released content. The caller reads the labels; the Host owns the rule.
  if (input.gh !== undefined && state.issues.length > 0) {
    const labels = new Map<number, string[]>()
    for (const issue of state.issues) {
      const shown = await input.gh.run(
        'gh',
        ['api', `repos/{owner}/{repo}/issues/${String(issue)}`],
        tokenOptions,
      )
      if (shown.exitCode !== 0) {
        fail(
          `the labels of completed issue #${String(issue)} could not be read: ${firstLine(shown.stderr)}`,
        )
      }
      const entry = parseJson(shown.stdout, `the completed issue #${String(issue)}`)
      if (!isRecord(entry) || typeof entry.number !== 'number' || !Array.isArray(entry.labels)) {
        fail(`the completed issue #${String(issue)} returned a malformed issue entry`)
      }
      const names = entry.labels.map((label) => {
        if (!isRecord(label) || typeof label.name !== 'string') {
          fail(`the completed issue #${String(issue)} returned a malformed label`)
        }
        return label.name
      })
      labels.set(entry.number, names)
    }
    for (const issue of state.issues) {
      if (!labels.has(issue)) {
        fail(
          `the labels of completed issue #${String(issue)} were not in the issue list; nothing is decided from an unknown label state`,
        )
      }
    }
    const canonical = state.issues
    state.issues = canonical.filter(
      (issue) => decisionLabelOf(labels.get(issue) ?? []) === undefined,
    )
    state.excludedIssues = canonical.filter((issue) => !state.issues.includes(issue))
  }

  const canonicalIssues = new Set(window.value.issues)
  const blockers: string[] = [...archivedBlockers]
  let feature = archivedFeature
  let breaking = archivedBreaking
  for (const entry of inWindow) {
    if (!confirmedAutomation(entry)) continue
    const missing = attributedIssues(entry.body).filter((issue) => !canonicalIssues.has(issue))
    if (missing.length === 0) continue
    blockers.push(
      `the implementation pull request #${String(entry.number)} (${entry.headRefName.slice(IMPLEMENTATION_PREFIX.length)}) names ${missing
        .map((issue) => `#${String(issue)}`)
        .join(', ')} but the archived proposals carry no completion directive for it`,
    )
  }
  for (const record of rawLog) {
    const subject = record.text.trim()
    const body = bodyByCommit.get(record.sha) ?? ''
    const declared = declaredClassification(subject, body)
    if (declared === 'breaking') {
      breaking = true
      blockers.push(`the commit ${record.sha.slice(0, 12)} declares a breaking change`)
    }
    if (declared === 'feature') feature = true
    recordedConcerns.push(...compatibilityConcerns(`${subject}\n${body}`))
  }
  const concerns = [
    ...new Set([...(input.concerns ?? []), ...recordedConcerns].map((concern) => concern.trim())),
  ].filter((concern) => concern !== '')
  for (const concern of concerns) {
    breaking = true
    blockers.push(`an unresolved compatibility concern: ${concern}`)
  }

  if (blockers.length > 0) {
    return finishPlan(state, {
      decision: 'blocked',
      classification: breaking ? 'breaking' : feature ? 'feature' : 'maintenance',
      reason: `${blockers.join('; ')}. Resolve each one before a release; a major version needs owner review`,
      blockers,
    })
  }

  const bump: ReleaseBump = feature ? 'minor' : 'patch'
  const version = nextVersion(headVersion, bump)
  const competing = state.competingReleasePullRequest
  return finishPlan(state, {
    decision: 'planned',
    classification: feature ? 'feature' : 'maintenance',
    reason:
      `the window ${baseline.tag}..${head.slice(0, 12)} carries ${String(state.commits.length)} commit(s), ${String(state.changes.length)} archived change(s), and ${String(state.issues.length)} eligible completed issue(s); prepare the ${bump} release ${version}` +
      (competing === undefined
        ? ''
        : `; the open release pull request #${String(competing)} defers publication`),
    bump,
    version,
    ...(competing === undefined ? {} : { deferred: true }),
  })
}
