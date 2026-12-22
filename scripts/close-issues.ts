/**
 * Release closeout: close the GitHub issues an archived change names with `Fixes #<n>`.
 *
 * The plan is offline by default: it reads, at the selected revision, the proposal of every
 * change the window adds to the archive, and prints the issues those proposals fix. The
 * window is `--from` .. `--to`/`--version` (the previous tag and HEAD when omitted), so a run
 * for an older tag neither reads nor closes anything from a later release. `--apply --version <tag>`
 * posts one comment naming the tag, the Release URL and the archived change, then closes the
 * issue as completed; a closed issue, `wontfix` and `invalid` are skipped, and a rerun posts
 * nothing.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { confirmedCloseoutCompletion } from './lib/release-closeout.ts'
import { inspectBaselineTag, parseReleaseCommitMessage } from './lib/release-commit.ts'
import {
  archivedChanges,
  decisionLabel,
  describePlan,
  type PlannedIssue,
  parseFixes,
  planFromChanges,
  previousTag,
} from './lib/release-window.ts'

const USAGE =
  'usage: close-issues [--change <name>] [--from <tag>] [--to <rev>] [--version <tag>] [--apply] [--json]'

const ISSUE_URL = /\/issues\/\d+$/u
const VALUE_FLAGS = {
  '--change': 'change',
  '--from': 'from',
  '--to': 'to',
  '--version': 'version',
} as const

export interface CommandResult {
  status: number | null
  stdout: string
  stderr: string
}

export type Command = (command: string, args: readonly string[]) => CommandResult

export interface MainOptions {
  root?: string
  command?: Command
  out?: (line: string) => void
}

interface Options {
  change?: string
  from?: string
  to?: string
  version?: string
  apply: boolean
  json: boolean
}

interface IssueSnapshot {
  state: string
  labels: string[]
  url: string
  comments: string[]
}

const spawn: Command = (command, args) => {
  const result = spawnSync(command, [...args], { encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function detailOf(result: CommandResult): string {
  const detail = result.stderr.trim()
  return detail === ''
    ? `exit ${result.status ?? 'none'}`
    : detail.replace(/\s+/gu, ' ').slice(0, 300)
}

function gitAt(root: string, args: readonly string[]): CommandResult {
  const result = spawnSync('git', [...args], { cwd: root, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function resolveCommit(root: string, revision: string): string | undefined {
  const result = gitAt(root, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  const sha = result.stdout.trim()
  return result.status === 0 && /^[0-9a-f]{40}$/u.test(sha) ? sha : undefined
}

function isAncestor(root: string, ancestor: string, descendant: string): boolean {
  return gitAt(root, ['merge-base', '--is-ancestor', ancestor, descendant]).status === 0
}

/**
 * Return the closeout window for an apply run after confirming it stays inside the release:
 * manual releases are bounded by their tag, automated releases by their verified trailers.
 */
function applyWindow(
  root: string,
  options: Options,
): { readonly revision: string; readonly from: string | undefined } {
  const tag = options.version
  if (tag === undefined) throw new Error('--apply needs --version <tag>')
  const tagCommit = resolveCommit(root, `refs/tags/${tag}`)
  if (tagCommit === undefined) {
    throw new Error(`the release tag ${tag} does not resolve to a commit; no issue was changed`)
  }
  const message = gitAt(root, ['show', '-s', '--format=%B', tagCommit])
  if (message.status !== 0) {
    throw new Error(`the release commit for ${tag} could not be read; no issue was changed`)
  }
  const release = parseReleaseCommitMessage(message.stdout)
  if (release.kind === 'malformed') {
    throw new Error(
      `the release commit for ${tag} is malformed: ${release.reason}; no issue was changed`,
    )
  }
  if (release.kind === 'manual') {
    if (options.to === undefined) return { revision: tag, from: options.from }
    const toCommit = resolveCommit(root, options.to)
    if (toCommit === undefined || !isAncestor(root, toCommit, tagCommit)) {
      throw new Error(
        `--to ${options.to} is outside or after the release tag ${tag}; no issue was changed`,
      )
    }
    return { revision: options.to, from: options.from }
  }
  const { trailers } = release
  if (tag !== `v${trailers.version}`) {
    throw new Error(
      `the release tag ${tag} conflicts with the automated release version ${trailers.version}; no issue was changed`,
    )
  }
  const headCommit = resolveCommit(root, trailers.head)
  if (headCommit === undefined || headCommit !== trailers.head) {
    throw new Error(
      `the Release-Head ${trailers.head} for ${tag} does not resolve to a commit; no issue was changed`,
    )
  }
  const parents = gitAt(root, ['rev-list', '--parents', '-n', '1', tagCommit])
  const ids = parents.status === 0 ? parents.stdout.trim().split(/\s+/u).filter(Boolean) : []
  if (ids.length !== 2 || ids[0] !== tagCommit || ids[1] !== headCommit) {
    throw new Error(
      `the release commit for ${tag} does not have Release-Head ${trailers.head} as its sole parent; no issue was changed`,
    )
  }
  const baseline = inspectBaselineTag({
    command: (command, args) =>
      command === 'git' ? gitAt(root, args) : { status: 1, stdout: '', stderr: '' },
    baselineTag: trailers.baselineTag,
    descendant: headCommit,
  })
  if (!baseline.exists) {
    throw new Error(
      `the Release-Base ${trailers.baselineTag} for ${tag} does not exist; no issue was changed`,
    )
  }
  if (baseline.ancestor !== true) {
    throw new Error(
      `the Release-Base ${trailers.baselineTag} for ${tag} is not in the history of Release-Head ${trailers.head}; no issue was changed`,
    )
  }
  if (options.from !== undefined) {
    const fromCommit = resolveCommit(root, options.from)
    const baselineCommit = resolveCommit(root, `refs/tags/${trailers.baselineTag}`)
    if (fromCommit === undefined || baselineCommit === undefined || fromCommit !== baselineCommit) {
      throw new Error(
        `--from ${options.from} conflicts with verified Release-Base ${trailers.baselineTag} for ${tag}; no issue was changed`,
      )
    }
  }
  if (options.to !== undefined) {
    const toCommit = resolveCommit(root, options.to)
    if (toCommit === undefined || toCommit !== headCommit) {
      throw new Error(
        `--to ${options.to} conflicts with verified Release-Head ${trailers.head} for ${tag}; no issue was changed`,
      )
    }
  }
  return { revision: headCommit, from: options.from ?? trailers.baselineTag }
}

