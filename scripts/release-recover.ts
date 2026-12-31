import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { releaseChannel } from './lib/release-channel.ts'
import { confirmedCloseoutCompletion } from './lib/release-closeout.ts'
import {
  inspectBaselineTag,
  isAutomatedSender,
  parseReleaseCommitMessage,
  readCanonicalCompletedIssues,
  validateAutomatedReleaseCommit,
} from './lib/release-commit.ts'

/**
 * Verified recovery entry for a partially published release.
 *
 * The workflow dispatches one explicit stage (`release`, `close-issues`, or
 * `publish`) with the original release SHA. This script validates that SHA's
 * commit metadata and version transition, the expected tag target, the GitHub
 * Release state, and (for closeout) the issue states. It never moves a tag and
 * never authorizes a different SHA or version.
 */

const SHA = /^[0-9a-f]{40}$/u
const VERSION = /^\d+\.\d+\.\d+$/u
const STAGES = ['release', 'close-issues', 'publish'] as const
export type RecoverStage = (typeof STAGES)[number]

export interface CommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type Command = (command: string, args: readonly string[]) => CommandResult

export interface RecoverOptions {
  readonly root?: string
  readonly command?: Command
  readonly sha: string
  readonly stage: string
  readonly repository?: string
  readonly automatedSender?: boolean
}

export interface RecoverResult {
  readonly code: number
  readonly outputs: Readonly<Record<string, string>>
  readonly errors: readonly string[]
  readonly reason?: string
}

const defaultCommand: Command = (command, args) => {
  const result = spawnSync(command, [...args], { encoding: 'utf8' })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function detailOf(result: CommandResult): string {
  return (result.stderr || result.stdout).trim().split('\n')[0]?.trim().slice(0, 300) ?? ''
}

function parseVersion(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as { version?: unknown }).version === 'string'
    ) {
      return (parsed as { version: string }).version
    }
  } catch {
    return undefined
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface ConfirmedSender {
  readonly ok: boolean
  readonly automated?: boolean
  readonly reason?: string
}

/** Classify the sender of the original push for the selected SHA from GitHub's run evidence. */
function confirmedPushSender(command: Command, repository: string, sha: string): ConfirmedSender {
  if (repository === '') {
    return {
      ok: false,
      reason: 'the original push sender cannot be confirmed without GITHUB_REPOSITORY',
    }
  }
  const result = command('gh', [
    'api',
    `repos/${repository}/actions/runs?head_sha=${sha}&event=push&per_page=100`,
  ])
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `the original push runs for ${sha} could not be read: ${detailOf(result)}`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    return { ok: false, reason: `the original push runs for ${sha} returned unreadable JSON` }
  }
  if (
    !isRecord(parsed) ||
    !Array.isArray(parsed.workflow_runs) ||
    (typeof parsed.total_count === 'number' && parsed.total_count > parsed.workflow_runs.length)
  ) {
    return {
      ok: false,
      reason: `the original push runs for ${sha} did not return a complete list`,
    }
  }
  const actors = new Set<string>()
  for (const run of parsed.workflow_runs) {
    if (!isRecord(run) || run.head_sha !== sha || run.event !== 'push') continue
    const actor = isRecord(run.actor) && typeof run.actor.login === 'string' ? run.actor.login : ''
    if (actor === '') {
      return { ok: false, reason: `an original push run for ${sha} carries no readable actor` }
    }
    actors.add(actor)
  }
  if (actors.size === 0) {
    return { ok: false, reason: `no original push run confirms the sender of ${sha}` }
  }
  const kinds = new Set([...actors].map((actor) => isAutomatedSender(actor)))
  if (kinds.size !== 1) {
    return {
      ok: false,
      reason: `the original push runs for ${sha} disagree on whether the sender is automated`,
    }
  }
  return { ok: true, automated: kinds.has(true) }
}

