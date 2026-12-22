import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A real repository with an intermediate stable-looking tag (`v6.1.1`) that
 * has no published stable GitHub Release, shared by the planner, preparation
 * precompute, and closeout regression tests.
 */

export const BOUNDARY_ISSUE = 9
export const BOUNDARY_CHANGE = 'fix-9'
export const BOUNDARY_BASELINE_TAG = 'v6.1.0'
export const BOUNDARY_INTERMEDIATE_TAG = 'v6.1.1'
export const BOUNDARY_RELEASE_TAG = 'v6.2.0'
export const BOUNDARY_RELEASE_VERSION = '6.2.0'

export interface BoundaryRelease {
  readonly tag_name: string
  readonly draft: boolean
  readonly prerelease: boolean
  readonly published_at: string
}

export interface ReleaseBoundaryFixture {
  readonly root: string
  /** The planned head: a feat commit with the shared version returned to 6.1.0. */
  readonly head: string
  readonly releaseCommit: string
  readonly baselineTag: string
  readonly intermediateTag: string
  readonly releaseTag: string
  readonly issue: number
  readonly change: string
  readonly directory: string
  readonly releases: readonly BoundaryRelease[]
  readonly cleanup: () => Promise<void>
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
  }
  return result.stdout.trim()
}

async function writeManifest(root: string, path: string, version: string): Promise<void> {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(
    join(root, path),
    `${JSON.stringify({ name: path === 'package.json' ? 'fixture' : 'setup', version }, null, 2)}\n`,
    'utf8',
  )
}

export async function createReleaseBoundaryFixture(): Promise<ReleaseBoundaryFixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-boundary-'))
  const cleanup = async (): Promise<void> => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
  try {
    git(root, ['init', '-q'])
    git(root, ['config', 'user.email', 'fixture@example.com'])
    git(root, ['config', 'user.name', 'fixture'])
    await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
    await writeManifest(root, 'package.json', BOUNDARY_BASELINE_TAG.slice(1))
    await writeManifest(root, 'packages/setup/package.json', BOUNDARY_BASELINE_TAG.slice(1))
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'chore: seed release baseline'])
    git(root, ['tag', BOUNDARY_BASELINE_TAG])
    const directory = `openspec/changes/archive/2026-11-20-${BOUNDARY_CHANGE}`
    const changeDir = join(root, 'openspec/changes/archive', `2026-11-20-${BOUNDARY_CHANGE}`)
    await mkdir(changeDir, { recursive: true })
    await writeFile(
      join(changeDir, 'proposal.md'),
      `# Proposal\n\nFixes #${String(BOUNDARY_ISSUE)}\n`,
      'utf8',
    )
    await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
    await writeFile(join(changeDir, 'tasks.md'), '# Tasks\n', 'utf8')
    await writeManifest(root, 'package.json', BOUNDARY_INTERMEDIATE_TAG.slice(1))
    await writeManifest(root, 'packages/setup/package.json', BOUNDARY_INTERMEDIATE_TAG.slice(1))
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', `chore: prepare ${BOUNDARY_INTERMEDIATE_TAG}`])
    git(root, ['tag', BOUNDARY_INTERMEDIATE_TAG])

    await writeManifest(root, 'package.json', BOUNDARY_BASELINE_TAG.slice(1))
    await writeManifest(root, 'packages/setup/package.json', BOUNDARY_BASELINE_TAG.slice(1))
    await writeFile(join(root, 'README.md'), '# fixture\n\nA new capability.\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'feat: add the next capability'])
    const head = git(root, ['rev-parse', 'HEAD'])
    await writeManifest(root, 'package.json', BOUNDARY_RELEASE_VERSION)
    await writeManifest(root, 'packages/setup/package.json', BOUNDARY_RELEASE_VERSION)
    await mkdir(join(root, 'docs', 'release-notes'), { recursive: true })
    await writeFile(
      join(root, 'docs', 'release-notes', `v${BOUNDARY_RELEASE_VERSION}.md`),
      '# fixture 6.2.0\n\nA minor release.\n',
      'utf8',
    )
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', `release: ${BOUNDARY_RELEASE_VERSION}`])
    const releaseCommit = git(root, ['rev-parse', 'HEAD'])
    git(root, ['tag', BOUNDARY_RELEASE_TAG])
    git(root, ['reset', '--hard', head])

    return {
      root,
      head,
      releaseCommit,
      baselineTag: BOUNDARY_BASELINE_TAG,
      intermediateTag: BOUNDARY_INTERMEDIATE_TAG,
      releaseTag: BOUNDARY_RELEASE_TAG,
      issue: BOUNDARY_ISSUE,
      change: BOUNDARY_CHANGE,
      directory,
      releases: [
        {
          tag_name: BOUNDARY_BASELINE_TAG,
          draft: false,
          prerelease: false,
          published_at: '2026-12-01T00:00:00Z',
        },
        {
          tag_name: BOUNDARY_INTERMEDIATE_TAG,
          draft: false,
          prerelease: true,
          published_at: '2026-12-10T00:00:00Z',
        },
      ],
      cleanup,
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
