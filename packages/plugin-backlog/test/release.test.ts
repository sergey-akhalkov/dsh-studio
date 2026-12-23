import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseFixes } from '../../../scripts/lib/release-window.ts'
import { createReleaseBoundaryFixture } from '../../../scripts/test/release-boundary-fixture.ts'
import {
  type CommandResult,
  type CommandRunner,
  defaultCommandRunner,
} from '../src/host/command.ts'
import {
  attributedIssues,
  classifyChangeText,
  declaredClassification,
  nextVersion,
  paginatedReleases,
  planReleaseWindow,
} from '../src/host/release.ts'
import { writeIdentity } from '../src/host/state.ts'

const TAG_COMMIT = 'a1'.repeat(20)
const HEAD = 'b2'.repeat(20)
const DIRECT = 'c3'.repeat(20)
const ORDINARY = 'd4'.repeat(20)
const AUTOMATION = 'e5'.repeat(20)
const LOCAL = 'f6'.repeat(20)
const ROOT = '/fixture/automation'
const SCRIPT = join(ROOT, 'scripts', 'release-window.ts')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'stub failure'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly env?: NodeJS.ProcessEnv
}

class Stub implements CommandRunner {
  readonly calls: RecordedCall[] = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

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
    return Promise.resolve(this.handle(command, args))
  }
}

interface ArchivedFixture {
  readonly directory: string
  readonly proposal: string
  readonly fixes?: readonly number[]
  readonly specs?: Readonly<Record<string, string>>
  readonly metadata?: string
  readonly missing?: readonly string[]
  readonly design?: string
  readonly tasks?: string
}

interface Scenario {
  readonly root?: string
  readonly tag?: string
  readonly tagVersion?: string
  readonly headVersion?: string
  readonly setupVersion?: string
  readonly tagSetupVersion?: string
  readonly missingTagSetup?: boolean
  readonly headEqualsTag?: boolean
  readonly ancestor?: boolean
  readonly commits?: ReadonlyArray<{ sha: string; subject: string; body?: string }>
  readonly parents?: Readonly<Record<string, readonly string[]>>
  readonly revLists?: Readonly<Record<string, readonly string[]>>
  readonly failRevLists?: readonly string[]
  readonly archived?: readonly ArchivedFixture[]
  readonly files?: readonly string[]
  readonly releases?: readonly unknown[]
  readonly merged?: readonly unknown[]
  readonly open?: readonly unknown[]
  readonly labels?: readonly unknown[]
  readonly concerns?: readonly string[]
  readonly script?: CommandResult
  readonly bodiesError?: boolean
  readonly releasesRaw?: string
  readonly mergedRaw?: string
  readonly openRaw?: string
  readonly issuesRaw?: string
}

function changeNameOf(directory: string): string {
  const name = directory.split('/').pop() ?? directory
  return name.replace(/^\d{4}-\d{2}-\d{2}-/u, '')
}

function scenarioFixture(input: Scenario): {
  git: Stub
  gh: Stub
  runner: Stub
  head: string
  tag: string
} {
  const tag = input.tag ?? 'v6.1.0'
  const root = input.root ?? ROOT
  const script = join(root, 'scripts', 'release-window.ts')
  const head = input.headEqualsTag === true ? TAG_COMMIT : HEAD
  const commits = input.commits ?? []
  const archived = input.archived ?? []
  const fixesOf = (entry: ArchivedFixture): readonly number[] =>
    entry.fixes ?? parseFixes(entry.proposal)
  const specPaths = archived.flatMap((entry) => [
    `${entry.directory}/proposal.md`,
    ...(entry.metadata === undefined ? [] : [`${entry.directory}/.openspec.yaml`]),
    ...Object.keys(entry.specs ?? {}).map((path) => `${entry.directory}/${path}`),
  ])
  const git = new Stub((command, args) => {
    if (command !== 'git') return failed(`unexpected command ${command}`)
    const sub = args[0]
    if (sub === 'fetch') return ok()
    if (sub === 'rev-parse') {
      if (args[1] === 'origin/main') return ok(`${head}\n`)
      return /^refs\/tags\/.+\^\{commit\}$/u.test(args[1] ?? '') ? ok(`${TAG_COMMIT}\n`) : failed()
    }
    if (sub === 'merge-base') return input.ancestor === false ? failed() : ok()
    if (sub === 'tag') return ok(`${tag}\n`)
    if (sub === 'show') {
      const spec = args[1] ?? ''
      const separator = spec.indexOf(':')
      const revision = spec.slice(0, separator)
      const path = spec.slice(separator + 1)
      if (path === 'package.json') {
        const version =
          revision === head ? (input.headVersion ?? '6.1.0') : (input.tagVersion ?? '6.1.0')
        return ok(JSON.stringify({ version }))
      }
      if (path === 'packages/setup/package.json') {
        if (revision !== head && input.missingTagSetup === true) return failed('no such path')
        const version =
          revision === head ? (input.setupVersion ?? '6.1.0') : (input.tagSetupVersion ?? '6.1.0')
        return ok(JSON.stringify({ version }))
      }
      const archivedEntry = archived.find((entry) => path.startsWith(`${entry.directory}/`))
      if (
        archivedEntry?.missing?.some((name) => path === `${archivedEntry.directory}/${name}`) ===
        true
      ) {
        return failed('no such path')
      }
      if (path.endsWith('/.openspec.yaml')) {
        return archivedEntry?.metadata === undefined
          ? failed('no such path')
          : ok(archivedEntry.metadata)
      }
      const proposal = archived.find((entry) => path === `${entry.directory}/proposal.md`)
      if (proposal !== undefined) return ok(proposal.proposal)
      if (path.endsWith('/design.md')) return ok(archivedEntry?.design ?? '# Design\n')
      if (path.endsWith('/tasks.md')) return ok(archivedEntry?.tasks ?? '- [x] 1.1 Done\n')
      for (const entry of archived) {
        for (const [name, text] of Object.entries(entry.specs ?? {})) {
          if (path === `${entry.directory}/${name}`) return ok(text)
        }
      }
      return failed('no such path')
    }
    if (sub === 'ls-tree') {
      const prefix = args.at(-1) ?? ''
      return ok(
        specPaths
          .filter((path) => path.startsWith(prefix))
          .map((path) => `${path}\n`)
          .join(''),
      )
    }
    if (sub === 'log') {
      if (args.includes('--diff-filter=A')) {
        return ok(archived.map((entry) => `\n${entry.directory}/proposal.md\n`).join(''))
      }
      const withBody = (args[1] ?? '').includes('%b')
      if (withBody && input.bodiesError === true)
        return failed('the commit bodies could not be read')
      return ok(
        commits
          .map(
            (commit) =>
              `${commit.sha}\u001f${withBody ? (commit.body ?? '') : commit.subject}\u001e\n`,
          )
          .join(''),
      )
    }
    if (sub === 'diff') return ok(input.files?.map((file) => `${file}\n`).join('') ?? '')
    if (sub === 'rev-list') {
      if (input.failRevLists?.includes(args[1] ?? '')) return failed('fatal: history read failed')
      if (args[1] === '--parents') {
        const sha = args.at(-1) ?? ''
        const parents = input.parents?.[sha]
        if (parents === undefined) return failed(`unknown commit ${sha}`)
        return ok(`${[sha, ...parents].join(' ')}\n`)
      }
      const revision = args[1] ?? ''
      const merge = /^(.+)\^2$/u.exec(revision)?.[1]
      if (merge !== undefined && (input.parents?.[merge]?.length ?? 0) < 2) {
        return failed(`fatal: ambiguous argument '${revision}': unknown revision`)
      }
      const commits = input.revLists?.[revision] ?? []
      return ok(commits.map((commit) => `${commit}\n`).join(''))
    }
    return failed(`unexpected git ${sub ?? ''}`)
  })
  const gh = new Stub((command, args) => {
    if (command !== 'gh') return failed(`unexpected command ${command}`)
    if (args[0] === 'api') {
      const endpoint = args[args.length - 1] ?? ''
      if (endpoint.includes('/statuses?')) return ok('[]')
      if (endpoint.includes('/releases')) {
        if (input.releasesRaw !== undefined) return ok(input.releasesRaw)
        const releases = (
          input.releases ?? [
            {
              tagName: tag,
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-12-01T00:00:00Z',
            },
          ]
        ).map((entry) => {
          const record = (entry ?? {}) as Record<string, unknown>
          return {
            tag_name: record['tagName'],
            draft: record['isDraft'],
            prerelease: record['isPrerelease'],
            published_at: record['publishedAt'],
          }
        })
        return ok(JSON.stringify([releases]))
      }
      if (endpoint.includes('/pulls?')) {
        const merged = endpoint.includes('state=closed')
        if (merged && input.mergedRaw !== undefined) return ok(input.mergedRaw)
        if (!merged && input.openRaw !== undefined) return ok(input.openRaw)
        const normalize = (entry: unknown): unknown =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry)
            ? {
                baseRefName: 'main',
                author: { login: 'app/dsh-agent', id: 4242 },
                headRepositoryOwner: { login: 'owner' },
                ...(entry as Record<string, unknown>),
              }
            : entry
        const entries = merged ? (input.merged ?? []) : (input.open ?? [])
        return ok(
          JSON.stringify([
            entries.map(normalize).map((entry) => {
              const record = entry as Record<string, unknown>
              const author = (record['author'] ?? {}) as Record<string, unknown>
              const owner = (record['headRepositoryOwner'] ?? {}) as Record<string, unknown>
              const mergeCommit = (record['mergeCommit'] ?? undefined) as
                | Record<string, unknown>
                | undefined
              return {
                number: record['number'],
                title: record['title'],
                body: record['body'],
                merged_at: '2026-12-01T00:00:00Z',
                merge_commit_sha: mergeCommit?.['oid'],
                head: {
                  ref: record['headRefName'],
                  repo: { owner: { login: owner['login'] } },
                },
                base: { ref: record['baseRefName'] },
                user: { login: author['login'], id: author['id'] },
              }
            }),
          ]),
        )
      }
      const issueMatch = /\/issues\/(\d+)$/u.exec(endpoint)
      if (issueMatch?.[1] !== undefined) {
        if (input.issuesRaw !== undefined) return ok(input.issuesRaw)
        const number = Number(issueMatch[1])
        const defaultLabels = [...new Set(archived.flatMap((entry) => fixesOf(entry)))].map(
          (issue) => ({ number: issue, labels: [] }),
        )
        const source = input.labels ?? defaultLabels
        const found = source.find(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as { number?: unknown }).number === number,
        )
        if (found === undefined) return failed('missing')
        return ok(JSON.stringify(found))
      }
      return failed(`unexpected gh api ${endpoint}`)
    }
    if (args[0] === 'release' && args[1] === 'list') {
      if (input.releasesRaw !== undefined) return ok(input.releasesRaw)
      return ok(
        JSON.stringify(
          input.releases ?? [
            {
              tagName: tag,
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-12-01T00:00:00Z',
            },
          ],
        ),
      )
    }
    if (args[0] === 'pr' && args[1] === 'list') {
      if (args.includes('merged') && input.mergedRaw !== undefined) return ok(input.mergedRaw)
      if (!args.includes('merged') && input.openRaw !== undefined) return ok(input.openRaw)
      const normalize = (entry: unknown): unknown =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry)
          ? {
              baseRefName: 'main',
              author: { login: 'app/dsh-agent', id: 4242 },
              headRepositoryOwner: { login: 'owner' },
              ...(entry as Record<string, unknown>),
            }
          : entry
      return ok(
        JSON.stringify(
          args.includes('merged')
            ? (input.merged ?? []).map(normalize)
            : (input.open ?? []).map(normalize),
        ),
      )
    }
    if (args[0] === 'repo' && args[1] === 'view') {
      return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
    }
    if (args[0] === 'issue' && args[1] === 'list') {
      if (input.issuesRaw !== undefined) return ok(input.issuesRaw)
      const defaultLabels = [...new Set(archived.flatMap((entry) => fixesOf(entry)))].map(
        (issue) => ({ number: issue, labels: [] }),
      )
      return ok(JSON.stringify(input.labels ?? defaultLabels))
    }
    return failed(`unexpected gh ${args[0] ?? ''}`)
  })
  const windowIssues = [...new Set(archived.flatMap((entry) => fixesOf(entry)))].sort(
    (left, right) => left - right,
  )
  const window = {
    from: tag,
    to: head,
    changes: archived.map((entry) => {
      const name = changeNameOf(entry.directory)
      return {
        name,
        date: '',
        changePath: entry.directory,
        fixes: [...fixesOf(entry)],
      }
    }),
    issues: windowIssues.map((issue) => {
      const origin = archived.find((entry) => fixesOf(entry).includes(issue))
      return {
        issue,
        change: changeNameOf(origin?.directory ?? ''),
        date: '',
        changePath: origin?.directory ?? '',
        alsoNamedBy: [],
      }
    }),
  }
  const runner = new Stub((command, args) => {
    if (command !== process.execPath) return failed(`unexpected command ${command}`)
    if (args[0] !== script) return failed(`unexpected script ${args[0] ?? ''}`)
    return input.script ?? ok(JSON.stringify(window))
  })
  return { git, gh, runner, head, tag }
}

