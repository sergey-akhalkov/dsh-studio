import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlan, type Command, type CommandResult, main } from '../close-issues.ts'
import {
  archivedChanges,
  describePlan,
  parseFixes,
  planFromChanges,
} from '../lib/release-window.ts'
import { createReleaseBoundaryFixture } from './release-boundary-fixture.ts'

const SHA = 'd4'.repeat(20)

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-close-issues-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function ok(stdout: string): CommandResult {
  return { status: 0, stdout, stderr: '' }
}

function isRecoveryHistoryApi(args: readonly string[]): boolean {
  return args[0] === 'api' && (args[1] ?? '').includes('/actions/workflows/release.yml/runs?')
}

function isStatusesApi(args: readonly string[]): boolean {
  return args[0] === 'api' && (args[1] ?? '').includes('/statuses?')
}

function recoveryHistoryApi(
  args: readonly string[],
  runs: readonly unknown[],
  totalCount = runs.length,
): CommandResult {
  const endpoint = args[1] ?? ''
  const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
  const page = Number(query.get('page') ?? '1')
  const perPage = Number(query.get('per_page') ?? '100')
  return ok(
    JSON.stringify({
      total_count: totalCount,
      workflow_runs: runs.slice((page - 1) * perPage, page * perPage),
    }),
  )
}

function statusesApi(args: readonly string[], statuses: readonly unknown[] = []): CommandResult {
  const endpoint = args[1] ?? ''
  const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
  const page = Number(query.get('page') ?? '1')
  const perPage = Number(query.get('per_page') ?? '100')
  return ok(JSON.stringify(statuses.slice((page - 1) * perPage, page * perPage)))
}

function emptyRecoveryHistoryApi(): CommandResult {
  return recoveryHistoryApi([], [], 0)
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
  }
  return result.stdout
}

async function gitRepo(): Promise<string> {
  const root = await tempRoot()
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'fixture@example.com'])
  git(root, ['config', 'user.name', 'fixture'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'base'])
  return root
}

async function commitArchive(root: string, directory: string, proposal: string): Promise<void> {
  const dir = join(root, 'openspec', 'changes', 'archive', directory)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'proposal.md'), proposal, 'utf8')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', directory])
}

async function automatedReleaseRepo(): Promise<{ root: string; head: string; later: string }> {
  const root = await gitRepo()
  await commitArchive(root, '2026-11-01-old', '# Proposal\n')
  git(root, ['tag', 'v1.0.0'])
  await commitArchive(root, '2026-11-20-fix-7', '# Proposal\n\nFixes #7\n')
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  git(root, [
    'commit',
    '--allow-empty',
    '-q',
    '-m',
    `release: 2.0.0\n\nBacklog-Release: 2.0.0\nRelease-Base: v1.0.0\nRelease-Head: ${head}\n`,
  ])
  git(root, ['tag', 'v2.0.0'])
  await commitArchive(root, '2026-11-24-later', '# Proposal\n\nFixes #1\n')
  const later = git(root, ['rev-parse', 'HEAD']).trim()
  return { root, head, later }
}
interface FakeIssue {
  state: string
  labels: Array<{ name: string }>
  comments: Array<{ body: string }>
  url: string
}

interface RecoveryCloseoutInput {
  readonly stage: 'publish' | 'release' | 'close-issues'
  readonly issue: FakeIssue
  readonly recoveryConclusion?: string
  readonly recoveryRun?: boolean
  readonly recoveryRuns?: readonly unknown[]
  readonly recoveryTotalCount?: number
  readonly recoveryPageError?: { readonly page: number; readonly result: CommandResult }
  readonly pushRun?: boolean
  readonly pushId?: number
  readonly pushAttempt?: number
  readonly pushConclusion?: string
  readonly statuses?: readonly unknown[]
  readonly jobOutcomes?: Readonly<Record<string, string>>
  readonly jobErrors?: Readonly<Record<string, CommandResult>>
}

function recoveryCloseoutCommand(input: RecoveryCloseoutInput): {
  command: Command
  calls: string[][]
} {
  const calls: string[][] = []
  const command: Command = (name, args) => {
    calls.push([name, ...args])
    if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
    if (name === 'gh' && isStatusesApi(args)) return statusesApi(args, input.statuses ?? [])
    if (name === 'gh' && isRecoveryHistoryApi(args)) {
      const endpoint = args[1] ?? ''
      const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
      const page = Number(query.get('page') ?? '1')
      if (input.recoveryPageError?.page === page) return input.recoveryPageError.result
      const runs =
        input.recoveryRuns ??
        (input.recoveryRun === false
          ? []
          : [
              {
                databaseId: 8,
                status: 'completed',
                conclusion: 'success',
                displayTitle: `release recovery ${SHA} ${input.stage}`,
                event: 'workflow_dispatch',
                headSha: SHA,
                name: 'release',
              },
            ])
      return recoveryHistoryApi(args, runs, input.recoveryTotalCount)
    }
    if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
      return ok(
        JSON.stringify({
          tagName: args[2],
          isDraft: false,
          url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
        }),
      )
    }
    if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
    if (name === 'gh' && args[0] === 'run' && args[1] === 'list') {
      const event = args[args.indexOf('--event') + 1]
      if (event === 'push') {
        if (input.pushRun === false) return ok('[]')
        return ok(
          JSON.stringify([
            {
              databaseId: input.pushId ?? 5,
              attempt: input.pushAttempt ?? 1,
              status: 'completed',
              conclusion: input.pushConclusion ?? 'failure',
              headSha: SHA,
              event: 'push',
              displayTitle: 'release',
              name: 'release',
            },
          ]),
        )
      }
      return ok(
        JSON.stringify(
          input.recoveryRun === false
            ? []
            : [
                {
                  databaseId: 8,
                  status: 'completed',
                  conclusion: 'success',
                  displayTitle: `release recovery ${SHA} ${input.stage}`,
                  event: 'workflow_dispatch',
                  headSha: SHA,
                  name: 'release',
                },
              ],
        ),
      )
    }
    if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
      const attemptAt = args.indexOf('--attempt')
      const attempt = attemptAt === -1 ? '1' : (args[attemptAt + 1] ?? '1')
      const key = `${args[2] ?? ''}:${attempt}`
      const jobError = input.jobErrors?.[key]
      if (jobError !== undefined) return jobError
      const outcome = input.jobOutcomes?.[key]
      const jobs =
        outcome !== undefined
          ? [{ name: 'close-issues', status: 'completed', conclusion: outcome }]
          : key === '5:1'
            ? [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }]
            : key === '5:2'
              ? [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }]
              : [
                  {
                    name: 'close-issues',
                    status: 'completed',
                    conclusion: input.recoveryConclusion ?? 'success',
                  },
                ]
      return ok(JSON.stringify({ jobs }))
    }
    if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
      return ok(JSON.stringify(input.issue))
    }
    if (name === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
      input.issue.comments.push({ body: String(args[4]) })
      return ok('')
    }
    if (name === 'gh' && args[0] === 'issue' && args[1] === 'close') {
      input.issue.state = 'CLOSED'
      return ok('')
    }
    return ok('')
  }
  return { command, calls }
}

