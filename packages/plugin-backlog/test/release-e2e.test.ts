import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { releaseCommitMessage } from '../../../scripts/lib/release-commit.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { defaultCommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { releaseMonitorDecision } from '../src/host/release-monitor.ts'
import { publishPreparedRelease } from '../src/host/release-publish.ts'
import {
  initialReleaseState,
  readReleaseState,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { statusRelease } from '../src/host/release-status.ts'
import { writeTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
  }
  return result.stdout.trim()
}

async function writeVersion(root: string, version: string): Promise<void> {
  await mkdir(join(root, 'packages', 'setup'), { recursive: true })
  await writeFile(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(
    join(root, 'packages', 'setup', 'package.json'),
    `${JSON.stringify({ name: 'setup', version }, null, 2)}\n`,
    'utf8',
  )
}

interface RepoFixture {
  readonly root: string
  readonly remote: string
  readonly seed: string
  readonly automation: string
  readonly head: string
  readonly commit: string
  readonly tree: string
  readonly notes: string
}

async function prepareRepository(): Promise<RepoFixture> {
  const root = await tempDir('backlog-release-e2e-')
  const remote = join(root, 'remote.git')
  const seed = join(root, 'seed')
  const automation = join(root, 'automation')
  await mkdir(remote, { recursive: true })
  await mkdir(seed, { recursive: true })
  git(remote, ['init', '--bare', '-q'])
  git(seed, ['init', '-q', '-b', 'main'])
  git(seed, ['config', 'user.email', 'fixture@example.com'])
  git(seed, ['config', 'user.name', 'fixture'])
  await writeVersion(seed, '1.2.3')
  git(seed, ['add', '-A'])
  git(seed, ['commit', '-q', '-m', 'chore: seed release baseline'])
  git(seed, ['tag', 'v1.2.3'])
  git(seed, ['remote', 'add', 'origin', remote])
  git(seed, ['push', '-q', 'origin', 'main', '--tags'])
  git(root, ['clone', '-q', '-b', 'main', remote, automation])
  git(automation, ['config', 'user.email', 'fixture@example.com'])
  git(automation, ['config', 'user.name', 'fixture'])
  const head = git(automation, ['rev-parse', 'HEAD'])
  await writeVersion(automation, '1.2.4')
  const notes = `# dsh-studio 1.2.4\n\nA compatible patch release.\n\n## Completed issues\n\n- [#7](https://github.com/owner/repo/issues/7)\n\n## Comparison\n\n[v1.2.3...${head.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${head})\n`
  await mkdir(join(automation, 'docs', 'release-notes'), { recursive: true })
  await writeFile(join(automation, 'docs', 'release-notes', 'v1.2.4.md'), notes, 'utf8')
  git(automation, ['add', '-A'])
  git(automation, [
    'commit',
    '-q',
    '-m',
    releaseCommitMessage({ version: '1.2.4', baselineTag: 'v1.2.3', head }),
  ])
  const commit = git(automation, ['rev-parse', 'HEAD'])
  const tree = git(automation, ['rev-parse', 'HEAD^{tree}'])
  return { root, remote, seed, automation, head, commit, tree, notes }
}

async function writePreparedState(
  fixture: RepoFixture,
  phase: 'prepared' | 'ci_pending' = 'prepared',
): Promise<void> {
  await writeTaskBinding(fixture.automation, {
    checkout: fixture.automation,
    jobs: { release: 'task-release' },
  })
  await updateReleaseState(fixture.automation, () => ({
    ...initialReleaseState({
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-e2e',
      baseline: { tag: 'v1.2.3', commit: fixture.head, version: '1.2.3' },
      head: fixture.head,
      version: '1.2.4',
      expectedIssues: [7],
      phase: 'prepared',
      now: NOW,
    }),
    preparedCommit: fixture.commit,
    preparedTree: fixture.tree,
    phase,
  }))
}

function enabledConfig(root: string) {
  return parseBacklogConfig(JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }), root)
}

