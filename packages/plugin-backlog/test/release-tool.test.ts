import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  initialReleaseState,
  readReleaseState,
  releaseReportFile,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { statusRelease } from '../src/host/release-status.ts'
import { buildReleaseTool } from '../src/host/release-tool.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { writeTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const TREE = 'c3'.repeat(20)
const BASE = 'd4'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(bound = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-tool-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  if (bound) await writeTaskBinding(root, { checkout: root, jobs: { release: 'task-1' } })
  return root
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'missing'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly command: string; readonly args: readonly string[] }> = []
  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}
  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ command, args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

function planStub(extra?: {
  readonly releaseView?: () => CommandResult
  readonly runList?: () => CommandResult
  readonly runView?: (args: readonly string[]) => CommandResult
  readonly issueView?: (issue: number) => CommandResult
  readonly repoView?: () => CommandResult
  readonly logSubject?: string
  readonly logBody?: string
  readonly archived?: ReadonlyArray<{
    readonly directory: string
    readonly proposal: string
    readonly design?: string
    readonly tasks?: string
    readonly specs?: Readonly<Record<string, string>>
  }>
  readonly incidentIssues?: Array<Record<string, unknown>>
  readonly tagTarget?: () => string | undefined
  readonly version?: string
  readonly recoveryRuns?: readonly Readonly<Record<string, unknown>>[]
  readonly statuses?: readonly Readonly<Record<string, unknown>>[]
  readonly tags?: Readonly<Record<string, string>>
  readonly accepted?: {
    readonly sha: string
    readonly version: string
    readonly message: string
    readonly diffLog?: string
    readonly files?: Readonly<Record<string, string>>
  }
}): Stub {
  const version = extra?.version ?? '1.2.3'
  return new Stub((command, args) => {
    if (command === process.execPath) {
      return ok(JSON.stringify({ from: `v${version}`, to: HEAD, changes: [], issues: [] }))
    }
    if (command === 'gh') {
      if (args[0] === 'api') {
        const endpoint = args.at(-1) ?? ''
        if (endpoint.includes('/releases')) {
          return ok(
            JSON.stringify([
              [
                {
                  tag_name: `v${version}`,
                  draft: false,
                  prerelease: false,
                  published_at: '2026-12-01T00:00:00Z',
                },
              ],
            ]),
          )
        }
        if (endpoint.includes('/pulls?')) return ok('[[]]')
        if (endpoint.includes('/issues?')) {
          return ok(JSON.stringify([extra?.incidentIssues ?? []]))
        }
        if (/\/issues\/\d+$/u.test(endpoint)) {
          return ok(JSON.stringify({ number: Number(endpoint.split('/').pop()), labels: [] }))
        }
        if (endpoint.includes('/statuses?')) {
          const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
          const page = Number(query.get('page') ?? '1')
          const perPage = Number(query.get('per_page') ?? '100')
          const statuses = extra?.statuses ?? []
          return ok(JSON.stringify(statuses.slice((page - 1) * perPage, page * perPage)))
        }
        if ((args[1] ?? '').includes('/actions/workflows/release.yml/runs?')) {
          const recoveryRuns = extra?.recoveryRuns ?? []
          return ok(
            JSON.stringify({
              total_count: recoveryRuns.length,
              workflow_runs: recoveryRuns,
            }),
          )
        }
        return failed(`unexpected gh api ${endpoint}`)
      }
      if (args[0] === 'release' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              tagName: `v${version}`,
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-12-01T00:00:00Z',
            },
          ]),
        )
      }
      if (args[0] === 'release' && args[1] === 'view') {
        return extra?.releaseView?.() ?? failed('not found')
      }
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify(extra?.incidentIssues ?? []))
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const number = Number(args[2])
        const created = extra?.incidentIssues?.find((entry) => entry.number === number)
        if (created !== undefined) return ok(JSON.stringify(created))
        return extra?.issueView?.(Number(args[2])) ?? failed('missing')
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        const body = args[args.indexOf('--body') + 1] ?? ''
        const issue = {
          number: 55,
          body,
          url: 'https://github.com/owner/repo/issues/55',
        }
        extra?.incidentIssues?.push(issue)
        return ok(`${issue.url}\n`)
      }

      if (args[0] === 'run' && args[1] === 'list') {
        return extra?.runList?.() ?? ok('[]')
      }
      if (args[0] === 'run' && args[1] === 'view') {
        return extra?.runView?.(args) ?? failed('run jobs not found')
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return extra?.repoView?.() ?? ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      return failed(`unexpected gh ${args.join(' ')}`)
    }
    if (command !== 'git') return failed(`unexpected ${command}`)
    if (args[0] === 'fetch') return ok()
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${HEAD}\n`)
    if (args[0] === 'status') return ok('')
    if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${HEAD}\n`)
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
      const refTag = /^refs\/tags\/([^^{]+)/u.exec(ref)?.[1]
      const configuredTag = refTag === undefined ? undefined : extra?.tags?.[refTag]
      if (configuredTag !== undefined) return ok(`${configuredTag}\n`)
      if (ref.startsWith('refs/tags/v1.2.3')) return ok(`${BASE}\n`)
      const tag = extra?.tagTarget?.()
      if (
        (ref.startsWith(`refs/tags/v${version}`) || ref.startsWith('refs/tags/v1.2.4')) &&
        tag !== undefined
      )
        return ok(`${tag}\n`)
      return failed('missing')
    }
    if (
      args[0] === 'rev-parse' &&
      extra?.accepted !== undefined &&
      args[1] === `${extra.accepted.sha}^{tree}`
    ) {
      return ok(`${TREE}\n`)
    }
    if (
      args[0] === 'rev-list' &&
      extra?.accepted !== undefined &&
      args.includes('--parents') &&
      args[args.length - 1] === extra.accepted.sha
    ) {
      return ok(`${extra.accepted.sha} ${HEAD}\n`)
    }
    if (args[0] === 'rev-parse' && (args[1] ?? '').startsWith('refs/tags/')) {
      return ok(`${BASE}\n`)
    }
    if (args[0] === 'merge-base') return ok()
    if (args[0] === 'show') {
      const spec = args[1] ?? ''
      if (extra?.accepted !== undefined && spec === `${extra.accepted.sha}:package.json`) {
        return ok(JSON.stringify({ version: extra.accepted.version }))
      }
      if (extra?.accepted?.files?.[spec] !== undefined) {
        return ok(extra.accepted.files[spec] ?? '')
      }
      const path = spec.slice(spec.indexOf(':') + 1)
      for (const entry of extra?.archived ?? []) {
        if (path === `${entry.directory}/proposal.md`) return ok(entry.proposal)
        if (path === `${entry.directory}/design.md`) return ok(entry.design ?? '# Design\n')
        if (path === `${entry.directory}/tasks.md`) return ok(entry.tasks ?? '- [x] 1.1 Done\n')
        for (const [name, body] of Object.entries(entry.specs ?? {})) {
          if (path === `${entry.directory}/${name}`) return ok(body)
        }
      }
      if (path === 'package.json' || path === 'packages/setup/package.json') {
        return ok(JSON.stringify({ version }))
      }
      return failed('missing')
    }
    if (args[0] === 'log') {
      if (args.includes('--diff-filter=A')) {
        if (extra?.archived !== undefined) {
          return ok(extra.archived.map((entry) => `\n${entry.directory}/proposal.md\n`).join(''))
        }
        return ok(
          extra?.accepted !== undefined &&
            args.some(
              (arg) => arg.endsWith(`..${extra.accepted?.sha ?? ''}`) || arg.endsWith(`..${HEAD}`),
            )
            ? (extra.accepted.diffLog ?? '')
            : '',
        )
      }
      if (args.some((arg) => arg.startsWith('--grep='))) {
        return ok(
          extra?.accepted === undefined
            ? ''
            : `${extra.accepted.sha}\u001f${extra.accepted.message}\u001e\n`,
        )
      }
      if (extra?.logSubject === undefined) return ok('')
      if ((args[1] ?? '').includes('%b')) return ok(`${HEAD}\x1f${extra.logBody ?? ''}\x1e\n`)
      return ok(`${HEAD}\x1f${extra.logSubject}\x1e\n`)
    }
    if (args[0] === 'diff') return ok('docs/releasing.md\n')
    if (args[0] === 'ls-tree') {
      const prefix = args.at(-1) ?? ''
      return ok(
        (extra?.archived ?? [])
          .flatMap((entry) =>
            Object.keys(entry.specs ?? {}).map((name) => `${entry.directory}/${name}`),
          )
          .filter((path) => path.startsWith(prefix))
          .map((path) => `${path}\n`)
          .join(''),
      )
    }
    if (args[0] === 'tag') return ok('v1.2.3\n')
    return failed(`unexpected git ${args.join(' ')}`)
  })
}