describe('close-issues planner', () => {
  it('parses only a standalone Fixes line, never a Refs line, a bullet, an indent or prose', () => {
    const text = [
      '# Proposal',
      '',
      'Fixes #9',
      '- Fixes #12',
      '    Fixes #34',
      'Refs #11',
      '```text',
      'Fixes #17',
      '```',
      '~~~text',
      'Fixes #18',
      '~~~',
      '<!--',
      'Fixes #19',
      '-->',
      'This Fixes #4 in prose, and Fixes #9 again.',
      'Fixes #9',
    ].join('\n')
    expect(parseFixes(text)).toEqual([9])
  })

  it('reads Fixes lines after inline-code HTML comment markers', () => {
    const text = [
      '# Proposal',
      '',
      'Preserve the literal `<!--` marker.',
      '',
      '``nested `<!--` marker``',
      '',
      '```<!--```',
      '',
      'Fixes #7',
    ].join('\n')
    expect(parseFixes(text)).toEqual([7])
  })

  it('reads its window and proposal text at the tag, not at HEAD or the worktree', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #9\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #9\nFixes #12\n')
    await commitArchive(root, '2026-11-21-reference-only', '# Proposal\n\nRefs #11\n')
    git(root, ['tag', 'v2.0.0'])
    await commitArchive(root, '2026-11-24-later', '# Proposal\n\nFixes #20\n')
    // A newer checkout with a hand-edited proposal must not change the tagged plan.
    await writeFile(
      join(root, 'openspec/changes/archive/2026-11-20-mid/proposal.md'),
      '# Proposal\n\nFixes #30\n',
      'utf8',
    )

    expect(archivedChanges(root, 'v1.0.0', 'v2.0.0').map((change) => change.name)).toEqual([
      'mid',
      'reference-only',
    ])
    expect(archivedChanges(root, 'v2.0.0', 'HEAD').map((change) => change.name)).toEqual(['later'])
    const plan = planFromChanges(archivedChanges(root, 'v1.0.0', 'v2.0.0'))
    expect(plan.map((entry) => entry.issue)).toEqual([9, 12])
    expect(plan[0]?.change).toBe('mid')

    // The CLI replaying the older release plans only what that release fixed.
    const lines: string[] = []
    const code = main(['--from', 'v1.0.0', '--version', 'v2.0.0'], {
      root,
      out: (line) => lines.push(line),
    })
    expect(code).toBe(0)
    expect(lines).toEqual(['#9 mid', '#12 mid'])

    // Without --from the default previous tag comes from the requested tag, not from HEAD.
    const defaultLines: string[] = []
    expect(main(['--version', 'v2.0.0'], { root, out: (line) => defaultLines.push(line) })).toBe(0)
    expect(defaultLines).toEqual(['#9 mid', '#12 mid'])
  })

  it('uses the previous stable release tag as the default closeout window across prerelease tags', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #4\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #9\n')
    git(root, ['tag', 'v1.1.0-rc.1'])
    await writeFile(join(root, 'README.md'), '# released\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'release v1.1.0'])
    git(root, ['tag', 'v1.1.0'])

    const lines: string[] = []
    expect(main(['--version', 'v1.1.0'], { root, out: (line) => lines.push(line) })).toBe(0)
    expect(lines).toEqual(['#9 mid'])
  })

  it('uses the verified baseline across an intermediate tag without a published Release', async () => {
    const root = await gitRepo()
    git(root, ['tag', 'v1.2.3'])
    await commitArchive(root, '2026-11-20-fix-7', '# Proposal\n\nFixes #7\n')
    // v1.3.0 is an intermediate tag that has no published stable GitHub Release.
    git(root, ['tag', 'v1.3.0'])
    await writeFile(join(root, 'README.md'), '# released 1.2.4\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'release v1.2.4'])
    git(root, ['tag', 'v1.2.4'])

    const fallback: string[] = []
    expect(main(['--version', 'v1.2.4'], { root, out: (line) => fallback.push(line) })).toBe(0)
    expect(fallback).toEqual(['no issues to close'])

    const verified: string[] = []
    const code = main(['--version', 'v1.2.4', '--from', 'v1.2.3'], {
      root,
      out: (line) => verified.push(line),
    })
    expect(code).toBe(0)
    expect(verified).toEqual(['#7 fix-7'])
  })

  it('uses the verified Release-Base and Release-Head across an intermediate tag without a published Release', async () => {
    const fixture = await createReleaseBoundaryFixture()
    try {
      const fallback: string[] = []
      expect(
        main(['--version', fixture.releaseTag], {
          root: fixture.root,
          out: (line) => fallback.push(line),
        }),
      ).toBe(0)
      expect(fallback).toEqual(['no issues to close'])
      const verified: string[] = []
      expect(
        main(
          ['--version', fixture.releaseTag, '--from', fixture.baselineTag, '--to', fixture.head],
          { root: fixture.root, out: (line) => verified.push(line) },
        ),
      ).toBe(0)
      expect(verified).toEqual(['#' + fixture.issue + ' ' + fixture.change])
      const scoped: string[] = []
      expect(
        main(
          [
            '--version',
            fixture.releaseTag,
            '--from',
            fixture.baselineTag,
            '--to',
            fixture.baselineTag,
          ],
          { root: fixture.root, out: (line) => scoped.push(line) },
        ),
      ).toBe(0)
      expect(scoped).toEqual(['no issues to close'])
    } finally {
      await fixture.cleanup()
    }
  })

  it('plans the fixture window with the earliest change winning and a Refs-only change ignored', () => {
    const plan = planFromChanges([
      {
        name: 'newer',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-newer',
        fixes: [9, 12],
      },
      {
        name: 'reference-only',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-reference-only',
        fixes: [],
      },
      {
        name: 'older',
        date: '2026-11-20',
        changePath: 'openspec/changes/archive/2026-11-20-older',
        fixes: [9],
      },
    ])
    expect(plan).toEqual([
      {
        issue: 9,
        change: 'older',
        date: '2026-11-20',
        changePath: 'openspec/changes/archive/2026-11-20-older',
        alsoNamedBy: ['newer'],
      },
      {
        issue: 12,
        change: 'newer',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-newer',
        alsoNamedBy: [],
      },
    ])
    expect(describePlan(plan)).toEqual(['#9 older (also named by newer)', '#12 newer'])
  })

  it('previews an active change without running a command', async () => {
    const root = await tempRoot()
    const changeDir = join(root, 'openspec', 'changes', 'demo')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n\nFixes #1\n', 'utf8')
    const lines: string[] = []
    const command: Command = () => {
      throw new Error('the preview must not run a command')
    }
    const code = main(['--change', 'demo'], { root, command, out: (line) => lines.push(line) })
    expect(code).toBe(0)
    expect(lines).toEqual(['#1 demo'])
  })

  it('exits 2 when --apply has no usable gh and exits 1 on a usage error', () => {
    const lines: string[] = []
    const code = main(['--apply', '--version', 'v1.0.0', '--from', 'v0.9.0'], {
      command: () => ({ status: 1, stdout: '', stderr: 'gh: not found' }),
      out: (line) => lines.push(line),
    })
    expect(code).toBe(2)
    expect(lines).toEqual([])
    expect(main(['--bogus'])).toBe(1)
  })
})