function localRemoteWrapper(remote: string): CommandRunner {
  return {
    run(command, args, options): Promise<CommandResult> {
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return Promise.resolve({
          exitCode: 0,
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        })
      }
      if (command === 'git' && args[0] === 'ls-remote') {
        return defaultCommandRunner.run('git', ['ls-remote', remote, ...args.slice(2)], options)
      }
      if (command === 'git' && args[0] === '-c' && args[2] === 'push') {
        const forwarded = args
          .slice(3)
          .map((arg) => (arg === 'https://github.com/owner/repo.git' ? remote : arg))
        return defaultCommandRunner.run(
          'git',
          ['-c', args[1] ?? 'push.followTags=false', 'push', ...forwarded],
          {
            ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
            ...(options?.env === undefined ? {} : { env: options.env }),
          },
        )
      }
      return defaultCommandRunner.run(command, args, options)
    },
  }
}

interface GhScenario {
  readonly release?: 'present' | 'missing'
  readonly runConclusion?: string
  readonly issues?: Readonly<
    Record<number, { readonly state: string; readonly labels: readonly string[] }>
  >
  readonly incidentIssues?: Array<Record<string, unknown>>
}

function ghStub(input: GhScenario) {
  const calls: Array<{ readonly args: readonly string[] }> = []
  let created: { issue: number; body: string; url: string } | undefined
  let creates = 0
  const gh: CommandRunner = {
    run(command, args) {
      calls.push({ args: [...args] })
      const ok = (stdout: string): Promise<CommandResult> =>
        Promise.resolve({ exitCode: 0, stdout, stderr: '' })
      const fail = (stderr: string): Promise<CommandResult> =>
        Promise.resolve({ exitCode: 1, stdout: '', stderr })
      if (command !== 'gh') return fail('unexpected')
      if (args[0] === 'api') {
        const endpoint = args.at(-1) ?? ''
        if (endpoint.includes('/releases')) {
          return ok(
            JSON.stringify([
              input.release === 'present'
                ? [
                    {
                      tag_name: 'v1.2.4',
                      draft: false,
                      prerelease: false,
                      published_at: '2026-12-14T06:15:00Z',
                    },
                  ]
                : [
                    {
                      tag_name: 'v1.2.3',
                      draft: false,
                      prerelease: false,
                      published_at: '2026-12-01T00:00:00Z',
                    },
                  ],
            ]),
          )
        }
        if (endpoint.includes('/pulls?')) return ok('[[]]')
        if (endpoint.includes('/statuses?')) return ok('[]')
        if ((args[1] ?? '').includes('/actions/workflows/release.yml/runs?')) {
          return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
        }
        return fail(`unexpected gh api ${endpoint}`)
      }
      if (args[0] === 'release' && args[1] === 'view') {
        return input.release === 'present'
          ? ok(
              JSON.stringify({
                tagName: 'v1.2.4',
                url: 'https://github.com/owner/repo/releases/tag/v1.2.4',
                isDraft: false,
              }),
            )
          : fail('release not found')
      }
      if (args[0] === 'run' && args[1] === 'list') {
        if (input.runConclusion === undefined) return ok('[]')
        return ok(
          JSON.stringify([
            {
              databaseId: 1,
              status: 'completed',
              conclusion: input.runConclusion,
              url: 'https://github.com/owner/repo/actions/runs/1',
              name: 'release',
              headSha: args[args.indexOf('--commit') + 1] ?? '',
              event: 'push',
              displayTitle: 'release',
            },
          ]),
        )
      }
      if (args[0] === 'run' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            jobs: [
              {
                name: 'close-issues',
                status: 'completed',
                conclusion: input.runConclusion ?? 'success',
              },
            ],
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const number = Number(args[2])
        if (created?.issue === number) {
          return ok(JSON.stringify({ number, body: created.body, url: created.url }))
        }
        const issue = input.issues?.[number]
        return issue === undefined
          ? fail('missing')
          : ok(
              JSON.stringify({
                number,
                state: issue.state,
                labels: issue.labels.map((name) => ({ name })),
              }),
            )
      }
      if (args[0] === 'issue' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            ...(input.incidentIssues ?? []),
            ...(created === undefined
              ? []
              : [{ number: created.issue, body: created.body, url: created.url }]),
          ]),
        )
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        creates += 1
        const body = args[args.indexOf('--body') + 1] ?? ''
        created = { issue: 55, body, url: 'https://github.com/owner/repo/issues/55' }
        return ok(`${created.url}\n`)
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      return fail(`unexpected gh ${args.join(' ')}`)
    },
  }
  return { gh, calls, creates: () => creates }
}

