import { validateReleaseNotesDocument } from '../../packages/plugin-backlog/src/host/release-notes.ts'
import { archivedChangesFrom, planFromChanges } from './release-window.ts'

/**
 * Automated release commit message and trailer metadata.
 *
 * The Host creates release commits with the required trailers naming the
 * version, the previous stable baseline tag, and the planned head (the sole
 * parent), plus optional occurrence and pinned issue exclusions. CI and the
 * recovery script parse the commit message and read the canonical completed
 * issues from the Release-Base..Release-Head range; a commit that looks
 * automated but is malformed, or whose tracked notes do not match that exact
 * issue set, refuses publication instead of falling back to generated notes.
 */

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/u
const STABLE_TAG = /^v\d+\.\d+\.\d+$/u
const SHA = /^[0-9a-f]{40}$/u
const OCCURRENCE = /^\d{4}-\d{2}-\d{2}$/u

export interface ReleaseTrailers {
  readonly version: string
  readonly baselineTag: string
  readonly head: string
  readonly occurrence?: string
  readonly excludedIssues?: readonly number[]
}

export type ReleaseCommitClassification =
  | { readonly kind: 'manual' }
  | { readonly kind: 'automated'; readonly trailers: ReleaseTrailers }
  | { readonly kind: 'malformed'; readonly reason: string }

/** The exact release commit message with its required and optional trailers. */
export function releaseCommitMessage(input: {
  readonly version: string
  readonly baselineTag: string
  readonly head: string
  readonly occurrence?: string
  readonly excludedIssues?: readonly number[]
}): string {
  if (input.occurrence !== undefined && !isOccurrence(input.occurrence)) {
    throw new Error(`Backlog-Occurrence "${input.occurrence}" is not a YYYY-MM-DD date`)
  }
  const occurrence =
    input.occurrence === undefined ? '' : `Backlog-Occurrence: ${input.occurrence}\n`
  const excluded = [...new Set(input.excludedIssues ?? [])].sort((left, right) => left - right)
  for (const issue of excluded) {
    if (!Number.isSafeInteger(issue) || issue <= 0) {
      throw new Error(`excluded issue ${String(issue)} is not a positive issue number`)
    }
  }
  const excludedLine =
    excluded.length === 0 ? '' : `Release-Excluded-Issues: ${excluded.join(', ')}\n`
  return `release: ${input.version}\n\nBacklog-Release: ${input.version}\nRelease-Base: ${input.baselineTag}\nRelease-Head: ${input.head}\n${occurrence}${excludedLine}`
}

