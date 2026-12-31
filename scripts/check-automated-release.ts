import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { valid as validSemver } from 'semver'
import { releaseChannel } from './lib/release-channel.ts'
import {
  inspectBaselineTag,
  isAutomatedSender,
  parseReleaseCommitMessage,
  readCanonicalCompletedIssues,
  validateAutomatedReleaseCommit,
} from './lib/release-commit.ts'

/**
 * CI gate classification of the pushed commit.
 *
 * A valid automated release commit publishes its version with its tracked
 * notes; a malformed automated commit fails; a manual commit publishes only
 * when it changes the shared version relative to its parent and no tag for
 * that version exists. A subsequent ordinary push carrying an already
 * released version never claims the pending release.
 */

const SHA = /^[0-9a-f]{40}$/u

export interface CommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type Command = (command: string, args: readonly string[]) => CommandResult

export interface CheckOptions {
  readonly root?: string
  readonly command?: Command
  readonly repository?: string
  /** Whether the workflow actor is an automation identity rather than the owner. */
  readonly automatedSender?: boolean
}

export interface CheckOutput {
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

/** Classify the checked-out commit and produce the workflow gate outputs. */
export function checkAutomatedRelease(options: CheckOptions = {}): CheckOutput {
  const command = options.command ?? defaultCommand
  const repository = options.repository ?? process.env['GITHUB_REPOSITORY']?.trim() ?? ''
  const automatedSender = options.automatedSender ?? isAutomatedSender(process.env['GITHUB_ACTOR'])
  const fail = (message: string): CheckOutput => ({ code: 1, outputs: {}, errors: [message] })
  try {
    const head = command('git', ['rev-parse', 'HEAD'])
    if (head.status !== 0)
      return fail(`the checked-out commit could not be read: ${detailOf(head)}`)
    const sha = head.stdout.trim()
    if (!SHA.test(sha)) return fail('the checked-out commit is not a 40-character SHA')
    const message = command('git', ['show', '-s', '--format=%B', sha])
    if (message.status !== 0) {
      return fail(`the pushed commit message could not be read: ${detailOf(message)}`)
    }
    const parents = command('git', ['rev-list', '--parents', '-n', '1', sha])
    if (parents.status !== 0) {
      return fail(`the pushed commit parents could not be read: ${detailOf(parents)}`)
    }
    const ids = parents.stdout
      .trim()
      .split(/\s+/u)
      .filter((value) => value !== '')
    if (ids.length < 1 || ids[0] !== sha) return fail('the pushed commit parent list is malformed')
    const parent = ids.length > 1 ? ids[1] : undefined
    const soleParent = ids.length === 2
    const setupVersion = command('git', ['show', `${sha}:packages/setup/package.json`])
    if (setupVersion.status !== 0) {
      return fail(`the pushed setup manifest could not be read: ${detailOf(setupVersion)}`)
    }
    const version = parseVersion(setupVersion.stdout)
    if (version === undefined || validSemver(version) === null) {
      return fail('the pushed setup manifest carries no valid semver version')
    }
    const rootManifest = command('git', ['show', `${sha}:package.json`])
    if (rootManifest.status === 0) {
      const rootVersion = parseVersion(rootManifest.stdout)
      if (rootVersion !== undefined && rootVersion !== version) {
        return fail(`the root version ${rootVersion} and the setup version ${version} disagree`)
      }
    }
    let previousVersion = ''
    if (parent !== undefined) {
      const previousManifest = command('git', ['show', `${parent}:packages/setup/package.json`])
      if (previousManifest.status !== 0) {
        return fail(`the parent setup manifest could not be read: ${detailOf(previousManifest)}`)
      }
      const parsed = parseVersion(previousManifest.stdout)
      previousVersion = parsed ?? ''
    }
    const changed = previousVersion === '' || previousVersion !== version
    if (changed && automatedSender) {
      const classifiedForSender = parseReleaseCommitMessage(message.stdout, {
        automatedSender: true,
      })
      if (classifiedForSender.kind !== 'automated') {
        return fail(
          'an automated sender changed the release version without valid automated release metadata; the automated release commit is malformed or missing',
        )
      }
    }
    const classified = parseReleaseCommitMessage(message.stdout, { automatedSender })
    if (classified.kind === 'malformed') {
      return fail(`the pushed automated release commit is malformed: ${classified.reason}`)
    }
    if (classified.kind === 'automated') {
      const { trailers } = classified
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
      const notes = command('git', ['show', `${sha}:release-notes/v${trailers.version}.md`])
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
        return fail(`the automated release commit is invalid: ${problems.join('; ')}`)
      }
      const tag = command('git', [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/tags/v${trailers.version}^{commit}`,
      ])
      let publish = true
      let reason = 'the automated release commit is valid and its tag is new'
      if (tag.status === 0) {
        const target = tag.stdout.trim()
        if (target !== sha) {
          return fail(
            `the release tag v${trailers.version} points to ${target}, not the validated automated release commit ${sha}`,
          )
        }
        publish = false
        reason =
          'the release tag already points to this commit; publication is left to the verified recovery stage'
      }
      return {
        code: 0,
        outputs: {
          automated: 'true',
          baseline_tag: trailers.baselineTag,
          release_head: trailers.head,
          version: trailers.version,
          channel: releaseChannel(version),
          previous_version: previousVersion,
          release_sha: sha,
          publish: publish ? 'true' : 'false',
        },
        errors: [],
        reason,
      }
    }
    const tag = command('git', [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/tags/v${version}^{commit}`,
    ])
    if (!changed) {
      return {
        code: 0,
        outputs: {
          automated: 'false',
          version,
          channel: releaseChannel(version),
          previous_version: previousVersion,
          release_sha: sha,
          publish: 'false',
        },
        errors: [],
        reason: 'the pushed commit does not change the shared version; validation only',
      }
    }
    if (tag.status === 0) {
      const target = tag.stdout.trim()
      if (target !== sha) {
        return fail(
          `the release tag v${version} points to ${target}, not the version-changing commit ${sha}`,
        )
      }
      return {
        code: 0,
        outputs: {
          automated: 'false',
          version,
          channel: releaseChannel(version),
          previous_version: previousVersion,
          release_sha: sha,
          publish: 'false',
        },
        errors: [],
        reason: 'the release tag already exists on this commit; validation only',
      }
    }
    const channel = releaseChannel(version)
    if (channel !== 'alpha' && channel !== 'rc' && channel !== 'stable') {
      return fail(`the release version ${version} is not an alpha, rc or stable release channel`)
    }
    return {
      code: 0,
      outputs: {
        automated: 'false',
        version,
        channel,
        previous_version: previousVersion,
        release_sha: sha,
        publish: 'true',
      },
      errors: [],
      reason: 'the manual commit changes the shared version and its tag is new',
    }
  } catch (error) {
    return fail(`the release commit check failed: ${messageOf(error)}`)
  }
}

export interface MainOptions extends CheckOptions {
  readonly out?: (line: string) => void
  readonly errorOut?: (line: string) => void
}

export function main(_argv: readonly string[], options: MainOptions = {}): number {
  const out = options.out ?? console.log
  const errorOut = options.errorOut ?? console.error
  const result = checkAutomatedRelease(options)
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