/** The plan for one active change, read from its proposal before the archive. */
export function previewActiveChange(root: string, name: string): PlannedIssue[] {
  const proposal = join(root, 'openspec', 'changes', name, 'proposal.md')
  return planFromChanges([
    {
      name,
      date: '',
      changePath: `openspec/changes/${name}`,
      fixes: parseFixes(readFileSync(proposal, 'utf8')),
    },
  ])
}

/** The one comment marker a closeout writes; the legacy spelling is still recognized on rerun. */
function commentMarker(tag: string): string {
  return `<!-- dsh-studio:closed-by=${tag} -->`
}

/** Both spellings a persisted closeout comment may carry. */
function commentMarkers(tag: string): string[] {
  return [commentMarker(tag), `<!-- dsh-setup:closed-by=${tag} -->`]
}

/** The one comment a closed issue receives: the tag, its Release and the archived change. */
export function closeComment(entry: PlannedIssue, tag: string, repoUrl: string): string {
  return [
    `Shipped in ${tag}.`,
    '',
    `- Release: ${repoUrl}/releases/tag/${tag}`,
    `- Change: \`${entry.changePath}\``,
    '',
    'If this is still present, please reopen this issue.',
    '',
    commentMarker(tag),
  ].join('\n')
}

function readIssue(issue: number, command: Command): IssueSnapshot {
  const result = command('gh', [
    'issue',
    'view',
    String(issue),
    '--json',
    'state,labels,comments,url',
  ])
  if (result.status !== 0) {
    throw new Error(`issue ${issue}: gh issue view failed: ${detailOf(result)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new Error(`issue ${issue}: gh issue view returned unreadable JSON; nothing was changed`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`issue ${issue}: gh issue view returned no issue object; nothing was changed`)
  }
  const record = parsed as Record<string, unknown>
  if (record.state !== 'OPEN' && record.state !== 'CLOSED') {
    throw new Error(`issue ${issue}: gh issue view returned no readable state; nothing was changed`)
  }
  if (
    !Array.isArray(record.labels) ||
    record.labels.some(
      (label) =>
        typeof label !== 'object' ||
        label === null ||
        Array.isArray(label) ||
        typeof (label as { name?: unknown }).name !== 'string',
    )
  ) {
    throw new Error(
      `issue ${issue}: gh issue view returned no readable labels; nothing was changed`,
    )
  }
  if (
    !Array.isArray(record.comments) ||
    record.comments.some(
      (comment) =>
        typeof comment !== 'object' ||
        comment === null ||
        Array.isArray(comment) ||
        typeof (comment as { body?: unknown }).body !== 'string',
    )
  ) {
    throw new Error(
      `issue ${issue}: gh issue view returned no readable comments; nothing was changed`,
    )
  }
  if (typeof record.url !== 'string' || record.url.trim() === '') {
    throw new Error(`issue ${issue}: gh issue view returned no readable url; nothing was changed`)
  }
  return {
    state: record.state,
    labels: (record.labels as Array<{ name: string }>).map((label) => label.name),
    url: record.url,
    comments: (record.comments as Array<{ body: string }>).map((comment) => comment.body),
  }
}

/** Confirm a published, non-draft GitHub Release for the expected tag before any issue write. */
function verifyPublishedRelease(tag: string, command: Command): void {
  const viewed = command('gh', ['release', 'view', tag, '--json', 'tagName,isDraft,url'])
  if (viewed.status !== 0) {
    throw new Error(
      `the GitHub Release ${tag} is missing or unreadable; no issue was changed: ${detailOf(viewed)}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(viewed.stdout)
  } catch {
    throw new Error(`the GitHub Release ${tag} returned unreadable JSON; no issue was changed`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`the GitHub Release ${tag} returned no release object; no issue was changed`)
  }
  const record = parsed as Record<string, unknown>
  if (record.tagName !== tag) {
    throw new Error(
      `the GitHub Release for ${tag} returned tag ${String(record.tagName)}; no issue was changed`,
    )
  }
  if (record.isDraft !== false) {
    throw new Error(
      `the GitHub Release ${tag} is not published${record.isDraft === true ? ' (draft)' : ''}; no issue was changed`,
    )
  }
}

/** Comment once, then close as completed; state, labels and the marker make a rerun a no-op. */
export function applyPlan(
  plan: readonly PlannedIssue[],
  tag: string,
  command: Command,
  out: (line: string) => void,
): void {
  verifyPublishedRelease(tag, command)
  const target = command('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`])
  const sha = target.status === 0 ? target.stdout.trim() : ''
  if (!/^[0-9a-f]{40}$/u.test(sha)) {
    throw new Error(`the release tag ${tag} does not resolve to a commit; no issue was changed`)
  }
  const repository =
    process.env['GITHUB_REPOSITORY']?.trim() || process.env['GH_REPO']?.trim() || ''
  const completion = confirmedCloseoutCompletion({ command, repository, sha })
  if (!completion.ok) {
    throw new Error(
      `the closeout completion for ${tag} could not be confirmed; no issue was changed: ${completion.reason}`,
    )
  }
  if (completion.completed) {
    out(`${tag}: skipped, closeout already completed`)
    return
  }
  const markers = commentMarkers(tag)
  for (const entry of plan) {
    const snapshot = readIssue(entry.issue, command)
    if (snapshot.state !== 'OPEN') {
      out(`#${entry.issue}: skipped, already ${snapshot.state.toLowerCase()}`)
      continue
    }
    const decision = decisionLabel(snapshot.labels)
    if (decision !== undefined) {
      out(`#${entry.issue}: skipped, labelled ${decision}`)
      continue
    }
    const repoUrl = snapshot.url.replace(ISSUE_URL, '')
    if (!snapshot.comments.some((comment) => markers.some((marker) => comment.includes(marker)))) {
      const posted = command('gh', [
        'issue',
        'comment',
        String(entry.issue),
        '--body',
        closeComment(entry, tag, repoUrl),
      ])
      if (posted.status !== 0) {
        throw new Error(`commenting on issue ${entry.issue} failed: ${detailOf(posted)}`)
      }
      out(`#${entry.issue}: commented`)
    }
    const closed = command('gh', ['issue', 'close', String(entry.issue), '--reason', 'completed'])
    if (closed.status !== 0) {
      throw new Error(`closing issue ${entry.issue} failed: ${detailOf(closed)}`)
    }
    out(`#${entry.issue}: closed as completed`)
  }
}

function parseOptions(argv: readonly string[]): Options | { error: string } {
  const options: Options = { apply: false, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === undefined) break
    if (flag === '--apply') {
      options.apply = true
      continue
    }
    if (flag === '--json') {
      options.json = true
      continue
    }
    const key = flag in VALUE_FLAGS ? VALUE_FLAGS[flag as keyof typeof VALUE_FLAGS] : undefined
    if (key === undefined) return { error: `unknown argument: ${flag}\n${USAGE}` }
    const value = argv[index + 1]
    if (value === undefined || value.trim() === '' || value.startsWith('--')) {
      return { error: `${flag} needs a value\n${USAGE}` }
    }
    options[key] = value
    index += 1
  }
  return options
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  const out = options.out ?? console.log
  const command = options.command ?? spawn
  const root = options.root ?? process.cwd()
  const parsed = parseOptions(argv)
  if ('error' in parsed) {
    console.error(parsed.error)
    return 1
  }
  if (parsed.apply && parsed.version === undefined) {
    console.error(`--apply needs --version <tag>\n${USAGE}`)
    return 1
  }
  if (parsed.apply && parsed.change !== undefined) {
    console.error(`--apply cannot be combined with --change\n${USAGE}`)
    return 1
  }
  if (parsed.apply && command('gh', ['--version']).status !== 0) {
    console.error('--apply needs a working `gh` CLI')
    return 2
  }
  let plan: PlannedIssue[]
  try {
    // The plan is read at the release tag, never at the worktree: replaying an older release
    // from a newer checkout must not close an issue that release did not fix.
    const window =
      parsed.apply && parsed.version !== undefined ? applyWindow(root, parsed) : undefined
    const revision = window?.revision ?? parsed.to ?? parsed.version ?? 'HEAD'
    const from = window?.from ?? parsed.from
    plan =
      parsed.change === undefined
        ? planFromChanges(archivedChanges(root, from ?? previousTag(root, revision), revision))
        : previewActiveChange(root, parsed.change)
  } catch (error) {
    console.error(message(error))
    return 1
  }
  if (parsed.json) out(JSON.stringify(plan, null, 2))
  else for (const line of describePlan(plan)) out(line)
  if (!parsed.apply || parsed.version === undefined) return 0
  try {
    applyPlan(plan, parsed.version, command, out)
  } catch (error) {
    console.error(message(error))
    return 1
  }
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