/** Validate one explicit recovery stage for the original release commit. */
export function recoverRelease(options: RecoverOptions): RecoverResult {
  const command = options.command ?? defaultCommand
  const repository = options.repository ?? process.env['GITHUB_REPOSITORY']?.trim() ?? ''
  const fail = (message: string): RecoverResult => ({ code: 1, outputs: {}, errors: [message] })
  const sha = options.sha.trim()
  if (!SHA.test(sha)) return fail('resume_sha must be the full 40-character release commit SHA')
  if (!(STAGES as readonly string[]).includes(options.stage)) {
    return fail(`resume_stage must be one of ${STAGES.join(', ')}`)
  }
  const stage = options.stage as RecoverStage
  try {
    const exists = command('git', ['cat-file', '-e', `${sha}^{commit}`])
    if (exists.status !== 0) return fail(`the resume commit ${sha} is not in the checkout`)
    const onMain = command('git', ['merge-base', '--is-ancestor', sha, 'origin/main'])
    if (onMain.status !== 0) {
      return fail(`the resume commit ${sha} is not on the origin/main history`)
    }
    const message = command('git', ['show', '-s', '--format=%B', sha])
    if (message.status !== 0) {
      return fail(`the resume commit message could not be read: ${detailOf(message)}`)
    }
    const parents = command('git', ['rev-list', '--parents', '-n', '1', sha])
    if (parents.status !== 0) {
      return fail(`the resume commit parents could not be read: ${detailOf(parents)}`)
    }
    const ids = parents.stdout
      .trim()
      .split(/\s+/u)
      .filter((value) => value !== '')
    if (ids.length < 1 || ids[0] !== sha) return fail('the resume commit parent list is malformed')
    const parent = ids.length > 1 ? ids[1] : undefined
    const soleParent = ids.length === 2
    const setup = command('git', ['show', `${sha}:packages/setup/package.json`])
    if (setup.status !== 0) {
      return fail(`the resume setup manifest could not be read: ${detailOf(setup)}`)
    }
    const version = parseVersion(setup.stdout)
    if (version === undefined || !VERSION.test(version)) {
      return fail('the resume commit carries no stable X.Y.Z version')
    }
    const rootManifest = command('git', ['show', `${sha}:package.json`])
    if (rootManifest.status === 0) {
      const rootVersion = parseVersion(rootManifest.stdout)
      if (rootVersion !== undefined && rootVersion !== version) {
        return fail(`the root version ${rootVersion} and setup version ${version} disagree`)
      }
    }
    let previousVersion = ''
    if (parent !== undefined) {
      const previous = command('git', ['show', `${parent}:packages/setup/package.json`])
      if (previous.status !== 0) {
        return fail(`the parent setup manifest could not be read: ${detailOf(previous)}`)
      }
      previousVersion = parseVersion(previous.stdout) ?? ''
    }
    const automatedSender = options.automatedSender
    const versionChanged = previousVersion === '' || previousVersion !== version
    const asAutomated = parseReleaseCommitMessage(message.stdout, { automatedSender: true })
    const asManual = parseReleaseCommitMessage(message.stdout, { automatedSender: false })
    let confirmedSender = automatedSender
    if (
      confirmedSender === undefined &&
      asAutomated.kind !== 'automated' &&
      asManual.kind === 'manual' &&
      (versionChanged || asAutomated.kind === 'malformed')
    ) {
      const confirmed = confirmedPushSender(command, repository, sha)
      if (!confirmed.ok) return fail(confirmed.reason ?? 'the original push sender is unknown')
      confirmedSender = confirmed.automated
    }
    if (versionChanged && confirmedSender === true) {
      const classifiedForSender = parseReleaseCommitMessage(message.stdout, {
        automatedSender: true,
      })
      if (classifiedForSender.kind !== 'automated') {
        return fail(
          'an automated sender changed the release version without valid automated release metadata; the automated release commit is malformed or missing',
        )
      }
    }
    const classified = parseReleaseCommitMessage(message.stdout, {
      automatedSender: confirmedSender === true,
    })
    if (classified.kind === 'malformed') {
      return fail(`the resume commit is a malformed automated release: ${classified.reason}`)
    }
    let automated = false
    let baselineTag = ''
    let releaseHead = ''
    if (classified.kind === 'automated') {
      automated = true
      const { trailers } = classified
      if (trailers.version !== version) {
        return fail(
          `Backlog-Release ${trailers.version} does not match the repository version ${version}`,
        )
      }
      const baseline = inspectBaselineTag({
        command,
        baselineTag: trailers.baselineTag,
        descendant: parent ?? sha,
      })
      const completed = readCanonicalCompletedIssues({
        command,
        baselineTag: trailers.baselineTag,
        head: trailers.head,
      })
      if (!completed.ok) {
        return fail(
          `the completed issues of Release-Base..Release-Head could not be read: ${completed.reason}`,
        )
      }
      const notes = command('git', ['show', `${sha}:release-notes/v${version}.md`])
      const problems = validateAutomatedReleaseCommit({
        trailers,
        message: message.stdout,
        version,
        parentVersion: previousVersion,
        baselineTagExists: baseline.exists,
        ...(baseline.ancestor === undefined ? {} : { baselineAncestor: baseline.ancestor }),
        soleParent,
        ...(parent === undefined ? {} : { parentCommit: parent }),
        notesContent: notes.status === 0 ? notes.stdout : undefined,
        ...(repository === '' ? {} : { repository }),
        completedIssues: completed.issues,
      })
      if (problems.length > 0) {
        return fail(`the resume commit is not a valid automated release: ${problems.join('; ')}`)
      }
      baselineTag = trailers.baselineTag
      releaseHead = trailers.head
    } else if (!versionChanged) {
      return fail('the resume commit does not change the shared version')
    } else {
      const previousTag = command('git', ['describe', '--tags', '--abbrev=0', `${sha}^`])
      baselineTag = previousTag.status === 0 ? previousTag.stdout.trim() : ''
    }
    const tagName = `v${version}`
    const tag = command('git', [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/tags/${tagName}^{commit}`,
    ])
    const tagTarget = tag.status === 0 ? tag.stdout.trim() : undefined
    const releaseView = command('gh', ['release', 'view', tagName, '--json', 'tagName,isDraft,url'])
    let releaseExists = false
    let releaseDraft = false
    let releaseUrl: string | undefined
    if (releaseView.status === 0) {
      try {
        const parsed = JSON.parse(releaseView.stdout) as unknown
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          typeof (parsed as { tagName?: unknown }).tagName === 'string' &&
          typeof (parsed as { isDraft?: unknown }).isDraft === 'boolean'
        ) {
          if ((parsed as { tagName: string }).tagName !== tagName) {
            return fail(
              `the GitHub Release view returned tag ${(parsed as { tagName: string }).tagName} instead of ${tagName}`,
            )
          }
          releaseDraft = (parsed as { isDraft: boolean }).isDraft
          releaseExists = !releaseDraft
          if (typeof (parsed as { url?: unknown }).url === 'string') {
            releaseUrl = (parsed as { url: string }).url
          }
        } else {
          return fail(`the GitHub Release ${tagName} returned an unreadable view`)
        }
      } catch {
        return fail(`the GitHub Release ${tagName} returned unreadable JSON`)
      }
    } else if (!/not found|no release|404/iu.test(`${releaseView.stderr}\n${releaseView.stdout}`)) {
      return fail(`the GitHub Release ${tagName} could not be read: ${detailOf(releaseView)}`)
    }
    const outputs: Record<string, string> = {
      automated: automated ? 'true' : 'false',
      ...(automated ? { baseline_tag: baselineTag, release_head: releaseHead } : {}),
      version,
      channel: releaseChannel(version),
      previous_version: previousVersion,
      release_sha: sha,
      resume_stage: stage,
      resume: 'true',
      publish: 'false',
    }
    if (stage === 'release') {
      if (tagTarget === undefined) {
        return fail(
          `the expected tag ${tagName} does not exist; release recovery never creates or relocates a tag`,
        )
      }
      if (tagTarget !== sha) {
        return fail(
          `the tag ${tagName} points to ${tagTarget}, not the verified release commit ${sha}; the tag is not moved`,
        )
      }
      if (releaseExists) {
        return fail(
          `the GitHub Release ${tagName} already exists${releaseUrl === undefined ? '' : ` at ${releaseUrl}`}; only close-issues may resume`,
        )
      }
      return {
        code: 0,
        outputs,
        errors: [],
        reason: `the tag ${tagName} already points to the verified release commit; resume only the release stage`,
      }
    }
    if (stage === 'close-issues') {
      if (tagTarget !== sha) {
        return fail(
          `the tag ${tagName} does not point to the verified release commit ${sha}; closeout recovery refuses`,
        )
      }
      if (!releaseExists) {
        return fail(
          `the GitHub Release ${tagName} is missing${releaseDraft ? ' (an unpublished draft)' : ''}; closeout cannot run before publication completes`,
        )
      }
      const completion = confirmedCloseoutCompletion({ command, repository, sha })
      if (!completion.ok) {
        return fail(
          `the closeout completion for ${sha} could not be confirmed: ${completion.reason}`,
        )
      }
      if (completion.completed) {
        return {
          code: 0,
          outputs: { ...outputs, closeout_issues: '', closeout_completed: 'true' },
          errors: [],
          reason: `the release exists and its closeout already completed for ${sha}; recovery is a verified no-op`,
        }
      }
      const issues = new Set<number>()
      if (baselineTag !== '') {
        const completed = readCanonicalCompletedIssues({
          command,
          baselineTag,
          head: automated && releaseHead !== '' ? releaseHead : sha,
        })
        if (!completed.ok) {
          return fail(
            `the archived proposals of the release window could not be read: ${completed.reason}`,
          )
        }
        for (const issue of completed.issues) issues.add(issue)
      }
      const outstanding: number[] = []
      for (const issue of [...issues].sort((left, right) => left - right)) {
        const viewed = command('gh', [
          'issue',
          'view',
          String(issue),
          '--json',
          'number,state,labels',
        ])
        if (viewed.status !== 0) {
          return fail(
            `the issue #${String(issue)} state could not be read for closeout recovery: ${detailOf(viewed)}`,
          )
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(viewed.stdout)
        } catch {
          return fail(`the issue #${String(issue)} state is unreadable JSON`)
        }
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          Array.isArray(parsed) ||
          typeof (parsed as { state?: unknown }).state !== 'string' ||
          !Array.isArray((parsed as { labels?: unknown }).labels)
        ) {
          return fail(`the issue #${String(issue)} state is malformed`)
        }
        const state = (parsed as { state: string }).state
        const labels = (parsed as { labels: unknown[] }).labels
        const names = labels.flatMap((label) =>
          typeof label === 'object' &&
          label !== null &&
          !Array.isArray(label) &&
          typeof (label as { name?: unknown }).name === 'string'
            ? [(label as { name: string }).name]
            : [],
        )
        if (state !== 'CLOSED' && !names.some((name) => name === 'wontfix' || name === 'invalid')) {
          outstanding.push(issue)
        }
      }
      return {
        code: 0,
        outputs: {
          ...outputs,
          closeout_issues: outstanding.join(','),
          closeout_completed: 'false',
        },
        errors: [],
        reason:
          outstanding.length === 0
            ? 'the release exists and no eligible issue remains open; closeout rerun is a verified no-op'
            : `the release exists and ${String(outstanding.length)} eligible issue(s) remain for closeout`,
      }
    }
    if (releaseExists) {
      return fail(
        `the GitHub Release ${tagName} already exists${releaseUrl === undefined ? '' : ` at ${releaseUrl}`}; publish recovery is unnecessary`,
      )
    }
    if (tagTarget !== undefined && tagTarget !== sha) {
      return fail(
        `the tag ${tagName} points to ${tagTarget}, not the verified release commit ${sha}; the tag is not moved`,
      )
    }
    return {
      code: 0,
      outputs: { ...outputs, publish: 'true' },
      errors: [],
      reason: 'the release commit is verified and the publication stage may resume',
    }
  } catch (error) {
    return fail(
      `the recovery validation failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function parseArgs(argv: readonly string[]): { sha?: string; stage?: string; error?: string } {
  const result: { sha?: string; stage?: string; error?: string } = {}
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--sha' || flag === '--stage') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '') {
        return { error: `${flag} needs a value` }
      }
      if (flag === '--sha') result.sha = value.trim()
      else result.stage = value.trim()
      index += 1
      continue
    }
    return { error: `unknown argument: ${String(flag)}` }
  }
  return result
}

export interface MainOptions {
  readonly root?: string
  readonly command?: Command
  readonly out?: (line: string) => void
  readonly errorOut?: (line: string) => void
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  const out = options.out ?? console.log
  const errorOut = options.errorOut ?? console.error
  const parsed = parseArgs(argv)
  if (parsed.error !== undefined) {
    errorOut(parsed.error)
    return 1
  }
  const sha = parsed.sha ?? process.env['RESUME_SHA'] ?? ''
  const stage = parsed.stage ?? process.env['RESUME_STAGE'] ?? ''
  const result = recoverRelease({
    sha,
    stage,
    ...(options.root === undefined ? {} : { root: options.root }),
    ...(options.command === undefined ? {} : { command: options.command }),
  })
  if (result.code !== 0) {
    for (const error of result.errors) errorOut(error)
    return result.code
  }
  for (const [key, value] of Object.entries(result.outputs)) out(`${key}=${value}`)
  if (result.reason !== undefined) errorOut(result.reason)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
