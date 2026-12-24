import { spawnSync } from 'node:child_process'
import { markdownProseLines } from '../../packages/plugin-backlog/src/host/release-markdown.ts'

/**
 * The one completed-issue collector and release-window read.
 *
 * Release planning, preparation, release notes, and CI closeout must agree on what a release
 * completed, so this module is the single calculation: standalone `Fixes` directives in the
 * proposals the window archives. A `Refs` directive, an indented example, a fenced code block,
 * an HTML comment, and prose never close an issue.
 */

/** A standalone `Fixes` line closes its issue; a `Refs` line is deliberately not parsed. */
const FIXES = /^Fixes #(\d+)$/u
const ARCHIVE_DIRECTORY = /^(\d{4}-\d{2}-\d{2})-(.+)$/u
const ARCHIVED_PROPOSAL = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u

/** Labels that exclude an issue from eligible completion. */
export const DECISION_LABELS = ['wontfix', 'invalid'] as const

export type IssueDecision = (typeof DECISION_LABELS)[number]

/** A change whose proposal names the issues it fixes. */
export interface ChangeIssues {
  name: string
  date: string
  changePath: string
  fixes: number[]
}

export interface PlannedIssue {
  issue: number
  change: string
  date: string
  changePath: string
  alsoNamedBy: string[]
}

/** The machine-readable window every consumer reads: its changes and completed issues. */
export interface ReleaseWindow {
  readonly from: string
  readonly to: string
  readonly changes: ChangeIssues[]
  readonly issues: PlannedIssue[]
}

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd: root, encoding: 'utf8' })
  if (result.error !== undefined) throw new Error(`git could not run: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr ?? '').trim().replace(/\s+/gu, ' ').slice(0, 300)
    throw new Error(`git ${args[0] ?? 'command'} failed${detail === '' ? '' : `: ${detail}`}`)
  }
  return result.stdout
}

/** The nearest stable release tag before `revision`; falls back to the nearest tag when none exists. */
export function previousTag(root: string, revision: string): string {
  const candidates = [
    [
      'describe',
      '--tags',
      '--abbrev=0',
      '--match',
      'v[0-9]*.[0-9]*.[0-9]*',
      '--exclude',
      'v*-*',
      '--exclude',
      'v*+*',
      `${revision}^`,
    ],
    ['describe', '--tags', '--abbrev=0', `${revision}^`],
  ]
  for (const args of candidates) {
    try {
      return git(root, args).trim()
    } catch {
      // Try the next lower bound; a missing history still fails below.
    }
  }
  throw new Error(`no tag precedes ${revision}; pass --from <tag>`)
}

/** Every issue a proposal fixes, in file order, outside fenced code and HTML comments. */
export function parseFixes(text: string): number[] {
  const issues = new Set<number>()
  for (const line of markdownProseLines(text)) {
    const issue = FIXES.exec(line)?.[1]
    if (issue !== undefined) issues.add(Number(issue))
  }
  return [...issues]
}

/** A command-backed git text read; throws when the git command fails. */
export type GitRead = (args: readonly string[]) => string

/** The archived changes the window `from..to` adds, read from `to` through any git text reader. */
export function archivedChangesFrom(read: GitRead, from: string, to: string): ChangeIssues[] {
  const output = read([
    'log',
    '--diff-filter=A',
    '--name-only',
    '--format=',
    `${from}..${to}`,
    '--',
    'openspec/changes/archive/',
  ])
  const directories = new Set<string>()
  for (const line of output.split('\n')) {
    const directory = ARCHIVED_PROPOSAL.exec(line.trim())?.[1]
    if (directory !== undefined) directories.add(directory)
  }
  return [...directories].sort().map((directory) => {
    const match = ARCHIVE_DIRECTORY.exec(directory)
    const path = `openspec/changes/archive/${directory}/proposal.md`
    return {
      name: match?.[2] ?? directory,
      date: match?.[1] ?? '',
      changePath: `openspec/changes/archive/${directory}`,
      fixes: parseFixes(read(['show', `${to}:${path}`])),
    }
  })
}

/** The archived changes the window `from..to` adds, read from `to` rather than the worktree. */
export function archivedChanges(root: string, from: string, to: string): ChangeIssues[] {
  return archivedChangesFrom((args) => git(root, args), from, to)
}

/** The earliest change wins an issue; every later change that names it is recorded. */
export function planFromChanges(changes: readonly ChangeIssues[]): PlannedIssue[] {
  const ordered = [...changes].sort((left, right) =>
    left.date === right.date
      ? left.name.localeCompare(right.name)
      : left.date.localeCompare(right.date),
  )
  const planned = new Map<number, PlannedIssue>()
  for (const change of ordered) {
    for (const issue of change.fixes) {
      const existing = planned.get(issue)
      if (existing === undefined) {
        planned.set(issue, {
          issue,
          change: change.name,
          date: change.date,
          changePath: change.changePath,
          alsoNamedBy: [],
        })
      } else {
        existing.alsoNamedBy.push(change.name)
      }
    }
  }
  return [...planned.values()].sort((left, right) => left.issue - right.issue)
}

export function describePlan(plan: readonly PlannedIssue[]): string[] {
  if (plan.length === 0) return ['no issues to close']
  return plan.map((entry) => {
    const also =
      entry.alsoNamedBy.length === 0 ? '' : ` (also named by ${entry.alsoNamedBy.join(', ')})`
    return `#${entry.issue} ${entry.change}${also}`
  })
}

/** The first decision label an issue carries, when it carries one. */
export function decisionLabel(labels: readonly string[]): IssueDecision | undefined {
  return DECISION_LABELS.find((label) => labels.includes(label))
}

/**
 * Split the completed set by the labels that exclude an issue from completion. The caller reads
 * the labels (a live GitHub read or a recorded snapshot); this module owns only the rule.
 */
export function eligibleIssues(
  plan: readonly PlannedIssue[],
  decisionOf: (issue: number) => IssueDecision | undefined,
): { readonly eligible: PlannedIssue[]; readonly excluded: PlannedIssue[] } {
  const eligible: PlannedIssue[] = []
  const excluded: PlannedIssue[] = []
  for (const entry of plan) {
    if (decisionOf(entry.issue) === undefined) eligible.push(entry)
    else excluded.push(entry)
  }
  return { eligible, excluded }
}

/** The complete window calculation both the CLI and a caller-facing preview use. */
export function releaseWindow(root: string, from: string, to: string): ReleaseWindow {
  const changes = archivedChanges(root, from, to)
  return { from, to, changes, issues: planFromChanges(changes) }
}