function publishStub(push?: CommandResult): Stub {
  let remote = HEAD
  return new Stub((command, args) => {
    if (command === 'gh') {
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/releases')) {
        return ok(
          JSON.stringify([
            [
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
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/pulls?')) return ok('[[]]')
      return failed(`unexpected gh ${args.join(' ')}`)
    }
    if (command !== 'git') return failed(`unexpected ${command}`)
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('HEAD\n')
    if (args[0] === 'rev-parse' && args[1] === '--verify' && args[2]?.startsWith(COMMIT)) {
      return ok(`${COMMIT}\n`)
    }
    if (args[0] === 'rev-list' && args[1] === '--parents') return ok(`${COMMIT} ${HEAD}\n`)
    if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`) return ok(`${TREE}\n`)
    if (args[0] === 'remote' && args[1] === 'get-url') {
      return ok('https://github.com/owner/repo.git\n')
    }
    if (args[0] === 'ls-remote') {
      const ref = args[2] ?? ''
      if (ref === 'refs/heads/main') return ok(remote === '' ? '' : `${remote}\t${ref}\n`)
      return ok('')
    }
    if (args[0] === '-c' && args[2] === 'push') {
      if (push !== undefined) return push
      remote = COMMIT
      return ok()
    }
    return ok()
  })
}

function toolFor(
  root: string,
  stub: Stub,
  config: ReturnType<typeof parseBacklogConfig>,
  tokenCalls = { count: 0 },
  readConfig?: () => ReturnType<typeof parseBacklogConfig>,
) {
  return buildReleaseTool({
    resolveRoot: () => root,
    gh: stub,
    git: stub,
    runner: stub,
    token: () => {
      tokenCalls.count += 1
      return Promise.resolve('app-token')
    },
    readConfig: readConfig ?? (() => config),
    reviews: () => ({ live: () => Promise.resolve([]) }),
    now: () => NOW,
  })
}

const EXEC = { signal: undefined } as never

function scheduledExec(root: string, job = 'release'): never {
  return {
    signal: undefined,
    agent: {
      session: {
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: {
              source: { kind: 'schedule' },
              content: [
                {
                  type: 'text',
                  text: `Task marker: ${backlogTaskMarker(job, root, registryIdOf(root))}`,
                },
              ],
            },
          },
        ],
      },
    },
  } as never
}

describe('backlog_release Host tool', () => {
  it('registers exactly plan, prepare, publish, and status and rejects unknown actions', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const tool = toolFor(root, stub, parseBacklogConfig(undefined, root))
    expect(tool.name).toBe('backlog_release')
    const parameters = tool.parameters as { action: { enum: string[] } }
    expect(parameters.action.enum).toEqual(['plan', 'prepare', 'publish', 'status'])
    await expect(tool.execute({ action: 'release' }, EXEC)).rejects.toThrow(
      /action must be plan, prepare, publish, or status/u,
    )
  })

  it('keeps read-only planning available while the release job is disabled and writes nothing', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const config = parseBacklogConfig(undefined, root)
    expect(config.jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      enabled: boolean
      plan: {
        decision: string
        bump?: string
        version?: string
        issues: number[]
        blockers: string[]
      }
    }
    expect(result.enabled).toBe(false)
    expect(result.plan).toMatchObject({
      decision: 'planned',
      bump: 'patch',
      version: '1.2.4',
      issues: [],
      blockers: [],
    })
    expect(await readReleaseState(root)).toBeUndefined()
    expect(stub.calls.some((call) => call.command === process.execPath)).toBe(true)
    expect(
      stub.calls.some(
        (call) =>
          (call.command === 'git' &&
            ['add', 'commit', 'push', 'switch', 'checkout'].includes(call.args[0] ?? '')) ||
          (call.command === 'gh' && call.args[0] === 'issue' && call.args[1] !== 'list') ||
          (call.args[0] === 'release' && call.args[1] !== 'list' && call.args[1] !== 'view') ||
          (call.args[0] === 'pr' && call.args[1] !== 'list'),
      ),
    ).toBe(false)
  })

  it('blocks a disabled-job preliminary plan while the previous release closeout is unfinished', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-13',
        runId: 'run-old',
        baseline: { tag: 'v1.2.2', commit: TREE, version: '1.2.2' },
        head: HEAD,
        version: '1.2.3',
        expectedIssues: [7],
        phase: 'closing_issues',
        now: NOW - 86_400_000,
      }),
      preparedCommit: BASE,
      preparedTree: TREE,
    }))
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'docs: describe the release',
      incidentIssues,
      releaseView: () =>
        ok(
          JSON.stringify({
            tagName: 'v1.2.3',
            url: 'https://github.com/owner/repo/releases/tag/v1.2.3',
            isDraft: false,
          }),
        ),
      runList: () =>
        ok(
          JSON.stringify([
            {
              databaseId: 5,
              status: 'completed',
              conclusion: 'failure',
              url: 'https://github.com/owner/repo/actions/runs/5',
              name: 'release',
              headSha: BASE,
              event: 'push',
              displayTitle: 'release',
            },
          ]),
        ),
      runView: () =>
        ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          }),
        ),
      issueView: () => ok(JSON.stringify({ number: 7, state: 'OPEN', labels: [] })),
    })
    const config = parseBacklogConfig(undefined, root)
    expect(config.jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
    const tool = toolFor(root, stub, config)
    const before = await readReleaseState(root)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      enabled: boolean
      plan: {
        decision: string
        blockers: string[]
        commits: Array<{ sha: string; subject: string }>
        version?: string
        recovery?: {
          phase: string
          recoveryStage?: string
          incident?: string
          version?: string
          tag?: string
        }
      }
    }
    expect(result.enabled).toBe(false)
    expect(result.plan.decision).toBe('blocked')
    expect(result.plan.version).toBeUndefined()
    expect(result.plan.blockers.join(' ')).toContain('close-issues')
    expect(result.plan.recovery).toMatchObject({
      phase: 'failed',
      recoveryStage: 'close-issues',
      incident: 'ci-failed',
      version: '1.2.3',
      tag: 'v1.2.3',
    })
    expect(result.plan.commits.map((commit) => commit.subject)).toEqual([
      'docs: describe the release',
    ])
    expect(await readReleaseState(root)).toEqual(before)
    expect(incidentIssues).toHaveLength(0)
    expect(
      stub.calls.some(
        (call) =>
          call.command === 'gh' &&
          call.args[0] === 'run' &&
          call.args[1] === 'view' &&
          call.args[2] === '5',
      ),
    ).toBe(true)
    expect(
      stub.calls.some(
        (call) =>
          (call.command === 'gh' && call.args[0] === 'issue' && call.args[1] === 'create') ||
          (call.command === 'git' &&
            ['add', 'commit', 'push', 'switch', 'checkout'].includes(call.args[0] ?? '')),
      ),
    ).toBe(false)
  })

  it('refuses prepare and publish while disabled before any writes or token mint', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const config = parseBacklogConfig(undefined, root)
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    const prepared = (await tool.execute({ action: 'prepare', runId: 'run-1' }, EXEC)) as {
      ok: boolean
      reason: string
    }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('disabled')
    const published = (await tool.execute({ action: 'publish', runId: 'run-1' }, EXEC)) as {
      ok: boolean
      reason: string
    }
    expect(published.ok).toBe(false)
    expect(published.reason).toContain('disabled')
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
    expect(await readReleaseState(root)).toBeUndefined()
  })

  it('refuses a disabled release task even when another release-kind job is enabled', async () => {
    const root = await tempRoot()
    await writeTaskBinding(root, {
      checkout: root,
      jobs: { release: 'task-1', 'extra-release': 'task-2' },
    })
    const stub = planStub()
    const config = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: false },
          {
            id: 'extra-release',
            kind: 'release',
            skill: 'backlog-release',
            enabled: true,
            rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      root,
    )
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    const exec = scheduledExec(root)
    const prepared = (await tool.execute({ action: 'prepare', runId: 'run-1' }, exec)) as {
      ok: boolean
      reason: string
    }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('disabled')
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
  })

  it('rejects ready notes with prefix HTML or a duplicate section before any preparation', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const base = [
      '# dsh-studio 1.2.4',
      '',
      'A patch release.',
      '',
      '## Changes',
      '',
      '- `alpha` (`openspec/changes/archive/2026-11-24-alpha`)',
      '',
      '## Comparison',
      '',
      `[v1.2.3...${HEAD.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${HEAD})`,
      '',
    ].join('\n')
    for (const notes of [
      `<pre>\n${base}`,
      `${base}\n## Changes\n\n- [#8](/owner/repo/issues/8)\n`,
    ]) {
      const result = (await tool.execute({ action: 'prepare', runId: 'run-1', notes }, EXEC)) as {
        ok: boolean
        reason: string
      }
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('proposed release notes are invalid')
    }
    expect(await readReleaseState(root)).toBeUndefined()
    expect(
      stub.calls.some(
        (call) =>
          (call.command === 'git' &&
            ['add', 'commit', 'switch', 'checkout'].includes(call.args[0] ?? '')) ||
          (call.command === 'gh' && call.args[0] === 'issue' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })
  it('refuses prepare and publish from a checkout bootstrap did not bind', async () => {
    const root = await tempRoot(false)
    const stub = planStub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    await expect(tool.execute({ action: 'prepare', runId: 'run-1' }, EXEC)).rejects.toThrow(
      /automation checkout recorded/u,
    )
    await expect(tool.execute({ action: 'publish', runId: 'run-1' }, EXEC)).rejects.toThrow(
      /automation checkout recorded/u,
    )
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
  })

  it('keeps status available while disabled to reconcile an accepted release', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-14',
        runId: 'run-1',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: HEAD,
        version: '1.2.4',
        expectedIssues: [7],
        phase: 'ci_pending',
        now: NOW,
      }),
      preparedCommit: COMMIT,
      preparedTree: TREE,
    }))
    // The observed remote main is the accepted release commit.
    const withHead = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${COMMIT}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') {
        const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
        return ref.startsWith('refs/tags/v1.2.3') ? ok(`${BASE}\n`) : ok(`${COMMIT}\n`)
      }
      if (command === 'git' && args[0] === 'show') {
        return ok(JSON.stringify({ version: '1.2.4' }))
      }
      if (command === 'git') return ok()
      if (command === 'gh' && args[0] === 'api') return ok('[]')
      if (command === 'gh' && args[0] === 'repo') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (command === 'gh' && args[0] === 'release') return failed('not found')
      if (command === 'gh' && args[0] === 'run') return ok('[]')
      if (command === 'gh' && args[0] === 'issue')
        return ok(JSON.stringify({ number: 7, state: 'CLOSED', labels: [] }))
      return failed(`unexpected ${command}`)
    })
    const config = parseBacklogConfig(undefined, root)
    expect(config.jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, withHead, config, tokenCalls)
    const result = (await tool.execute({ action: 'status' }, EXEC)) as {
      ok: boolean
      found: boolean
      phase: string
      decision?: { decision: string }
    }
    expect(tokenCalls.count).toBeGreaterThan(0)
    expect(result).toMatchObject({ ok: true, found: true })
    expect(['ci_pending', 'closing_issues', 'completed']).toContain(result.phase)
    expect((await readReleaseState(root))?.phase).toBe(result.phase)
    expect(
      withHead.calls.some(
        (call) =>
          (call.command === 'git' && call.args[0] === 'push') ||
          (call.command === 'gh' &&
            call.args[0] === 'issue' &&
            call.args[1] !== 'view' &&
            call.args[1] !== 'list') ||
          (call.command === 'gh' &&
            call.args[0] === 'release' &&
            call.args[1] !== 'view' &&
            call.args[1] !== 'list'),
      ),
    ).toBe(false)
  })

  it('keeps escalation pending until repository identity recovers and reuses the saved identity', async () => {
    const root = await tempRoot()
    const incidentIssues: Array<Record<string, unknown>> = []
    let repoViewFails = true
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const stub = planStub({
      incidentIssues,
      repoView: () =>
        repoViewFails
          ? failed('transient repository lookup failure')
          : ok(JSON.stringify({ nameWithOwner: 'owner/repo' })),
      runList: () =>
        ok(
          JSON.stringify([
            {
              databaseId: 5,
              status: 'completed',
              conclusion: 'failure',
              url: 'https://github.com/owner/repo/actions/runs/5',
              name: 'release',
              headSha: COMMIT,
              event: 'push',
              displayTitle: 'release',
            },
          ]),
        ),
      accepted: {
        sha: COMMIT,
        version: '1.2.4',
        message,
      },
    })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const first = (await tool.execute({ action: 'status' }, EXEC)) as {
      phase: string
      incident?: { status: string }
    }
    expect(first.phase).toBe('failed')
    expect(first.incident?.status).toBe('pending')
    expect(incidentIssues).toHaveLength(0)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      escalation: { pending: true },
    })
    repoViewFails = false
    const second = (await tool.execute({ action: 'status' }, EXEC)) as {
      phase: string
      incident?: { status: string; issue?: number }
    }
    expect(second.phase).toBe('failed')
    expect(second.incident).toMatchObject({ status: 'created', issue: 55 })
    expect(incidentIssues).toHaveLength(1)
    const saved = await readReleaseState(root)
    expect(saved).toMatchObject({
      repository: 'owner/repo',
      escalation: { issue: 55, pending: false },
    })
    repoViewFails = true
    const third = (await tool.execute({ action: 'status' }, EXEC)) as {
      incident?: { status: string; issue?: number }
    }
    expect(third.incident).toMatchObject({ status: 'unchanged', issue: 55 })
    expect(incidentIssues).toHaveLength(1)
    expect((await readReleaseState(root))?.escalation?.marker).toBe(saved?.escalation?.marker)
  })

  it('persists a scheduled blocked planning decision and creates one escalation', async () => {
    const root = await tempRoot()
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues,
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const exec = scheduledExec(root)
    const result = (await tool.execute({ action: 'plan' }, exec)) as {
      plan: { decision: string; blockers: string[] }
    }
    expect(result.plan.decision).toBe('blocked')
    expect(result.plan.blockers.join(' ')).toContain('plugin API change is undecided')
    const state = await readReleaseState(root)
    expect(state).toMatchObject({
      phase: 'blocked',
      lastErrorStage: 'plan',
      repository: 'owner/repo',
    })
    expect(state?.escalation?.issue).toBe(55)
    expect(incidentIssues).toHaveLength(1)
    expect(String(incidentIssues[0]?.body)).toContain('release-incident')
  })

  it.each([
    [
      'an archived proposal',
      {
        logSubject: 'feat: extend CLI',
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal:
              '# Proposal\n\n## What Changes\n\n- **Unresolved compatibility concern:**\n  Legacy clients will fail.\n',
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          },
        ],
      },
    ],
    [
      'a commit body',
      {
        logSubject: 'feat: extend CLI',
        logBody: 'Unresolved compatibility concern:\nLegacy clients will fail.',
      },
    ],
  ] as const)(
    'blocks a multiline compatibility concern in %s through shipped backlog_release plan',
    async (_label, extra) => {
      const root = await tempRoot()
      const stub = planStub(extra)
      const config = parseBacklogConfig(
        JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
        root,
      )
      const tool = toolFor(root, stub, config)
      const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
        plan: {
          decision: string
          classification: string
          bump?: string
          version?: string
          blockers: string[]
        }
      }
      expect(result.plan.decision).toBe('blocked')
      expect(result.plan.classification).toBe('breaking')
      expect(result.plan.bump).toBeUndefined()
      expect(result.plan.version).toBeUndefined()
      expect(result.plan.blockers.join(' ')).toContain('Legacy clients will fail.')
    },
  )

  it('blocks a breaking declaration in archived design.md through shipped backlog_release plan', async () => {
    const root = await tempRoot()
    const stub = planStub({
      logSubject: 'feat: extend CLI',
      archived: [
        {
          directory: 'openspec/changes/archive/2026-12-22-alpha',
          proposal: '# Proposal\n\n## What Changes\n\n- the new export API\n',
          design:
            '# Design\n\n## Risks / Trade-offs\n\n- **BREAKING CHANGE:** The legacy export API has been removed.\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
        },
      ],
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      plan: { decision: string; classification: string; blockers: string[] }
    }
    expect(result.plan.decision).toBe('blocked')
    expect(result.plan.classification).toBe('breaking')
    expect(result.plan.blockers.join(' ')).toContain('alpha declares a breaking change')
  })

  it('ignores a quoted task marker in an ordinary planning message', async () => {
    const root = await tempRoot()
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues,
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const quoted = {
      signal: undefined,
      agent: {
        session: {
          snapshotEvents: () => [
            {
              type: 'user/message',
              data: {
                content: [
                  {
                    type: 'text',
                    text: `Inspect this marker: ${backlogTaskMarker('release', root, registryIdOf(root))}`,
                  },
                ],
              },
            },
          ],
        },
      },
    } as never
    const result = (await tool.execute({ action: 'plan' }, quoted)) as {
      plan: { decision: string }
    }
    expect(result.plan.decision).toBe('blocked')
    expect(await readReleaseState(root)).toBeUndefined()
    expect(incidentIssues).toHaveLength(0)
    expect(
      stub.calls.some(
        (call) => call.command === 'gh' && call.args[0] === 'issue' && call.args[1] === 'create',
      ),
    ).toBe(false)
  })

  it('preserves an existing failed release recovery record when a scheduled plan is blocked', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-13',
        runId: 'run-old',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: HEAD,
        version: '1.2.4',
        expectedIssues: [7],
        phase: 'failed',
        now: NOW - 86_400_000,
      }),
      preparedCommit: COMMIT,
      preparedTree: TREE,
      workflowRun: { id: 99, status: 'completed', conclusion: 'failure' },
      lastErrorStage: 'ci',
      lastError: 'CI failed',
    }))
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues,
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    await tool.execute({ action: 'plan' }, scheduledExec(root))
    const state = await readReleaseState(root)
    expect(state?.preparedCommit).toBe(COMMIT)
    expect(state?.preparedTree).toBe(TREE)
    expect(state?.workflowRun?.id).toBe(99)
    expect(state?.expectedIssues).toEqual([7])
  })

  it('keeps a failed release plan blocked when only an earlier recovery run remains in history', async () => {
    const root = await tempRoot()
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    const recoveredAt = new Date(NOW - 3 * 60_000).toISOString()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-14',
        runId: 'run-1',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: HEAD,
        version: '1.2.4',
        expectedIssues: [7],
        phase: 'failed',
        now: NOW - 120_000,
      }),
      preparedCommit: COMMIT,
      preparedTree: TREE,
      workflowRun: {
        id: 10,
        status: 'completed',
        conclusion: 'failure',
        createdAt: failedAt,
        url: 'https://github.com/owner/repo/actions/runs/10',
        name: 'release',
      },
      lastErrorStage: 'ci',
      lastError:
        'the release workflow concluded failure (https://github.com/owner/repo/actions/runs/10)',
    }))
    const stub = planStub({
      logSubject: 'docs: describe the release',
      releaseView: () =>
        ok(
          JSON.stringify({
            tagName: 'v1.2.4',
            url: 'https://github.com/owner/repo/releases/tag/v1.2.4',
            isDraft: false,
          }),
        ),
      tagTarget: () => COMMIT,
      recoveryRuns: [
        {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          created_at: recoveredAt,
          html_url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          head_sha: HEAD,
          display_title: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
          run_attempt: 1,
        },
      ],
      runView: () =>
        ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          }),
        ),
      issueView: () => ok(JSON.stringify({ number: 7, state: 'CLOSED', labels: [] })),
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      plan: {
        decision: string
        version?: string
        blockers: string[]
        recovery?: { phase?: string; incident?: string; recoveryStage?: string }
      }
    }
    expect(result.plan.decision).toBe('blocked')
    expect(result.plan.version).toBeUndefined()
    expect(result.plan.blockers.join(' ')).toContain('previous release')
    expect(result.plan.recovery).toMatchObject({
      phase: 'failed',
      incident: 'ci-failed',
      recoveryStage: 'close-issues',
    })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
      lastErrorStage: 'ci',
    })
  })

  it('plans 7.10.2 after a confirmed closeout recovery past the failed push boundary when a newer recovery skipped closeout', async () => {
    const root = await tempRoot()
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-13',
        runId: 'run-old',
        baseline: { tag: 'v7.10.0', commit: BASE, version: '7.10.0' },
        head: HEAD,
        version: '7.10.1',
        expectedIssues: [7],
        phase: 'failed',
        now: NOW - 86_400_000,
      }),
      preparedCommit: COMMIT,
      preparedTree: TREE,
      workflowRun: {
        id: 10,
        status: 'completed',
        conclusion: 'failure',
        createdAt: failedAt,
        url: 'https://github.com/owner/repo/actions/runs/10',
        name: 'release',
      },
      lastErrorStage: 'ci',
      lastError:
        'the release workflow concluded failure (https://github.com/owner/repo/actions/runs/10)',
    }))
    const stub = planStub({
      version: '7.10.1',
      logSubject: 'fix: update',
      releaseView: () =>
        ok(
          JSON.stringify({
            tagName: 'v7.10.1',
            url: 'https://github.com/owner/repo/releases/tag/v7.10.1',
            isDraft: false,
          }),
        ),
      tagTarget: () => COMMIT,
      runList: () =>
        ok(
          JSON.stringify([
            {
              databaseId: 10,
              status: 'completed',
              conclusion: 'failure',
              createdAt: failedAt,
              url: 'https://github.com/owner/repo/actions/runs/10',
              name: 'release',
              headSha: COMMIT,
              event: 'push',
              displayTitle: 'release',
            },
          ]),
        ),
      recoveryRuns: [
        {
          databaseId: 12,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/12',
          name: 'release',
          headSha: HEAD,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
        {
          databaseId: 11,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW - 60_000).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: HEAD,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      runView: (args) => {
        const conclusion =
          args[2] === '10'
            ? 'failure'
            : args[2] === '11'
              ? 'success'
              : args[2] === '12'
                ? 'skipped'
                : undefined
        return conclusion === undefined
          ? failed('run jobs not found')
          : ok(
              JSON.stringify({
                jobs: [{ name: 'close-issues', status: 'completed', conclusion }],
              }),
            )
      },
      issueView: () => ok(JSON.stringify({ number: 7, state: 'OPEN', labels: [] })),
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      plan: {
        decision: string
        version?: string
        blockers: string[]
        recovery?: unknown
      }
    }
    expect(result.plan.decision).toBe('planned')
    expect(result.plan.version).toBe('7.10.2')
    expect(result.plan.blockers).toEqual([])
    expect(result.plan.recovery).toBeUndefined()
  })

  it('plans 7.10.2 after a persisted status failure boundary confirms closeout past a skipped recovery without local state', async () => {
    const root = await tempRoot()
    const advanced = 'a1'.repeat(20)
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 7.10.1\n\nBacklog-Release: 7.10.1\nRelease-Base: v7.10.0\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const boundaryAt = new Date(NOW - 2 * 60_000).toISOString()
    const stub = planStub({
      version: '7.10.1',
      logSubject: 'fix: update',
      tags: { 'v7.10.0': BASE },
      accepted: {
        sha: COMMIT,
        version: '7.10.1',
        message,
        diffLog: `${proposal}\n`,
        files: {
          [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n',
          [`${HEAD}:openspec/changes/archive/2026-11-24-alpha/design.md`]: '# Design\n',
          [`${HEAD}:openspec/changes/archive/2026-11-24-alpha/tasks.md`]: '- [x] 1.1 Done\n',
        },
      },
      statuses: [{ context: 'dsh-studio/closeout', state: 'failure', created_at: boundaryAt }],
      releaseView: () =>
        ok(
          JSON.stringify({
            tagName: 'v7.10.1',
            url: 'https://github.com/owner/repo/releases/tag/v7.10.1',
            isDraft: false,
          }),
        ),
      tagTarget: () => COMMIT,
      runList: () => ok('[]'),
      recoveryRuns: [
        {
          databaseId: 12,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/12',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
        {
          databaseId: 11,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW - 60_000).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      runView: (args) =>
        ok(
          JSON.stringify({
            jobs: [
              {
                name: 'close-issues',
                status: 'completed',
                conclusion: args[2] === '11' ? 'success' : 'skipped',
              },
            ],
          }),
        ),
      issueView: () => ok(JSON.stringify({ number: 7, state: 'OPEN', labels: [] })),
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      plan: {
        decision: string
        version?: string
        blockers: string[]
        recovery?: unknown
      }
    }
    expect(result.plan.decision).toBe('planned')
    expect(result.plan.version).toBe('7.10.2')
    expect(result.plan.blockers).toEqual([])
    expect(result.plan.recovery).toBeUndefined()
    expect(
      stub.calls.some(
        (call) =>
          call.command === 'gh' &&
          call.args[0] === 'issue' &&
          ['comment', 'close', 'edit', 'create'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
  })

  it('plans 7.10.2 after a persisted success status on page 2 confirms closeout with missing state, vanished push, and a skipped latest recovery', async () => {
    const root = await tempRoot()
    const advanced = 'a1'.repeat(20)
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 7.10.1\n\nBacklog-Release: 7.10.1\nRelease-Base: v7.10.0\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const newerStatuses = Array.from({ length: 100 }, (_, index) => ({
      context: `ci/other-${String(index)}`,
      state: 'success',
      created_at: new Date(NOW + index * 1000).toISOString(),
    }))
    const stub = planStub({
      version: '7.10.1',
      logSubject: 'fix: update',
      tags: { 'v7.10.0': BASE },
      accepted: {
        sha: COMMIT,
        version: '7.10.1',
        message,
        diffLog: `${proposal}\n`,
        files: {
          [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n',
          [`${HEAD}:openspec/changes/archive/2026-11-24-alpha/design.md`]: '# Design\n',
          [`${HEAD}:openspec/changes/archive/2026-11-24-alpha/tasks.md`]: '- [x] 1.1 Done\n',
        },
      },
      statuses: [
        ...newerStatuses,
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: new Date(NOW - 2 * 60_000).toISOString(),
        },
      ],
      releaseView: () =>
        ok(
          JSON.stringify({
            tagName: 'v7.10.1',
            url: 'https://github.com/owner/repo/releases/tag/v7.10.1',
            isDraft: false,
          }),
        ),
      tagTarget: () => COMMIT,
      runList: () => ok('[]'),
      recoveryRuns: [
        {
          databaseId: 12,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/12',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      runView: () =>
        ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
          }),
        ),
      issueView: () => ok(JSON.stringify({ number: 7, state: 'OPEN', labels: [] })),
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      plan: {
        decision: string
        version?: string
        blockers: string[]
        recovery?: unknown
      }
    }
    expect(result.plan.decision).toBe('planned')
    expect(result.plan.version).toBe('7.10.2')
    expect(result.plan.blockers).toEqual([])
    expect(result.plan.recovery).toBeUndefined()
    expect(
      stub.calls.filter(
        (call) =>
          call.command === 'gh' &&
          call.args[0] === 'api' &&
          (call.args[1] ?? '').includes('/statuses?'),
      ),
    ).toHaveLength(2)
    expect(
      stub.calls.some(
        (call) =>
          call.command === 'gh' &&
          call.args[0] === 'issue' &&
          ['comment', 'close', 'edit', 'create'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
  })

  it('recovers an accepted release from remote evidence when a scheduled plan is blocked after lost state', async () => {
    const root = await tempRoot()
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    let releasePublished = false
    let issueClosed = false
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues,
      accepted: {
        sha: COMMIT,
        version: '1.2.4',
        message,
        diffLog: `${proposal}\n`,
        files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      },
      releaseView: () =>
        releasePublished
          ? ok(
              JSON.stringify({
                tagName: 'v1.2.4',
                url: 'https://github.com/owner/repo/releases/tag/v1.2.4',
                isDraft: false,
              }),
            )
          : failed('not found'),
      tagTarget: () => (releasePublished ? COMMIT : undefined),
      runList: () =>
        releasePublished
          ? ok(
              JSON.stringify([
                {
                  databaseId: 5,
                  status: 'completed',
                  conclusion: 'success',
                  headSha: COMMIT,
                  event: 'push',
                  displayTitle: 'release',
                  name: 'release',
                },
              ]),
            )
          : ok('[]'),
      runView: () =>
        ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          }),
        ),
      issueView: () =>
        ok(
          JSON.stringify({
            number: 7,
            state: issueClosed ? 'CLOSED' : 'OPEN',
            labels: [],
          }),
        ),
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const planned = (await tool.execute({ action: 'plan' }, scheduledExec(root))) as {
      plan: { decision: string }
      state?: { phase: string; preparedCommit?: string; expectedIssues?: number[] }
    }
    expect(planned.plan.decision).toBe('blocked')
    expect(planned.state).toMatchObject({
      phase: 'ci_pending',
      preparedCommit: COMMIT,
      expectedIssues: [7],
    })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'ci_pending',
      preparedCommit: COMMIT,
      expectedIssues: [7],
    })
    expect(incidentIssues).toHaveLength(0)
    releasePublished = true
    issueClosed = true
    const completed = await statusRelease({
      root,
      git: stub,
      gh: stub,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(completed.phase).toBe('completed')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      preparedCommit: COMMIT,
    })
  })

  it('preserves a saved planned state when a scheduled plan is blocked after restart', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-14',
        runId: 'run-1',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: HEAD,
        version: '1.2.4',
        expectedIssues: [7],
        phase: 'planned',
        now: NOW,
      }),
    }))
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues: [],
    })
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, scheduledExec(root))) as {
      plan: { decision: string }
    }
    expect(result.plan.decision).toBe('blocked')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'planned',
      occurrence: '2026-12-14',
      version: '1.2.4',
    })
  })

  it('runs an explicitly enabled extra release-kind job through its bound task', async () => {
    const root = await tempRoot()
    await writeTaskBinding(root, { checkout: root, jobs: { 'extra-release': 'task-2' } })
    const incidentIssues: Array<Record<string, unknown>> = []
    const stub = planStub({
      logSubject: 'fix: update',
      logBody: 'Unresolved compatibility concern: the plugin API change is undecided',
      incidentIssues,
    })
    const config = parseBacklogConfig(
      JSON.stringify({
        repository: 'owner/repo',
        jobs: [
          { id: 'release', enabled: false },
          {
            id: 'extra-release',
            kind: 'release',
            skill: 'backlog-release',
            enabled: true,
            rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      root,
    )
    const tool = toolFor(root, stub, config)
    const exec = scheduledExec(root, 'extra-release')
    const result = (await tool.execute({ action: 'plan' }, exec)) as {
      plan: { decision: string }
    }
    expect(result.plan.decision).toBe('blocked')
    expect((await readReleaseState(root))?.phase).toBe('blocked')
    const published = (await tool.execute({ action: 'publish', runId: 'run-1' }, exec)) as {
      ok: boolean
      reason: string
    }
    expect(published.ok).toBe(false)
    expect(published.reason).toContain('no prepared commit')
  })

  it('rechecks the authorized caller job when the other release task stays enabled', async () => {
    const rrule = 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY'
    for (const caller of ['release', 'extra-release'] as const) {
      const root = await tempRoot(false)
      await writeTaskBinding(root, {
        checkout: root,
        jobs: { release: 'task-1', 'extra-release': 'task-2' },
      })
      const configFor = (disabled?: 'release' | 'extra-release') =>
        parseBacklogConfig(
          JSON.stringify({
            jobs: [
              { id: 'release', enabled: disabled !== 'release' },
              {
                id: 'extra-release',
                kind: 'release',
                skill: 'backlog-release',
                enabled: disabled !== 'extra-release',
                rrule,
              },
            ],
          }),
          root,
        )
      const enabled = configFor()
      await updateReleaseState(root, () => ({
        ...initialReleaseState({
          repository: 'owner/repo',
          occurrence: '2026-12-14',
          runId: 'run-1',
          baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
          head: HEAD,
          version: '1.2.4',
          expectedIssues: [7],
          phase: 'prepared',
          now: NOW,
        }),
        preparedCommit: COMMIT,
        preparedTree: TREE,
      }))
      const stub = publishStub()
      let reads = 0
      const readConfig = () => {
        reads += 1
        return reads < 5 ? enabled : configFor(caller)
      }
      const tokenCalls = { count: 0 }
      const tool = toolFor(root, stub, enabled, tokenCalls, readConfig)
      const result = (await tool.execute(
        { action: 'publish', runId: 'run-1' },
        scheduledExec(root, caller),
      )) as { ok: boolean; reason: string }
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('disabled immediately before push')
      expect(
        stub.calls.some(
          (call) => call.command === 'git' && call.args[0] === '-c' && call.args[2] === 'push',
        ),
      ).toBe(false)
      expect((await readReleaseState(root))?.phase).toBe('prepared')
      expect(tokenCalls.count).toBe(1)
    }
  })

  it('rejects run ids over 128 characters before token mint or state mutation and accepts 128', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-14',
        runId: 'run-1',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: HEAD,
        version: '1.2.4',
        expectedIssues: [7],
        phase: 'prepared',
        now: NOW,
      }),
      preparedCommit: COMMIT,
      preparedTree: TREE,
    }))
    const config = parseBacklogConfig(
      JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const stub = publishStub()
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    const tooLong = 'a'.repeat(129)
    for (const action of ['prepare', 'publish', 'status'] as const) {
      await expect(tool.execute({ action, runId: tooLong }, EXEC)).rejects.toThrow(/128/u)
    }
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'prepared',
      preparedCommit: COMMIT,
    })

    const max = 'a'.repeat(128)
    const published = (await tool.execute({ action: 'publish', runId: max }, EXEC)) as {
      ok: boolean
      phase?: string
    }
    expect(published).toMatchObject({ ok: true, phase: 'ci_pending' })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'ci_pending' })
    expect(existsSync(releaseReportFile(root, `${max}-publish`))).toBe(true)
  })

  it('redacts authorization values from publish diagnostics in the tool result and rendered output', async () => {
    const secret = 'synthetic-basic-secret'
    const structured = JSON.stringify({
      error: 'push refused',
      headers: { Authorization: ` Basic ${secret}` },
    })
    for (const stderr of [structured, JSON.stringify({ stderr: structured })]) {
      const root = await tempRoot()
      await updateReleaseState(root, () => ({
        ...initialReleaseState({
          repository: 'owner/repo',
          occurrence: '2026-12-14',
          runId: 'run-1',
          baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
          head: HEAD,
          version: '1.2.4',
          expectedIssues: [7],
          phase: 'prepared',
          now: NOW,
        }),
        preparedCommit: COMMIT,
        preparedTree: TREE,
      }))
      const config = parseBacklogConfig(
        JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'release', enabled: true }] }),
        root,
      )
      const tool = toolFor(root, publishStub(failed(stderr)), config)
      const result = (await tool.execute({ action: 'publish', runId: 'run-1' }, EXEC)) as {
        ok: boolean
        phase?: string
        reason?: string
      }
      expect(result).toMatchObject({ ok: false, phase: 'failed' })
      expect(result.reason).not.toContain(secret)
      expect(result.reason).toContain('push refused')
      expect(result.reason).toContain('[REDACTED]')
      expect(JSON.stringify(result)).not.toContain(secret)
      const rendered = tool.output.render({ action: 'publish' }, result)
      const block = rendered[0]
      expect(block?.type).toBe('text')
      const renderedText = block?.type === 'text' ? block.text : ''
      expect(renderedText).not.toContain(secret)
      expect(renderedText).toContain('push refused')
      expect(renderedText).toContain('[REDACTED]')
      expect(JSON.parse(renderedText)).toMatchObject({ ok: false, phase: 'failed' })
    }
  })
})
