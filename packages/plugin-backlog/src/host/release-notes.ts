import type { ReleaseWindowPlan } from './release.js'

/**
 * Tracked release notes for an automated release.
 *
 * The Host builds the evidence from the plan, the release skill drafts the
 * summary, and this module renders the one tracked file: generated issue links,
 * a generated comparison link, and a Host-built inventory of every contribution
 * path. Repository and GitHub text is summary input only, so it cannot select a
 * version, link an unverified issue, or name another file.
 */

/** The directory and file the release commit carries. */
export const RELEASE_NOTES_DIRECTORY = 'docs/release-notes'

/** A runaway or hostile draft cannot bloat the tracked file. */
const MAX_SUMMARY_LINES = 200
const MAX_SUMMARY_LINE_LENGTH = 400

/** Every direct commit a notes file lists; a longer window summarizes the rest by count. */
const MAX_LISTED_COMMITS = 100

const VERSION = /^\d+\.\d+\.\d+$/u
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/u

export interface ReleaseNotesEvidence {
  readonly version: string
  readonly repository: string
  readonly baseline: {
    readonly tag: string
    readonly commit: string
    readonly version: string
  }
  readonly head: string
  readonly changes: readonly {
    readonly name: string
    readonly directory: string
    readonly issues: readonly number[]
    readonly summary: string
  }[]
  readonly pullRequests: readonly {
    readonly number: number
    readonly title: string
    readonly automation: boolean
  }[]
  readonly commits: readonly {
    readonly sha: string
    readonly subject: string
    readonly path: 'direct' | 'pull-request' | 'automation'
  }[]
  readonly changedFiles: readonly string[]
  readonly filesTruncated: boolean
  readonly issues: readonly number[]
}

function fail(message: string): never {
  throw new Error(`backlog release notes: ${message}`)
}

/** The repository-relative path of one release's notes. */
export function releaseNotesPath(version: string): string {
  if (!VERSION.test(version)) fail(`"${version}" is not a stable X.Y.Z version`)
  return `${RELEASE_NOTES_DIRECTORY}/v${version}.md`
}

export function issueUrl(repository: string, issue: number): string {
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return `https://github.com/${repository}/issues/${String(issue)}`
}

export function compareUrl(repository: string, baselineTag: string, head: string): string {
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return `https://github.com/${repository}/compare/${baselineTag}...${head}`
}

/** The structured evidence the Host supplies to the release skill. */
export function releaseEvidence(plan: ReleaseWindowPlan, repository: string): ReleaseNotesEvidence {
  if (plan.decision !== 'planned' || plan.version === undefined || plan.baseline === undefined) {
    fail('only a planned release carries release evidence')
  }
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return {
    version: plan.version,
    repository,
    baseline: plan.baseline,
    head: plan.head,
    changes: plan.changes.map((change) => ({
      name: change.name,
      directory: change.directory,
      issues: change.issues,
      summary: change.summary,
    })),
    pullRequests: plan.pullRequests.map((pullRequest) => ({
      number: pullRequest.number,
      title: pullRequest.title,
      automation: pullRequest.automation,
    })),
    commits: plan.commits.map((commit) => ({
      sha: commit.sha,
      subject: commit.subject,
      path: commit.path,
    })),
    changedFiles: plan.changedFiles,
    filesTruncated: plan.filesTruncated,
    issues: plan.issues,
  }
}

/** The direct commits a notes file lists, in the window's reverse-chronological order. */
export function listedCommits(evidence: ReleaseNotesEvidence): ReleaseNotesEvidence['commits'] {
  return evidence.commits.filter((commit) => commit.path === 'direct').slice(0, MAX_LISTED_COMMITS)
}

/**
 * Reduce the skill's draft to plain summary lines. Headings, HTML comments, and
 * links are dropped: the note's identity, its issue links, and its comparison
 * link are generated from the evidence, never supplied by the draft.
 */
function summaryLines(draft: string): string[] {
  return draft
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.includes('<!--'))
    .map((line) =>
      line
        .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
        .replace(/https?:\/\/\S+/gu, '')
        .replace(/\s+/gu, ' ')
        .trim(),
    )
    .map((line) => line.slice(0, MAX_SUMMARY_LINE_LENGTH))
    .filter((line) => line !== '')
    .slice(0, MAX_SUMMARY_LINES)
}

/**
 * One line of repository or GitHub text: a title or subject can carry a
 * newline, an HTML comment, or a link, but it can never add structure.
 */
function oneLine(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/<!--|-->/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_SUMMARY_LINE_LENGTH)
}

/**
 * Render the tracked notes file from verified evidence and the skill's summary.
 * The function is deterministic: the same evidence and draft render the same bytes.
 */
export function renderReleaseNotes(evidence: ReleaseNotesEvidence, draft: string): string {
  const lines = [`# dsh-studio ${evidence.version}`, '']
  const summary = summaryLines(draft)
  if (summary.length > 0) lines.push(...summary, '')
  if (evidence.issues.length > 0) {
    lines.push('## Completed issues', '')
    for (const issue of evidence.issues) {
      lines.push(`- [#${String(issue)}](${issueUrl(evidence.repository, issue)})`)
    }
    lines.push('')
  }
  if (evidence.changes.length > 0 || evidence.pullRequests.length > 0) {
    lines.push('## Changes', '')
    for (const change of evidence.changes) {
      lines.push(`- \`${oneLine(change.name)}\` (\`${change.directory}\`)`)
    }
    for (const pullRequest of evidence.pullRequests) {
      lines.push(`- #${String(pullRequest.number)} ${oneLine(pullRequest.title)}`)
    }
    lines.push('')
  }
  const direct = listedCommits(evidence)
  if (direct.length > 0) {
    lines.push('## Direct commits', '')
    for (const commit of direct) {
      lines.push(`- \`${commit.sha.slice(0, 12)}\` ${oneLine(commit.subject)}`)
    }
    lines.push('')
  }
  lines.push(
    '## Comparison',
    '',
    `[${evidence.baseline.tag}...${evidence.head.slice(0, 12)}](${compareUrl(
      evidence.repository,
      evidence.baseline.tag,
      evidence.head,
    )})`,
    '',
  )
  return lines.join('\n')
}

