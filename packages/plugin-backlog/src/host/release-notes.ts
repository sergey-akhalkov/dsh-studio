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

/** Markdown characters that could change links, code, HTML, or table structure. */
const MARKDOWN_SYNTAX = /[`~[\]<>\\|]/u
const MARKDOWN_CONTROL = /[`~[\]<>\\|]/gu

/** Render one plain text line: links, URLs, and structural Markdown are removed. */
function plainText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/\S+/gu, ' ')
    .replace(MARKDOWN_CONTROL, ' ')
}

/**
 * Reduce the skill's draft to plain summary lines. Headings, comments, reference
 * definitions, list markers, links, and structural Markdown are removed: the
 * note's identity, links, and sections are generated from the evidence only.
 */
function summaryLines(draft: string): string[] {
  return draft
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== '' &&
        !line.startsWith('#') &&
        !line.includes('<!--') &&
        !/^\s{0,3}\[[^\]]+\]:/u.test(line),
    )
    .map((line) =>
      plainText(line)
        .replace(/^\s*(?:[-+*]|\d+[.)])\s+/u, ' ')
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
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(MARKDOWN_CONTROL, ' ')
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
      lines.push(`- \`${oneLine(change.name)}\` (\`${oneLine(change.directory)}\`)`)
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
  const title = lines.findIndex((line) => /^#\s+/u.test(line))
  const start = title === -1 ? 1 : title + 1
  const end = lines.findIndex((line, index) => index >= start && /^##\s+/u.test(line))
  return lines.slice(start, end === -1 ? lines.length : end)
}

function isPlainSummaryLine(line: string): boolean {
  const text = line.trim()
  return !MARKDOWN_SYNTAX.test(text) && !/^(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/u.test(text)
}

function meaningfulEnglishSummary(summary: readonly string[]): boolean {
  const text = summary.join(' ')
  const latinLetters = text.match(/[A-Za-z]/gu)?.length ?? 0
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (latinLetters === 0 || latinLetters <= letters - latinLetters) return false
  const words = text.match(/[A-Za-z][A-Za-z'-]*/gu) ?? []
  const englishWords = words.filter(
    (word) => word.length >= 2 && /[a-z]/u.test(word) && !/^[A-Z]+$/u.test(word),
  )
  return englishWords.length >= 2
}

function sectionLines(lines: readonly string[], heading: string): string[] | undefined {
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start === -1) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^##\s+/u.test(line)) break
    if (line.trim() !== '') body.push(line)
  }
  return body
}

const KNOWN_HEADINGS = [
  '## Completed issues',
  '## Changes',
  '## Direct commits',
  '## Comparison',
] as const

/** The planned release facts a canonical notes document is bound to. */
export interface ReleaseNotesDocumentExpectations {
  readonly version: string
  readonly baselineTag: string
  readonly head: string
  readonly repository?: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function canonicalIssueNumber(line: string, repository: string | undefined): number | undefined {
  const match =
    /^- \[#(\d+)\]\(https:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/issues\/(\d+)\)$/u.exec(line)
  if (match === null) return undefined
  const number = match[1] ?? ''
  const owner = match[2] ?? ''
  const name = match[3] ?? ''
  const urlNumber = match[4] ?? ''
  if (number !== urlNumber || String(Number(number)) !== number || Number(number) <= 0) {
    return undefined
  }
  if (repository !== undefined && repository !== '' && `${owner}/${name}` !== repository) {
    return undefined
  }
  return Number(number)
}

function isCanonicalComparisonLine(
  line: string,
  expected: ReleaseNotesDocumentExpectations,
): boolean {
  const label = `${expected.baselineTag}...${expected.head.slice(0, 12)}`
  const repository =
    expected.repository === undefined || expected.repository === ''
      ? '[^/\\s)]+/[^/\\s)]+'
      : escapeRegExp(expected.repository)
  const pattern = new RegExp(
    `^\\[${escapeRegExp(label)}\\]\\(https://github\\.com/${repository}/compare/${escapeRegExp(expected.baselineTag)}\\.\\.\\.${escapeRegExp(expected.head)}\\)$`,
    'u',
  )
  return pattern.test(line)
}

function isCanonicalChangeLine(line: string): boolean {
  if (/https?:\/\//iu.test(line) || /\]\(/u.test(line) || /[[\]|~\\]/u.test(line)) return false
  return /^- `[^`]+` \(`[^`]+`\)$/u.test(line)
}

function isCanonicalPullRequestLine(line: string): boolean {
  if (/https?:\/\//iu.test(line) || /\]\(/u.test(line)) return false
  if (/[[\]`~\\|]/u.test(line)) return false
  return /^- #\d+ \S.*$/u.test(line)
}

function isCanonicalDirectLine(line: string): boolean {
  if (/https?:\/\//iu.test(line) || /\]\(/u.test(line)) return false
  const match = /^- `([0-9a-f]{12})` (.*)$/u.exec(line)
  if (match === null) return false
  const subject = match[2] ?? ''
  return !/[[\]`~\\|]/u.test(subject)
}

function validateSectionBody(
  heading: (typeof KNOWN_HEADINGS)[number],
  body: readonly string[],
  expected: ReleaseNotesDocumentExpectations,
  problems: string[],
): void {
  if (heading === '## Completed issues') {
    const seen = new Set<number>()
    for (const line of body) {
      const issue = canonicalIssueNumber(line, expected.repository)
      if (issue === undefined) {
        problems.push('the completed-issues section carries an unexpected line')
        continue
      }
      if (seen.has(issue)) problems.push(`the notes link issue #${String(issue)} more than once`)
      seen.add(issue)
    }
    return
  }
  if (heading === '## Changes') {
    for (const line of body) {
      if (!isCanonicalChangeLine(line) && !isCanonicalPullRequestLine(line)) {
        problems.push('the changes section carries an unexpected line')
      }
    }
    return
  }
  if (heading === '## Direct commits') {
    for (const line of body) {
      if (!isCanonicalDirectLine(line)) {
        problems.push('the direct-commits section carries an unexpected line')
      }
    }
    return
  }
  if (body.length === 0) {
    problems.push('the notes omit the full comparison link')
    return
  }
  if (body.some((line) => !isCanonicalComparisonLine(line, expected))) {
    problems.push('the notes omit the full comparison link')
  }
  if (body.length > 1) problems.push('the comparison section carries an unexpected line')
}

/**
 * Validate the entire notes document against the canonical Host layout for the
 * release facts. No content may precede the version heading, and every section
 * and issue link must have its canonical shape.
 */
export function validateReleaseNotesDocument(
  text: string,
  expected: ReleaseNotesDocumentExpectations,
): string[] {
  const problems: string[] = []
  const normalized = text.replace(/\r\n/gu, '\n')
  const lines = normalized.split('\n')
  const title = `# dsh-studio ${expected.version}`
  if (lines[0] !== title) {
    if (lines.includes(title)) {
      problems.push('the notes carry content before the release version heading')
    } else {
      problems.push(`the notes do not name the release version ${expected.version}`)
    }
  }
  if (lines.filter((line) => line === title).length > 1) {
    problems.push('the notes repeat the release version heading')
  }
  if (normalized.includes('<!--')) problems.push('the notes carry an HTML comment')
  if (/[<>]/u.test(normalized)) problems.push('the notes carry raw HTML')
  if (lines.some((line) => /^\s{0,3}(?:`{3,}|~{3,})/u.test(line))) {
    problems.push('the notes carry a Markdown code fence')
  }
  if (lines.some((line) => /^\s{0,3}\[[^\]]+\]:/u.test(line))) {
    problems.push('the notes carry a Markdown reference definition')
  }
  for (const line of lines) {
    if (
      /^#{1,6}\s/u.test(line) &&
      line !== title &&
      !(KNOWN_HEADINGS as readonly string[]).includes(line)
    ) {
      problems.push(`the notes carry an unexpected section "${line.trim()}"`)
    }
  }
  for (const heading of KNOWN_HEADINGS) {
    if (lines.filter((line) => line === heading).length > 1) {
      problems.push(`the notes repeat the section "${heading}"`)
    }
  }
  for (const line of lines) {
    if (KNOWN_HEADINGS.includes(line as (typeof KNOWN_HEADINGS)[number])) continue
    if (canonicalIssueNumber(line, expected.repository) !== undefined) continue
    if (/\/issues\/\d+/iu.test(line) || /github\.com\/[^)\s]+\/issues\/\d+/iu.test(line)) {
      problems.push('the notes link an issue outside the completed-issues list')
    }
  }
  const rawSummary = summaryOf(normalized)
  if (rawSummary.some((line) => line.trim() !== '' && !isPlainSummaryLine(line))) {
    problems.push('the notes carry Markdown structure in the summary')
  }
  if (rawSummary.some((line) => /https?:\/\//iu.test(line))) {
    problems.push('the notes carry a link in the summary')
  }
  if (!meaningfulEnglishSummary(summaryLines(rawSummary.join('\n')))) {
    problems.push('the notes omit a meaningful English summary')
  }
  const titleIndex = lines.indexOf(title)
  if (titleIndex === -1) return problems
  let index = titleIndex + 1
  const layoutProblem = 'the notes do not follow the canonical release-notes structure'
  if (lines[index] === '') index += 1
  else problems.push(layoutProblem)
  const summary: string[] = []
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line === '' || /^#{1,6}\s/u.test(line)) break
    summary.push(line)
    index += 1
  }
  if (summary.length > 0) {
    if (lines[index] === '') index += 1
    else problems.push(layoutProblem)
  }
  if (summary.some((line) => line.trim() === '')) problems.push(layoutProblem)
  const seenHeadings: string[] = []
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line === '') {
      problems.push(layoutProblem)
      index += 1
      continue
    }
    if (!/^#{1,6}\s/u.test(line)) {
      problems.push(layoutProblem)
      index += 1
      continue
    }
    const known = (KNOWN_HEADINGS as readonly string[]).includes(line)
      ? (line as (typeof KNOWN_HEADINGS)[number])
      : undefined
    if (known !== undefined) {
      if (!seenHeadings.includes(known)) {
        const order = KNOWN_HEADINGS.indexOf(known)
        if (
          seenHeadings.some(
            (previous) =>
              KNOWN_HEADINGS.indexOf(previous as (typeof KNOWN_HEADINGS)[number]) > order,
          )
        ) {
          problems.push('the notes list the sections out of canonical order')
        }
        seenHeadings.push(known)
      }
    }
    index += 1
    if (lines[index] === '') index += 1
    else problems.push(layoutProblem)
    const body: string[] = []
    while (index < lines.length) {
      const bodyLine = lines[index] ?? ''
      if (bodyLine === '' || /^#{1,6}\s/u.test(bodyLine)) break
      body.push(bodyLine)
      index += 1
    }
    if (known !== undefined) validateSectionBody(known, body, expected, problems)
    if (lines[index] === '') index += 1
  }
  if (!seenHeadings.includes('## Comparison')) {
    problems.push('the tracked release notes omit the comparison section')
  }
  return problems
}
/**
 * Check one notes file against the planned release. It returns the problems, so
 * the caller refuses a tree it cannot bind to the plan; an empty list accepts it.
 */
export function validateReleaseNotes(text: string, evidence: ReleaseNotesEvidence): string[] {
  const problems = validateReleaseNotesDocument(text, {
    version: evidence.version,
    baselineTag: evidence.baseline.tag,
    head: evidence.head,
    repository: evidence.repository,
  })
  const normalized = text.replace(/\r\n/gu, '\n')
  const lines = normalized.split('\n')
  const canonicalIssueLines = new Map<number, string>()
  for (const issue of evidence.issues) {
    canonicalIssueLines.set(issue, `- [#${String(issue)}](${issueUrl(evidence.repository, issue)})`)
  }
  const linked = new Map<number, number>()
  const canonicalSet = new Set(canonicalIssueLines.values())
  const issueSection = sectionLines(lines, '## Completed issues') ?? []
  for (const line of issueSection) {
    const canonical = [...canonicalIssueLines.entries()].find(([, expected]) => expected === line)
    if (canonical !== undefined) continue
    const match = /\/issues\/(\d+)/iu.exec(line)
    if (match?.[1] !== undefined && !evidence.issues.includes(Number(match[1]))) {
      problems.push(`the notes link an unexpected issue #${match[1]}`)
    } else {
      problems.push('the completed-issues section carries an unexpected line')
    }
  }
  for (const line of issueSection) {
    if (!canonicalSet.has(line)) continue
    const issue = [...canonicalIssueLines.entries()].find(([, expected]) => expected === line)?.[0]
    if (issue !== undefined) linked.set(issue, (linked.get(issue) ?? 0) + 1)
  }
  const totalIssueLines = lines.filter((line) => canonicalSet.has(line)).length
  const sectionIssueLines = issueSection.filter((line) => canonicalSet.has(line)).length
  if (totalIssueLines !== sectionIssueLines) {
    problems.push('the notes link a completed issue outside the completed-issues list')
  }
  for (const line of lines) {
    if (canonicalSet.has(line)) continue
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

  const changeSection = sectionLines(lines, '## Changes') ?? []
  const changeSet = new Set(changeSection)
  const expectedChanges = new Set<string>()
  for (const change of evidence.changes) {
    const line = `- \`${oneLine(change.name)}\` (\`${oneLine(change.directory)}\`)`
    expectedChanges.add(line)
    if (!changeSet.has(line)) problems.push(`the notes omit the change ${change.name}`)
  }
  for (const pullRequest of evidence.pullRequests) {
    const line = `- #${String(pullRequest.number)} ${oneLine(pullRequest.title)}`
    expectedChanges.add(line)
    if (!changeSet.has(line)) {
      problems.push(`the notes omit the pull request #${String(pullRequest.number)}`)
    }
  }
  for (const line of changeSection) {
    if (!expectedChanges.has(line)) problems.push('the changes section carries an unexpected line')
  }
  const directSection = sectionLines(lines, '## Direct commits') ?? []
  const directSet = new Set(directSection)
  const expectedDirect = new Set<string>()
  for (const commit of listedCommits(evidence)) {
    const line = `- \`${commit.sha.slice(0, 12)}\` ${oneLine(commit.subject)}`
    expectedDirect.add(line)
    if (!directSet.has(line)) {
      problems.push(`the notes omit the direct commit ${commit.sha.slice(0, 12)}`)
    }
  }
  for (const line of directSection) {
    if (!expectedDirect.has(line)) {
      problems.push('the direct-commits section carries an unexpected line')
    }
  }
  const title = `# dsh-studio ${evidence.version}`
  const titleIndex = lines.indexOf(title)
  if (titleIndex !== -1) {
    const firstHeading = lines.findIndex(
      (line, index) => index > titleIndex && /^#{1,6}\s/u.test(line),
    )
    const summary = lines.slice(titleIndex + 1, firstHeading === -1 ? lines.length : firstHeading)
    const canonical = renderReleaseNotes(evidence, summary.join('\n'))
    if (normalized !== canonical) {
      problems.push('the notes do not match the canonical release-notes document')
    }
  }
  return problems
}
