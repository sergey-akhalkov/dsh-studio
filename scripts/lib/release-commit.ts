/**
 * Automated release commit message and trailer metadata.
 *
 * The Host creates release commits with exactly three trailers naming the
 * version, the previous stable baseline tag, and the planned head (the sole
 * parent). CI and the recovery script parse only the commit message; a commit
 * that looks automated but is malformed, or that lacks its tracked notes,
 * refuses publication instead of falling back to generated notes.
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
}

export type ReleaseCommitClassification =
  | { readonly kind: 'manual' }
  | { readonly kind: 'automated'; readonly trailers: ReleaseTrailers }
  | { readonly kind: 'malformed'; readonly reason: string }

/** The exact release commit message with its three trailers. */
export function releaseCommitMessage(input: {
  readonly version: string
  readonly baselineTag: string
  readonly head: string
  readonly occurrence?: string
}): string {
  if (input.occurrence !== undefined && !isOccurrence(input.occurrence)) {
    throw new Error(`Backlog-Occurrence "${input.occurrence}" is not a YYYY-MM-DD date`)
  }
  const occurrence =
    input.occurrence === undefined ? '' : `Backlog-Occurrence: ${input.occurrence}\n`
  return `release: ${input.version}\n\nBacklog-Release: ${input.version}\nRelease-Base: ${input.baselineTag}\nRelease-Head: ${input.head}\n${occurrence}`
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
  }
  for (const raw of lines) {
    const line = raw.trim()
    const match = /^(Backlog-Release|Release-Base|Release-Head|Backlog-Occurrence):(.*)$/u.exec(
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
}

function comparisonSection(text: string): string | undefined {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((line) => line.trim() === '## Comparison')
  if (start === -1) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    const level = /^(#{1,6})\s+/u.exec(line)?.[1]?.length ?? 0
    if (level !== 0 && level <= 2) break
    body.push(line)
  }
  return body.join('\n')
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
  const notes = input.notesContent
  if (notes === undefined || notes === null) {
    problems.push(
      `the tracked release notes file docs/release-notes/v${trailers.version}.md is missing`,
    )
  } else if (notes.trim() === '') {
    problems.push('the tracked release notes file is empty')
  } else {
    if (!notes.split(/\r?\n/u).includes(`# dsh-studio ${trailers.version}`)) {
      problems.push('the tracked release notes do not name the release version')
    }
    const comparison = comparisonSection(notes)
    if (comparison === undefined) {
      problems.push('the tracked release notes omit the comparison section')
    } else {
      const label = `${trailers.baselineTag}...${trailers.head.slice(0, 12)}`
      const repository = input.repository?.trim()
      const full = [...comparison.matchAll(/\[([^\]\r\n]+)\]\((https:\/\/[^)\s]+)\)/gu)].some(
        (match) => {
          if (match[1] !== label) return false
          const url = match[2] ?? ''
          const prefix = 'https://github.com/'
          if (!url.startsWith(prefix)) return false
          const parts = url.slice(prefix.length).split('/')
          if (parts.length !== 4 || parts[2] !== 'compare') return false
          const owner = parts[0] ?? ''
          const name = parts[1] ?? ''
          if (owner === '' || name === '') return false
          if (repository !== undefined && repository !== '' && `${owner}/${name}` !== repository) {
            return false
          }
          return parts[3] === `${trailers.baselineTag}...${trailers.head}`
        },
      )
      if (!full) {
        problems.push(
          `the tracked release notes do not carry the full comparison link for ${trailers.baselineTag}...${trailers.head}`,
        )
      }
    }
    if (notes.includes('<!--')) {
      problems.push('the tracked release notes carry an HTML comment')
    }
  }
  return problems
}