/** A short window of one direct commit, for the cases that only vary one input. */
const DIRECT_COMMIT = [{ sha: DIRECT, subject: 'docs: describe the release' }]

describe('release window planning', () => {
  it('returns no_changes when remote main equals the published release', async () => {
    const fixture = scenarioFixture({ headEqualsTag: true })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('no_changes')
    expect(plan.classification).toBe('empty')
    expect(plan.version).toBeUndefined()
    expect(plan.commits).toEqual([])
    expect(plan.issues).toEqual([])
    expect(fixture.runner.calls).toEqual([])
  })

  it('reports a competing release pull request on an empty window while keeping no_changes', async () => {
    const competing = scenarioFixture({
      headEqualsTag: true,
      open: [{ number: 52, headRefName: 'automation/release/1.2.4' }],
    })
    const reported = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: competing.git,
      gh: competing.gh,
      runner: competing.runner,
      token: 'token',
    })
    expect(reported.decision).toBe('no_changes')
    expect(reported.classification).toBe('empty')
    expect(reported.version).toBeUndefined()
    expect(reported.deferred).toBe(true)
    expect(reported.competingReleasePullRequest).toBe(52)
    expect(reported.reason).toContain('#52')
    expect(reported.reason).toContain('defers publication')
    expect(competing.runner.calls).toEqual([])

    const ordinary = scenarioFixture({
      headEqualsTag: true,
      open: [{ number: 60, headRefName: 'automation/impl/beta' }],
    })
    const pending = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: ordinary.git,
      gh: ordinary.gh,
      runner: ordinary.runner,
      token: 'token',
    })
    expect(pending.decision).toBe('no_changes')
    expect(pending.deferred).toBe(false)
    expect(pending.competingReleasePullRequest).toBeUndefined()
  })

  it('selects a patch for documentation and internal-test changes', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: DIRECT, subject: 'docs: describe the release' },
        { sha: 'f7'.repeat(20), subject: 'test: cover the release' },
      ],
      files: ['docs/releasing.md', 'scripts/test/close-issues.test.ts'],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
    expect(plan.commits.map((commit) => commit.path)).toEqual(['direct', 'direct'])
    expect(plan.changedFiles).toEqual(['docs/releasing.md', 'scripts/test/close-issues.test.ts'])
    expect(fixture.runner.calls[0]?.args).toEqual([
      SCRIPT,
      '--json',
      '--from',
      'v6.1.0',
      '--to',
      HEAD,
    ])
  })

  it('includes direct commits, ordinary merged pull requests, and automation implementations', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: DIRECT, subject: 'docs: describe the release' },
        { sha: ORDINARY, subject: 'Add the ordinary pull request' },
        { sha: AUTOMATION, subject: 'Implement alpha' },
      ],
      merged: [
        {
          number: 41,
          headRefName: 'feature/ordinary',
          mergeCommit: { oid: ORDINARY },
          title: 'An ordinary pull request',
          body: '',
        },
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Refs #7\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nPreserve column order in exported CSV files.\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- a requirement\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.commits.map((commit) => commit.path)).toEqual([
      'direct',
      'pull-request',
      'automation',
    ])
    expect(plan.pullRequests).toEqual([
      { number: 41, title: 'An ordinary pull request', automation: false },
      { number: 42, title: 'Implement alpha', automation: true, change: 'alpha' },
    ])
    expect(plan.changes).toEqual([
      {
        name: 'alpha',
        directory: 'openspec/changes/archive/2026-11-24-alpha',
        issues: [7],
        summary: 'Preserve column order in exported CSV files.',
      },
    ])
    expect(plan.issues).toEqual([7])
    // The archived delta adds a requirement, so the window is a feature.
    expect(plan.bump).toBe('minor')
    expect(plan.version).toBe('6.2.0')
  })

  it('plans a skip_specs docs change identically for automated and ordinary pull requests', async () => {
    const archivedDocs = {
      directory: 'openspec/changes/archive/2026-12-22-fix-docs',
      proposal: '# Proposal\n\nCorrect the stale release documentation.\n\nFixes #7\n',
      fixes: [7],
      metadata: 'schema: spec-driven\ncreated: 2026-12-22\nskip_specs: true\n',
    }
    const automation = scenarioFixture({
      commits: [{ sha: AUTOMATION, subject: 'Implement fix-docs' }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/fix-docs',
          mergeCommit: { oid: AUTOMATION },
          title: 'Correct the documentation',
          body: 'Refs #7\n',
        },
      ],
      archived: [archivedDocs],
    })
    const automatedPlan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: automation.git,
      gh: automation.gh,
      runner: automation.runner,
      token: 'token',
    })
    expect(automatedPlan.decision, automatedPlan.reason).toBe('planned')
    expect(automatedPlan.classification).toBe('maintenance')
    expect(automatedPlan.bump).toBe('patch')
    expect(automatedPlan.version).toBe('6.1.1')
    expect(automatedPlan.changes.map((change) => change.name)).toEqual(['fix-docs'])
    expect(automatedPlan.pullRequests).toMatchObject([
      { number: 42, automation: true, change: 'fix-docs' },
    ])

    const ordinary = scenarioFixture({
      commits: [{ sha: ORDINARY, subject: 'docs: correct the stale release documentation' }],
      merged: [
        {
          number: 43,
          headRefName: 'docs/fix-docs',
          mergeCommit: { oid: ORDINARY },
          title: 'Correct the documentation',
          body: 'Fixes #7\n',
        },
      ],
      archived: [archivedDocs],
    })
    const ordinaryPlan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: ordinary.git,
      gh: ordinary.gh,
      runner: ordinary.runner,
      token: 'token',
    })
    expect(ordinaryPlan.decision, ordinaryPlan.reason).toBe('planned')
    expect(ordinaryPlan.classification).toBe('maintenance')
    expect(ordinaryPlan.bump).toBe('patch')
    expect(ordinaryPlan.version).toBe('6.1.1')
    expect(ordinaryPlan.changes.map((change) => change.name)).toEqual(['fix-docs'])
    expect(ordinaryPlan.pullRequests).toMatchObject([{ number: 43, automation: false }])
  })

  it('still blocks a skip_specs automated change with a missing required artifact', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: AUTOMATION, subject: 'Implement fix-docs' }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/fix-docs',
          mergeCommit: { oid: AUTOMATION },
          title: 'Correct the documentation',
          body: 'Refs #7\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-fix-docs',
          proposal: '# Proposal\n\nCorrect the stale release documentation.\n\nFixes #7\n',
          fixes: [7],
          metadata: 'schema: spec-driven\nskip_specs: true\n',
          missing: ['design.md'],
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.reason).toContain('incomplete: design.md is missing')
  })

  it('still blocks a skip_specs automated change that declares a capability without a delta', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: AUTOMATION, subject: 'Implement fix-docs' }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/fix-docs',
          mergeCommit: { oid: AUTOMATION },
          title: 'Correct the documentation',
          body: '',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-fix-docs',
          proposal: '# Proposal\n\n### New Capabilities\n\n- `docs`\n',
          metadata: 'schema: spec-driven\nskip_specs: true\n',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.reason).toContain('declares capability docs without a delta spec')
  })

  it('still blocks an automated change with no delta spec and no explicit skip_specs marker', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: AUTOMATION, subject: 'Implement fix-docs' }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/fix-docs',
          mergeCommit: { oid: AUTOMATION },
          title: 'Correct the documentation',
          body: '',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-fix-docs',
          proposal: '# Proposal\n\nCorrect the stale release documentation.\n',
          metadata: 'schema: spec-driven\nskip_specs: "true"\n',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.reason).toContain('no readable delta spec')
    expect(plan.reason).toContain('skip_specs: true')
  })

  it('resolves the stored installed app identity for release selection', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-release-identity-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await writeIdentity(root, {
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'app/dsh-agent',
    })
    const fixture = scenarioFixture({
      root,
      commits: [{ sha: AUTOMATION, subject: 'Implement alpha' }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Refs #7\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- a requirement\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      root,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.commits).toEqual([
      { sha: AUTOMATION, subject: 'Implement alpha', path: 'automation' },
    ])
    expect(plan.pullRequests).toEqual([
      { number: 42, title: 'Implement alpha', automation: true, change: 'alpha' },
    ])
  })

  it('classifies a dependency-only merge as a compatible maintenance patch candidate', async () => {
    const dependency = 'a7'.repeat(20)
    const subject = 'chore(deps): update plugin dependencies — 2026-12-14'
    const fixture = scenarioFixture({
      commits: [{ sha: dependency, subject }],
      merged: [
        {
          number: 42,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependency },
          title: subject,
          body: '',
        },
      ],
      files: ['packages/plugin-dependencies/dependencies.yml', 'pnpm-lock.yaml'],
      parents: { [dependency]: [TAG_COMMIT] },
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
    expect(plan.dependencyOnly).toBe(true)
    expect(plan.commits).toEqual([{ sha: dependency, subject, path: 'pull-request' }])
    expect(plan.pullRequests).toEqual([{ number: 42, title: subject, automation: false }])
  })

  it('includes dependency branch commits as pull-request content and keeps mixed main/implementation changes', async () => {
    const dependencyMerge = 'e6'.repeat(20)
    const dependencyBranch = 'a7'.repeat(20)
    const mainDirect = 'f7'.repeat(20)
    const only = scenarioFixture({
      commits: [
        {
          sha: dependencyMerge,
          subject: 'Merge pull request #42 from automation/dependencies/2026-12-14',
        },
        { sha: dependencyBranch, subject: 'chore(deps): update plugin dependencies — 2026-12-14' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependencyMerge },
          title: 'chore(deps): update plugin dependencies — 2026-12-14',
          body: '',
        },
      ],
      parents: { [dependencyMerge]: [TAG_COMMIT, dependencyBranch] },
      revLists: { [`${dependencyMerge}^2`]: [dependencyBranch] },
    })
    const onlyPlan = await planReleaseWindow({
      root: ROOT,
      git: only.git,
      gh: only.gh,
      runner: only.runner,
      token: 'token',
    })
    expect(onlyPlan.decision).toBe('planned')
    expect(onlyPlan.classification).toBe('maintenance')
    expect(onlyPlan.version).toBe('6.1.1')
    expect(onlyPlan.dependencyOnly).toBe(true)
    expect(onlyPlan.commits.map((commit) => [commit.sha, commit.path])).toEqual([
      [dependencyMerge, 'pull-request'],
      [dependencyBranch, 'pull-request'],
    ])
    expect(onlyPlan.pullRequests).toEqual([
      {
        number: 42,
        title: 'chore(deps): update plugin dependencies — 2026-12-14',
        automation: false,
      },
    ])

    const automation = 'e5'.repeat(20)
    const mixed = scenarioFixture({
      commits: [
        {
          sha: dependencyMerge,
          subject: 'Merge pull request #42 from automation/dependencies/2026-12-14',
        },
        { sha: dependencyBranch, subject: 'chore(deps): update plugin dependencies — 2026-12-14' },
        { sha: mainDirect, subject: 'docs: describe the release' },
        { sha: automation, subject: 'Implement alpha' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependencyMerge },
          title: 'chore(deps): update plugin dependencies — 2026-12-14',
          body: '',
        },
        {
          number: 43,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: automation },
          title: 'Implement alpha',
          body: 'Refs #7\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- a requirement\n' },
        },
      ],
      parents: { [dependencyMerge]: [TAG_COMMIT, dependencyBranch] },
      revLists: { [`${dependencyMerge}^2`]: [dependencyBranch] },
      files: ['packages/plugin-dependencies/dependencies.yml', 'pnpm-lock.yaml'],
    })
    const mixedPlan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: mixed.git,
      gh: mixed.gh,
      runner: mixed.runner,
      token: 'token',
    })
    expect(mixedPlan.decision).toBe('planned')
    expect(mixedPlan.dependencyOnly).toBeUndefined()
    expect(mixedPlan.commits.map((commit) => [commit.sha, commit.path])).toEqual([
      [dependencyMerge, 'pull-request'],
      [dependencyBranch, 'pull-request'],
      [mainDirect, 'direct'],
      [automation, 'automation'],
    ])
    expect(mixedPlan.pullRequests).toEqual([
      {
        number: 42,
        title: 'chore(deps): update plugin dependencies — 2026-12-14',
        automation: false,
      },
      { number: 43, title: 'Implement alpha', automation: true, change: 'alpha' },
    ])
  })

  it('plans a patch for a real single-parent squash merge of a dependency pull request', async () => {
    const base = await mkdtemp(join(tmpdir(), 'backlog-release-squash-'))
    cleanups.push(async () => {
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    const gitRun = (cwd: string, args: readonly string[]): string => {
      const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
      if (result.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
      }
      return result.stdout.trim()
    }
    const remote = join(base, 'remote.git')
    const seed = join(base, 'seed')
    const root = join(base, 'automation')
    await mkdir(remote, { recursive: true })
    await mkdir(seed, { recursive: true })
    gitRun(remote, ['init', '--bare', '-q'])
    gitRun(seed, ['init', '-q', '-b', 'main'])
    gitRun(seed, ['config', 'user.email', 'fixture@example.com'])
    gitRun(seed, ['config', 'user.name', 'fixture'])
    const manifest = (version: string): string =>
      `${JSON.stringify({ name: 'fixture', version }, null, 2)}\n`
    await writeFile(join(seed, 'package.json'), manifest('6.1.0'), 'utf8')
    await mkdir(join(seed, 'packages', 'setup'), { recursive: true })
    await writeFile(join(seed, 'packages', 'setup', 'package.json'), manifest('6.1.0'), 'utf8')
    await mkdir(join(seed, 'packages', 'plugin-dependencies'), { recursive: true })
    await writeFile(
      join(seed, 'packages', 'plugin-dependencies', 'dependencies.yml'),
      'rows: []\n',
      'utf8',
    )
    await writeFile(join(seed, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n", 'utf8')
    gitRun(seed, ['add', '-A'])
    gitRun(seed, ['commit', '-q', '-m', 'chore: seed baseline'])
    gitRun(seed, ['tag', 'v6.1.0'])
    gitRun(seed, ['remote', 'add', 'origin', remote])
    gitRun(seed, ['push', '-q', 'origin', 'main', '--tags'])
    gitRun(base, ['clone', '-q', '-b', 'main', remote, root])
    gitRun(root, ['config', 'user.email', 'fixture@example.com'])
    gitRun(root, ['config', 'user.name', 'fixture'])
    const subject = 'chore(deps): update plugin dependencies — 2026-12-14'
    await writeFile(
      join(root, 'packages', 'plugin-dependencies', 'dependencies.yml'),
      'rows: [updated]\n',
      'utf8',
    )
    await writeFile(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nupdated: true\n", 'utf8')
    gitRun(root, ['add', '-A'])
    gitRun(root, ['commit', '-q', '-m', subject])
    gitRun(root, ['push', '-q', 'origin', 'main'])
    const squash = gitRun(root, ['rev-parse', 'HEAD'])
    expect(gitRun(root, ['rev-list', '--parents', '-n', '1', squash]).split(/\s+/u)).toHaveLength(2)

    const gh = new Stub((command, args) => {
      if (command !== 'gh') return failed(`unexpected command ${command}`)
      if (args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (args[0] === 'api') {
        const endpoint = args.at(-1) ?? ''
        if (endpoint.includes('/statuses?')) return ok('[]')
        if (endpoint.includes('/releases')) {
          return ok(
            JSON.stringify([
              [
                {
                  tag_name: 'v6.1.0',
                  draft: false,
                  prerelease: false,
                  published_at: '2026-12-01T00:00:00Z',
                },
              ],
            ]),
          )
        }
        if (endpoint.includes('/pulls?state=closed')) {
          return ok(
            JSON.stringify([
              [
                {
                  number: 42,
                  title: subject,
                  body: '',
                  merged_at: '2026-12-14T00:00:00Z',
                  merge_commit_sha: squash,
                  head: {
                    ref: 'automation/dependencies/2026-12-14',
                    repo: { owner: { login: 'owner' } },
                  },
                  base: { ref: 'main' },
                  user: { login: 'app/dsh-agent', id: 4242 },
                },
              ],
            ]),
          )
        }
        if (endpoint.includes('/pulls?state=open')) return ok(JSON.stringify([[]]))
        return failed(`unexpected gh api ${endpoint}`)
      }
      return failed(`unexpected gh ${args[0] ?? ''}`)
    })
    const runner = new Stub((command, args) => {
      if (command !== process.execPath || args[0] !== join(root, 'scripts', 'release-window.ts')) {
        return failed(`unexpected command ${command}`)
      }
      return ok(JSON.stringify({ from: 'v6.1.0', to: squash, changes: [], issues: [] }))
    })
    const plan = await planReleaseWindow({
      root,
      git: defaultCommandRunner,
      gh,
      runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
    expect(plan.head).toBe(squash)
    expect(plan.dependencyOnly).toBe(true)
    expect(plan.commits).toEqual([{ sha: squash, subject, path: 'pull-request' }])
  })

  it('blocks when a dependency merge parent history cannot be read', async () => {
    const dependencyMerge = 'b8'.repeat(20)
    const fixture = scenarioFixture({
      commits: [{ sha: dependencyMerge, subject: 'Merge dependency update' }],
      merged: [
        {
          number: 46,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependencyMerge },
          title: 'Update dependencies',
          body: '',
        },
      ],
      parents: { [dependencyMerge]: [TAG_COMMIT] },
      failRevLists: ['--parents'],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain(
      `the dependency merge ${dependencyMerge} could not be resolved to its parents`,
    )
  })

  it('blocks when a two-parent dependency merge branch commits cannot be read', async () => {
    const dependencyMerge = 'b9'.repeat(20)
    const dependencyBranch = 'ba'.repeat(20)
    const fixture = scenarioFixture({
      commits: [{ sha: dependencyMerge, subject: 'Merge dependency update' }],
      merged: [
        {
          number: 47,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependencyMerge },
          title: 'Update dependencies',
          body: '',
        },
      ],
      parents: { [dependencyMerge]: [TAG_COMMIT, dependencyBranch] },
      failRevLists: [`${dependencyMerge}^2`],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain(
      `the dependency merge ${dependencyMerge} could not be resolved to its branch commits`,
    )
  })
  it('treats an empty capability template as maintenance', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\n### New Capabilities\n\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.version).toBe('6.1.1')
  })

  it('ignores a commented capability template when checking declared delta specs', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-docs',
          proposal:
            '# Proposal\n\n### New Capabilities\n\n<!--\n- `example`: new capability\n-->\n',
          specs: {},
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.version).toBe('6.1.1')
  })

  it('ignores a capability heading inside an HTML comment when planning a patch release', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-docs',
          proposal:
            '# Proposal\n\n<!--\n### New Capabilities\n\n- `example`: new capability\n-->\n',
          specs: {
            'specs/example/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n',
          },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
  })

  it('raises an explicit conventional feature to a minor release', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: DIRECT, subject: 'feat(release): prepare the notes automatically' }],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.classification).toBe('feature')
    expect(plan.bump).toBe('minor')
    expect(plan.version).toBe('6.2.0')
  })

  it.each([
    [
      'a removed capability in the proposal',
      'openspec/changes/archive/2026-11-24-alpha',
      {
        proposal: '# Proposal\n\n### Removed Capabilities\n\n- the old one\n',
        specs: {},
      },
    ],
    [
      'a removed requirement in the delta',
      'openspec/changes/archive/2026-11-24-beta',
      {
        proposal: '# Proposal\n\nFixes #9\n',
        specs: { 'specs/core/spec.md': '## REMOVED Requirements\n\n- the old one\n' },
      },
    ],
  ])('blocks and recommends owner review for %s', async (_label, directory, content) => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [{ directory, ...content }],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.version).toBeUndefined()
    expect(plan.bump).toBeUndefined()
    expect(plan.reason).toContain('owner review')
    expect(plan.blockers.length).toBeGreaterThan(0)
  })

  it('blocks a removed requirement that follows an inline-code comment opener literal', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-literal-comment',
          proposal: '# Proposal\n\n## What Changes\n\n- update docs\n',
          specs: {
            'specs/core/spec.md': [
              '## ADDED Requirements',
              '',
              '### Requirement: Literal opener',
              '',
              'The system SHALL ignore the literal opener `<!--`.',
              '',
              '## REMOVED Requirements',
              '',
              '### Requirement: Legacy API',
              '',
              '**Reason**: replaced.',
              '',
              '<!-- End of changes -->',
            ].join('\n'),
          },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.version).toBeUndefined()
    expect(plan.bump).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain('removes a removed requirement')
  })

  it('blocks an explicit breaking proposal declaration even when it also adds a requirement', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal:
            '# Proposal\n\n## What Changes\n\n- **BREAKING**: replace the legacy API\n\n## ADDED Requirements\n\n- the new API\n',
          specs: {},
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.version).toBeUndefined()
    expect(plan.bump).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain('alpha declares a breaking change')
  })

  it.each([
    ['bulleted emphasis', '- **BREAKING CHANGE: Remove the legacy export API.**'],
    ['numbered list', '1. BREAKING CHANGE: Remove the legacy export API.'],
  ])(
    'blocks an archived feature change with a %s breaking declaration',
    async (_label, declaration) => {
      const fixture = scenarioFixture({
        tag: 'v1.2.3',
        tagVersion: '1.2.3',
        headVersion: '1.2.3',
        setupVersion: '1.2.3',
        tagSetupVersion: '1.2.3',
        commits: DIRECT_COMMIT,
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal: `# Proposal\n\n## What Changes\n\n${declaration}\n`,
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          },
        ],
      })
      const plan = await planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      })
      expect(plan.decision).toBe('blocked')
      expect(plan.classification).toBe('breaking')
      expect(plan.version).toBeUndefined()
      expect(plan.bump).toBeUndefined()
      expect(plan.blockers.join(' ')).toContain('alpha declares a breaking change')
    },
  )

  it('blocks a proposal whose BREAKING declaration starts with None of', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal:
            '# Proposal\n\n## What Changes\n\n- **BREAKING**: None of the existing integration records will be accepted without a conformance ledger.\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- a conformance ledger\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.version).toBeUndefined()
    expect(plan.bump).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain('alpha declares a breaking change')
  })

  it('plans maintenance when an empty commented BREAKING item is followed by a sibling docs item', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-docs',
          proposal:
            '# Proposal\n\n## What Changes\n\n- **BREAKING**: <!-- none -->\n- Update the installation guide.\n',
          specs: {},
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
  })

  it('plans a feature when the BREAKING declaration is an empty None template with ADDED Requirements', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal: '# Proposal\n\n## What Changes\n\n- **BREAKING**: None.\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('feature')
    expect(plan.bump).toBe('minor')
    expect(plan.version).toBe('6.2.0')
  })

  it.each([
    [
      'removal in the first delta',
      {
        'specs/a/spec.md': '## REMOVED Requirements\n\n- old\n',
        'specs/b/spec.md': '## ADDED Requirements\n\n- new\n',
      },
    ],
    [
      'removal in the second delta',
      {
        'specs/a/spec.md': '## ADDED Requirements\n\n- new\n',
        'specs/b/spec.md': '## REMOVED Requirements\n\n- old\n',
      },
    ],
  ])('classifies each delta spec separately: %s', async (_label, specs) => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n\n### New Capabilities\n\n- new-thing\n',
          fixes: [7],
          specs,
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.blockers.join(' ')).toContain('a removed requirement')
  })

  it.each([
    ['a bang subject', 'feat!: drop the legacy flag', ''],
    [
      'a breaking-change footer',
      'fix: adjust the flag',
      'BREAKING CHANGE: the legacy flag is gone',
    ],
  ])('blocks a breaking declaration in %s', async (_label, subject, body) => {
    const fixture = scenarioFixture({ commits: [{ sha: DIRECT, subject, body }] })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.blockers.join(' ')).toContain(DIRECT.slice(0, 12))
  })

  it.each([
    ['BREAKING: remove the old API', ''],
    ['feat: add new API', 'BREAKING: remove the old API'],
  ])('blocks a substantive breaking declaration in a commit: %s', async (subject, body) => {
    const fixture = scenarioFixture({ commits: [{ sha: DIRECT, subject, body }] })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.blockers.join(' ')).toContain(DIRECT.slice(0, 12))
  })

  it.each([
    ['BREAKING CHANGE:', 'BREAKING CHANGE:\n- Remove the old API'],
    ['BREAKING-CHANGE:', 'BREAKING-CHANGE:\n- Remove the old API'],
  ])('blocks a feature commit with a multiline %s list description', async (_label, body) => {
    const fixture = scenarioFixture({
      commits: [{ sha: DIRECT, subject: 'feat: extend CLI', body }],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain(DIRECT.slice(0, 12))
  })

  it('blocks a feature commit whose BREAKING CHANGE list description follows a blank line', async () => {
    const fixture = scenarioFixture({
      commits: [
        {
          sha: DIRECT,
          subject: 'feat: extend CLI',
          body: 'BREAKING CHANGE:\n\n- Remove the legacy export API.',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain(DIRECT.slice(0, 12))
  })

  it('blocks a breaking-change footer whose description starts with No change', async () => {
    const fixture = scenarioFixture({
      commits: [
        {
          sha: DIRECT,
          subject: 'feat: adjust listener notifications',
          body: 'BREAKING CHANGE: No change events are emitted for existing listeners.',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain(DIRECT.slice(0, 12))
    expect(plan.blockers.join(' ')).toContain('declares a breaking change')
    expect(plan.reason).toContain('owner review')
  })

  it('blocks while a compatibility concern is unresolved', async () => {
    const fixture = scenarioFixture({ commits: DIRECT_COMMIT })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
      concerns: ['the plugin API change is undecided'],
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain('the plugin API change is undecided')
  })

  it('blocks a compatibility concern recorded in the window commit subject through public planning', async () => {
    const fixture = scenarioFixture({
      commits: [
        {
          sha: DIRECT,
          subject: 'Unresolved compatibility concern: the plugin API change is undecided',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.reason).toContain('the plugin API change is undecided')
  })

  it('blocks a compatibility concern recorded in the window commit body through public planning', async () => {
    const fixture = scenarioFixture({
      commits: [
        {
          sha: DIRECT,
          subject: 'fix: update',
          body: 'Unresolved compatibility concern: the plugin API change is undecided',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.reason).toContain('the plugin API change is undecided')
  })

  it.each([
    [
      'an archived proposal list item',
      '# Proposal\n\n## What Changes\n\n- feat: extend CLI\n- Unresolved compatibility concern: old clients would fail\n',
      { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
    ],
    [
      'an unmarked line in an archived delta spec',
      '# Proposal\n\n## What Changes\n\n- feat: extend CLI\n',
      {
        'specs/core/spec.md':
          '## MODIFIED Requirements\n\nUnresolved compatibility concern: old clients would fail\n',
      },
    ],
    [
      'a numbered archived proposal list item',
      '# Proposal\n\n## What Changes\n\n1. Extend CLI\n2. Unresolved compatibility concern: old clients would fail\n',
      { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
    ],
    [
      'an indented numbered item in an archived delta spec',
      '# Proposal\n\n## What Changes\n\n1. Extend CLI\n',
      {
        'specs/core/spec.md':
          '## MODIFIED Requirements\n\n  10) Unresolved compatibility concern: old clients would fail\n',
      },
    ],
  ])('blocks a compatibility concern recorded in %s', async (_label, proposal, specs) => {
    const fixture = scenarioFixture({
      commits: [{ sha: DIRECT, subject: 'feat: extend CLI' }],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal,
          specs,
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.reason).toContain('old clients would fail')
  })

  it('blocks a Markdown-formatted compatibility concern in an archived proposal through public planning', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: DIRECT, subject: 'feat: extend CLI' }],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal:
            '# Proposal\n\n## What Changes\n\n- **Unresolved compatibility concern:** Legacy clients will fail.\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.reason).toContain('Legacy clients will fail.')
  })

  it.each([
    [
      'wrapped continuation',
      '- **Unresolved compatibility concern:**\n  Legacy clients will fail.\n',
    ],
    [
      'blank-line continuation',
      '- **Unresolved compatibility concern:**\n\n  Legacy clients will fail.\n',
    ],
  ])(
    'blocks a multiline Markdown compatibility concern in an archived proposal through public planning (%s)',
    async (_label, declaration) => {
      const fixture = scenarioFixture({
        commits: [{ sha: DIRECT, subject: 'feat: extend CLI' }],
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal: `# Proposal\n\n## What Changes\n\n${declaration}`,
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          },
        ],
      })
      const plan = await planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      })
      expect(plan.decision, plan.reason).toBe('blocked')
      expect(plan.classification).toBe('breaking')
      expect(plan.bump).toBeUndefined()
      expect(plan.version).toBeUndefined()
      expect(plan.blockers.join(' ')).toContain('Legacy clients will fail.')
    },
  )

  it.each([
    ['unmarked continuation', 'Unresolved compatibility concern:\nLegacy clients will fail.'],
    [
      'wrapped Markdown list item',
      '- **Unresolved compatibility concern:**\n  Legacy clients will fail.',
    ],
  ])(
    'blocks a multiline compatibility concern in a commit body through public planning (%s)',
    async (_label, body) => {
      const fixture = scenarioFixture({
        commits: [{ sha: DIRECT, subject: 'feat: extend CLI', body }],
      })
      const plan = await planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      })
      expect(plan.decision, plan.reason).toBe('blocked')
      expect(plan.classification).toBe('breaking')
      expect(plan.bump).toBeUndefined()
      expect(plan.version).toBeUndefined()
      expect(plan.reason).toContain('Legacy clients will fail.')
    },
  )

  it.each([
    [
      'a sibling list item',
      '# Proposal\n\n## What Changes\n\n- **Unresolved compatibility concern:**\n- Update the installation guide.\n',
    ],
    [
      'a heading',
      '# Proposal\n\n## What Changes\n\nUnresolved compatibility concern:\n## Notes\nLegacy clients will fail.\n',
    ],
    [
      'an HTML comment',
      '# Proposal\n\n## What Changes\n\nUnresolved compatibility concern:\n<!-- none -->\nLegacy clients will fail.\n',
    ],
    [
      'a fenced block',
      '# Proposal\n\n## What Changes\n\nUnresolved compatibility concern:\n~~~text\nLegacy clients will fail.\n~~~\n',
    ],
  ])('does not continue an empty compatibility concern across %s', async (_label, proposal) => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-docs',
          proposal,
          specs: { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
  })

  it.each([
    [
      'an archived proposal',
      {
        proposal:
          '# Proposal\n\n## What Changes\n\n~~~text\nUnresolved compatibility concern: old clients would fail\n~~~\n',
        specs: { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
      },
    ],
    [
      'an archived design',
      {
        design:
          '# Design\n\n~~~text\nUnresolved compatibility concern: old clients would fail\n~~~\n',
      },
    ],
    [
      'an archived tasks file',
      {
        tasks:
          '# Tasks\n\n~~~text\nUnresolved compatibility concern: old clients would fail\n~~~\n',
      },
    ],
    [
      'an archived delta spec',
      {
        specs: {
          'specs/core/spec.md':
            '## MODIFIED Requirements\n\n~~~text\nUnresolved compatibility concern: old clients would fail\n~~~\n',
        },
      },
    ],
  ])(
    'ignores a compatibility concern example inside a fenced block in %s',
    async (_label, content) => {
      const fixture = scenarioFixture({
        commits: DIRECT_COMMIT,
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-docs',
            proposal: '# Proposal\n\n## What Changes\n\n- document compatibility examples\n',
            specs: { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
            ...content,
          },
        ],
      })
      const plan = await planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      })
      expect(plan.decision, plan.reason).toBe('planned')
      expect(plan.classification).toBe('maintenance')
      expect(plan.bump).toBe('patch')
      expect(plan.version).toBe('6.1.1')
    },
  )

  it('still blocks a real compatibility concern outside a fenced example block', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-docs',
          proposal: '# Proposal\n\n## What Changes\n\n- document compatibility examples\n',
          design:
            '# Design\n\n~~~text\nUnresolved compatibility concern: old clients would fail\n~~~\n\nUnresolved compatibility concern: real clients would fail\n',
          specs: { 'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.bump).toBeUndefined()
    expect(plan.version).toBeUndefined()
    expect(plan.reason).toContain('real clients would fail')
    expect(plan.reason).not.toContain('old clients would fail')
  })

  it.each([
    [
      'design.md',
      {
        design:
          '# Design\n\n## Risks / Trade-offs\n\n- **BREAKING CHANGE:** The legacy export API has been removed.\n',
      },
    ],
    [
      'tasks.md',
      {
        tasks: '# Tasks\n\n- **BREAKING CHANGE:** The legacy export API has been removed.\n',
      },
    ],
  ] as const)(
    'blocks an explicit breaking declaration in archived %s through public planning',
    async (_label, extra) => {
      const fixture = scenarioFixture({
        commits: DIRECT_COMMIT,
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal: '# Proposal\n\n## What Changes\n\n- the new export API\n',
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
            ...extra,
          },
        ],
      })
      const plan = await planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      })
      expect(plan.decision, plan.reason).toBe('blocked')
      expect(plan.classification).toBe('breaking')
      expect(plan.bump).toBeUndefined()
      expect(plan.version).toBeUndefined()
      expect(plan.blockers.join(' ')).toContain('alpha declares a breaking change')
    },
  )

  it.each([
    [
      'a negated design declaration',
      { design: '# Design\n\n## Risks / Trade-offs\n\n- **BREAKING CHANGE:** None.\n' },
    ],
    [
      'a fenced design example',
      {
        design:
          '# Design\n\n## Risks / Trade-offs\n\n~~~text\n- **BREAKING CHANGE:** The legacy export API has been removed.\n~~~\n',
      },
    ],
    ['a negated tasks declaration', { tasks: '# Tasks\n\n- **BREAKING CHANGE:** None.\n' }],
    [
      'a fenced tasks example',
      {
        tasks:
          '# Tasks\n\n~~~text\n- **BREAKING CHANGE:** The legacy export API has been removed.\n~~~\n',
      },
    ],
  ] as const)('does not block on %s in archived supporting artifacts', async (_label, extra) => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal: '# Proposal\n\n## What Changes\n\n- the new export API\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          ...extra,
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision, plan.reason).toBe('planned')
    expect(plan.classification).toBe('feature')
    expect(plan.bump).toBe('minor')
    expect(plan.version).toBe('6.2.0')
  })

  it('ignores an empty None capability template when classifying a maintenance window', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-12-empty-template',
          proposal: '# Proposal\n\n### New Capabilities\n\n- None.\n',
          specs: {
            'specs/core/spec.md': '## MODIFIED Requirements\n\n- requirement changed\n',
          },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.classification).toBe('maintenance')
    expect(plan.bump).toBe('patch')
    expect(plan.version).toBe('6.1.1')
  })

  it('keeps breaking declarations from dependency commits in a mixed release window', async () => {
    const dependencyMerge = 'd5'.repeat(20)
    const dependencyCommit = 'd6'.repeat(20)
    const fixture = scenarioFixture({
      commits: [
        { sha: DIRECT, subject: 'docs: describe the release' },
        { sha: dependencyMerge, subject: 'Merge dependency update' },
        {
          sha: dependencyCommit,
          subject: 'fix(deps)!: raise minimum runtime',
          body: 'BREAKING CHANGE: minimum runtime raised',
        },
      ],
      parents: { [dependencyMerge]: [TAG_COMMIT, dependencyCommit] },
      revLists: { [`${dependencyMerge}^2`]: [dependencyCommit] },
      merged: [
        {
          number: 44,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependencyMerge },
          title: 'Update dependencies',
          body: '',
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('breaking')
    expect(plan.reason).toContain('declares a breaking change')
  })

  it('does not treat an ordinary fork pull request with an automation branch prefix as a completed implementation', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: ORDINARY, subject: 'Ordinary fork change' }],
      merged: [
        {
          number: 45,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: ORDINARY },
          title: 'Ordinary fork change',
          body: 'Refs #12\n',
          author: { login: 'contributor', id: 7 },
          headRepositoryOwner: { login: 'fork-owner' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.pullRequests).toMatchObject([{ number: 45, automation: false }])
    expect(plan.blockers).toEqual([])
  })

  const inconsistentBaselines: Array<[string, Partial<Scenario>, string]> = [
    [
      'the tag names another package version',
      { tagVersion: '6.0.0' },
      'points at package version 6.0.0',
    ],
    [
      'the root and setup versions disagree',
      { setupVersion: '6.2.0' },
      'root version 6.1.0 and the setup version 6.2.0 disagree',
    ],
    [
      'the remote head carries an unpublished version',
      { headVersion: '6.2.0', setupVersion: '6.2.0' },
      'already carries version 6.2.0',
    ],
  ]
  it.each(inconsistentBaselines)('blocks when %s', async (_label, overrides, expected) => {
    const fixture = scenarioFixture({ commits: DIRECT_COMMIT, ...overrides })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain(expected)
    expect(plan.version).toBeUndefined()
  })

  it('blocks when the base tag setup manifest contradicts a consistent remote head', async () => {
    const fixture = scenarioFixture({
      tag: 'v7.10.0',
      tagVersion: '7.10.0',
      tagSetupVersion: '7.9.9',
      headVersion: '7.10.0',
      setupVersion: '7.10.0',
      commits: DIRECT_COMMIT,
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.version).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain('points at setup package version 7.9.9')
    expect(plan.reason).toContain('points at setup package version 7.9.9')
    expect(
      fixture.git.calls.some(
        (call) =>
          call.command === 'git' &&
          call.args[0] === 'show' &&
          call.args[1] === 'v7.10.0:packages/setup/package.json',
      ),
    ).toBe(true)
  })

  it('blocks when the base tag setup manifest is missing', async () => {
    const fixture = scenarioFixture({
      tag: 'v7.10.0',
      tagVersion: '7.10.0',
      headVersion: '7.10.0',
      setupVersion: '7.10.0',
      missingTagSetup: true,
      commits: DIRECT_COMMIT,
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.version).toBeUndefined()
    expect(plan.blockers.join(' ')).toContain('carries no readable packages/setup/package.json')
  })

  it('blocks when the release tag is not on the remote history', async () => {
    const fixture = scenarioFixture({ commits: DIRECT_COMMIT, ancestor: false })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain('no published stable release')
  })

  it('excludes a completed issue carrying wontfix or invalid', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\nFixes #8\n',
          fixes: [7, 8],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
      labels: [
        { number: 7, labels: [{ name: 'automation' }] },
        { number: 8, labels: [{ name: 'wontfix' }] },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.issues).toEqual([7])
    expect(plan.excludedIssues).toEqual([8])
  })

  it('blocks when a completed implementation lacks canonical attribution', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: AUTOMATION, subject: 'Implement alpha' },
        { sha: DIRECT, subject: 'docs: describe the release' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Refs #12\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.classification).toBe('maintenance')
    expect(plan.blockers.join(' ')).toContain('#12')
    expect(plan.blockers.join(' ')).toContain('no completion directive')
  })

  it('blocks missing canonical attribution when the Refs line has trailing whitespace', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: AUTOMATION, subject: 'Implement alpha' },
        { sha: DIRECT, subject: 'docs: describe the release' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Refs #12  \n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.blockers.join(' ')).toContain('#12')
  })

  it('ignores Refs directives in fenced code blocks and HTML comments in pull request bodies', () => {
    const body = [
      'Refs #17',
      '',
      '~~~text',
      'Refs #18',
      '~~~',
      '',
      '```text',
      'Refs #19',
      '```',
      '',
      '<!--',
      'Refs #20',
      '-->',
    ].join('\n')
    expect(attributedIssues(body)).toEqual([17])
  })

  it('reads Refs directives after inline-code HTML comment markers in pull request bodies', () => {
    const body = [
      'The closing literal `-->` is code.',
      '',
      'Preserve the literal `<!--` marker.',
      '',
      '``nested `<!--` marker``',
      '',
      'Refs #17',
    ].join('\n')
    expect(attributedIssues(body)).toEqual([17])
  })

  it('blocks a reference-only implementation whose Fixes attribution is only in Markdown examples', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: AUTOMATION, subject: 'Implement alpha' },
        { sha: DIRECT, subject: 'docs: describe the release' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Refs #17\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: [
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
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.issues).toEqual([])
    expect(plan.changes[0]?.issues).toEqual([])
    expect(plan.blockers.join(' ')).toContain('#17')
    expect(plan.blockers.join(' ')).toContain('no completion directive')
  })

  it('blocks a confirmed implementation whose Refs line follows an inline-code HTML comment marker', async () => {
    const fixture = scenarioFixture({
      commits: [
        { sha: AUTOMATION, subject: 'Implement alpha' },
        { sha: DIRECT, subject: 'docs: describe the release' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/impl/alpha',
          mergeCommit: { oid: AUTOMATION },
          title: 'Implement alpha',
          body: 'Preserve the literal `<!--` marker.\n\nRefs #17\n',
        },
      ],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nPreserve the literal `<!--` marker.\n\nFixes #7\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.issues).toEqual([7])
    expect(plan.changes[0]?.issues).toEqual([7])
    expect(plan.blockers.join(' ')).toContain('#17')
    expect(plan.blockers.join(' ')).toContain('no completion directive')
  })

  it('defers publication for an open competing release pull request only', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      open: [
        { number: 50, headRefName: 'feature/ordinary' },
        { number: 51, headRefName: 'automation/impl/beta' },
      ],
    })
    const pending = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(pending.decision).toBe('planned')
    expect(pending.deferred).toBe(false)
    expect(pending.competingReleasePullRequest).toBeUndefined()

    const competing = scenarioFixture({
      commits: DIRECT_COMMIT,
      open: [{ number: 52, headRefName: 'automation/release/6.1.1' }],
    })
    const deferred = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: competing.git,
      gh: competing.gh,
      runner: competing.runner,
      token: 'token',
    })
    expect(deferred.decision).toBe('planned')
    expect(deferred.deferred).toBe(true)
    expect(deferred.competingReleasePullRequest).toBe(52)
    expect(deferred.reason).toContain('defers publication')
  })

  it('reads only the published window and never a local commit or an open pull request', async () => {
    const fixture = scenarioFixture({
      commits: [{ sha: DIRECT, subject: 'docs: describe the release' }],
      open: [{ number: 60, headRefName: 'automation/impl/beta' }],
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    const logCall = fixture.git.calls.find(
      (call) => call.args[0] === 'log' && call.args.some((arg) => arg.startsWith('v6.1.0..')),
    )
    expect(logCall?.args).toContain(`v6.1.0..${HEAD}`)
    expect(plan.commits.map((commit) => commit.sha)).toEqual([DIRECT])
    expect(plan.commits.some((commit) => commit.sha === LOCAL)).toBe(false)
    expect(plan.pullRequests).toEqual([])
  })

  it('plans without a GitHub CLI from the latest stable tag', async () => {
    const fixture = scenarioFixture({ commits: DIRECT_COMMIT })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      runner: fixture.runner,
    })
    expect(plan.decision).toBe('planned')
    expect(
      fixture.git.calls.some((call) => call.args[0] === 'tag' && call.args.includes('--merged')),
    ).toBe(true)
    expect(fixture.gh.calls).toEqual([])
  })

  it('blocks when the canonical release window cannot be read', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      script: failed('scripts/release-window.ts is missing'),
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('blocked')
    expect(plan.reason).toContain('canonical release window')
  })

  it('performs no mutating command during planning', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    const allowed = new Set([
      'fetch',
      'rev-parse',
      'merge-base',
      'tag',
      'show',
      'ls-tree',
      'log',
      'diff',
    ])
    for (const call of fixture.git.calls) {
      expect(allowed.has(call.args[0] ?? '')).toBe(true)
    }
    for (const call of fixture.gh.calls) {
      if (call.args[0] === 'repo') {
        expect(call.args[1]).toBe('view')
        continue
      }
      if (call.args[0] === 'api') {
        const endpoint = call.args.at(-1) ?? ''
        expect(endpoint.startsWith('repos/{owner}/{repo}/')).toBe(true)
        if (endpoint.includes('?per_page=')) {
          expect(call.args[1]).toBe('--paginate')
          expect(call.args[2]).toBe('--slurp')
        }
        continue
      }
      expect(['release', 'pr', 'issue'].includes(call.args[0] ?? '')).toBe(true)
      expect(call.args[1]).toBe('list')
    }
  })

  it('fails closed when the commit bodies cannot be read', async () => {
    const fixture = scenarioFixture({ commits: DIRECT_COMMIT, bodiesError: true })
    await expect(
      planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      }),
    ).rejects.toThrow(/commit bodies could not be read/u)
  })

  it('fails closed when a completed issue has no readable label state', async () => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
        },
      ],
      labels: [],
    })
    await expect(
      planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      }),
    ).rejects.toThrow(/labels of completed issue #7/u)
  })

  it.each([
    ['releases', { releasesRaw: '{"not":"a list"}' }, /published releases did not return a list/u],
    ['empty releases pages', { releasesRaw: '[]' }, /did not return a list of pages/u],
    ['empty open pull request pages', { openRaw: '[]' }, /did not return a list of pages/u],
    [
      'mixed release page shape',
      {
        releasesRaw: JSON.stringify([
          [],
          { tag_name: 'v1.2.3', draft: false, prerelease: false, published_at: null },
        ]),
      },
      /returned a malformed page/u,
    ],
    [
      'empty release tag name',
      {
        releasesRaw: JSON.stringify([
          [{ tag_name: '', draft: false, prerelease: false, published_at: null }],
        ]),
      },
      /returned a malformed release entry/u,
    ],
    [
      'release entry missing draft',
      {
        releasesRaw: JSON.stringify([
          [{ tag_name: 'v1.2.3', prerelease: false, published_at: null }],
        ]),
      },
      /returned a malformed release entry/u,
    ],
    [
      'release entry with invalid published_at',
      {
        releasesRaw: JSON.stringify([
          [{ tag_name: 'v1.2.3', draft: false, prerelease: false, published_at: 7 }],
        ]),
      },
      /returned a malformed release entry/u,
    ],
    [
      'release entry with an unparseable published_at',
      {
        releasesRaw: JSON.stringify([
          [{ tag_name: 'v1.2.3', draft: false, prerelease: false, published_at: 'not-a-date' }],
        ]),
      },
      /returned a malformed release entry/u,
    ],
    [
      'release entry with an empty published_at',
      {
        releasesRaw: JSON.stringify([
          [{ tag_name: 'v1.2.3', draft: false, prerelease: false, published_at: '' }],
        ]),
      },
      /returned a malformed release entry/u,
    ],
    ['merged pull requests', { mergedRaw: '{"not":"a list"}' }, /did not return a list/u],
    ['open pull requests', { openRaw: '{"not":"a list"}' }, /did not return a list/u],
    ['issue labels', { issuesRaw: '{"not":"a list"}' }, /returned a malformed issue entry/u],
  ])('fails closed when the %s response is not a complete list', async (_label, raw, expected) => {
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
        },
      ],
      ...raw,
    })
    await expect(
      planReleaseWindow({
        appLogin: 'app/dsh-agent',
        appAccountId: 4242,
        root: ROOT,
        git: fixture.git,
        gh: fixture.gh,
        runner: fixture.runner,
        token: 'token',
      }),
    ).rejects.toThrow(expected)
  })

  it('rejects invalid Git tag names in a Releases list', async () => {
    for (const tag of [
      'v1.2.4 ',
      ' v1.2.4',
      'v1.2.4\u0000',
      'v1.2.4..next',
      'v1.2.4.lock',
      'v1.2.4.',
      '.v1.2.4',
      'v1.2.4//next',
      'v1.2.4~1',
      'v1.2.4^1',
      'v1.2.4:x',
      'v1.2.4?x',
      'v1.2.4*x',
      'v1.2.4[x',
      'v1.2.4\\x',
      'v1.2.4@{0}',
      'v1.2.4/',
    ]) {
      const fixture = scenarioFixture({
        commits: DIRECT_COMMIT,
        archived: [
          {
            directory: 'openspec/changes/archive/2026-11-24-alpha',
            proposal: '# Proposal\n\nFixes #7\n',
            fixes: [7],
          },
        ],
        releasesRaw: JSON.stringify([
          [{ tag_name: tag, draft: false, prerelease: false, published_at: null }],
        ]),
      })
      await expect(
        planReleaseWindow({
          appLogin: 'app/dsh-agent',
          appAccountId: 4242,
          root: ROOT,
          git: fixture.git,
          gh: fixture.gh,
          runner: fixture.runner,
          token: 'token',
        }),
        `invalid release tag name ${JSON.stringify(tag)}`,
      ).rejects.toThrow(/returned a malformed release entry/u)
    }
  })

  it('accepts valid Git tag names in a Releases list', async () => {
    const entries = ['v1.2.4', 'v1.2.4-rc.1', 'v1.2.3+build', 'release/v1.2.4'].map((tag_name) => ({
      tag_name,
      draft: false,
      prerelease: false,
      published_at: null,
    }))
    const gh: CommandRunner = { run: () => Promise.resolve(ok(JSON.stringify([entries]))) }
    await expect(
      paginatedReleases({
        gh,
        root: ROOT,
        tokenOptions: { cwd: ROOT },
        endpoint: 'repos/owner/repo/releases?per_page=100',
        what: 'the repository releases',
      }),
    ).resolves.toEqual(entries)
  })

  it('selects the published stable baseline and issues across an intermediate tag without a Release', async () => {
    const fixture = await createReleaseBoundaryFixture()
    cleanups.push(fixture.cleanup)
    const realScript = join(import.meta.dirname, '..', '..', '..', 'scripts', 'release-window.ts')
    const git: CommandRunner = {
      async run(command, args) {
        if (command !== 'git') return failed(`unexpected command ${command}`)
        if (args[0] === 'fetch') return ok()
        if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${fixture.head}\n`)
        if (args[0] === 'log' && args[1] === 'origin/main') return ok('')
        const result = spawnSync('git', [...args], { cwd: fixture.root, encoding: 'utf8' })
        return {
          exitCode: result.status ?? 1,
          stdout: result.stdout ?? '',
          stderr: result.stderr ?? '',
        }
      },
    }
    const gh: CommandRunner = {
      async run(command, args) {
        if (command !== 'gh') return failed(`unexpected command ${command}`)
        if (args[0] === 'repo' && args[1] === 'view')
          return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
        if (args[0] === 'api') {
          const endpoint = args.at(-1) ?? ''
          if (endpoint.includes('/statuses?')) return ok('[]')
          if (endpoint.includes('/releases')) return ok(JSON.stringify([fixture.releases]))
          if (endpoint.includes('/pulls?')) return ok('[[]]')
          const issue = /\/issues\/(\d+)$/u.exec(endpoint)?.[1]
          if (issue !== undefined) return ok(JSON.stringify({ number: Number(issue), labels: [] }))
          return failed(`unexpected gh api ${endpoint}`)
        }
        return failed(`unexpected gh ${args.join(' ')}`)
      },
    }
    const runner: CommandRunner = {
      async run(command, args) {
        if (
          command === process.execPath &&
          args[0] === join(fixture.root, 'scripts', 'release-window.ts')
        ) {
          const result = spawnSync(command, [realScript, ...args.slice(1)], {
            cwd: fixture.root,
            encoding: 'utf8',
          })
          return {
            exitCode: result.status ?? 1,
            stdout: result.stdout ?? '',
            stderr: result.stderr ?? '',
          }
        }
        return failed(`unexpected runner ${command} ${args.join(' ')}`)
      },
    }
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: fixture.root,
      git,
      gh,
      runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.baseline?.tag).toBe(fixture.baselineTag)
    expect(plan.bump).toBe('minor')
    expect(plan.version).toBe('6.2.0')
    expect(plan.issues).toEqual([fixture.issue])
    expect(plan.changes.map((change) => change.name)).toEqual([fixture.change])
  })

  it('reads the slurped second release page to find the baseline', async () => {
    const older = Array.from({ length: 100 }, (_, index) => ({
      tag_name: `v5.0.${String(index)}`,
      draft: false,
      prerelease: false,
      published_at: `2026-11-01T00:00:${String(index % 60).padStart(2, '0')}Z`,
    }))
    const newest = {
      tag_name: 'v6.1.0',
      draft: false,
      prerelease: false,
      published_at: '2026-12-01T00:00:00Z',
    }
    const fixture = scenarioFixture({
      commits: DIRECT_COMMIT,
      releasesRaw: JSON.stringify([older, [newest]]),
    })
    const plan = await planReleaseWindow({
      appLogin: 'app/dsh-agent',
      appAccountId: 4242,
      root: ROOT,
      git: fixture.git,
      gh: fixture.gh,
      runner: fixture.runner,
      token: 'token',
    })
    expect(plan.decision).toBe('planned')
    expect(plan.baseline?.tag).toBe('v6.1.0')
    expect(
      fixture.gh.calls.some(
        (call) =>
          call.args[0] === 'api' &&
          (call.args.at(-1) ?? '').includes('/releases') &&
          call.args.includes('--paginate') &&
          call.args.includes('--slurp'),
      ),
    ).toBe(true)
  })
})

describe('release version classification', () => {
  it('defines the next release from a semver version and bump', () => {
    expect(nextVersion('6.1.0', 'patch')).toBe('6.1.1')
    expect(nextVersion('6.1.0', 'minor')).toBe('6.2.0')
    expect(nextVersion('7.0.0-rc.1', 'patch')).toBe('7.0.0')
    expect(nextVersion('7.0.0-rc.1', 'minor')).toBe('7.1.0')
    expect(nextVersion('6.1.0+build.4', 'patch')).toBe('6.1.1')
    expect(() => nextVersion('not a version', 'patch')).toThrow(/not a semver version/)
  })

  it('classifies a change from its proposal and delta sections only', () => {
    expect(classifyChangeText('### New Capabilities\n\n- one\n')).toEqual({ addsCapability: true })
    expect(classifyChangeText('### New Capabilities\n\n')).toEqual({ addsCapability: false })
    expect(classifyChangeText('## ADDED Requirements\n\n- one\n')).toEqual({
      addsCapability: true,
    })
    expect(classifyChangeText('### Removed Capabilities\n\n- the old one\n')).toEqual({
      addsCapability: false,
      removal: 'a removed capability',
    })
    expect(classifyChangeText('## REMOVED Requirements\n\n- the old one\n')).toEqual({
      addsCapability: false,
      removal: 'a removed requirement',
    })
    expect(classifyChangeText('### New Capabilities\n\n<!-- - commented example -->\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('<!--\n### New Capabilities\n\n- one\n-->\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('### Removed Capabilities\n\n<!-- none -->\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('## REMOVED Requirements\n\n<!-- none -->\n')).toEqual({
      addsCapability: false,
    })
  })

  it('recognizes substantive breaking declarations and ignores negated or empty ones', () => {
    expect(classifyChangeText('- **BREAKING**: replace the legacy API\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(
      classifyChangeText(
        '## ADDED Requirements\n\n- the new API\n\n**BREAKING**: replace the legacy API\n',
      ),
    ).toEqual({ addsCapability: true, breaking: true })
    expect(classifyChangeText('**BREAKING (behavior):** callers must update\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('**BREAKING**: no longer supports the legacy API\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('**BREAKING**: none; this is a new repository.\n')).toEqual({
      addsCapability: false,
    })
    expect(
      classifyChangeText(
        '## ADDED Requirements\n\n- the new API\n\n- **BREAKING**: None of the existing integration records will be accepted without a conformance ledger.\n',
      ),
    ).toEqual({ addsCapability: true, breaking: true })
    expect(
      classifyChangeText('## ADDED Requirements\n\n- the new API\n\n- **BREAKING**: None.\n'),
    ).toEqual({ addsCapability: true })
    expect(classifyChangeText('**BREAKING**: none. No existing behavior changes.\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('**BREAKING**: Nothing is preserved.\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('No BREAKING changes.\n')).toEqual({ addsCapability: false })
    expect(classifyChangeText('This change is non-breaking.\n')).toEqual({ addsCapability: false })
    expect(classifyChangeText('- **No breaking change**: existing behavior remains.\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('- **BREAKING CHANGE: Remove the legacy export API.**\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('1. BREAKING CHANGE: Remove the legacy export API.\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('2) **BREAKING CHANGE: Remove the legacy export API.**\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
    expect(classifyChangeText('- **BREAKING CHANGE: None.**\n')).toEqual({ addsCapability: false })
  })

  it('recognizes explicit feature and breaking declarations outside OpenSpec', () => {
    expect(declaredClassification('feat: add a thing', '')).toBe('feature')
    expect(declaredClassification('feature(scope): add a thing', '')).toBe('feature')
    expect(declaredClassification('fix: correct a thing', '')).toBeUndefined()
    expect(declaredClassification('docs: describe a thing', '')).toBeUndefined()
    expect(declaredClassification('feat!: replace a thing', '')).toBe('breaking')
    expect(declaredClassification('fix(api)!: replace a thing', '')).toBe('breaking')
    expect(declaredClassification('fix: correct a thing', 'BREAKING CHANGE: the flag name')).toBe(
      'breaking',
    )
    expect(declaredClassification('chore: bump', 'BREAKING-CHANGE: the flag name')).toBe('breaking')
    expect(declaredClassification('BREAKING: remove the old API', '')).toBe('breaking')
    expect(declaredClassification('feat: add new API', 'BREAKING: remove the old API')).toBe(
      'breaking',
    )
    expect(
      declaredClassification('feat: extend CLI', 'BREAKING CHANGE:\n- Remove the old API'),
    ).toBe('breaking')
    expect(
      declaredClassification('feat: extend CLI', 'BREAKING-CHANGE:\n- Remove the old API'),
    ).toBe('breaking')
    expect(declaredClassification('feat: extend CLI', 'BREAKING CHANGE:\n- None.')).toBe('feature')
    expect(classifyChangeText('**BREAKING**: no breaking changes.\n')).toEqual({
      addsCapability: false,
    })
    expect(classifyChangeText('**BREAKING**: N/A.\n')).toEqual({ addsCapability: false })
    expect(classifyChangeText('**BREAKING**: not incompatible.\n')).toEqual({
      addsCapability: false,
    })
    expect(
      classifyChangeText('- **BREAKING**: No change events are emitted for existing listeners.\n'),
    ).toEqual({ addsCapability: false, breaking: true })
    expect(
      declaredClassification(
        'feat: adjust listener notifications',
        'BREAKING CHANGE: No change events are emitted for existing listeners.',
      ),
    ).toBe('breaking')
    expect(classifyChangeText('**BREAKING**:\n- Remove the old API\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
  })

  it('does not treat a sibling list item as the description of an empty BREAKING declaration', () => {
    expect(
      classifyChangeText(
        '## What Changes\n\n- **BREAKING**: <!-- none -->\n- Update the installation guide.\n',
      ),
    ).toEqual({ addsCapability: false })
    expect(
      classifyChangeText('## What Changes\n\n- **BREAKING**: <!-- none -->\n- Update the guide.\n'),
    ).toEqual({ addsCapability: false })
    expect(classifyChangeText('- **BREAKING**:\n- Remove the old API\n')).toEqual({
      addsCapability: false,
    })
    expect(
      classifyChangeText('- **BREAKING**: replace the legacy API\n- Update the guide.\n'),
    ).toEqual({ addsCapability: false, breaking: true })
    expect(classifyChangeText('- **BREAKING**: <!-- none -->\n  - Remove the old API\n')).toEqual({
      addsCapability: false,
      breaking: true,
    })
  })
})