function isOccurrence(value: string): boolean {
  if (!OCCURRENCE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Whether a workflow actor is an automation identity rather than the repository owner. */
export function isAutomatedSender(actor: string | undefined): boolean {
  const value = actor?.trim().toLowerCase() ?? ''
  return value.endsWith('[bot]') || value.startsWith('app/')
}

/** Classify one commit message as manual, valid automated, or malformed automated. */
export function parseReleaseCommitMessage(
  message: string,
  options: { readonly automatedSender?: boolean } = {},
): ReleaseCommitClassification {
  const lines = message.split(/\r?\n/u)
  const subject = (lines[0] ?? '').trim()
  const automatedSubject = /^release:\s+\S/u.test(subject)
  const fields: Record<string, string[]> = {
    'Backlog-Release': [],
    'Release-Base': [],
    'Release-Head': [],
    'Backlog-Occurrence': [],
    'Release-Excluded-Issues': [],
  }
  for (const raw of lines) {
    const line = raw.trim()
    const match =
      /^(Backlog-Release|Release-Base|Release-Head|Backlog-Occurrence|Release-Excluded-Issues):(.*)$/u.exec(
        line,
      )
    if (match?.[1] === undefined || match[2] === undefined) continue
    fields[match[1]]?.push(match[2].trim())
  }
  const present = Object.entries(fields).filter(([, values]) => values.length > 0)
  if (present.length === 0) {
    if (automatedSubject && options.automatedSender === true) {
      return {
        kind: 'malformed',
        reason:
          'the commit subject looks like an automated release but carries no release trailers',
      }
    }
    return { kind: 'manual' }
  }
  const required = ['Backlog-Release', 'Release-Base', 'Release-Head'] as const
  for (const name of required) {
    const values = fields[name] ?? []
    if (values.length === 0) {
      return { kind: 'malformed', reason: `the automated release commit is missing ${name}` }
    }
    if (values.length > 1) {
      return { kind: 'malformed', reason: `the automated release commit repeats ${name}` }
    }
  }
  const occurrences = fields['Backlog-Occurrence'] ?? []
  if (occurrences.length > 1) {
    return {
      kind: 'malformed',
      reason: 'the automated release commit repeats Backlog-Occurrence',
    }
  }
  const occurrence = occurrences[0]
  if (occurrence !== undefined && !isOccurrence(occurrence)) {
    return {
      kind: 'malformed',
      reason: `Backlog-Occurrence "${occurrence}" is not a YYYY-MM-DD date`,
    }
  }
  const excludedValues = fields['Release-Excluded-Issues'] ?? []
  if (excludedValues.length > 1) {
    return {
      kind: 'malformed',
      reason: 'the automated release commit repeats Release-Excluded-Issues',
    }
  }
  let excludedIssues: number[] | undefined
  const excludedRaw = excludedValues[0]
  if (excludedRaw !== undefined) {
    const tokens = excludedRaw === '' ? [] : excludedRaw.split(',').map((token) => token.trim())
    const parsed: number[] = []
    let previous = 0
    for (const token of tokens) {
      if (!/^[1-9]\d*$/u.test(token)) {
        return {
          kind: 'malformed',
          reason: `Release-Excluded-Issues "${excludedRaw}" is not a comma-separated list of issue numbers`,
        }
      }
      const issue = Number(token)
      if (!Number.isSafeInteger(issue) || issue <= previous) {
        return {
          kind: 'malformed',
          reason: `Release-Excluded-Issues "${excludedRaw}" must list unique issue numbers in increasing order`,
        }
      }
      previous = issue
      parsed.push(issue)
    }
    if (parsed.length === 0) {
      return {
        kind: 'malformed',
        reason: 'Release-Excluded-Issues carries no issue numbers',
      }
    }
    excludedIssues = parsed
  }
  const version = fields['Backlog-Release']?.[0] ?? ''
  const baselineTag = fields['Release-Base']?.[0] ?? ''
  const head = fields['Release-Head']?.[0] ?? ''
  if (!VERSION.test(version)) {
    return {
      kind: 'malformed',
      reason: `Backlog-Release "${version}" is not a stable X.Y.Z version`,
    }
  }
  if (!STABLE_TAG.test(baselineTag)) {
    return { kind: 'malformed', reason: `Release-Base "${baselineTag}" is not a stable vX.Y.Z tag` }
  }
  if (!SHA.test(head)) {
    return { kind: 'malformed', reason: `Release-Head "${head}" is not a commit SHA` }
  }
  if (subject !== `release: ${version}`) {
    return {
      kind: 'malformed',
      reason: `the automated release subject "${subject}" does not match "release: ${version}"`,
    }
  }
  return {
    kind: 'automated',
    trailers: {
      version,
      baselineTag,
      head,
      ...(occurrence === undefined ? {} : { occurrence }),
      ...(excludedIssues === undefined ? {} : { excludedIssues }),
    },
  }
}

function nextPatchOrMinor(previous: string): string[] {
  const match = VERSION.exec(previous)
  if (match === null) return []
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return [
    `${String(major)}.${String(minor)}.${String(patch + 1)}`,
    `${String(major)}.${String(minor + 1)}.0`,
  ]
}

export interface ReleaseGitCommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type ReleaseGitCommand = (
  command: string,
  args: readonly string[],
) => ReleaseGitCommandResult

export interface BaselineTagState {
  readonly exists: boolean
  readonly ancestor?: boolean
}

/**
 * Resolve the Release-Base tag and check whether its commit is an ancestor of
 * the release head, shared by normal publication and recovery validation.
 */
export function inspectBaselineTag(input: {
  readonly command: ReleaseGitCommand
  readonly baselineTag: string
  readonly descendant: string
}): BaselineTagState {
  const tag = input.command('git', [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/tags/${input.baselineTag}^{commit}`,
  ])
  if (tag.status !== 0) return { exists: false }
  const ancestor = input.command('git', [
    'merge-base',
    '--is-ancestor',
    tag.stdout.trim(),
    input.descendant,
  ])
  return { exists: true, ancestor: ancestor.status === 0 }
}

export type CanonicalCompletedIssuesRead =
  | { readonly ok: true; readonly issues: readonly number[] }
  | { readonly ok: false; readonly reason: string }

/**
 * Read the canonical completed issue set from the archived proposals added in
 * the Release-Base tag .. Release-Head range, shared by CI publication and
 * recovery.
 */
export function readCanonicalCompletedIssues(input: {
  readonly command: ReleaseGitCommand
  readonly baselineTag: string
  readonly head: string
}): CanonicalCompletedIssuesRead {
  try {
    const changes = archivedChangesFrom(
      (args) => {
        const result = input.command('git', args)
        if (result.status !== 0) {
          const detail =
            (result.stderr || result.stdout).trim().split('\n')[0]?.trim().slice(0, 300) ?? ''
          throw new Error(`git ${args[0] ?? 'command'} failed${detail === '' ? '' : `: ${detail}`}`)
        }
        return result.stdout
      },
      input.baselineTag,
      input.head,
    )
    return { ok: true, issues: planFromChanges(changes).map((entry) => entry.issue) }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

export interface AutomatedCommitValidationInput {
  readonly trailers: ReleaseTrailers
  readonly message: string
  readonly version: string
  readonly parentVersion: string
  readonly baselineTagExists: boolean
  /** Whether the baseline tag's commit is an ancestor of Release-Head. */
  readonly baselineAncestor?: boolean
  readonly soleParent: boolean
  readonly parentCommit?: string
  readonly notesContent?: string | null
  readonly repository?: string
  /** Canonical completed issues of the Release-Base..Release-Head archived proposals. */
  readonly completedIssues: readonly number[]
}

/**
 * Validate an automated release commit against the repository facts. Returns
 * every problem; an empty list accepts the commit.
 */
export function validateAutomatedReleaseCommit(input: AutomatedCommitValidationInput): string[] {
  const problems: string[] = []
  const { trailers } = input
  if (!VERSION.test(input.version)) {
    problems.push(`the repository version "${input.version}" is not a stable X.Y.Z version`)
  }
  if (trailers.version !== input.version) {
    problems.push(
      `Backlog-Release ${trailers.version} does not match the repository version ${input.version}`,
    )
  }
  if (input.message.split(/\r?\n/u)[0]?.trim() !== `release: ${trailers.version}`) {
    problems.push('the release subject does not name the automated version')
  }
  const expectedBaseline = `v${input.parentVersion}`
  if (input.parentVersion === '' || !VERSION.test(input.parentVersion)) {
    problems.push('the parent commit carries no stable release version')
  } else if (trailers.baselineTag !== expectedBaseline) {
    problems.push(
      `Release-Base ${trailers.baselineTag} does not match the parent version ${expectedBaseline}`,
    )
  }
  if (!input.baselineTagExists) {
    problems.push(`Release-Base tag ${trailers.baselineTag} does not exist`)
  } else if (input.baselineAncestor === false) {
    problems.push(
      `Release-Base tag ${trailers.baselineTag} does not point into the history of Release-Head ${trailers.head}`,
    )
  }
  if (!input.soleParent) {
    problems.push('the automated release commit is not a single-parent commit')
  }
  if (input.parentCommit === undefined || input.parentCommit !== trailers.head) {
    problems.push(
      `the release commit parent ${input.parentCommit ?? '(none)'} does not match Release-Head ${trailers.head}`,
    )
  }
  if (VERSION.test(input.parentVersion) && VERSION.test(trailers.version)) {
    const allowed = nextPatchOrMinor(input.parentVersion)
    if (!allowed.includes(trailers.version)) {
      problems.push(
        `the automated release version ${trailers.version} is not the next patch or minor after ${input.parentVersion}`,
      )
    }
  }
  const excluded = trailers.excludedIssues ?? []
  for (const issue of excluded) {
    if (!input.completedIssues.includes(issue)) {
      problems.push(
        `Release-Excluded-Issues names #${String(issue)} which is not a completed issue of the release window`,
      )
    }
  }
  const excludedSet = new Set(excluded)
  const expectedIssues = input.completedIssues.filter((issue) => !excludedSet.has(issue))
  const notes = input.notesContent
  if (notes === undefined || notes === null) {
    problems.push(
      `the tracked release notes file docs/release-notes/v${trailers.version}.md is missing`,
    )
  } else if (notes.trim() === '') {
    problems.push('the tracked release notes file is empty')
  } else {
    const repository = input.repository?.trim()
    for (const problem of validateReleaseNotesDocument(notes, {
      version: trailers.version,
      baselineTag: trailers.baselineTag,
      head: trailers.head,
      ...(repository === undefined || repository === '' ? {} : { repository }),
      issues: expectedIssues,
    })) {
      problems.push(problem)
    }
  }
  return problems
}