describe('isolated release pipeline end to end', () => {
  it('publishes one prepared fast-forward commit, its notes, and reconciles to completed closeout', async () => {
    const fixture = await prepareRepository()
    await writePreparedState(fixture)
    const wrapper = localRemoteWrapper(fixture.remote)
    const published = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: enabledConfig(fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW,
    })
    expect(published).toMatchObject({
      ok: true,
      accepted: true,
      phase: 'ci_pending',
      commit: fixture.commit,
    })
    expect(git(fixture.remote, ['rev-parse', 'refs/heads/main'])).toBe(fixture.commit)
    expect(git(fixture.remote, ['rev-list', '--count', 'refs/heads/main'])).toBe('2')
    expect(git(fixture.remote, ['show', `${fixture.commit}:docs/release-notes/v1.2.4.md`])).toBe(
      fixture.notes.trim(),
    )
    expect(git(fixture.remote, ['tag', '--list'])).toBe('v1.2.3')
    expect(JSON.parse(await readFile(join(fixture.seed, 'package.json'), 'utf8')).version).toBe(
      '1.2.3',
    )
    const state = await readReleaseState(fixture.automation)
    expect(state?.phase).toBe('ci_pending')
    expect(state?.preparedCommit).toBe(fixture.commit)
    expect(
      existsSync(
        join(fixture.automation, '.dsh', 'backlog', 'release', 'reports', 'run-e2e-publish.json'),
      ),
    ).toBe(true)
    git(fixture.remote, ['tag', 'v1.2.4', fixture.commit])
    const gh = ghStub({
      release: 'present',
      runConclusion: 'success',
      issues: { 7: { state: 'CLOSED', labels: [] } },
    })
    const completed = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: gh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(completed.phase).toBe('completed')
    expect((await readReleaseState(fixture.automation))?.phase).toBe('completed')
    expect(gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'close')).toBe(
      false,
    )
  })

  it('drops a stale release plan when remote main advances concurrently and never pushes it', async () => {
    const fixture = await prepareRepository()
    await writePreparedState(fixture)
    await writeFile(join(fixture.seed, 'concurrent.txt'), 'main moved\n', 'utf8')
    git(fixture.seed, ['add', '-A'])
    git(fixture.seed, ['commit', '-q', '-m', 'docs: concurrent main update'])
    git(fixture.seed, ['push', '-q', 'origin', 'main'])
    const moved = git(fixture.remote, ['rev-parse', 'refs/heads/main'])
    expect(moved).not.toBe(fixture.head)
    const wrapper = localRemoteWrapper(fixture.remote)
    const rejected = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: enabledConfig(fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW,
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.reason).toContain('new plan is required')
    expect(git(fixture.remote, ['rev-parse', 'refs/heads/main'])).toBe(moved)
    const show = spawnSync(
      'git',
      ['--git-dir', fixture.remote, 'cat-file', '-e', `${fixture.commit}^{commit}`],
      {
        encoding: 'utf8',
      },
    )
    expect(show.status).not.toBe(0)
    const state = await readReleaseState(fixture.automation)
    expect(state?.phase).toBe('failed')
    expect(state?.lastErrorStage).toBe('preflight')
  })

  it('recovers a lost push response and scheduler restart without a second push or release', async () => {
    const fixture = await prepareRepository()
    await writePreparedState(fixture)
    const wrapper = localRemoteWrapper(fixture.remote)
    const first = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: enabledConfig(fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW,
    })
    expect(first.ok).toBe(true)
    // Simulate a crash before the local state recorded the accepted push.
    await updateReleaseState(fixture.automation, (current) =>
      current === undefined ? undefined : { ...current, phase: 'push_pending' },
    )
    const retried = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: enabledConfig(fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW + 30_000,
    })
    expect(retried).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(git(fixture.remote, ['rev-list', '--count', 'refs/heads/main'])).toBe('2')
    // Repeated monitor observation reuses the reconciled phase and creates no incident.
    const state = await readReleaseState(fixture.automation)
    expect(state?.phase).toBe('ci_pending')
    expect(releaseMonitorDecision(state as NonNullable<typeof state>, NOW + 60_000).decision).toBe(
      'observe',
    )
  })

  it('reconciles failed CI, partial tag publication, incomplete closeout, and repeated monitoring', async () => {
    const fixture = await prepareRepository()
    await writePreparedState(fixture, 'ci_pending')
    const failedGh = ghStub({ release: 'missing', runConclusion: 'failure' })
    const failed = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: failedGh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(failed.phase).toBe('failed')
    expect(failed.incident?.status).toBe('created')
    expect(failedGh.creates()).toBe(1)
    // A confirmed tag without its GitHub Release is partial publication: resume the release stage.
    git(fixture.automation, ['push', '-q', 'origin', `${fixture.commit}:refs/heads/main`])
    git(fixture.remote, ['tag', 'v1.2.4', fixture.commit])
    git(fixture.automation, ['fetch', '-q', '--tags', 'origin'])
    await updateReleaseState(fixture.automation, (current) =>
      current === undefined
        ? undefined
        : {
            ...current,
            phase: 'ci_pending',
            escalation: undefined,
            workflowRun: undefined,
            lastErrorStage: undefined,
            lastError: undefined,
          },
    )
    const partialGh = ghStub({ release: 'missing' })
    const partial = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: partialGh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 120_000,
    })
    expect(partial.phase).toBe('ci_pending')
    expect(partial.observation.recoveryStage).toBe('release')
    // Release exists while an issue is open: closing_issues, then completed when it closes.
    await updateReleaseState(fixture.automation, (current) =>
      current === undefined
        ? undefined
        : {
            ...current,
            phase: 'ci_pending',
            escalation: undefined,
            workflowRun: undefined,
            lastErrorStage: undefined,
            lastError: undefined,
          },
    )
    const openGh = ghStub({
      release: 'present',
      issues: { 7: { state: 'OPEN', labels: [] } },
    })
    const closing = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: openGh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 180_000,
    })
    expect(closing.phase).toBe('closing_issues')
    const closedGh = ghStub({
      release: 'present',
      runConclusion: 'success',
      issues: { 7: { state: 'OPEN', labels: ['wontfix'] } },
    })
    const completed = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: closedGh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 240_000,
    })
    expect(completed.phase).toBe('completed')
    expect(
      releaseMonitorDecision(completed.state as NonNullable<typeof completed.state>, NOW + 300_000)
        .decision,
    ).toBe('none')
  })

  it('honours the kill switch before push, keeps history on disable after push, and leaves the owner checkout untouched', async () => {
    const fixture = await prepareRepository()
    await writePreparedState(fixture)
    const wrapper = localRemoteWrapper(fixture.remote)
    const before = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: parseBacklogConfig(undefined, fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW,
    })
    expect(before.ok).toBe(false)
    expect(git(fixture.remote, ['rev-parse', 'refs/heads/main'])).toBe(fixture.head)
    expect(git(fixture.remote, ['rev-list', '--count', 'refs/heads/main'])).toBe('1')
    expect((await readReleaseState(fixture.automation))?.phase).toBe('prepared')
    const pushed = await publishPreparedRelease({
      root: fixture.automation,
      git: wrapper,
      gh: ghStub({ release: 'missing' }).gh,
      token: 'app-token',
      config: enabledConfig(fixture.automation),
      jobId: 'release',
      runId: 'run-e2e',
      now: NOW,
    })
    expect(pushed.ok).toBe(true)
    // Disabling after an accepted push leaves the release observable and history intact.
    git(fixture.remote, ['tag', 'v1.2.4', fixture.commit])
    const statusGh = ghStub({
      release: 'present',
      runConclusion: 'success',
      issues: { 7: { state: 'CLOSED', labels: [] } },
    })
    const observed = await statusRelease({
      root: fixture.automation,
      git: defaultCommandRunner,
      gh: statusGh.gh,
      token: 'app-token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(observed.phase).toBe('completed')
    const history = git(fixture.remote, ['rev-list', '--count', 'refs/heads/main'])
    expect(history).toBe('2')
    expect(JSON.parse(await readFile(join(fixture.seed, 'package.json'), 'utf8')).version).toBe(
      '1.2.3',
    )
    expect(existsSync(join(fixture.seed, '.dsh'))).toBe(false)
    const reports = await readdir(join(fixture.automation, '.dsh', 'backlog', 'release', 'reports'))
    expect(reports.length).toBeGreaterThan(0)
    expect((await readReleaseState(fixture.automation))?.phase).toBe('completed')
  })
})
