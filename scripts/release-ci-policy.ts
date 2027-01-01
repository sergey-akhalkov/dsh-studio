import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { valid } from 'semver'
import { releaseChannel } from './lib/release-channel.ts'

/** Choose the CI validation route before resolving the DSH matrix or starting validation. */

const SHA = /^[0-9a-f]{40}$/u

export interface CommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type Command = (command: string, args: readonly string[]) => CommandResult

export interface PolicyOptions {
  readonly eventName?: string
  readonly ref?: string
  readonly resumeSha?: string
  readonly command?: Command
}

export interface PolicyResult {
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

/** Classify the checked-out event and produce the validate policy. */
export function classifyReleaseCiPolicy(options: PolicyOptions = {}): PolicyResult {
  const command = options.command ?? defaultCommand
  const eventName = options.eventName ?? process.env.GITHUB_EVENT_NAME ?? ''
  const ref = options.ref ?? process.env.GITHUB_REF ?? ''
  const resumeSha = (options.resumeSha ?? process.env.RESUME_SHA ?? '').trim()
  const mode = (validationMode: 'skip' | 'full' | 'affected', reason: string): PolicyResult => ({
    code: 0,
    outputs: { validation_mode: validationMode },
    errors: [],
    reason,
  })
  const fail = (message: string): PolicyResult => ({ code: 1, outputs: {}, errors: [message] })
  try {
    let sha: string
    if (eventName === 'push') {
      if (ref !== 'refs/heads/main') {
        return mode('affected', 'a non-main push runs affected-module validation')
      }
      const head = command('git', ['rev-parse', 'HEAD'])
      if (head.status !== 0) {
        return fail(`the pushed commit could not be read: ${detailOf(head)}`)
      }
      sha = head.stdout.trim()
      if (!SHA.test(sha)) return fail('the pushed commit is not a 40-character SHA')
    } else if (eventName === 'workflow_dispatch') {
      if (resumeSha === '') {
        return mode('affected', 'a manual validation dispatch runs affected-module validation')
      }
      if (!SHA.test(resumeSha)) {
        return fail('resume_sha must be the full 40-character release commit SHA')
      }
      sha = resumeSha
    } else {
      return mode('affected', 'pull requests and other events run affected-module validation')
    }
    const exists = command('git', ['cat-file', '-e', `${sha}^{commit}`])
    if (exists.status !== 0) {
      return fail(`the candidate release commit ${sha} is not in the checkout: ${detailOf(exists)}`)
    }
    const manifest = command('git', ['show', `${sha}:packages/setup/package.json`])
    if (manifest.status !== 0) {
      return fail(`the setup manifest could not be read: ${detailOf(manifest)}`)
    }
    const version = parseVersion(manifest.stdout)
    if (version === undefined || valid(version) === null) {
      return fail('the setup manifest carries no valid semver version')
    }
    const parents = command('git', ['rev-list', '--parents', '-n', '1', sha])
    if (parents.status !== 0) {
      return fail(`the candidate release parents could not be read: ${detailOf(parents)}`)
    }
    const parent = parents.stdout.trim().split(/\s+/u)[1]
    let previousVersion = ''
    if (parent !== undefined) {
      const previous = command('git', ['show', `${parent}:packages/setup/package.json`])
      if (previous.status !== 0) {
        return fail(`the parent setup manifest could not be read: ${detailOf(previous)}`)
      }
      const parsed = parseVersion(previous.stdout)
      if (parsed === undefined || valid(parsed) === null) {
        return fail('the parent setup manifest carries no valid semver version')
      }
      previousVersion = parsed
    }
    if (version === previousVersion) {
      return mode('affected', 'the commit does not change the shared version')
    }
    const channel = releaseChannel(version)
    if (eventName === 'push') {
      if (channel === 'alpha' || channel === 'rc') {
        return mode('skip', `${channel} release ${version} skips validation`)
      }
      if (channel === 'stable') {
        return mode('full', `stable release ${version} runs full validation`)
      }
      return mode('affected', `release ${version} is not a publishable channel`)
    }
    if (channel === 'stable') {
      return mode('full', `stable recovery ${version} runs full validation`)
    }
    return mode('affected', `recovery of ${channel} release ${version} is not supported`)
  } catch (error) {
    return fail(
      `the release CI policy could not be classified: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export interface MainOptions extends PolicyOptions {
  readonly out?: (line: string) => void
  readonly errorOut?: (line: string) => void
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  let eventName = options.eventName
  let ref = options.ref
  let resumeSha = options.resumeSha
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = argv[index + 1] ?? ''
    if (arg === '--event') eventName = value
    else if (arg === '--ref') ref = value
    else if (arg === '--resume-sha') resumeSha = value
    else {
      const errorOut = options.errorOut ?? console.error
      errorOut(`release-ci-policy: unknown argument: ${arg}`)
      return 1
    }
    index += 1
  }
  const result = classifyReleaseCiPolicy({ ...options, eventName, ref, resumeSha })
  if (result.code !== 0) {
    for (const error of result.errors) (options.errorOut ?? console.error)(error)
    return result.code
  }
  for (const [key, value] of Object.entries(result.outputs))
    (options.out ?? console.log)(`${key}=${value}`)
  if (result.reason !== undefined) (options.errorOut ?? console.error)(result.reason)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