describe('close-issues apply', () => {
  it('does not close issues whose only Fixes lines are Markdown examples or comments', async () => {
    const root = await gitRepo()
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(
      root,
      '2026-11-20-reference-only',
      [
        '# Proposal',
        '',
        'Refs #17',
        '',
        '~~~text',
        'Fixes #17',
        '~~~',
        '',
        '```text',
        'Fixes #18',
        '```',
        '',
        '<!--',
        'Fixes #19',
        '-->',
      ].join('\n'),
    )
    git(root, ['tag', 'v1.1.0'])
    const plan = planFromChanges(archivedChanges(root, 'v1.0.0', 'v1.1.0'))
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state: 'OPEN',
            labels: [],
            comments: [],
            url: `https://github.com/o/r/issues/${String(args[2])}`,
          }),
        )
      }
      return ok('')
    }
    applyPlan(plan, 'v1.1.0', command, () => undefined)
    expect(plan).toEqual([])
    expect(
      calls.filter((call) => call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close')),
    ).toEqual([])
  })

  it('comments once then closes, and a rerun posts nothing; a labelled or closed issue stays', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7, 8, 9, 10],
      },
    ])
    const issues: Record<number, FakeIssue> = {
      7: {
        state: 'OPEN',
        labels: [],
        comments: [{ body: '<!-- dsh-setup:closed-by=v1.0.0 -->' }],
        url: 'https://github.com/o/r/issues/7',
      },
      8: { state: 'OPEN', labels: [], comments: [], url: 'https://github.com/o/r/issues/8' },
      9: {
        state: 'OPEN',
        labels: [{ name: 'wontfix' }],
        comments: [],
        url: 'https://github.com/o/r/issues/9',
      },
      10: {
        state: 'CLOSED',
        labels: [],
        comments: [],
        url: 'https://github.com/o/r/issues/10',
      },
    }
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      const issue = args[1] === 'view' ? issues[Number(args[2])] : undefined
      if (issue !== undefined) return ok(JSON.stringify(issue))
      const target = issues[Number(args[2])]
      if (args[1] === 'comment' && target !== undefined) {
        target.comments.push({ body: String(args[4]) })
      }
      if (args[1] === 'close' && target !== undefined) target.state = 'CLOSED'
      return ok('')
    }
    const lines: string[] = []
    const out = (line: string): void => {
      lines.push(line)
    }
    const comments = () => calls.filter((call) => call[2] === 'comment')
    const closes = () => calls.filter((call) => call[2] === 'close')

    applyPlan(plan, 'v1.0.0', command, out)

    expect(comments().map((call) => call[3])).toEqual(['8'])
    expect(closes().map((call) => call[3])).toEqual(['7', '8'])
    expect(closes().every((call) => call[5] === 'completed')).toBe(true)
    expect(lines).toEqual([
      '#7: closed as completed',
      '#8: commented',
      '#8: closed as completed',
      '#9: skipped, labelled wontfix',
      '#10: skipped, already closed',
    ])
    const body = comments()[0]?.[5] ?? ''
    expect(body).toContain('v1.0.0')
    expect(body).toContain('<!-- dsh-studio:closed-by=v1.0.0 -->')
    expect(body).toContain('https://github.com/o/r/releases/tag/v1.0.0')
    expect(body).toContain('openspec/changes/archive/2026-11-24-demo')

    applyPlan(plan, 'v1.0.0', command, out)

    expect(comments()).toHaveLength(1)
    expect(closes()).toHaveLength(2)
    expect(issues[9]?.state).toBe('OPEN')
  })

  it.each([
    ['current', 'dsh-studio'],
    ['legacy', 'dsh-setup'],
  ])(
    'retries a closeout whose %s-marker comment posted and whose close failed',
    (_label, scope) => {
      const plan = planFromChanges([
        {
          name: 'demo',
          date: '2026-11-24',
          changePath: 'openspec/changes/archive/2026-11-24-demo',
          fixes: [7],
        },
      ])
      const issue: FakeIssue = {
        state: 'OPEN',
        labels: [],
        comments: [],
        url: 'https://github.com/o/r/issues/7',
      }
      let failClose = true
      const calls: string[][] = []
      const command: Command = (name, args) => {
        calls.push([name, ...args])
        if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
        if (name === 'gh' && isStatusesApi(args)) return ok('[]')
        if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
        if (name === 'gh' && args[0] === 'run' && args[1] === 'list') {
          const event = args[args.indexOf('--event') + 1]
          return ok(
            JSON.stringify(
              event === 'push'
                ? [
                    {
                      databaseId: 5,
                      status: 'completed',
                      conclusion: 'failure',
                      headSha: SHA,
                      event: 'push',
                      displayTitle: 'release',
                      name: 'release',
                    },
                  ]
                : [],
            ),
          )
        }
        if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
          return ok(
            JSON.stringify({
              tagName: args[2],
              isDraft: false,
              url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
            }),
          )
        }
        if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
          return ok(
            JSON.stringify({
              jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            }),
          )
        }
        if (args[1] === 'view') return ok(JSON.stringify(issue))
        if (args[1] === 'comment') {
          issue.comments.push({ body: String(args[4]) })
          return ok('')
        }
        if (args[1] === 'close') {
          if (failClose) {
            failClose = false
            return { status: 1, stdout: '', stderr: 'gh: network error' }
          }
          issue.state = 'CLOSED'
          return ok('')
        }
        return ok('')
      }
      const comments = () => calls.filter((call) => call[2] === 'comment')
      expect(() => applyPlan(plan, 'v2.0.0', command, () => undefined)).toThrow(
        /closing issue 7 failed/,
      )
      expect(comments()).toHaveLength(1)
      // The failed run persisted its comment; an older tool may have written the
      // legacy spelling. Either marker suppresses the retry comment.
      issue.comments = [{ body: `<!-- ${scope}:closed-by=v2.0.0 -->` }]
      applyPlan(plan, 'v2.0.0', command, () => undefined)
      expect(comments()).toHaveLength(1)
      expect(issue.comments).toHaveLength(1)
      expect(issue.state).toBe('CLOSED')
      expect(calls.some((call) => call[1] === 'run' && call[2] === 'list')).toBe(true)
    },
  )

  it('skips the entire closeout when workflow evidence confirms completion', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
    const issue: FakeIssue = {
      state: 'OPEN',
      labels: [],
      comments: [{ body: '<!-- dsh-studio:closed-by=v2.0.0 -->' }],
      url: 'https://github.com/o/r/issues/7',
    }
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') {
        const event = args[args.indexOf('--event') + 1]
        return ok(
          JSON.stringify(
            event === 'push'
              ? [
                  {
                    databaseId: 5,
                    status: 'completed',
                    conclusion: 'success',
                    headSha: SHA,
                    event: 'push',
                    displayTitle: 'release',
                    name: 'release',
                  },
                ]
              : [],
          ),
        )
      }
      if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify(issue))
      }
      return ok('')
    }
    const lines: string[] = []
    applyPlan(plan, 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })

  it('applies closeout when a successful rerun skipped the failed close-issues job', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
    const issue: FakeIssue = {
      state: 'OPEN',
      labels: [],
      comments: [{ body: '<!-- dsh-studio:closed-by=v2.0.0 -->' }],
      url: 'https://github.com/o/r/issues/7',
    }
    const command: Command = (name, args) => {
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') {
        const event = args[args.indexOf('--event') + 1]
        return ok(
          JSON.stringify(
            event === 'push'
              ? [
                  {
                    databaseId: 5,
                    attempt: 2,
                    status: 'completed',
                    conclusion: 'success',
                    headSha: SHA,
                    event: 'push',
                    displayTitle: 'release',
                    name: 'release',
                  },
                ]
              : [],
          ),
        )
      }
      if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
        const attemptAt = args.indexOf('--attempt')
        const attempt = attemptAt === -1 ? '1' : (args[attemptAt + 1] ?? '1')
        return ok(
          JSON.stringify({
            jobs:
              attempt === '2'
                ? [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }]
                : [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        if (args.includes('--jq')) return ok('OPEN')
        return ok(JSON.stringify(issue))
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'close') {
        issue.state = 'CLOSED'
        return ok('')
      }
      return ok('')
    }
    const lines: string[] = []
    applyPlan(plan, 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('CLOSED')
    expect(lines.some((line) => line.includes('skipped, closeout already completed'))).toBe(false)
  })

  it('does not re-close an unmarked reopened issue when a skipped recovery follows an earlier successful recovery without a boundary', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
    const issue: FakeIssue = {
      state: 'OPEN',
      labels: [],
      comments: [],
      url: 'https://github.com/o/r/issues/7',
    }
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) {
        return recoveryHistoryApi(args, [
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/o/r/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            head_sha: SHA,
            name: 'release',
            run_attempt: 1,
          },
          {
            id: 8,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/o/r/actions/runs/8',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            head_sha: SHA,
            name: 'release',
            run_attempt: 1,
          },
        ])
      }
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
        const conclusion = args[2] === '11' ? 'skipped' : 'success'
        return ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion }],
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view')
        return ok(JSON.stringify(issue))
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
        issue.comments.push({ body: String(args[4]) })
        return ok('')
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'close') {
        issue.state = 'CLOSED'
        return ok('')
      }
      return ok('')
    }
    const lines: string[] = []
    applyPlan(plan, 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(
      calls.some((call) => call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close')),
    ).toBe(false)
    expect(lines).toEqual(['#7: skipped, closeout history is ambiguous'])
  })
  it.each([
    ['missing labels', '{"state":"OPEN","comments":[],"url":"https://github.com/o/r/issues/7"}'],
    ['missing comments', '{"state":"OPEN","labels":[],"url":"https://github.com/o/r/issues/7"}'],
    ['missing state', '{"labels":[],"comments":[],"url":"https://github.com/o/r/issues/7"}'],
    ['missing url', '{"state":"OPEN","labels":[],"comments":[]}'],
    [
      'malformed labels',
      '{"state":"OPEN","labels":[{"name":7}],"comments":[],"url":"https://github.com/o/r/issues/7"}',
    ],
    [
      'malformed comments',
      '{"state":"OPEN","labels":[],"comments":[{"body":7}],"url":"https://github.com/o/r/issues/7"}',
    ],
    ['unreadable JSON', 'not-json'],
  ])('fails closed on %s without commenting or closing the issue', (_label, snapshot) => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (args[1] === 'view') return ok(snapshot)
      return ok('')
    }
    expect(() => applyPlan(plan, 'v1.0.0', command, () => undefined)).toThrow(/issue 7/u)
    expect(calls.filter((call) => call[2] === 'comment' || call[2] === 'close')).toEqual([])
  })

  it.each([
    ['missing', () => ({ status: 1, stdout: '', stderr: 'release not found' })],
    [
      'draft',
      () =>
        ok(
          JSON.stringify({
            tagName: 'v2.0.0',
            isDraft: true,
            url: 'https://github.com/o/r/releases/tag/v2.0.0',
          }),
        ),
    ],
    ['unreadable', () => ok('not-json')],
    ['another tag', () => ok(JSON.stringify({ tagName: 'v1.0.0', isDraft: false }))],
    ['missing draft flag', () => ok(JSON.stringify({ tagName: 'v2.0.0' }))],
  ])(
    'refuses to apply closeout when the GitHub Release is %s, before any issue mutation',
    async (_label, releaseView) => {
      const root = await gitRepo()
      await commitArchive(root, '2026-11-01-old', '# Proposal\n')
      git(root, ['tag', 'v1.0.0'])
      await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #7\n')
      git(root, ['tag', 'v2.0.0'])
      const calls: string[][] = []
      const command: Command = (name, args) => {
        calls.push([name, ...args])
        if (name === 'gh' && args[0] === '--version') return ok('gh version 2.0.0')
        if (name === 'gh' && args[0] === 'release' && args[1] === 'view') return releaseView()
        if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
          return ok(
            JSON.stringify({
              state: 'OPEN',
              labels: [],
              comments: [],
              url: 'https://github.com/o/r/issues/7',
            }),
          )
        }
        return ok('')
      }
      const lines: string[] = []
      const code = main(['--apply', '--version', 'v2.0.0', '--from', 'v1.0.0'], {
        root,
        command,
        out: (line) => lines.push(line),
      })
      expect(code).toBe(1)
      expect(calls.some((call) => call[1] === 'issue' && call[2] === 'comment')).toBe(false)
      expect(calls.some((call) => call[1] === 'issue' && call[2] === 'close')).toBe(false)
      expect(calls.some((call) => call[1] === 'release' && call[2] === 'view')).toBe(true)
    },
  )

  it.each(['publish', 'release'] as const)(
    'skips a reopened issue when a successful %s recovery dispatch ran the close-issues job',
    (stage) => {
      const plan = planFromChanges([
        {
          name: 'demo',
          date: '2026-11-24',
          changePath: 'openspec/changes/archive/2026-11-24-demo',
          fixes: [7],
        },
      ])
      const issue: FakeIssue = {
        state: 'OPEN',
        labels: [],
        comments: [{ body: '<!-- dsh-studio:closed-by=v2.0.0 -->' }],
        url: 'https://github.com/o/r/issues/7',
      }
      const { command, calls } = recoveryCloseoutCommand({ stage, issue })
      const lines: string[] = []
      applyPlan(plan, 'v2.0.0', command, (line) => lines.push(line))
      expect(issue.state).toBe('OPEN')
      expect(calls.some((call) => call[1] === 'issue')).toBe(false)
      expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
    },
  )

  it.each([
    ['publish', 'skipped'],
    ['publish', 'failure'],
    ['release', 'skipped'],
    ['release', 'failure'],
  ] as const)(
    'applies closeout when a %s recovery dispatch has a %s close-issues job',
    (stage, recoveryConclusion) => {
      const plan = planFromChanges([
        {
          name: 'demo',
          date: '2026-11-24',
          changePath: 'openspec/changes/archive/2026-11-24-demo',
          fixes: [7],
        },
      ])
      const issue: FakeIssue = {
        state: 'OPEN',
        labels: [],
        comments: [{ body: '<!-- dsh-studio:closed-by=v2.0.0 -->' }],
        url: 'https://github.com/o/r/issues/7',
      }
      const { command, calls } = recoveryCloseoutCommand({
        stage,
        issue,
        recoveryConclusion,
      })
      const lines: string[] = []
      applyPlan(plan, 'v2.0.0', command, (line) => lines.push(line))
      expect(issue.state).toBe('CLOSED')
      expect(calls.filter((call) => call[2] === 'comment')).toHaveLength(0)
      expect(calls.filter((call) => call[2] === 'close')).toHaveLength(1)
      expect(lines.some((line) => line.includes('skipped, closeout already completed'))).toBe(false)
    },
  )

  it.each([
    ['publish', 'timeout', { status: null, stdout: '', stderr: 'gh run view timed out' }],
    ['release', 'error', { status: 1, stdout: '', stderr: 'HTTP 503' }],
  ] as const)(
    'fails closed without issue mutations when a %s closeout hits a gh run view %s',
    (stage, _label, failure) => {
      const plan = planFromChanges([
        {
          name: 'demo',
          date: '2026-11-24',
          changePath: 'openspec/changes/archive/2026-11-24-demo',
          fixes: [7],
        },
      ])
      const issue: FakeIssue = {
        state: 'OPEN',
        labels: [],
        comments: [],
        url: 'https://github.com/o/r/issues/7',
      }
      const { command, calls } = recoveryCloseoutCommand({
        stage,
        issue,
        recoveryRun: false,
        jobErrors: { '5:1': failure },
      })
      expect(() => applyPlan(plan, 'v2.0.0', command, () => undefined)).toThrow(
        /closeout completion .* could not be confirmed/u,
      )
      expect(issue.state).toBe('OPEN')
      expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    },
  )

  it('fails closed when the latest attempt skipped closeout and the earlier job history is unreadable', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
    const issue: FakeIssue = {
      state: 'OPEN',
      labels: [],
      comments: [],
      url: 'https://github.com/o/r/issues/7',
    }
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'publish',
      issue,
      recoveryRun: false,
      pushAttempt: 2,
      pushConclusion: 'success',
      jobErrors: { '5:1': { status: 1, stdout: '', stderr: 'HTTP 503' } },
    })
    expect(() => applyPlan(plan, 'v2.0.0', command, () => undefined)).toThrow(
      /closeout completion .* could not be confirmed/u,
    )
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(
      calls
        .filter((call) => call[1] === 'run' && call[2] === 'view')
        .map((call) => call[call.indexOf('--attempt') + 1]),
    ).toEqual(['2', '1'])
  })

  function unrelatedRecoveryRuns(count: number): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, index) => {
      const sequence = count - index
      const id = 1000 + sequence
      return {
        id,
        status: 'completed',
        conclusion: 'success',
        html_url: `https://github.com/o/r/actions/runs/${String(id)}`,
        name: 'release',
        display_title: 'release validation',
        event: 'workflow_dispatch',
        head_sha: SHA,
        created_at: new Date(
          Date.parse('2026-12-14T06:15:00.000Z') + sequence * 1000,
        ).toISOString(),
      }
    })
  }

  function otherContextStatuses(count: number): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, index) => ({
      context: `ci/other-${String(index)}`,
      state: 'success',
      created_at: new Date(Date.parse('2026-12-14T06:20:00.000Z') + index * 1000).toISOString(),
    }))
  }

  const closeoutRecoveryRun = {
    id: 8,
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/o/r/actions/runs/8',
    display_title: `release recovery ${SHA} publish`,
    event: 'workflow_dispatch',
    head_sha: SHA,
    name: 'release',
    run_attempt: 1,
  }

  function reopeningPlan(): ReturnType<typeof planFromChanges> {
    return planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7],
      },
    ])
  }

  function reopenedIssue(): FakeIssue {
    return {
      state: 'OPEN',
      labels: [],
      comments: [{ body: '<!-- dsh-studio:closed-by=v2.0.0 -->' }],
      url: 'https://github.com/o/r/issues/7',
    }
  }

  it('skips closeout after fifty-plus later workflow runs spanning pages', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'publish',
      issue,
      recoveryRuns: [...unrelatedRecoveryRuns(105), closeoutRecoveryRun],
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
    expect(
      calls.filter((call) => call[0] === 'gh' && isRecoveryHistoryApi(call.slice(1))),
    ).toHaveLength(2)
  })

  it.each([
    ['truncated', { recoveryTotalCount: 250 }],
    [
      'unavailable',
      {
        recoveryTotalCount: 250,
        recoveryPageError: {
          page: 2,
          result: { status: 1, stdout: '', stderr: 'HTTP 503: recovery history unavailable' },
        },
      },
    ],
  ] as const)(
    'refuses closeout without issue mutations when recovery history is %s before proof',
    (_label, recovery) => {
      const issue = reopenedIssue()
      const { command, calls } = recoveryCloseoutCommand({
        stage: 'publish',
        issue,
        recoveryRuns: unrelatedRecoveryRuns(100),
        ...recovery,
      })
      expect(() => applyPlan(reopeningPlan(), 'v2.0.0', command, () => undefined)).toThrow(
        /closeout completion .* could not be confirmed/u,
      )
      expect(issue.state).toBe('OPEN')
      expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    },
  )

  it('skips a reopened issue when the push run vanished and the latest recovery dispatch confirmed closeout', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'publish',
      issue,
      pushRun: false,
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/o/r/actions/runs/11',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })
  it('skips a reopened issue when a recovery after the failed push boundary confirmed closeout and a later recovery skipped it', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushId: 10,
      recoveryRuns: [
        {
          id: 12,
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/o/r/actions/runs/12',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/o/r/actions/runs/11',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '10:1': 'failure', '11:1': 'success', '12:1': 'skipped' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })

  it('skips a reopened issue when a recovery after the persisted status failure boundary confirmed closeout and a later recovery skipped it', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:13:00.000Z',
        },
      ],
      recoveryRuns: [
        {
          id: 12,
          status: 'completed',
          conclusion: 'success',
          created_at: '2026-12-14T06:14:00.000Z',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          created_at: '2026-12-14T06:13:30.000Z',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '11:1': 'success', '12:1': 'skipped' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })

  it('skips a reopened issue when the newest persisted success commit status confirms closeout', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRun: false,
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: '2026-12-14T06:14:00.000Z',
        },
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:13:00.000Z',
        },
      ],
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(calls.some((call) => call[1] === 'run')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })

  it('finishes an interrupted closeout after a persisted failure status when the marker comment was already posted', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRun: false,
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:13:00.000Z',
        },
      ],
    })
    applyPlan(reopeningPlan(), 'v2.0.0', command, () => undefined)
    expect(issue.state).toBe('CLOSED')
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'comment')).toHaveLength(0)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'close')).toHaveLength(1)
  })

  it('confirms closeout from a persisted success status on page 2 behind 100 newer other-context statuses', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRun: false,
      statuses: [
        ...otherContextStatuses(100),
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: '2026-12-14T06:14:00.000Z',
        },
      ],
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(calls.some((call) => call[1] === 'run')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
    expect(calls.filter((call) => call[0] === 'gh' && isStatusesApi(call.slice(1)))).toHaveLength(2)
  })

  it('uses a persisted failure status on page 2 behind 100 newer other-context statuses as the closeout boundary', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      statuses: [
        ...otherContextStatuses(100),
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:13:00.000Z',
        },
      ],
      recoveryRuns: [
        {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          created_at: '2026-12-14T06:10:00.000Z',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '8:1': 'success' },
    })
    applyPlan(reopeningPlan(), 'v2.0.0', command, () => undefined)
    expect(issue.state).toBe('CLOSED')
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'comment')).toHaveLength(0)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'close')).toHaveLength(1)
    expect(calls.filter((call) => call[0] === 'gh' && isStatusesApi(call.slice(1)))).toHaveLength(2)
  })

  it('keeps closeout completed when a persisted success is followed by a newer failure status and reopened issue', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRun: false,
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:35:00.000Z',
        },
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: '2026-12-14T06:25:00.000Z',
        },
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: '2026-12-14T06:15:00.000Z',
        },
      ],
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(calls.some((call) => call[1] === 'issue')).toBe(false)
    expect(lines).toEqual(['v2.0.0: skipped, closeout already completed'])
  })

  it('does not re-close a reopened marked issue when a skipped latest recovery follows an older confirmed success without a boundary', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
        {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '11:1': 'skipped', '8:1': 'success' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(
      calls.some((call) => call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close')),
    ).toBe(false)
    expect(lines).toEqual(['#7: skipped, closeout history is ambiguous'])
  })

  it('does not re-close an originally closed unmarked issue reopened under ambiguous recovery history', () => {
    const issue = {
      state: 'OPEN',
      labels: [],
      comments: [],
      url: 'https://github.com/o/r/issues/7',
    }
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
        {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '11:1': 'skipped', '8:1': 'success' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('OPEN')
    expect(
      calls.some((call) => call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close')),
    ).toBe(false)
    expect(lines).toEqual(['#7: skipped, closeout history is ambiguous'])
  })
  it('finishes a genuinely interrupted closeout after its marker comment without a second comment', () => {
    const issue = reopenedIssue()
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '11:1': 'skipped' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('CLOSED')
    expect(issue.comments).toHaveLength(1)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'comment')).toHaveLength(0)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'close')).toHaveLength(1)
    expect(lines).toEqual(['#7: closed as completed'])
  })

  it('finishes an interrupted closeout after its marker from a full-size GitHub recovery page projected by --jq', () => {
    const rawRuns = Array.from({ length: 100 }, (_, index) => {
      const id = 5000 - index
      return {
        id,
        name: 'release',
        head_branch: 'main',
        head_sha: SHA,
        path: '.github/workflows/release.yml',
        display_title: index === 0 ? `release recovery ${SHA} close-issues` : 'release validation',
        run_number: 100 + index,
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: 'success',
        workflow_id: 42,
        check_suite_id: 43,
        check_suite_node_id: 'node',
        url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}`,
        html_url: `https://github.com/o/r/actions/runs/${String(id)}`,
        pull_requests: [],
        created_at: new Date(Date.parse('2026-12-14T06:20:00.000Z') - index * 1000).toISOString(),
        updated_at: new Date(Date.parse('2026-12-14T06:20:00.000Z') - index * 1000).toISOString(),
        actor: { login: 'owner', id: 1, type: 'User', avatar_url: 'https://avatars.example/owner' },
        run_attempt: 1,
        referenced_workflows: [],
        jobs_url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}/jobs`,
        logs_url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}/logs`,
        check_suite_url: 'https://api.github.com/repos/o/r/check-suites/43',
        artifacts_url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}/artifacts`,
        cancel_url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}/cancel`,
        rerun_url: `https://api.github.com/repos/o/r/actions/runs/${String(id)}/rerun`,
        previous_attempt_url: null,
        workflow_url: 'https://api.github.com/repos/o/r/actions/workflows/release.yml',
        head_commit: {
          id: SHA,
          tree_id: 'f'.repeat(40),
          message: 'release commit detail '.repeat(500),
          timestamp: '2026-12-14T06:00:00.000Z',
          author: { name: 'owner', email: 'owner@example.test' },
          committer: { name: 'owner', email: 'owner@example.test' },
        },
        repository: { id: 1, name: 'repo', full_name: 'o/r', private: false },
        head_repository: { id: 1, name: 'repo', full_name: 'o/r', private: false },
      }
    })
    const rawPage = { total_count: rawRuns.length, workflow_runs: rawRuns }
    expect(Buffer.byteLength(JSON.stringify(rawPage))).toBeGreaterThan(1024 * 1024)
    const projectedFields = [
      'id',
      'status',
      'conclusion',
      'html_url',
      'display_title',
      'event',
      'head_sha',
      'name',
      'run_attempt',
      'created_at',
    ]
    const jqExpressions: string[] = []
    const projectedPage = (): string => {
      const projected = {
        total_count: rawPage.total_count,
        workflow_runs: rawRuns.map((run) => ({
          id: run.id,
          status: run.status,
          conclusion: run.conclusion,
          html_url: run.html_url,
          display_title: run.display_title,
          event: run.event,
          head_sha: run.head_sha,
          name: run.name,
          run_attempt: run.run_attempt,
          created_at: run.created_at,
        })),
      }
      const output = JSON.stringify(projected)
      expect(Buffer.byteLength(output)).toBeLessThan(1024 * 1024)
      return output
    }
    const issue = reopenedIssue()
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) {
        const jqAt = args.indexOf('--jq')
        if (jqAt === -1) {
          return { status: null, stdout: '', stderr: 'spawnSync gh ENOBUFS' }
        }
        jqExpressions.push(args[jqAt + 1] ?? '')
        return ok(projectedPage())
      }
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'run' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify(issue))
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'close') {
        issue.state = 'CLOSED'
        return ok('')
      }
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: 'v2.0.0',
            isDraft: false,
            url: 'https://github.com/o/r/releases/tag/v2.0.0',
          }),
        )
      }
      return ok('')
    }
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('CLOSED')
    expect(issue.comments).toHaveLength(1)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'comment')).toHaveLength(0)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'close')).toHaveLength(1)
    expect(lines).toEqual(['#7: closed as completed'])
    expect(jqExpressions.length).toBeGreaterThan(0)
    for (const expression of jqExpressions) {
      expect(expression).toContain('.total_count')
      expect(expression).toContain('.workflow_runs[]')
      for (const field of projectedFields) expect(expression).toContain(field)
    }
  })

  it('keeps the newest persisted failure boundary across pages so a recovery between failures is not accepted', () => {
    const issue = reopenedIssue()
    const statuses = [
      {
        context: 'dsh-studio/closeout',
        state: 'failure',
        created_at: '2026-12-14T06:20:00.000Z',
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        context: `ci/other-${String(index)}`,
        state: 'success',
        created_at: new Date(Date.parse('2026-12-14T06:19:59.000Z') - index * 1000).toISOString(),
      })),
      {
        context: 'dsh-studio/closeout',
        state: 'failure',
        created_at: '2026-12-14T06:10:00.000Z',
      },
    ]
    const { command, calls } = recoveryCloseoutCommand({
      stage: 'close-issues',
      issue,
      pushRun: false,
      statuses,
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          created_at: '2026-12-14T06:15:00.000Z',
          html_url: 'https://github.com/o/r/actions/runs/11',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          head_sha: SHA,
          name: 'release',
          run_attempt: 1,
        },
      ],
      jobOutcomes: { '11:1': 'success' },
    })
    const lines: string[] = []
    applyPlan(reopeningPlan(), 'v2.0.0', command, (line) => lines.push(line))
    expect(issue.state).toBe('CLOSED')
    expect(issue.comments).toHaveLength(1)
    expect(calls.filter((call) => call[0] === 'gh' && isStatusesApi(call.slice(1)))).toHaveLength(2)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'comment')).toHaveLength(0)
    expect(calls.filter((call) => call[1] === 'issue' && call[2] === 'close')).toHaveLength(1)
    expect(calls.some((call) => call[1] === 'run' && call[2] === 'view')).toBe(false)
    expect(lines).toEqual(['#7: closed as completed'])
  })

  it('refuses a --to after the release tag without commenting or closing issues', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-shipped', '# Proposal\n\nFixes #1\n')
    git(root, ['tag', 'v2.0.0'])
    await commitArchive(root, '2026-11-24-later', '# Proposal\n\nFixes #2\n')
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'gh' && args[0] === '--version') return ok('gh version 2.0.0')
      return ok('')
    }
    const lines: string[] = []
    const code = main(['--apply', '--version', 'v2.0.0', '--from', 'v1.0.0', '--to', 'HEAD'], {
      root,
      command,
      out: (line) => lines.push(line),
    })
    expect(code).toBe(1)
    expect(lines).toEqual([])
    expect(
      calls.some(
        (call) =>
          call[0] === 'gh' && call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close'),
      ),
    ).toBe(false)
    expect(calls.some((call) => call[0] === 'gh' && call[1] === 'issue')).toBe(false)
  })

  it('refuses an earlier --to tag for a manual release without commenting or closing issues', async () => {
    const root = await gitRepo()
    git(root, ['tag', 'v0.9.0'])
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #1\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-reference-only', '# Proposal\n\nRefs #2\n')
    git(root, ['tag', 'v2.0.0'])
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && args[0] === '--version') return ok('gh version 2.0.0')
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state: 'OPEN',
            labels: [],
            comments: [],
            url: 'https://github.com/o/r/issues/1',
          }),
        )
      }
      return ok('')
    }
    const lines: string[] = []
    const code = main(['--apply', '--version', 'v2.0.0', '--to', 'v1.0.0'], {
      root,
      command,
      out: (line) => lines.push(line),
    })
    expect(code).toBe(1)
    expect(lines).toEqual([])
    expect(
      calls.some(
        (call) =>
          call[0] === 'gh' && call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close'),
      ),
    ).toBe(false)
    expect(calls.some((call) => call[0] === 'gh' && call[1] === 'issue')).toBe(false)
  })

  it('applies the verified Release-Head window and refuses a conflicting --to', async () => {
    const { root, head, later } = await automatedReleaseRepo()
    let state = 'OPEN'
    const comments: string[] = []
    const calls: string[][] = []
    const command: Command = (name, args) => {
      calls.push([name, ...args])
      if (name === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (name === 'gh' && args[0] === '--version') return ok('gh version 2.0.0')
      if (name === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: args[2],
            isDraft: false,
            url: `https://github.com/o/r/releases/tag/${String(args[2])}`,
          }),
        )
      }
      if (name === 'gh' && isStatusesApi(args)) return ok('[]')
      if (name === 'gh' && isRecoveryHistoryApi(args)) return emptyRecoveryHistoryApi()
      if (name === 'gh' && args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state,
            labels: [],
            comments: comments.map((body) => ({ body })),
            url: 'https://github.com/o/r/issues/7',
          }),
        )
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
        comments.push(String(args[4]))
        return ok('')
      }
      if (name === 'gh' && args[0] === 'issue' && args[1] === 'close') {
        state = 'CLOSED'
        return ok('')
      }
      return ok('')
    }
    const lines: string[] = []
    const code = main(['--apply', '--version', 'v2.0.0', '--from', 'v1.0.0', '--to', head], {
      root,
      command,
      out: (line) => lines.push(line),
    })
    expect(code).toBe(0)
    expect(state).toBe('CLOSED')
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain('Shipped in v2.0.0.')
    expect(calls.some((call) => call[0] === 'gh' && call[1] === 'issue' && call[3] === '1')).toBe(
      false,
    )

    const conflictCalls: string[][] = []
    const conflictCommand: Command = (name, args) => {
      conflictCalls.push([name, ...args])
      if (name === 'gh' && args[0] === '--version') return ok('gh version 2.0.0')
      return ok('')
    }
    const conflictCode = main(
      ['--apply', '--version', 'v2.0.0', '--from', 'v1.0.0', '--to', later],
      { root, command: conflictCommand, out: () => undefined },
    )
    expect(conflictCode).toBe(1)
    expect(
      conflictCalls.some(
        (call) =>
          call[0] === 'gh' && call[1] === 'issue' && (call[2] === 'comment' || call[2] === 'close'),
      ),
    ).toBe(false)
  })
})
