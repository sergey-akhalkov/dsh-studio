import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  type CommandResult,
  type CommandRunner,
  defaultCommandRunner,
} from '../src/host/command.ts'
import {
  compareCloseoutPreview,
  parseCloseoutPreview,
  releaseCommitMessage,
  stageAndCommitRelease,
} from '../src/host/release-commit.ts'

const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const TREE = 'c3'.repeat(20)
const NOTES = 'docs/release-notes/v1.2.4.md'
const PROJECT_ROOT = join(fileURLToPath(new URL('..', import.meta.url)), '..', '..')
const IDENTITY = { appLogin: 'dsh-agent[bot]', appAccountId: 4242 } as const
const IDENTITY_LINE =
  'dsh-agent[bot]\u001f4242+dsh-agent[bot]@users.noreply.github.com\u001fdsh-agent[bot]\u001f4242+dsh-agent[bot]@users.noreply.github.com\n'

interface Call {
  readonly command: string
  readonly args: readonly string[]
  readonly env?: NodeJS.ProcessEnv
}

class Stub implements CommandRunner {
  readonly calls: Call[] = []
  constructor(private readonly handle: (args: readonly string[]) => CommandResult) {}
  run(
    command: string,
    args: readonly string[],
    options?: { readonly env?: NodeJS.ProcessEnv },
  ): Promise<CommandResult> {
    this.calls.push({
      command,
      args: [...args],
      ...(options?.env === undefined ? {} : { env: options.env }),
    })
    return Promise.resolve(this.handle(args))
  }
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'failed'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

function statusOf(entries: ReadonlyArray<readonly [string, string]>): string {
  return entries.map(([status, path]) => `${status} ${path}\u0000`).join('')
}

const PREPARED: ReadonlyArray<readonly [string, string]> = [
  [' M', 'package.json'],
  [' M', 'pnpm-lock.yaml'],
  [' M', 'packages/plugin-x/package.json'],
  [' M', 'packages/setup/package.json'],
  ['??', NOTES],
]

const STAGED: ReadonlyArray<readonly [string, string]> = [
  ['M ', 'package.json'],
  ['M ', 'pnpm-lock.yaml'],
  ['M ', 'packages/plugin-x/package.json'],
  ['M ', 'packages/setup/package.json'],
  ['A ', NOTES],
]

interface CommitScenario {
  readonly prepared?: string
  readonly staged?: string
  readonly drift?: CommandResult
  readonly check?: CommandResult
  readonly parent?: string
  readonly tree?: string
  readonly commitResult?: CommandResult
  readonly checkoutHead?: string
  readonly identityLine?: string
  readonly readBackFailure?: boolean
  readonly parentFailure?: boolean
  readonly treeFailure?: boolean
}

async function stageFixture(input: CommitScenario = {}) {
  let headReads = 0
  const recorded: Call[] = []
  const stub = new Stub((args) => {
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      recorded.push({ command: 'git', args: [...args] })
      headReads += 1
      if (headReads === 1) return ok(`${input.checkoutHead ?? HEAD}\n`)
      if (input.readBackFailure === true) return failed('head read failed')
      return ok(`${COMMIT}\n`)
    }
    if (args[0] === 'status') {
      recorded.push({ command: 'git', args: [...args] })
      return ok(
        recorded.filter((call) => call.args[0] === 'status').length === 1
          ? (input.prepared ?? statusOf(PREPARED))
          : (input.staged ?? statusOf(STAGED)),
      )
    }
    recorded.push({ command: 'git', args: [...args] })
    if (args[0] === 'add') return ok()
    if (args[0] === 'diff' && args[1] === '--exit-code') return input.drift ?? ok()
    if (args[0] === 'diff' && args[1] === '--cached') return input.check ?? ok()
    if (args[0] === 'write-tree') return ok(`${TREE}\n`)
    if (args[0] === 'commit') return input.commitResult ?? ok()
    if (args[0] === 'show' && args[1] === '-s') return ok(input.identityLine ?? IDENTITY_LINE)
    if (args[0] === 'reset') return ok()
    if (args[0] === 'rev-list') {
      return input.parentFailure === true
        ? failed('parent read failed')
        : ok(input.parent ?? `${COMMIT} ${HEAD}\n`)
    }
    if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`)
      return input.treeFailure === true ? failed('tree read failed') : ok(`${input.tree ?? TREE}\n`)
    return failed(`unexpected git ${args.join(' ')}`)
  })
  return { git: stub, calls: recorded }
}

describe('release commit message and closeout preview', () => {
  it('creates the exact three trailers', () => {
    expect(releaseCommitMessage({ version: '1.2.4', baselineTag: 'v1.2.3', head: HEAD })).toBe(
      `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\n`,
    )
  })

  it('records the daily occurrence trailer on the release commit', async () => {
    expect(
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: HEAD,
        occurrence: '2026-12-14',
      }),
    ).toBe(
      `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`,
    )
    const { git, calls } = await stageFixture()
    await stageAndCommitRelease({
      root: '/automation',
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      occurrence: '2026-12-14',
    })
    const commit = calls.find((call) => call.args[0] === 'commit')
    expect(commit?.args).toContain(
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: HEAD,
        occurrence: '2026-12-14',
      }),
    )
  })

  it('records pinned excluded issues in the release commit trailer', async () => {
    expect(
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: HEAD,
        occurrence: '2026-12-14',
        excludedIssues: [9, 7, 7],
      }),
    ).toBe(
      `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\nRelease-Excluded-Issues: 7, 9\n`,
    )
    expect(() =>
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: HEAD,
        excludedIssues: [0],
      }),
    ).toThrow(/excluded issue/u)
    const { git, calls } = await stageFixture()
    await stageAndCommitRelease({
      root: '/automation',
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      occurrence: '2026-12-14',
      excludedIssues: [8],
    })
    const commit = calls.find((call) => call.args[0] === 'commit')
    expect(commit?.args).toContain(
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: HEAD,
        occurrence: '2026-12-14',
        excludedIssues: [8],
      }),
    )
  })

  it('parses and compares the issue-close dry-run JSON with the canonical set', () => {
    expect(parseCloseoutPreview('[{"issue":8},{"issue":7}]')).toEqual({ ok: true, issues: [7, 8] })
    expect(parseCloseoutPreview('not json')).toMatchObject({ ok: false })
    expect(parseCloseoutPreview('{}')).toMatchObject({ ok: false })
    expect(parseCloseoutPreview('[{"issue":0}]')).toMatchObject({ ok: false })
    expect(compareCloseoutPreview('[{"issue":7}]', [7])).toEqual({ ok: true, issues: [7] })
    const mismatch = compareCloseoutPreview('[{"issue":7}]', [7, 8])
    expect(mismatch.ok).toBe(false)
    expect(mismatch.reason).toContain('[7, 8]')
  })
})

describe('guarded release commit', () => {
  it('stages only the approved outputs by path and binds sole parent and tree', async () => {
    const { git, calls } = await stageFixture()
    const result = await stageAndCommitRelease({
      root: '/automation',
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(result).toEqual({ ok: true, commit: COMMIT, tree: TREE })
    const add = calls.find((call) => call.args[0] === 'add')
    expect(add?.args.slice(0, 2)).toEqual(['add', '--'])
    expect(add?.args).not.toContain('-A')
    expect(add?.args).toEqual([
      'add',
      '--',
      NOTES,
      'package.json',
      'packages/plugin-x/package.json',
      'packages/setup/package.json',
      'pnpm-lock.yaml',
    ])
    const commit = calls.find((call) => call.args[0] === 'commit')
    expect(commit?.args).toEqual([
      'commit',
      '-m',
      releaseCommitMessage({ version: '1.2.4', baselineTag: 'v1.2.3', head: HEAD }),
    ])
  })

  it('refuses already-staged index changes before the first git add', async () => {
    const { git, calls } = await stageFixture({
      prepared: statusOf([
        [' M', 'package.json'],
        ['MM', 'pnpm-lock.yaml'],
        [' M', 'packages/plugin-x/package.json'],
        [' M', 'packages/setup/package.json'],
        ['??', NOTES],
      ]),
    })
    const result = await stageAndCommitRelease({
      root: '/automation',
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain('already carries staged changes')
    expect(calls.some((call) => call.args[0] === 'add' || call.args[0] === 'commit')).toBe(false)
  })

  it('refuses MM state before staging and preserves the foreign staged lockfile', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-release-commit-'))
    try {
      const git = (...args: string[]): string => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
        if (result.status !== 0) {
          throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
        }
        return result.stdout.trim()
      }
      git('init', '-q', '-b', 'main')
      git('config', 'user.email', 'fixture@example.com')
      git('config', 'user.name', 'fixture')
      const manifest = (version: string, name: string) =>
        `${JSON.stringify({ name, version }, null, 2)}\n`
      await mkdir(join(root, 'packages', 'plugin-x'), { recursive: true })
      await mkdir(join(root, 'packages', 'setup'), { recursive: true })
      await mkdir(join(root, 'docs', 'release-notes'), { recursive: true })
      await writeFile(join(root, 'package.json'), manifest('1.2.3', 'fixture'), 'utf8')
      await writeFile(
        join(root, 'packages', 'plugin-x', 'package.json'),
        manifest('1.2.3', '@dsh-studio/plugin-x'),
        'utf8',
      )
      await writeFile(
        join(root, 'packages', 'setup', 'package.json'),
        manifest('1.2.3', 'setup'),
        'utf8',
      )
      await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8')
      git('add', '-A')
      git('commit', '-q', '-m', 'chore: seed')
      const head = git('rev-parse', 'HEAD')
      await writeFile(join(root, 'package.json'), manifest('1.2.4', 'fixture'), 'utf8')
      await writeFile(join(root, 'docs', 'release-notes', 'v1.2.4.md'), '# Notes\n', 'utf8')
      const ownLockfile = "lockfileVersion: '9.0'\n# version transform\n"
      const foreignLockfile = "lockfileVersion: '9.0'\n# foreign staged edit\n"
      await writeFile(join(root, 'pnpm-lock.yaml'), foreignLockfile, 'utf8')
      git('add', 'pnpm-lock.yaml')
      await writeFile(join(root, 'pnpm-lock.yaml'), ownLockfile, 'utf8')
      expect(git('status', '--porcelain')).toContain('MM pnpm-lock.yaml')
      const result = await stageAndCommitRelease({
        root,
        git: defaultCommandRunner,
        appIdentity: IDENTITY,
        head,
        version: '1.2.4',
        baselineTag: 'v1.2.3',
      })
      expect(result.ok).toBe(false)
      expect(result.ok ? '' : result.reason).toContain('already carries staged changes')
      expect(git('rev-parse', 'HEAD')).toBe(head)
      expect(git('show', ':pnpm-lock.yaml')).toBe(foreignLockfile.trim())
      expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(ownLockfile)
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }
  })

  it('refuses an unexpected staged, unstaged, or untracked file without committing', async () => {
    const { git, calls } = await stageFixture({
      staged: statusOf([...STAGED, ['??', '.dsh/backlog.json']]),
    })
    const result = await stageAndCommitRelease({
      root: '/automation',
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toMatch(/unexpected or unstaged/u)
    expect(calls.some((call) => call.args[0] === 'commit')).toBe(false)
  })

  it('refuses remaining tracked drift and whitespace errors before commit', async () => {
    const drift = await stageFixture({ drift: failed() })
    const drifted = await stageAndCommitRelease({
      root: '/automation',
      git: drift.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(drifted.ok).toBe(false)
    expect(drifted.ok ? '' : drifted.reason).toMatch(/differs from the staged release tree/u)
    expect(drift.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    const check = await stageFixture({ check: failed() })
    const bad = await stageAndCommitRelease({
      root: '/automation',
      git: check.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(bad.ok).toBe(false)
    expect(bad.ok ? '' : bad.reason).toMatch(/whitespace/u)
    expect(check.calls.some((call) => call.args[0] === 'commit')).toBe(false)
  })

  it('rejects a plugin-hindsight declaration-source derivative before staging', async () => {
    const bogus = 'packages/plugin-hindsight/lib/hindsight.d.js'
    const { git, calls } = await stageFixture({
      prepared: statusOf([...PREPARED, ['??', bogus]]),
    })
    const result = await stageAndCommitRelease({
      root: PROJECT_ROOT,
      git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '7.10.1',
      baselineTag: 'v7.10.0',
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain(bogus)
    expect(calls.some((call) => call.args[0] === 'add' || call.args[0] === 'commit')).toBe(false)
  })

  it('rejects an output outside the approved set, a checkout at another head, and a bad parent/tree', async () => {
    const unexpected = await stageFixture({
      prepared: statusOf([...PREPARED, [' M', 'docs/releasing.md']]),
    })
    const outside = await stageAndCommitRelease({
      root: '/automation',
      git: unexpected.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(outside.ok).toBe(false)
    expect(outside.ok ? '' : outside.reason).toContain('outside the approved release output set')
    const moved = await stageFixture({ checkoutHead: COMMIT })
    const wrongHead = await stageAndCommitRelease({
      root: '/automation',
      git: moved.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(wrongHead.ok).toBe(false)
    expect(wrongHead.ok ? '' : wrongHead.reason).toContain('planned release head')
    const badParent = await stageFixture({ parent: `${COMMIT} ${COMMIT}\n` })
    const parent = await stageAndCommitRelease({
      root: '/automation',
      git: badParent.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(parent.ok).toBe(false)
    expect(parent.ok ? '' : parent.reason).toContain('sole child')
    const otherTree = 'd4'.repeat(20)
    const badTree = await stageFixture({ tree: otherTree })
    const tree = await stageAndCommitRelease({
      root: '/automation',
      git: badTree.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(tree.ok).toBe(false)
    expect(tree.ok ? '' : tree.reason).toContain('differs from the validated tree')
  })

  it('creates no commit when git commit fails', async () => {
    const failedCommit = await stageFixture({ commitResult: failed('nothing staged') })
    const result = await stageAndCommitRelease({
      root: '/automation',
      git: failedCommit.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain('could not be created')
  })

  it('refuses a prepared tree whose required notes disappeared or whose staged tree changed', async () => {
    const missingNotes = await stageFixture({
      prepared: statusOf(PREPARED.filter(([, path]) => path !== NOTES)),
    })
    const missing = await stageAndCommitRelease({
      root: '/automation',
      git: missingNotes.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(missing.ok).toBe(false)
    expect(missing.ok ? '' : missing.reason).toContain('missing the required release file')
    expect(missingNotes.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    const changed = await stageFixture()
    const mismatch = await stageAndCommitRelease({
      root: '/automation',
      git: changed.git,
      appIdentity: IDENTITY,
      expectedTree: 'f6'.repeat(20),
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.ok ? '' : mismatch.reason).toContain('differs from the validated tree')
    expect(changed.calls.some((call) => call.args[0] === 'commit')).toBe(false)
  })

  it('uses the confirmed GitHub App identity for both author and committer', async () => {
    const fixture = await stageFixture()
    const result = await stageAndCommitRelease({
      root: '/automation',
      git: fixture.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(result.ok).toBe(true)
    const commit = fixture.git.calls.find((call) => call.args[0] === 'commit')
    expect(commit?.env).toMatchObject({
      GIT_AUTHOR_NAME: 'dsh-agent[bot]',
      GIT_AUTHOR_EMAIL: '4242+dsh-agent[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'dsh-agent[bot]',
      GIT_COMMITTER_EMAIL: '4242+dsh-agent[bot]@users.noreply.github.com',
    })
    const wrongIdentity = await stageFixture({
      identityLine: 'Owner\u001fowner@example.org\u001fOwner\u001fowner@example.org\n',
    })
    const refused = await stageAndCommitRelease({
      root: '/automation',
      git: wrongIdentity.git,
      appIdentity: IDENTITY,
      head: HEAD,
      version: '1.2.4',
      baselineTag: 'v1.2.3',
    })
    expect(refused.ok).toBe(false)
    expect(refused.ok ? '' : refused.reason).toContain('identity could not be confirmed')
  })

  it('reports every post-commit verification failure as a created commit for lock-owned rollback', async () => {
    const cases: ReadonlyArray<{
      readonly scenario: CommitScenario
      readonly postCommit: { readonly commit?: string }
    }> = [
      { scenario: { readBackFailure: true }, postCommit: {} },
      { scenario: { parentFailure: true }, postCommit: { commit: COMMIT } },
      { scenario: { treeFailure: true }, postCommit: { commit: COMMIT } },
      {
        scenario: {
          identityLine: 'Owner\u001fowner@example.org\u001fOwner\u001fowner@example.org\n',
        },
        postCommit: { commit: COMMIT },
      },
    ]
    for (const { scenario, postCommit } of cases) {
      const fixture = await stageFixture(scenario)
      const result = await stageAndCommitRelease({
        root: '/automation',
        git: fixture.git,
        appIdentity: IDENTITY,
        head: HEAD,
        version: '1.2.4',
        baselineTag: 'v1.2.3',
      })
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('expected a failed post-commit result')
      expect(result.postCommit).toEqual(postCommit)
      expect(fixture.git.calls.some((call) => call.args[0] === 'reset')).toBe(false)
    }
  })
})
