import { describe, expect, it } from 'vitest'
import { renderReleaseNotes } from '../../packages/plugin-backlog/src/host/release-notes.ts'
import { releaseCommitMessage } from '../lib/release-commit.ts'
import { type Command, recoverRelease } from '../release-recover.ts'

const SHA = 'a1'.repeat(20)
const PARENT = 'b2'.repeat(20)
const BASE = 'c3'.repeat(20)
const NOTES = `# dsh-studio 1.2.4\n\nA patch release.\n\n## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`

function notesWithIssues(issues: readonly number[]): string {
  const section =
    issues.length === 0
      ? ''
      : `## Completed issues\n\n${issues
          .map((issue) => `- [#${issue}](https://github.com/owner/repo/issues/${issue})`)
          .join('\n')}\n\n`
  return `# dsh-studio 1.2.4\n\nA patch release.\n\n${section}## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
}

interface FixtureInput {
  readonly message?: string
  readonly version?: string
  readonly parentVersion?: string
  readonly files?: Readonly<Record<string, string>>
  readonly tags?: Readonly<Record<string, string | undefined>>
  readonly release?: boolean
  readonly draft?: boolean
  readonly onMain?: boolean
  readonly baselineAncestor?: boolean
  readonly runs?: readonly unknown[]
  readonly recoveryRuns?: readonly unknown[]
  readonly recoveryTotalCount?: number
  readonly recoveryPageBody?: { readonly page: number; readonly stdout: string }
  readonly recoveryPageError?: {
    readonly page: number
    readonly result: {
      readonly status: number | null
      readonly stdout: string
      readonly stderr: string
    }
  }
  readonly statuses?: readonly unknown[]
  readonly jobs?: Readonly<Record<string, readonly unknown[]>>
  readonly jobErrors?: Readonly<
    Record<
      string,
      { readonly status: number | null; readonly stdout: string; readonly stderr: string }
    >
  >
  readonly issues?: Readonly<Record<number, unknown>>
  readonly log?: string
  readonly pushActors?: readonly string[]
  readonly pushError?: string
}

function fixture(input: FixtureInput = {}): Command {
  const version = input.version ?? '1.2.4'
  const parentVersion = input.parentVersion ?? '1.2.3'
  const message =
    input.message ?? releaseCommitMessage({ version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT })
  const files = input.files ?? {
    'packages/setup/package.json': JSON.stringify({ version }),
    'package.json': JSON.stringify({ version }),
    [`docs/release-notes/v${version}.md`]: NOTES,
  }
  const tags = input.tags ?? { 'v1.2.3': BASE, 'v1.2.4': SHA }
  return (command, args) => {
    if (command === 'git') {
      if (args[0] === 'cat-file') {
        return args[2]?.startsWith(SHA) === true
          ? { status: 0, stdout: 'commit\n', stderr: '' }
          : { status: 1, stdout: '', stderr: 'missing' }
      }
      if (args[0] === 'show' && args[1] === '-s') {
        return { status: 0, stdout: message, stderr: '' }
      }
      if (args[0] === 'rev-list') {
        return { status: 0, stdout: `${SHA} ${PARENT}\n`, stderr: '' }
      }
      if (args[0] === 'merge-base') {
        if (args[3] === 'origin/main') {
          return input.onMain === false
            ? { status: 1, stdout: '', stderr: '' }
            : { status: 0, stdout: '', stderr: '' }
        }
        return input.baselineAncestor === false
          ? { status: 1, stdout: '', stderr: '' }
          : { status: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'describe') return { status: 0, stdout: 'v1.2.3\n', stderr: '' }
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        const ref = args[3] ?? ''
        const tag = /^refs\/tags\/(v[^^{]+)/u.exec(ref)?.[1]
        const target = tag === undefined ? undefined : tags[tag]
        return target === undefined
          ? { status: 1, stdout: '', stderr: '' }
          : { status: 0, stdout: `${target}\n`, stderr: '' }
      }
      if (args[0] === 'log') {
        return { status: 0, stdout: input.log ?? '', stderr: '' }
      }
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        const separator = spec.indexOf(':')
        const revision = spec.slice(0, separator)
        const path = spec.slice(separator + 1)
        if (revision === PARENT) {
          const parentFile = files[`parent:${path}`]
          if (parentFile !== undefined) return { status: 0, stdout: parentFile, stderr: '' }
          if (path === 'packages/setup/package.json') {
            return {
              status: 0,
              stdout: JSON.stringify({ version: parentVersion }),
              stderr: '',
            }
          }
          return { status: 1, stdout: '', stderr: 'missing' }
        }
        const content = files[path]
        return content === undefined
          ? { status: 1, stdout: '', stderr: 'missing' }
          : { status: 0, stdout: content, stderr: '' }
      }
    }
    if (command === 'gh' && args[0] === 'api' && args[1]?.includes('/statuses?') === true) {
      const endpoint = args[1]
      const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
      const page = Number(query.get('page') ?? '1')
      const perPage = Number(query.get('per_page') ?? '100')
      const statuses = input.statuses ?? []
      return {
        status: 0,
        stdout: JSON.stringify(statuses.slice((page - 1) * perPage, page * perPage)),
        stderr: '',
      }
    }
    if (
      command === 'gh' &&
      args[0] === 'api' &&
      args[1]?.includes('/actions/workflows/release.yml/runs?') === true
    ) {
      const endpoint = args[1]
      const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
      const page = Number(query.get('page') ?? '1')
      const perPage = Number(query.get('per_page') ?? '100')
      if (input.recoveryPageError?.page === page) return input.recoveryPageError.result
      if (input.recoveryPageBody?.page === page) {
        return { status: 0, stdout: input.recoveryPageBody.stdout, stderr: '' }
      }
      const runs = input.recoveryRuns ?? []
      return {
        status: 0,
        stdout: JSON.stringify({
          total_count: input.recoveryTotalCount ?? runs.length,
          workflow_runs: runs.slice((page - 1) * perPage, page * perPage),
        }),
        stderr: '',
      }
    }
    if (command === 'gh' && args[0] === 'run' && args[1] === 'list') {
      const eventIndex = args.indexOf('--event')
      const event = eventIndex >= 0 ? args[eventIndex + 1] : undefined
      const runs = event === 'push' ? (input.runs ?? []) : (input.recoveryRuns ?? [])
      return { status: 0, stdout: JSON.stringify(runs), stderr: '' }
    }
    if (command === 'gh' && args[0] === 'run' && args[1] === 'view') {
      const attemptAt = args.indexOf('--attempt')
      const attempt = attemptAt === -1 ? '1' : (args[attemptAt + 1] ?? '1')
      const key = `${args[2] ?? ''}:${attempt}`
      const jobError = input.jobErrors?.[key]
      if (jobError !== undefined) return jobError
      const jobs = input.jobs?.[key]
      return jobs === undefined
        ? { status: 1, stdout: '', stderr: 'run jobs not found' }
        : { status: 0, stdout: JSON.stringify({ jobs }), stderr: '' }
    }
    if (command === 'gh' && args[0] === 'release' && args[1] === 'view') {
      return input.release === true
        ? {
            status: 0,
            stdout: JSON.stringify({
              tagName: `v${version}`,
              isDraft: input.draft === true,
              url: `https://github.com/o/r/releases/tag/v${version}`,
            }),
            stderr: '',
          }
        : { status: 1, stdout: '', stderr: 'release not found' }
    }
    if (command === 'gh' && args[0] === 'api' && args[1]?.includes('/actions/runs?') === true) {
      if (input.pushError !== undefined) {
        return { status: 1, stdout: '', stderr: input.pushError }
      }
      const actors = input.pushActors ?? ['owner']
      return {
        status: 0,
        stdout: JSON.stringify({
          total_count: actors.length,
          workflow_runs: actors.map((login) => ({
            head_sha: SHA,
            event: 'push',
            actor: { login },
          })),
        }),
        stderr: '',
      }
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
      const issue = Number(args[2])
      const value = input.issues?.[issue]
      return value === undefined
        ? { status: 1, stdout: '', stderr: 'not found' }
        : { status: 0, stdout: JSON.stringify(value), stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` }
  }
}

function check(input: Parameters<typeof recoverRelease>[0]) {
  return recoverRelease({ repository: 'owner/repo', ...input })
}

function unrelatedRecoveryRuns(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => {
    const sequence = count - index
    const id = 1000 + sequence
    return {
      id,
      status: 'completed',
      conclusion: 'success',
      html_url: `https://github.com/owner/repo/actions/runs/${String(id)}`,
      name: 'release',
      display_title: 'release validation',
      event: 'workflow_dispatch',
      head_sha: PARENT,
      created_at: new Date(Date.parse('2026-12-14T06:15:00.000Z') + sequence * 1000).toISOString(),
    }
  })
}

