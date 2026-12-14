import { existsSync, realpathSync, type Stats } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { CommandRunner } from './command.js'

/**
 * The dedicated automation checkout: one clean clone beside the main checkout,
 * shared by the proposal, implementation, and monitor sessions. It is a plain
 * clone, never a linked worktree, so the worktree sweep never removes it and
 * no checkout the owner works in is touched.
 */

export interface ProvisionInput {
  /** The owner's main checkout that the clone starts from. */
  readonly mainRoot: string
  /** The resolved automation checkout path. */
  readonly checkoutPath: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}

export interface ProvisionResult {
  readonly path: string
  readonly created: boolean
}

/**
 * A path in its canonical spelling when it exists, else the lexical one. Git
 * reports the long name of a 8.3 or junction temp path, so comparing spellings
 * would refuse a checkout that is exactly where it was asked to be. A path that
 * does not exist yet keeps its own name under the canonical spelling of its
 * nearest existing parent, so both sides of a comparison share one form.
 */
function canonicalPath(path: string): string {
  const absolute = resolve(path)
  let current = absolute
  const missing: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return absolute
      missing.push(basename(current))
      current = parent
    }
  }
}

/** Compare two paths the way the platform does. */
export function samePath(left: string, right: string): boolean {
  const a = canonicalPath(left)
  const b = canonicalPath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Whether `child` is `parent` or inside it. */
function inside(parent: string, child: string): boolean {
  const rootPath = canonicalPath(parent)
  const childPath = canonicalPath(child)
  const root = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath
  const path = process.platform === 'win32' ? childPath.toLowerCase() : childPath
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

/** The main checkout is never the automation checkout, nor any directory around it. */
function assertSeparate(mainRoot: string, checkoutPath: string): void {
  if (samePath(mainRoot, checkoutPath)) {
    throw new Error(
      'backlog: the automation checkout must be a separate directory from the main checkout; set another "checkout" value in .dsh/backlog.json',
    )
  }
  if (inside(mainRoot, checkoutPath)) {
    throw new Error(
      'backlog: the automation checkout must not be inside the main checkout; set another "checkout" value in .dsh/backlog.json',
    )
  }
  if (inside(checkoutPath, mainRoot)) {
    throw new Error(
      'backlog: the automation checkout must not contain the main checkout; set another "checkout" value in .dsh/backlog.json',
    )
  }
}

/** A remote URL or local path compared without a trailing `.git` or separators. */
function normalizeRemote(remote: string): string {
  let value = remote
    .trim()
    .replace(/[\\/]+$/u, '')
    .replace(/\.git$/u, '')
  if (/^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('/') || value.startsWith('\\\\')) {
    value =
      process.platform === 'win32'
        ? resolve(value).replaceAll('\\', '/').toLowerCase()
        : resolve(value)
  }
  return value.toLowerCase()
}

/** The GitHub repository remote the main checkout clones from. */
async function remoteOf(git: CommandRunner, root: string, signal?: AbortSignal): Promise<string> {
  const result = await git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  const remote = result.stdout.trim()
  if (result.exitCode !== 0 || remote === '') {
    throw new Error(
      'backlog: the main checkout has no "origin" remote; add the GitHub repository as origin before creating the automation checkout',
    )
  }
  return remote
}

/** The dedicated checkout must carry the repository remote, not the main path. */
async function assertOrigin(input: ProvisionInput, remote: string): Promise<void> {
  const result = await input.git.run('git', ['remote', 'get-url', 'origin'], {
    cwd: input.checkoutPath,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const actual = result.stdout.trim()
  if (result.exitCode !== 0 || actual === '') {
    throw new Error(
      `backlog: the automation checkout "${input.checkoutPath}" has no "origin" remote; remove that directory and run "bootstrap" again`,
    )
  }
  if (normalizeRemote(actual) !== normalizeRemote(remote)) {
    throw new Error(
      `backlog: the automation checkout origin "${actual}" is not the main repository remote "${remote}"; remove that directory and run "bootstrap" again`,
    )
  }
}

async function isGitCheckout(
  git: CommandRunner,
  path: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const result = await git.run('git', ['rev-parse', '--git-dir'], {
    cwd: path,
    ...(signal === undefined ? {} : { signal }),
  })
  return result.exitCode === 0
}

/**
 * Reuse a Git checkout at the configured path, or clone the main checkout's
 * repository remote into it. Only the remote is read; the main checkout's
 * working tree and index are never written.
 */
export async function provisionAutomationCheckout(input: ProvisionInput): Promise<ProvisionResult> {
  assertSeparate(input.mainRoot, input.checkoutPath)
  if (existsSync(input.checkoutPath)) {
    if (!(await isGitCheckout(input.git, input.checkoutPath, input.signal))) {
      throw new Error(
        `backlog: the automation checkout path is occupied but is not a Git checkout; move that directory or set another "checkout" value in .dsh/backlog.json`,
      )
    }
    await assertOrigin(input, await remoteOf(input.git, input.mainRoot, input.signal))
    return { path: input.checkoutPath, created: false }
  }
  const remote = await remoteOf(input.git, input.mainRoot, input.signal)
  await mkdir(dirname(input.checkoutPath), { recursive: true })
  const clone = await input.git.run(
    'git',
    ['clone', '--no-hardlinks', '--quiet', remote, input.checkoutPath],
    { ...(input.signal === undefined ? {} : { signal: input.signal }) },
  )
  if (clone.exitCode !== 0) {
    throw new Error(
      `backlog: the automation checkout could not be created (git exit ${String(clone.exitCode)}): ${clone.stderr.trim().slice(0, 300)}`,
    )
  }
  if (!(await isGitCheckout(input.git, input.checkoutPath, input.signal))) {
    throw new Error('backlog: the automation checkout was created but is not a Git checkout')
  }
  await assertOrigin(input, remote)
  return { path: input.checkoutPath, created: true }
}

/**
 * Validate the configured checkout before bootstrap or sync writes anything:
 * it must be a plain clone root of the repository remote, never the main
 * checkout, a directory inside it, a subdirectory of another checkout, or a
 * linked worktree.
 */
export async function validateAutomationCheckout(input: ProvisionInput): Promise<string> {
  assertSeparate(input.mainRoot, input.checkoutPath)
  if (!existsSync(input.checkoutPath)) {
    throw new Error(
      `backlog: the automation checkout "${input.checkoutPath}" does not exist; run \`backlog_admin\` with action "bootstrap" first`,
    )
  }
  let gitEntry: Stats
  try {
    gitEntry = await stat(join(input.checkoutPath, '.git'))
  } catch {
    throw new Error(
      `backlog: the automation checkout "${input.checkoutPath}" is not the root of a dedicated clone; run \`backlog_admin\` with action "checkout"`,
    )
  }
  if (!gitEntry.isDirectory()) {
    throw new Error(
      `backlog: the automation checkout "${input.checkoutPath}" is a linked worktree, not a dedicated clone; set another "checkout" value in .dsh/backlog.json`,
    )
  }
  const top = await input.git.run('git', ['rev-parse', '--show-toplevel'], {
    cwd: input.checkoutPath,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (top.exitCode !== 0 || !samePath(top.stdout.trim(), input.checkoutPath)) {
    throw new Error(
      `backlog: the automation checkout "${input.checkoutPath}" must be the root of its own clone, not a subdirectory of another checkout; set another "checkout" value in .dsh/backlog.json`,
    )
  }
  await assertOrigin(input, await remoteOf(input.git, input.mainRoot, input.signal))
  return input.checkoutPath
}

/** The branch and revision HEAD names in one checkout. */
export interface CheckoutHead {
  readonly branch: string
  readonly revision: string
}

/**
 * Read the branch and revision HEAD names without writing the checkout. A
 * resumed operation compares both with what it selected, because waiting for
 * the owner released the checkout lock and another session may have moved the
 * shared checkout meanwhile.
 */
export async function readCheckoutHead(input: {
  readonly root: string
  readonly git: CommandRunner
  readonly signal?: AbortSignal
}): Promise<CheckoutHead> {
  const options = {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const branch = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], options)
  if (branch.exitCode !== 0) {
    throw new Error(
      `backlog: cannot read the automation checkout branch (exit ${String(branch.exitCode)}): ${branch.stderr.trim().slice(0, 300)}`,
    )
  }
  const revision = await input.git.run('git', ['rev-parse', 'HEAD'], options)
  if (revision.exitCode !== 0) {
    throw new Error(
      `backlog: cannot read the automation checkout revision (exit ${String(revision.exitCode)}): ${revision.stderr.trim().slice(0, 300)}`,
    )
  }
  return { branch: branch.stdout.trim(), revision: revision.stdout.trim() }
}
