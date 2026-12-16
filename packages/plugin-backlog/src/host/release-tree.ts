import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CommandRunner } from './command.js'
import { releaseNotesPath } from './release-notes.js'

/**
 * The prepared release tree: one checkout at the planned head, one shared
 * version across every package, the tracked release notes, and nothing else.
 *
 * Preparation runs `release:prepare` on the pinned automation checkout, then
 * accepts only the approved output set. A file outside that set, a deleted
 * output, or an inconsistent package version refuses the tree, so the caller
 * never commits a surprise.
 */

const VERSION = /^\d+\.\d+\.\d+$/u
const SHA = /^[0-9a-f]{40}$/u

/** The files a version release may change: manifests, generated bundles, and the notes. */
const APPROVED_OUTPUTS = [
  /^package\.json$/u,
  /^pnpm-lock\.yaml$/u,
  /^packages\/[^/]+\/package\.json$/u,
  /^packages\/[^/]+\/cordis\.patch\.yml$/u,
  /^packages\/[^/]+\/lib\/.+$/u,
  /^packages\/setup\/node_modules\/.+$/u,
]

export interface ReleasePreparationInput {
  readonly root: string
  readonly git: CommandRunner
  readonly runner: CommandRunner
  /** The planned remote head; preparation refuses any other checkout state. */
  readonly head: string
  readonly version: string
  /** The notes text the Host rendered from verified evidence. */
  readonly notes: string
  readonly signal?: AbortSignal
}

export interface PreparedReleaseTree {
  readonly ok: boolean
  readonly reason?: string
  readonly version: string
  readonly head: string
  readonly notesPath: string
  readonly notesFile: string
  readonly unexpected: readonly string[]
}

/** One `git status --porcelain -z` entry. */
export interface ReleaseOutputEntry {
  readonly status: string
  readonly path: string
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

/** Parse a null-terminated status list, keeping the new path of a rename. */
export function parseStatus(text: string): ReleaseOutputEntry[] {
  const tokens = text.split('\u0000')
  const entries: ReleaseOutputEntry[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.length < 4 || token[2] !== ' ') continue
    const status = token.slice(0, 2)
    entries.push({ status, path: token.slice(3).replaceAll('\\', '/') })
    // A rename or copy token is followed by its original path.
    if (status.startsWith('R') || status.startsWith('C')) index += 1
  }
  return entries
}

/** Whether one changed path belongs to the approved release output set. */
export function approvedReleaseOutputs(version: string): (path: string) => boolean {
  const notes = releaseNotesPath(version)
  return (path) => path === notes || APPROVED_OUTPUTS.some((pattern) => pattern.test(path))
}

/** Every path the prepared tree may not contain, with the change it would carry. */
export function releaseOutputProblems(
  entries: readonly ReleaseOutputEntry[],
  version: string,
): string[] {
  const approved = approvedReleaseOutputs(version)
  const problems: string[] = []
  for (const entry of entries) {
    const change = entry.status.trim()
    if (!approved(entry.path)) {
      problems.push(`${entry.path} (${change}) is outside the approved release output set`)
      continue
    }
    if (entry.status.includes('D') || entry.status.includes('R')) {
      problems.push(`${entry.path} (${change}) would remove a release output`)
    }
  }
  return problems
}

interface PackageVersion {
  readonly path: string
  readonly version: string | undefined
}

/** Every package manifest of the checkout, with the version it carries. */
async function packageVersions(root: string): Promise<PackageVersion[]> {
  const files = ['package.json']
  const listed = await readdir(join(root, 'packages'), { withFileTypes: true }).catch(() => [])
  for (const entry of listed) {
    if (!entry.isDirectory()) continue
    const path = `packages/${entry.name}/package.json`
    if (existsSync(join(root, path))) files.push(path)
  }
  const versions: PackageVersion[] = []
  for (const path of files) {
    try {
      const parsed = JSON.parse(await readFile(join(root, path), 'utf8')) as unknown
      const version =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as { version?: unknown }).version
          : undefined
      versions.push({ path, version: typeof version === 'string' ? version : undefined })
    } catch {
      versions.push({ path, version: undefined })
    }
  }
  return versions
}

