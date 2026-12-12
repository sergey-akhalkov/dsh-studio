import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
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
 * Reuse a Git checkout at the configured path, or clone the main checkout into
 * it. Only the clone reads the main checkout; its working tree and index are
 * never written.
 */
export async function provisionAutomationCheckout(input: ProvisionInput): Promise<ProvisionResult> {
  // The main checkout is never the automation checkout: the jobs write HEAD,
  // the index, and `.dsh` state there, and the owner's tree must stay untouched.
  if (resolve(input.checkoutPath) === resolve(input.mainRoot)) {
    throw new Error(
      'backlog: the automation checkout must be a separate directory from the main checkout; set another "checkout" value in .dsh/backlog.json',
    )
  }
  if (existsSync(input.checkoutPath)) {
    if (await isGitCheckout(input.git, input.checkoutPath, input.signal)) {
      return { path: input.checkoutPath, created: false }
    }
    throw new Error(
      `backlog: the automation checkout path is occupied but is not a Git checkout; move that directory or set another "checkout" value in .dsh/backlog.json`,
    )
  }
  await mkdir(dirname(input.checkoutPath), { recursive: true })
  const clone = await input.git.run(
    'git',
    ['clone', '--no-hardlinks', '--quiet', input.mainRoot, input.checkoutPath],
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
  return { path: input.checkoutPath, created: true }
}