function recoveryCloseoutFixture(
  recoveryRuns: readonly unknown[],
  extra: Partial<FixtureInput> = {},
) {
  const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
  const proposalText = '# Proposal\n\nFixes #7\n'
  return fixture({
    release: true,
    log: `${proposal}\n`,
    files: {
      'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
      'package.json': JSON.stringify({ version: '1.2.4' }),
      'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
      [`parent:${proposal}`]: proposalText,
      [proposal]: proposalText,
    },
    runs: [
      {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        headSha: SHA,
        event: 'push',
        displayTitle: 'release',
        name: 'release',
      },
    ],
    recoveryRuns,
    jobs: {
      '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
    },
    issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    ...extra,
  })
}

const closeoutRecoveryRun = {
  id: 8,
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://github.com/owner/repo/actions/runs/8',
  display_title: `release recovery ${SHA} close-issues`,
  event: 'workflow_dispatch',
  name: 'release',
  head_sha: PARENT,
  run_attempt: 1,
}

describe('verified release recovery', () => {
  it('resumes only the release stage when the expected tag already points to the verified SHA', () => {
    const result = check({ sha: SHA, stage: 'release', command: fixture() })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({
      automated: 'true',
      baseline_tag: 'v1.2.3',
      release_head: PARENT,
      version: '1.2.4',
      release_sha: SHA,
      resume_stage: 'release',
      resume: 'true',
      publish: 'false',
    })
    expect(result.reason).toMatch(/resume only the release stage/u)
  })

  it('refuses a tag on another SHA without moving it, a missing tag, and an existing Release', () => {
    const foreign = check({
      sha: SHA,
      stage: 'release',
      command: fixture({ tags: { 'v1.2.3': BASE, 'v1.2.4': PARENT } }),
    })
    expect(foreign.code).toBe(1)
    expect(foreign.errors.join(' ')).toMatch(/not moved|does not exist/u)
    const missing = check({
      sha: SHA,
      stage: 'release',
      command: fixture({ tags: { 'v1.2.3': BASE } }),
    })
    expect(missing.code).toBe(1)
    expect(missing.errors.join(' ')).toMatch(/does not exist|never creates/u)
    const exists = check({
      sha: SHA,
      stage: 'release',
      command: fixture({ release: true }),
    })
    expect(exists.code).toBe(1)
    expect(exists.errors.join(' ')).toMatch(/already exists/u)
  })

  it('resumes only the closeout stage when the Release exists and verifies issue state', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n'
    const command = fixture({
      release: true,
      log: `${proposal}\n`,
      files: {
        'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
        'package.json': JSON.stringify({ version: '1.2.4' }),
        'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
        [`parent:${proposal}`]: proposalText,
        [proposal]: proposalText,
      },
      issues: {
        7: { number: 7, state: 'OPEN', labels: [] },
      },
    })
    const result = check({ sha: SHA, stage: 'close-issues', command })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({
      baseline_tag: 'v1.2.3',
      release_head: PARENT,
      version: '1.2.4',
      resume_stage: 'close-issues',
      closeout_issues: '7',
    })
    const missingRelease = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({ release: false }),
    })
    expect(missingRelease.code).toBe(1)
    expect(missingRelease.errors.join(' ')).toMatch(/Release .* is missing/u)
    const badIssue = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
          [`parent:${proposal}`]: proposalText,
          [proposal]: proposalText,
        },
        issues: { 7: { number: 7, state: 5, labels: [] } },
      }),
    })
    expect(badIssue.code).toBe(1)
    expect(badIssue.errors.join(' ')).toMatch(/malformed/u)
  })

  it('uses the shared standalone Fixes rule for closeout recovery', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n    Fixes #8\n'
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
          [`parent:${proposal}`]: proposalText,
          [proposal]: proposalText,
        },
        issues: {
          7: { number: 7, state: 'OPEN', labels: [] },
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7' })
  })

  it('refuses recovery when the tracked notes omit or substitute the canonical issue links', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\nFixes #8\n'
    const baseFiles = {
      'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
      'package.json': JSON.stringify({ version: '1.2.4' }),
      [`parent:${proposal}`]: proposalText,
      [proposal]: proposalText,
    }
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const valid = check({
      sha: SHA,
      stage: 'release',
      command: fixture({
        message,
        log: `${proposal}\n`,
        tags: { 'v1.2.3': BASE, 'v1.2.4': SHA },
        files: { ...baseFiles, 'docs/release-notes/v1.2.4.md': notesWithIssues([7]) },
      }),
    })
    expect(valid.code).toBe(0)
    const removed = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        message,
        log: `${proposal}\n`,
        tags: { 'v1.2.3': BASE },
        files: { ...baseFiles, 'docs/release-notes/v1.2.4.md': NOTES },
      }),
    })
    expect(removed.code).toBe(1)
    expect(removed.errors.join(' ')).toMatch(/omit the eligible issue #7/u)
    const substituted = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        message,
        log: `${proposal}\n`,
        tags: { 'v1.2.3': BASE },
        files: { ...baseFiles, 'docs/release-notes/v1.2.4.md': notesWithIssues([8]) },
      }),
    })
    expect(substituted.code).toBe(1)
    expect(substituted.errors.join(' ')).toMatch(/unexpected issue #8/u)
  })

  it('requires the canonical issue link when an archived proposal carries an inline-code HTML comment marker', () => {
    const proposalText = '# Proposal\n\nPreserve the literal `<!--` marker.\n\nFixes #7\n'
    const run = (notes: string) => {
      const proposalPath = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
      return check({
        sha: SHA,
        stage: 'publish',
        command: fixture({
          log: `${proposalPath}\n`,
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            [`parent:${proposalPath}`]: proposalText,
            [proposalPath]: proposalText,
            'docs/release-notes/v1.2.4.md': notes,
          },
        }),
      })
    }
    const valid = run(notesWithIssues([7]))
    expect(valid.code).toBe(0)
    expect(valid.outputs.publish).toBe('true')
    const removed = run(NOTES)
    expect(removed.code).toBe(1)
    expect(removed.errors.join(' ')).toMatch(/omit the eligible issue #7/u)
  })

  it('rejects invalid prose, noncanonical notes, and inventory text while accepting canonical recovery', () => {
    const baseFiles = {
      'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
      'package.json': JSON.stringify({ version: '1.2.4' }),
    }
    const run = (notes: string) =>
      check({
        sha: SHA,
        stage: 'release',
        command: fixture({
          files: { ...baseFiles, 'docs/release-notes/v1.2.4.md': notes },
        }),
      })
    for (const summary of [
      'Windows Server',
      'Windows Server support.',
      'Windows Server and Microsoft Excel.',
      'Windows Server. Windows Server.',
      'Windows Defender and Microsoft Excel.',
      'Windows Defender. Windows Defender.',
      'My Files and Microsoft Excel.',
      'Build Tools for Visual Studio.',
      'Advanced Installer and Visual Studio.',
      'Advanced Installer update.',
      'Advanced Installer. Advanced Installer.',
      'Updated Microsoft Excel.',
      'Process Explorer update.',
      'Open WebUI support.',
      'Updates Publisher support.',
      'Updating Windows Server works.',
      'Updating Microsoft Excel works.',
      'Added Windows Server support.',
      'Installing Windows Defender works.',
      'Installing Microsoft Excel failed.',
      'The GitHub App works.',
      'Our Windows Server works.',
      'Restore Windows Server support.',
      'Enable Windows Server support.',
      'Fix Microsoft Excel export.',
      'Windows. Word. pnpm.',
      'Исправлен экспорт CSV в Microsoft Excel Online.',
      '\u200B\u200D\u2060\uFEFF',
      '**Fixed export** with _Excel_.',
      '+\nFixed CSV export.',
      '1.\nFixed CSV export.',
      'Fixed CSV export.\r## Unexpected',
      ' \tFixed CSV export.',
    ]) {
      const result = run(NOTES.replace('A patch release.', summary))
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
    const valid = run(NOTES.replace('A patch release.', 'Windows Server update fixes export.'))
    expect(valid.code).toBe(0)
    expect(valid.outputs.resume).toBe('true')
    for (const summary of [
      'The Windows Server installer works.',
      'Our Windows Server tests succeeded.',
      'Fixed export.',
      'Fixed export for «КонсультантПлюс».',
      'CSV Export works.',
      'Windows (CSV export).',
      'CSV export (Windows).',
      'Fixed CSV export in Microsoft Excel Online.',
      'Updated Microsoft Excel export handling.',
      'Improved login flow for Microsoft Excel Online.',
      'Improved GitHub App authentication for Microsoft Excel Online.',
      'Added support for Slack and Zoom.',
      'A patch release.',
      'Windows Server update fixes export.',
    ]) {
      const accepted = run(NOTES.replace('A patch release.', summary))
      expect(accepted.code).toBe(0)
      expect(accepted.outputs.resume).toBe('true')
    }
    const directLine = `- \`${SHA.slice(0, 12)}\``
    const canonicalInventory =
      '# dsh-studio 1.2.4\n\nFixed export.\n\n## Changes\n\n- #42\n\n## Direct commits\n\n' +
      directLine +
      '\n\n## Comparison\n\n[v1.2.3...' +
      PARENT.slice(0, 12) +
      '](https://github.com/owner/repo/compare/v1.2.3...' +
      PARENT +
      ')\n'
    const inventoryValid = run(canonicalInventory)
    expect(inventoryValid.code).toBe(0)
    expect(inventoryValid.outputs.resume).toBe('true')
    for (const notes of [
      canonicalInventory.replace('- #42', '- #42 www.example.com'),
      canonicalInventory.replace('- #42', '- #42 name@example.com'),
      canonicalInventory.replace(directLine, `${directLine} www.example.com`),
    ]) {
      const result = run(notes)
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  it('validates the publication stage and refuses an existing Release or invalid stage/SHA', () => {
    const publish = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE } }),
    })
    expect(publish.code).toBe(0)
    expect(publish.outputs).toMatchObject({
      baseline_tag: 'v1.2.3',
      release_head: PARENT,
      publish: 'true',
      resume_stage: 'publish',
    })
    const notOnMain = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE }, onMain: false }),
    })
    expect(notOnMain.code).toBe(1)
    expect(notOnMain.errors.join(' ')).toMatch(/main/u)
    const draftPublish = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE }, release: true, draft: true }),
    })
    expect(draftPublish.code).toBe(0)
    expect(draftPublish.outputs).toMatchObject({ publish: 'true' })
    const draftCloseout = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({ release: true, draft: true }),
    })
    expect(draftCloseout.code).toBe(1)
    expect(draftCloseout.errors.join(' ')).toMatch(/draft|missing/u)
    const exists = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({ release: true }),
    })
    expect(exists.code).toBe(1)
    const invalidStage = check({ sha: SHA, stage: 'archive', command: fixture() })
    expect(invalidStage.code).toBe(1)
    const invalidSha = check({ sha: 'abc', stage: 'release', command: fixture() })
    expect(invalidSha.code).toBe(1)
    const malformed = check({
      sha: SHA,
      stage: 'release',
      command: fixture({ message: 'release: 1.2.4\n\nBacklog-Release: 1.2.4\n' }),
    })
    expect(malformed.code).toBe(1)
    expect(malformed.errors.join(' ')).toMatch(/malformed|missing Release-Base/u)
  })

  it('accepts a manual version-changing release commit for recovery', () => {
    const result = check({
      sha: SHA,
      stage: 'release',
      command: fixture({
        message: 'Release v1.2.4\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).not.toHaveProperty('baseline_tag')
    expect(result.outputs).not.toHaveProperty('release_head')
    expect(result.outputs).toMatchObject({ automated: 'false', version: '1.2.4' })
    const historical = check({
      sha: SHA,
      stage: 'release',
      command: fixture({
        message: 'release: 1.2.4\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(historical.code).toBe(0)
    expect(historical.outputs).not.toHaveProperty('baseline_tag')
    expect(historical.outputs).not.toHaveProperty('release_head')
    expect(historical.outputs).toMatchObject({ automated: 'false', version: '1.2.4' })
  })

  it('rejects malformed automated recovery from the original push even when the dispatcher is the owner', () => {
    const previous = process.env['GITHUB_ACTOR']
    process.env['GITHUB_ACTOR'] = 'owner'
    try {
      const result = check({
        sha: SHA,
        stage: 'publish',
        command: fixture({
          message: 'release: 1.2.4\n',
          tags: { 'v1.2.3': BASE },
          pushActors: ['backlog[bot]'],
        }),
      })
      expect(result.code).toBe(1)
      expect(result.errors.join(' ')).toMatch(/malformed|without release trailers/u)
      expect(result.outputs).toEqual({})
    } finally {
      if (previous === undefined) delete process.env['GITHUB_ACTOR']
      else process.env['GITHUB_ACTOR'] = previous
    }
  })

  it('keeps historical manual recovery when the original push was the owner even if the dispatcher is automated', () => {
    const previous = process.env['GITHUB_ACTOR']
    process.env['GITHUB_ACTOR'] = 'backlog[bot]'
    try {
      const result = check({
        sha: SHA,
        stage: 'publish',
        command: fixture({
          message: 'release: 6.1.0\n',
          version: '6.1.0',
          parentVersion: '6.0.1',
          tags: { 'v6.0.1': BASE },
          pushActors: ['owner'],
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '6.1.0' }),
            'package.json': JSON.stringify({ version: '6.1.0' }),
          },
        }),
      })
      expect(result.code).toBe(0)
      expect(result.outputs).toMatchObject({ automated: 'false', publish: 'true' })
    } finally {
      if (previous === undefined) delete process.env['GITHUB_ACTOR']
      else process.env['GITHUB_ACTOR'] = previous
    }
  })

  it('fails closed when no original push run confirms an ambiguous release commit sender', () => {
    const result = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        message: 'release: 1.2.4\n',
        tags: { 'v1.2.3': BASE },
        pushActors: [],
      }),
    })
    expect(result.code).toBe(1)
    expect(result.errors.join(' ')).toMatch(/no original push run confirms/u)
  })

  it('refuses automated recovery when the Release-Base tag is outside Release-Head history', () => {
    const result = check({
      sha: SHA,
      stage: 'release',
      command: fixture({ baselineAncestor: false }),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/does not point into the history/u)
  })

  it('requires automated metadata from an automated original sender regardless of subject', () => {
    const result = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        message: 'chore: update packages\n',
        tags: { 'v1.2.3': BASE },
        pushActors: ['release[bot]'],
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/automated sender changed the release version/u)
    const missingNotes = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        tags: { 'v1.2.3': BASE },
        pushActors: ['release[bot]'],
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(missingNotes.code).toBe(1)
    expect(missingNotes.outputs).toEqual({})
    expect(missingNotes.errors.join(' ')).toMatch(/notes file .* is missing/u)
  })

  it('skips closeout recovery when workflow evidence confirms the closeout stage completed', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n'
    const files = {
      'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
      'package.json': JSON.stringify({ version: '1.2.4' }),
      'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
      [`parent:${proposal}`]: proposalText,
      [proposal]: proposalText,
    }
    const issues = {
      7: {
        number: 7,
        state: 'OPEN',
        labels: [],
        comments: [{ body: '<!-- dsh-studio:closed-by=v1.2.4 -->' }],
      },
    }
    const reopened = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files,
        issues,
        runs: [
          {
            databaseId: 5,
            status: 'completed',
            conclusion: 'success',
            headSha: SHA,
            event: 'push',
            displayTitle: 'release',
            name: 'release',
          },
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        },
      }),
    })
    expect(reopened.code).toBe(0)
    expect(reopened.outputs).toMatchObject({
      resume_stage: 'close-issues',
      closeout_issues: '',
      closeout_completed: 'true',
    })
    expect(reopened.reason).toMatch(/already completed/u)
    const recovered = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files,
        issues,
        runs: [
          {
            databaseId: 5,
            status: 'completed',
            conclusion: 'failure',
            headSha: SHA,
            event: 'push',
            displayTitle: 'release',
            name: 'release',
          },
        ],
        recoveryRuns: [
          {
            databaseId: 8,
            status: 'completed',
            conclusion: 'success',
            displayTitle: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
          },
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        },
      }),
    })
    expect(recovered.code).toBe(0)
    expect(recovered.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
  })

  it('does not treat a successful rerun that skipped close-issues as completed closeout', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n'
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
          [`parent:${proposal}`]: proposalText,
          [proposal]: proposalText,
        },
        issues: {
          7: {
            number: 7,
            state: 'OPEN',
            labels: [],
            comments: [{ body: '<!-- dsh-studio:closed-by=v1.2.4 -->' }],
          },
        },
        runs: [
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
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
  })

  it('does not confirm closeout from an earlier recovery when the push run vanished and a later recovery skipped close-issues', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
          {
            id: 8,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/8',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
        ],
        {
          runs: [],
          jobs: {
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
            '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
  })
  it('confirms closeout from an earlier recovery after the failed push boundary when a later recovery skipped closeout', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 12,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/12',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
        ],
        {
          runs: [
            {
              databaseId: 10,
              status: 'completed',
              conclusion: 'failure',
              headSha: SHA,
              event: 'push',
              displayTitle: 'release',
              name: 'release',
            },
          ],
          jobs: {
            '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
            '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
  })

  it('confirms closeout from an earlier recovery past the push boundary even when a newer recovery job is unreadable', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 12,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/12',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
        ],
        {
          runs: [
            {
              databaseId: 10,
              status: 'completed',
              conclusion: 'failure',
              headSha: SHA,
              event: 'push',
              displayTitle: 'release',
              name: 'release',
            },
          ],
          jobs: {
            '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
          jobErrors: {
            '12:1': { status: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
  })

  it('fails closed when a newer recovery after the push boundary skipped closeout and an older one is unreadable', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 12,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/12',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
        ],
        {
          runs: [
            {
              databaseId: 10,
              status: 'completed',
              conclusion: 'failure',
              headSha: SHA,
              event: 'push',
              displayTitle: 'release',
              name: 'release',
            },
          ],
          jobs: {
            '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
          },
          jobErrors: {
            '11:1': { status: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
          },
        },
      ),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/closeout completion .* could not be confirmed/u)
  })

  it('confirms closeout from a successful recovery when the push run vanished', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
          },
        ],
        {
          runs: [],
          jobs: {
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
  })

  it('ignores a stale closeout recovery before a persisted commit-status failure boundary', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
            created_at: '2026-12-14T06:14:00.000Z',
          },
          {
            id: 8,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/8',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
            created_at: '2026-12-14T06:10:00.000Z',
          },
        ],
        {
          runs: [],
          statuses: [
            {
              context: 'dsh-studio/closeout',
              state: 'failure',
              created_at: '2026-12-14T06:13:00.000Z',
            },
          ],
          jobs: {
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
            '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
  })

  it('confirms closeout after a persisted commit-status failure boundary when a later recovery skipped after an earlier success', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture(
        [
          {
            id: 12,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/12',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
            created_at: '2026-12-14T06:14:00.000Z',
          },
          {
            id: 11,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/repo/actions/runs/11',
            display_title: `release recovery ${SHA} close-issues`,
            event: 'workflow_dispatch',
            name: 'release',
            head_sha: PARENT,
            run_attempt: 1,
            created_at: '2026-12-14T06:13:30.000Z',
          },
        ],
        {
          runs: [],
          statuses: [
            {
              context: 'dsh-studio/closeout',
              state: 'failure',
              created_at: '2026-12-14T06:13:00.000Z',
            },
          ],
          jobs: {
            '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
            '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
          },
        },
      ),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
  })

  it('confirms closeout from the newest persisted success commit status without reading run history', () => {
    const calls: string[][] = []
    const base = fixture({
      release: true,
      runs: [],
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
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: (command, args) => {
        calls.push([command, ...args])
        return base(command, args)
      },
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
    expect(
      calls.some(
        (call) =>
          call[0] === 'gh' &&
          call[1] === 'run' &&
          (call[2] === 'list' || (call[1] === 'run' && call[2] === 'view')),
      ),
    ).toBe(false)
  })

  it('does not confirm closeout from a recovery dispatch for another stage', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n'
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
          [`parent:${proposal}`]: proposalText,
          [proposal]: proposalText,
        },
        issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
        runs: [
          {
            databaseId: 5,
            status: 'completed',
            conclusion: 'failure',
            headSha: SHA,
            event: 'push',
            displayTitle: 'release',
            name: 'release',
          },
        ],
        recoveryRuns: [
          {
            databaseId: 8,
            status: 'completed',
            conclusion: 'success',
            displayTitle: `release recovery ${SHA} publish`,
            event: 'workflow_dispatch',
            name: 'release',
          },
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
  })

  it('still resumes closeout for a commented open issue without confirmed completion', () => {
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = '# Proposal\n\nFixes #7\n'
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: `${proposal}\n`,
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
          [`parent:${proposal}`]: proposalText,
          [proposal]: proposalText,
        },
        issues: {
          7: {
            number: 7,
            state: 'OPEN',
            labels: [],
            comments: [{ body: '<!-- dsh-studio:closed-by=v1.2.4 -->' }],
          },
        },
        runs: [
          {
            databaseId: 5,
            status: 'completed',
            conclusion: 'failure',
            headSha: SHA,
            event: 'push',
            displayTitle: 'release',
            name: 'release',
          },
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
  })

  it.each(['publish', 'release'] as const)(
    'confirms closeout from a later %s recovery dispatch whose close-issues job succeeded',
    (stage) => {
      const result = check({
        sha: SHA,
        stage: 'close-issues',
        command: fixture({
          release: true,
          issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
          runs: [
            {
              databaseId: 5,
              status: 'completed',
              conclusion: 'failure',
              headSha: SHA,
              event: 'push',
              displayTitle: 'release',
              name: 'release',
            },
          ],
          recoveryRuns: [
            {
              databaseId: 8,
              status: 'completed',
              conclusion: 'success',
              displayTitle: `release recovery ${SHA} ${stage}`,
              event: 'workflow_dispatch',
              name: 'release',
            },
          ],
          jobs: {
            '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
        }),
      })
      expect(result.code).toBe(0)
      expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
      expect(result.reason).toMatch(/already completed/u)
    },
  )

  it.each(['publish', 'release'] as const)(
    'does not confirm closeout from a %s recovery dispatch whose close-issues job was skipped or failed',
    (stage) => {
      const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
      const proposalText = '# Proposal\n\nFixes #7\n'
      const files = {
        'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
        'package.json': JSON.stringify({ version: '1.2.4' }),
        'docs/release-notes/v1.2.4.md': notesWithIssues([7]),
        [`parent:${proposal}`]: proposalText,
        [proposal]: proposalText,
      }
      for (const conclusion of ['skipped', 'failure']) {
        const result = check({
          sha: SHA,
          stage: 'close-issues',
          command: fixture({
            release: true,
            log: `${proposal}\n`,
            files,
            issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
            runs: [
              {
                databaseId: 5,
                status: 'completed',
                conclusion: 'failure',
                headSha: SHA,
                event: 'push',
                displayTitle: 'release',
                name: 'release',
              },
            ],
            recoveryRuns: [
              {
                databaseId: 8,
                status: 'completed',
                conclusion: 'success',
                displayTitle: `release recovery ${SHA} ${stage}`,
                event: 'workflow_dispatch',
                name: 'release',
              },
            ],
            jobs: {
              '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
              '8:1': [{ name: 'close-issues', status: 'completed', conclusion }],
            },
          }),
        })
        expect(result.code).toBe(0)
        expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
      }
    },
  )

  it('confirms closeout after fifty-plus later workflow runs spanning pages', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture([...unrelatedRecoveryRuns(105), closeoutRecoveryRun]),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '', closeout_completed: 'true' })
    expect(result.reason).toMatch(/already completed/u)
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
    'fails closed when recovery history is %s before closeout proof',
    (_label, recovery) => {
      const result = check({
        sha: SHA,
        stage: 'close-issues',
        command: recoveryCloseoutFixture(unrelatedRecoveryRuns(100), recovery),
      })
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
      expect(result.errors.join(' ')).toMatch(/closeout completion .* could not be confirmed/u)
    },
  )

  it('stops recovery history paging at the original release run', () => {
    const calls: string[][] = []
    const base = recoveryCloseoutFixture(
      [
        ...unrelatedRecoveryRuns(105),
        {
          id: 4,
          status: 'completed',
          conclusion: 'success',
          display_title: 'validation before the release',
          event: 'workflow_dispatch',
          name: 'release',
          head_sha: PARENT,
        },
      ],
      { recoveryTotalCount: 500 },
    )
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: (command, args) => {
        calls.push([command, ...args])
        return base(command, args)
      },
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
    expect(
      calls.filter(
        (call) =>
          call[0] === 'gh' &&
          call[1] === 'api' &&
          (call[2] ?? '').includes('/actions/workflows/release.yml/runs?'),
      ),
    ).toHaveLength(2)
  })

  it('resumes closeout from a full-size GitHub recovery page projected by --jq', () => {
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
        url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}`,
        html_url: `https://github.com/owner/repo/actions/runs/${String(id)}`,
        pull_requests: [],
        created_at: new Date(Date.parse('2026-12-14T06:20:00.000Z') - index * 1000).toISOString(),
        updated_at: new Date(Date.parse('2026-12-14T06:20:00.000Z') - index * 1000).toISOString(),
        actor: { login: 'owner', id: 1, type: 'User', avatar_url: 'https://avatars.example/owner' },
        run_attempt: 1,
        referenced_workflows: [],
        jobs_url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}/jobs`,
        logs_url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}/logs`,
        check_suite_url: 'https://api.github.com/repos/owner/repo/check-suites/43',
        artifacts_url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}/artifacts`,
        cancel_url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}/cancel`,
        rerun_url: `https://api.github.com/repos/owner/repo/actions/runs/${String(id)}/rerun`,
        previous_attempt_url: null,
        workflow_url: 'https://api.github.com/repos/owner/repo/actions/workflows/release.yml',
        head_commit: {
          id: SHA,
          tree_id: 'f'.repeat(40),
          message: 'release commit detail '.repeat(500),
          timestamp: '2026-12-14T06:00:00.000Z',
          author: { name: 'owner', email: 'owner@example.test' },
          committer: { name: 'owner', email: 'owner@example.test' },
        },
        repository: { id: 1, name: 'repo', full_name: 'owner/repo', private: false },
        head_repository: { id: 1, name: 'repo', full_name: 'owner/repo', private: false },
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
    const base = recoveryCloseoutFixture([], {
      runs: [],
      jobs: {
        '5000:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
    })
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: (command, args) => {
        if (
          command === 'gh' &&
          args[0] === 'api' &&
          (args[1] ?? '').includes('/actions/workflows/release.yml/runs?')
        ) {
          const jqAt = args.indexOf('--jq')
          if (jqAt === -1) {
            return { status: null, stdout: '', stderr: 'spawnSync gh ENOBUFS' }
          }
          jqExpressions.push(args[jqAt + 1] ?? '')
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
          return { status: 0, stdout: output, stderr: '' }
        }
        return base(command, args)
      },
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
    expect(jqExpressions.length).toBeGreaterThan(0)
    for (const expression of jqExpressions) {
      expect(expression).toContain('.total_count')
      expect(expression).toContain('.workflow_runs[]')
      for (const field of projectedFields) expect(expression).toContain(field)
    }
  })

  it('keeps the newest persisted failure boundary across pages when a recovery falls between failures', () => {
    const olderAt = '2026-12-14T06:10:00.000Z'
    const recoveryAt = '2026-12-14T06:15:00.000Z'
    const newerAt = '2026-12-14T06:20:00.000Z'
    const statuses = [
      { context: 'dsh-studio/closeout', state: 'failure', created_at: newerAt },
      ...Array.from({ length: 99 }, (_, index) => ({
        context: `ci/other-${String(index)}`,
        state: 'success',
        created_at: new Date(Date.parse(newerAt) - (index + 1) * 1000).toISOString(),
      })),
      { context: 'dsh-studio/closeout', state: 'failure', created_at: olderAt },
    ]
    const calls: string[][] = []
    const base = recoveryCloseoutFixture(
      [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/owner/repo/actions/runs/11',
          display_title: `release recovery ${SHA} close-issues`,
          event: 'workflow_dispatch',
          name: 'release',
          head_sha: PARENT,
          run_attempt: 1,
          created_at: recoveryAt,
        },
      ],
      {
        runs: [],
        statuses,
        jobs: {
          '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        },
      },
    )
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: (command, args) => {
        calls.push([command, ...args])
        return base(command, args)
      },
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7', closeout_completed: 'false' })
    expect(
      calls.filter(
        (call) => call[0] === 'gh' && call[1] === 'api' && (call[2] ?? '').includes('/statuses?'),
      ),
    ).toHaveLength(2)
    expect(calls.some((call) => call[0] === 'gh' && call[1] === 'run' && call[2] === 'view')).toBe(
      false,
    )
  })

  it.each([
    ['unreadable JSON', '{', /unreadable JSON/u],
    ['no run list', JSON.stringify({ total_count: 0 }), /returned no run list/u],
    [
      'malformed run entry',
      JSON.stringify({ total_count: 1, workflow_runs: [42] }),
      /returned a malformed run entry/u,
    ],
    [
      'invalid total count',
      JSON.stringify({ total_count: '1', workflow_runs: [] }),
      /returned an invalid total count/u,
    ],
  ] as const)('fails closed when the projected recovery page is %s', (_label, stdout, message) => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: recoveryCloseoutFixture([], {
        runs: [],
        recoveryPageBody: { page: 1, stdout },
      }),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/closeout completion .* could not be confirmed/u)
    expect(result.errors.join(' ')).toMatch(message)
  })

  it('fails closed when the close-issues job history is unreadable and no other proof exists', () => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        runs: [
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
        ],
        jobs: {
          '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        },
        jobErrors: {
          '5:1': { status: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
        },
      }),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/closeout completion .* could not be confirmed/u)
    expect(result.errors.join(' ')).toMatch(/could not be read/u)
  })

  it.each([
    ['timeout', { status: null, stdout: '', stderr: 'gh run view timed out' }],
    ['error', { status: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' }],
  ] as const)('fails closed when gh run view reports a %s', (_label, failure) => {
    const result = check({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        runs: [
          {
            databaseId: 5,
            status: 'completed',
            conclusion: 'success',
            headSha: SHA,
            event: 'push',
            displayTitle: 'release',
            name: 'release',
          },
        ],
        jobErrors: { '5:1': failure },
      }),
    })
    expect(result.code).toBe(1)
    expect(result.outputs).toEqual({})
    expect(result.errors.join(' ')).toMatch(/closeout completion .* could not be confirmed/u)
    expect(result.errors.join(' ')).toMatch(/could not be read/u)
  })
  const canonicalPathNotes = `# dsh-studio 1.2.4\n\nFixed export.\n\n## Direct commits\n\n- \`${SHA.slice(0, 12)}\` fix: read fixtures/issues/123.json\n\n## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
  const recoverBaseFiles = {
    'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
    'package.json': JSON.stringify({ version: '1.2.4' }),
  }
  const recoverPublish = (notes: string) =>
    check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        files: { ...recoverBaseFiles, 'docs/release-notes/v1.2.4.md': notes },
      }),
    })

  it('recovers canonical notes with file-path commit subjects and rejects foreign issue links', () => {
    const valid = recoverPublish(canonicalPathNotes)
    expect(valid.code).toBe(0)
    expect(valid.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    const validSummary = recoverPublish(
      canonicalPathNotes.replace('Fixed export.', 'Fixed export. See fixtures/issues/123.json.'),
    )
    expect(validSummary.code).toBe(0)
    expect(validSummary.outputs.publish).toBe('true')
    for (const summary of [
      'Fixed export. See https://github.com/owner/repo/issues/9.',
      'Fixed export. See https://github.com/other/repo/issues/9.',
      'Fixed export. See github.com/owner/repo/issues/9.',
    ]) {
      const result = recoverPublish(canonicalPathNotes.replace('Fixed export.', summary))
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  it('rejects shortened GitHub issue references in summaries during recovery and accepts rendered notes', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [{ number: 42, title: 'An ordinary pull request', automation: false }],
      commits: [],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const rendered = renderReleaseNotes(evidence, 'Fixed export for owner/other#123 and #99.')
    expect(rendered).not.toContain('owner/other#123')
    expect(rendered).not.toContain('#99')
    expect(rendered).toContain('- #42 An ordinary pull request')
    const accepted = recoverPublish(rendered)
    expect(accepted.code).toBe(0)
    expect(accepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    const canonical = renderReleaseNotes(evidence, 'Fixed export.')
    for (const summary of [
      'Fixed export for owner/other#123.',
      'Fixed export for owner/repo#99.',
      'Fixed export for #99.',
      'Fixed export for GH-99.',
    ]) {
      const rejected = recoverPublish(canonical.replace('Fixed export.', summary))
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
      expect(rejected.errors.join(' ')).toContain('the notes carry a link in the summary')
    }
  })
  it('rejects shortened GitHub issue references in inventory during recovery and accepts rendered notes', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix export for other/project#99', automation: false },
        { number: 43, title: 'https://example.com/bug', automation: false },
      ],
      commits: [
        { sha: SHA, subject: 'docs: refs #91', path: 'direct' as const },
        { sha: BASE, subject: 'https://example.com/bug', path: 'direct' as const },
      ],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const rendered = renderReleaseNotes(evidence, 'Fixed export.')
    expect(rendered).toContain(
      '## Changes\n\n- #42 Fix export for\n- #43\n\n## Direct commits\n\n' +
        `- \`${SHA.slice(0, 12)}\` docs: refs\n- \`${BASE.slice(0, 12)}\`\n`,
    )
    expect(rendered).not.toMatch(/#99|#91|other\/project|example\.com/u)
    const accepted = recoverPublish(rendered)
    expect(accepted.code).toBe(0)
    expect(accepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    for (const [canonical, injected] of [
      ['- #42 Fix export for', '- #42 Fix export for other/project#99'],
      [`- \`${SHA.slice(0, 12)}\` docs: refs`, `- \`${SHA.slice(0, 12)}\` docs: refs #91`],
    ] as const) {
      const crafted = rendered.replace(canonical, injected)
      expect(crafted).not.toBe(rendered)
      const rejected = recoverPublish(crafted)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
  })
  it('rejects prototype entities and entity-encoded URLs during recovery', () => {
    for (const summary of [
      '&constructor;',
      '&CONSTRUCTOR;',
      '&toString;',
      'Fixed export. See www&period;example.com',
      'Fixed export. See https&colon;//github.com/owner/project/issues&sol;999.',
    ]) {
      const result = recoverPublish(NOTES.replace('A patch release.', summary))
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
    const entityInventory = canonicalPathNotes.replace(
      'fix: read fixtures/issues/123.json',
      'Fix export via www&period;example.com',
    )
    const rejected = recoverPublish(entityInventory)
    expect(rejected.code).toBe(1)
    expect(rejected.outputs).toEqual({})
  })

  it('enforces canonical section bodies and blank-line separators during recovery', () => {
    for (const notes of [
      canonicalPathNotes.replace('## Direct commits', '## Completed issues\n\n## Direct commits'),
      canonicalPathNotes.replace('\n\n## Comparison', '\n## Comparison'),
      canonicalPathNotes.replace('## Direct commits', '## Changes\n\n## Direct commits'),
      canonicalPathNotes.replace(
        `- \`${SHA.slice(0, 12)}\` fix: read fixtures/issues/123.json\n\n`,
        '',
      ),
    ]) {
      expect(notes).not.toBe(canonicalPathNotes)
      const result = recoverPublish(notes)
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  it('rejects Markdown emphasis in inventory entries during recovery', () => {
    const directEntry = `- \`${SHA.slice(0, 12)}\` fix: read fixtures/issues/123.json`
    const emphasizedDirect = canonicalPathNotes.replace(
      directEntry,
      `- \`${SHA.slice(0, 12)}\` **Fix export** for _CSV_`,
    )
    const directResult = recoverPublish(emphasizedDirect)
    expect(directResult.code).toBe(1)
    expect(directResult.outputs).toEqual({})
    const emphasizedPr = canonicalPathNotes.replace(
      '## Direct commits',
      '## Changes\n\n- #42 **Fix export**\n\n## Direct commits',
    )
    const prResult = recoverPublish(emphasizedPr)
    expect(prResult.code).toBe(1)
    expect(prResult.outputs).toEqual({})
    const sanitized = canonicalPathNotes
      .replace(directEntry, `- \`${SHA.slice(0, 12)}\` Fix export for CSV`)
      .replace('## Direct commits', '## Changes\n\n- #42 Fix export\n\n## Direct commits')
    const accepted = recoverPublish(sanitized)
    expect(accepted.code).toBe(0)
    expect(accepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
  })

  it('recovers rendered notes with invisible entity characters removed from URL-only inventory entries', () => {
    const direct = 'd4'.repeat(20)
    const notes = renderReleaseNotes(
      {
        version: '1.2.4',
        repository: 'owner/repo',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: PARENT,
        changes: [],
        pullRequests: [
          { number: 42, title: 'https:&#8203;//example.com', automation: false },
          { number: 45, title: 'www&#8203;.example.com', automation: false },
          { number: 46, title: 'https:\u200B//example.com', automation: false },
        ],
        commits: [
          { sha: direct, subject: 'https:&#8203;//example.com', path: 'direct' },
          { sha: BASE, subject: 'www&#8203;.example.com', path: 'direct' },
          { sha: SHA, subject: 'https:\u200B//example.com', path: 'direct' },
        ],
        changedFiles: [],
        filesTruncated: false,
        issues: [],
      },
      'Fixed export.',
    )
    expect(notes).toContain('## Changes\n\n- #42\n- #45\n- #46\n')
    expect(notes).toContain(
      `## Direct commits\n\n- \`${direct.slice(0, 12)}\`\n- \`${BASE.slice(0, 12)}\`\n- \`${SHA.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/example\.com/u)
    const valid = recoverPublish(notes)
    expect(valid.code).toBe(0)
    expect(valid.outputs).toMatchObject({ publish: 'true', resume: 'true' })
  })

  it('rejects extra unresolved-only summary lines during recovery for pinned exclusions and empty issue sets', () => {
    const proposalA = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalB = 'openspec/changes/archive/2026-11-25-beta/proposal.md'
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const run = (notes: string) =>
      check({
        sha: SHA,
        stage: 'publish',
        command: fixture({
          message,
          log: `${proposalA}\n${proposalB}\n`,
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            [`parent:${proposalA}`]: '# Proposal\n\nFixes #7\n',
            [proposalA]: '# Proposal\n\nFixes #7\n',
            [`parent:${proposalB}`]: '# Proposal\n\nFixes #8\n',
            [proposalB]: '# Proposal\n\nFixes #8\n',
            'docs/release-notes/v1.2.4.md': notes,
          },
        }),
      })
    const canonical = notesWithIssues([7])
    const rejected = run(canonical.replace('A patch release.', 'Fixed export.\n&constructor;'))
    expect(rejected.code).toBe(1)
    expect(rejected.outputs).toEqual({})
    expect(rejected.errors.join(' ')).toContain(
      'the notes do not match the canonical release-notes document',
    )
    const accepted = run(canonical.replace('A patch release.', 'Fixed export.'))
    expect(accepted.code).toBe(0)
    expect(accepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    const inline = run(canonical.replace('A patch release.', 'Fixed export. &constructor;'))
    expect(inline.code).toBe(0)
    expect(inline.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    const emptyRejected = recoverPublish(
      NOTES.replace('A patch release.', 'Fixed export.\n&constructor;'),
    )
    expect(emptyRejected.code).toBe(1)
    expect(emptyRejected.outputs).toEqual({})
    expect(emptyRejected.errors.join(' ')).toContain(
      'the notes do not match the canonical release-notes document',
    )
    const emptyAccepted = recoverPublish(NOTES.replace('A patch release.', 'Fixed export.'))
    expect(emptyAccepted.code).toBe(0)
    expect(emptyAccepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
  })

  it('recovers rendered notes whose emphasized URL inventory entries are bare', () => {
    const direct = 'd4'.repeat(20)
    const notes = renderReleaseNotes(
      {
        version: '1.2.4',
        repository: 'owner/repo',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: PARENT,
        changes: [],
        pullRequests: [
          { number: 42, title: '_https://example.com_', automation: false },
          { number: 43, title: '__www.example.com__', automation: false },
        ],
        commits: [
          { sha: direct, subject: '__www.example.com__', path: 'direct' },
          { sha: BASE, subject: '_https://example.com_', path: 'direct' },
        ],
        changedFiles: [],
        filesTruncated: false,
        issues: [],
      },
      'Fixed export.',
    )
    expect(notes).toContain('## Changes\n\n- #42\n- #43\n')
    expect(notes).not.toMatch(/example\.com/u)
    const valid = recoverPublish(notes)
    expect(valid.code).toBe(0)
    expect(valid.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    for (const mutated of [
      notes.replace('- #42', '- #42 _https://example.com_'),
      notes.replace(
        `- \`${direct.slice(0, 12)}\``,
        `- \`${direct.slice(0, 12)}\` __www.example.com__`,
      ),
      notes.replace(`- \`${BASE.slice(0, 12)}\``, `- \`${BASE.slice(0, 12)}\` www.example.com`),
    ]) {
      const rejected = recoverPublish(mutated)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
  })
  it('recovers rendered notes with fixed-point entity cleanup and control separators', () => {
    const direct = 'd4'.repeat(20)
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix &amp;nbsp; decoding', automation: false },
        { number: 43, title: 'https&amp;colon;//example.com', automation: false },
        { number: 44, title: 'Fixed&#9;CSV export.', automation: false },
        { number: 45, title: 'Fixed export.\thttps://example.com', automation: false },
      ],
      commits: [
        { sha: direct, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' as const },
        { sha: BASE, subject: 'https&amp;colon;//example.com', path: 'direct' as const },
        { sha: SHA, subject: 'Fixed&#9;CSV export.', path: 'direct' as const },
      ],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    for (const [draft, cleaned] of [
      ['Fixed\tCSV export.', 'Fixed CSV export.'],
      ['Fixed&#9;CSV export.', 'Fixed CSV export.'],
      ['Fixed export.\thttps://example.com', 'Fixed export.'],
    ] as const) {
      const notes = renderReleaseNotes(evidence, draft)
      expect(notes).toContain(`\n\n${cleaned}\n\n`)
      expect(notes).toContain(
        '## Changes\n\n- #42 Fix decoding\n- #43\n- #44 Fixed CSV export.\n- #45 Fixed export.\n',
      )
      expect(notes).toContain(
        `## Direct commits\n\n- \`${direct.slice(0, 12)}\` Fix encoding\n- \`${BASE.slice(0, 12)}\`\n- \`${SHA.slice(0, 12)}\` Fixed CSV export.\n`,
      )
      expect(notes).not.toMatch(/&(?:amp|nbsp|colon|lt);/u)
      const valid = recoverPublish(notes)
      expect(valid.code).toBe(0)
      expect(valid.outputs).toMatchObject({ publish: 'true', resume: 'true' })
    }
  })

  it('recovers rendered notes with fixed-point cleanup for pinned exclusions', () => {
    const proposalA = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalB = 'openspec/changes/archive/2026-11-25-beta/proposal.md'
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const direct = 'd4'.repeat(20)
    const notes = renderReleaseNotes(
      {
        version: '1.2.4',
        repository: 'owner/repo',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: PARENT,
        changes: [],
        pullRequests: [{ number: 43, title: 'https&amp;colon;//example.com', automation: false }],
        commits: [
          { sha: direct, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' as const },
        ],
        changedFiles: [],
        filesTruncated: false,
        issues: [7],
      },
      'Fixed\tCSV export.',
    )
    expect(notes).toContain(
      '## Completed issues\n\n- [#7](https://github.com/owner/repo/issues/7)\n\n',
    )
    expect(notes).not.toContain('/issues/8')
    expect(notes).toContain('## Changes\n\n- #43\n')
    expect(notes).toContain(`- \`${direct.slice(0, 12)}\` Fix encoding\n`)
    const result = check({
      sha: SHA,
      stage: 'publish',
      command: fixture({
        message,
        log: `${proposalA}\n${proposalB}\n`,
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          [`parent:${proposalA}`]: '# Proposal\n\nFixes #7\n',
          [proposalA]: '# Proposal\n\nFixes #7\n',
          [`parent:${proposalB}`]: '# Proposal\n\nFixes #8\n',
          [proposalB]: '# Proposal\n\nFixes #8\n',
          'docs/release-notes/v1.2.4.md': notes,
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ publish: 'true', resume: 'true' })
  })

  it('rejects hidden-block-only rendered notes and recovers inline-comment notes', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [],
      commits: [],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    for (const draft of ['<!--\nFixed export.\n-->', '~~~text release notes\n~~~']) {
      const notes = renderReleaseNotes(evidence, draft)
      expect(notes).not.toContain('Fixed export.')
      const rejected = recoverPublish(notes)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
      expect(rejected.errors.join(' ')).toContain('meaningful English summary')
    }
    const inline = renderReleaseNotes(evidence, 'Fixed export. <!-- done -->')
    expect(inline).toContain('\n\nFixed export.\n\n')
    const accepted = recoverPublish(inline)
    expect(accepted.code).toBe(0)
    expect(accepted.outputs).toMatchObject({ publish: 'true', resume: 'true' })
  })
})