function failed(
  input: ReleasePreparationInput,
  notesPath: string,
  reason: string,
  unexpected: readonly string[] = [],
): PreparedReleaseTree {
  return {
    ok: false,
    reason,
    version: input.version,
    head: input.head,
    notesPath,
    notesFile: notesPath === '' ? '' : join(input.root, notesPath),
    unexpected,
  }
}

/**
 * Prepare the release tree on the pinned automation checkout.
 *
 * The caller holds the checkout lock: this function mutates HEAD's working
 * tree, never the owner's checkout.
 */
export async function prepareReleaseTree(
  input: ReleasePreparationInput,
): Promise<PreparedReleaseTree> {
  const version = input.version.trim()
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  if (!VERSION.test(version)) {
    return failed(input, '', `"${version}" is not a stable X.Y.Z version`)
  }
  const notesPath = releaseNotesPath(version)
  if (input.notes.trim() === '') {
    return failed(input, notesPath, 'the release notes are empty')
  }
  if (!SHA.test(input.head)) {
    return failed(input, notesPath, `"${input.head}" is not a commit`)
  }
  const head = await input.git.run('git', ['rev-parse', 'HEAD'], options)
  if (head.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the checkout head could not be read: ${firstLine(head.stderr)}`,
    )
  }
  if (head.stdout.trim() !== input.head) {
    return failed(
      input,
      notesPath,
      `the checkout is at ${head.stdout.trim()}, not the planned release head ${input.head}; fetch and replan`,
    )
  }
  const clean = await input.git.run('git', ['status', '--porcelain'], options)
  if (clean.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the checkout status could not be read: ${firstLine(clean.stderr)}`,
    )
  }
  if (clean.stdout.trim() !== '') {
    return failed(
      input,
      notesPath,
      'the automation checkout has uncommitted changes; release preparation needs a clean checkout',
    )
  }

  const prepared = await input.runner.run(
    process.execPath,
    [join(input.root, 'scripts', 'release-prepare.ts'), '--version', version],
    options,
  )
  if (prepared.exitCode !== 0) {
    return failed(input, notesPath, `release:prepare failed: ${firstLine(prepared.stderr)}`)
  }
  const notesFile = join(input.root, notesPath)
  try {
    await mkdir(dirname(notesFile), { recursive: true })
    await writeFile(
      notesFile,
      input.notes.endsWith('\n') ? input.notes : `${input.notes}\n`,
      'utf8',
    )
  } catch (error) {
    return failed(
      input,
      notesPath,
      `the release notes could not be written: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const mismatched = (await packageVersions(input.root)).filter(
    (entry) => entry.version !== version,
  )
  if (mismatched.length > 0) {
    return failed(
      input,
      notesPath,
      `the release version is not consistent: ${mismatched
        .map((entry) => `${entry.path} is ${entry.version ?? 'unreadable'}`)
        .join(', ')}`,
    )
  }

  const status = await input.git.run('git', ['status', '--porcelain', '-z'], options)
  if (status.exitCode !== 0) {
    return failed(
      input,
      notesPath,
      `the prepared tree could not be inspected: ${firstLine(status.stderr)}`,
    )
  }
  const entries = parseStatus(status.stdout)
  const problems = releaseOutputProblems(entries, version)
  if (problems.length > 0) {
    const approved = approvedReleaseOutputs(version)
    return failed(
      input,
      notesPath,
      `the prepared tree carries unexpected changes: ${problems.join('; ')}`,
      entries.filter((entry) => !approved(entry.path)).map((entry) => entry.path),
    )
  }
  if (!entries.some((entry) => entry.path === 'package.json')) {
    return failed(input, notesPath, 'release:prepare changed no package version')
  }
  if (!entries.some((entry) => entry.path === notesPath)) {
    return failed(input, notesPath, 'the prepared tree does not carry its release notes file')
  }
  return {
    ok: true,
    version,
    head: input.head,
    notesPath,
    notesFile,
    unexpected: [],
  }
}