function summaryOf(text: string): string[] {
  const lines = text.replace(/\r\n/gu, '\n').split('\n')
  const end = lines.findIndex((line, index) => index > 0 && /^##\s+/u.test(line))
  return summaryLines(lines.slice(1, end === -1 ? lines.length : end).join('\n'))
}

function meaningfulEnglishSummary(summary: readonly string[]): boolean {
  const words = summary.join(' ').match(/[A-Za-z][A-Za-z'-]*/gu) ?? []
  return words.length >= 2 && words.some((word) => /[A-Za-z]{2,}/u.test(word))
}

function sectionLines(lines: readonly string[], heading: string): string[] | undefined {
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start === -1) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^##\s+/u.test(line)) break
    if (line.trim() !== '') body.push(line.trim())
  }
  return body
}

/**
 * Check one notes file against the planned release. It returns the problems, so
 * the caller refuses a tree it cannot bind to the plan; an empty list accepts it.
 */
export function validateReleaseNotes(text: string, evidence: ReleaseNotesEvidence): string[] {
  const problems: string[] = []
  const normalized = text.replace(/\r\n/gu, '\n')
  const lines = normalized.split('\n')
  if (!lines.includes(`# dsh-studio ${evidence.version}`)) {
    problems.push(`the notes do not name the release version ${evidence.version}`)
  }
  if (text.includes('<!--')) problems.push('the notes carry an HTML comment')
  if (!meaningfulEnglishSummary(summaryOf(normalized))) {
    problems.push('the notes omit a meaningful English summary')
  }
  const canonicalIssueLines = new Map<number, string>()
  for (const issue of evidence.issues) {
    canonicalIssueLines.set(issue, `- [#${String(issue)}](${issueUrl(evidence.repository, issue)})`)
  }
  const linked = new Map<number, number>()
  const canonicalSet = new Set(canonicalIssueLines.values())
  const issueSection = sectionLines(lines, '## Completed issues')
  for (const line of issueSection ?? []) {
    const canonical = [...canonicalIssueLines.entries()].find(([, expected]) => expected === line)
    if (canonical !== undefined) continue
    const match = /\/issues\/(\d+)/iu.exec(line)
    if (match?.[1] !== undefined && !evidence.issues.includes(Number(match[1]))) {
      problems.push(`the notes link an unexpected issue #${match[1]}`)
    } else {
      problems.push('the completed-issues section carries an unexpected line')
    }
  }
  for (const line of lines) {
    if (canonicalSet.has(line)) {
      const issue = [...canonicalIssueLines.entries()].find(
        ([, expected]) => expected === line,
      )?.[0]
      if (issue !== undefined) linked.set(issue, (linked.get(issue) ?? 0) + 1)
      continue
    }
    for (const match of line.matchAll(
      /https?:\/\/github\.com\/([^/\s)>`]+)\/([^/\s)>`]+)\/issues\/(\d+)/giu,
    )) {
      const repository = `${match[1] ?? ''}/${match[2] ?? ''}`
      const issue = Number(match[3])
      if (repository !== evidence.repository || !evidence.issues.includes(issue)) {
        problems.push(`the notes link an unexpected issue #${String(issue)}`)
      } else {
        problems.push(`the notes link issue #${String(issue)} outside the completed-issues list`)
      }
    }
  }
  for (const issue of evidence.issues) {
    const count = linked.get(issue) ?? 0
    if (count === 0) problems.push(`the notes omit the eligible issue #${String(issue)}`)
    else if (count > 1) problems.push(`the notes link issue #${String(issue)} more than once`)
  }
  if (evidence.issues.length === 0 && /github\.com\/[^)\s]+\/issues\/\d+/iu.test(normalized)) {
    problems.push('the notes link an issue although the release completed none')
  }
  const comparisonLine = `[${evidence.baseline.tag}...${evidence.head.slice(0, 12)}](${compareUrl(
    evidence.repository,
    evidence.baseline.tag,
    evidence.head,
  )})`
  if (!lines.includes(comparisonLine)) {
    problems.push('the notes omit the full comparison link')
  }
  const changeSection = new Set(sectionLines(lines, '## Changes') ?? [])
  for (const change of evidence.changes) {
    const line = `- \`${oneLine(change.name)}\` (\`${change.directory}\`)`
    if (!changeSection.has(line)) problems.push(`the notes omit the change ${change.name}`)
  }
  for (const pullRequest of evidence.pullRequests) {
    const line = `- #${String(pullRequest.number)} ${oneLine(pullRequest.title)}`
    if (!changeSection.has(line)) {
      problems.push(`the notes omit the pull request #${String(pullRequest.number)}`)
    }
  }
  const directSection = new Set(sectionLines(lines, '## Direct commits') ?? [])
  for (const commit of listedCommits(evidence)) {
    const line = `- \`${commit.sha.slice(0, 12)}\` ${oneLine(commit.subject)}`
    if (!directSection.has(line)) {
      problems.push(`the notes omit the direct commit ${commit.sha.slice(0, 12)}`)
    }
  }
  return problems
}
