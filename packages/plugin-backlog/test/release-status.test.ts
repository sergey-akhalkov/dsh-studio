import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { releaseMonitorDecision } from '../src/host/release-monitor.ts'
import { publishPreparedRelease } from '../src/host/release-publish.ts'
import {
  initialReleaseState,
  type ReleasePhase,
  readReleaseState,
  releaseReportFile,
  updateReleaseState,
  writeReleaseReport,
} from '../src/host/release-state.ts'
import { observeRelease, statusRelease } from '../src/host/release-status.ts'
import { writeTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const TREE = 'c3'.repeat(20)
const BASE = 'd4'.repeat(20)
const OTHER = 'e5'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-status-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return root
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'not found'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly command: string; readonly args: readonly string[] }> = []
  constructor(
    private readonly handle: (
      command: string,
      args: readonly string[],
    ) => CommandResult | Promise<CommandResult>,
  ) {}
  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ command, args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

interface Scenario {
  readonly remoteMain?: string
  readonly tag?: string
  readonly presentOnMain?: boolean
  readonly release?: { readonly url?: string; readonly draft?: boolean } | undefined
  readonly releaseError?: string
  readonly run?: Readonly<Record<string, unknown>> | null | undefined
  readonly runs?: readonly Readonly<Record<string, unknown>>[]
  readonly recoveryRuns?: readonly Readonly<Record<string, unknown>>[]
  readonly recoveryTotalCount?: number
  readonly recoveryPageBody?: string
  readonly recoveryPageError?: { readonly page: number; readonly result: CommandResult }
  readonly statuses?: readonly Readonly<Record<string, unknown>>[]
  readonly jobs?: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>
  readonly jobErrors?: Readonly<Record<string, CommandResult>>
  readonly issues?: Readonly<Record<number, unknown>>
  readonly log?: string
  readonly diffLog?: string
  readonly files?: Readonly<Record<string, string>>
  readonly reconstructed?: boolean
  readonly incidentIssues?: Array<Record<string, unknown>>
  readonly listError?: string
  readonly createError?: string
  readonly runListError?: string
}

function fixture(input: Scenario = {}) {
  const remoteMain = input.remoteMain ?? COMMIT
  let remoteMainNow = remoteMain
  let created: { issue: number; body: string; url: string } | undefined
  let createCalls = 0
  let editCalls = 0
  const git = new Stub((command, args) => {
    if (command !== 'git') return failed(`unexpected ${command}`)
    if (args[0] === 'fetch') return ok()
    if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${remoteMainNow}\n`)
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
      if (ref.startsWith('refs/tags/v1.2.4')) {
        return input.tag === undefined ? failed('missing') : ok(`${input.tag}\n`)
      }
      if (ref.startsWith('refs/tags/v1.2.3')) return ok(`${BASE}\n`)
      return failed('missing')
    }
    if (args[0] === 'merge-base') {
      return input.presentOnMain === false && remoteMainNow !== COMMIT
        ? failed('not ancestor')
        : ok()
    }
    if (args[0] === 'log') {
      return ok(args.includes('--diff-filter=A') ? (input.diffLog ?? '') : (input.log ?? ''))
    }
    if (args[0] === 'show' && args[1] === `${COMMIT}:package.json`) {
      return ok(JSON.stringify({ version: '1.2.4' }))
    }
    if (args[0] === 'show' && args[1] !== undefined && input.files?.[args[1]] !== undefined) {
      return ok(input.files[args[1]] ?? '')
    }
    if (args[0] === 'rev-list' && args[1] === '--parents') {
      return ok(`${COMMIT} ${HEAD}\n`)
    }
    if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`) return ok(`${TREE}\n`)
    return failed(`unexpected git ${args.join(' ')}`)
  })
  const gh = new Stub((command, args) => {
    if (command !== 'gh') return failed(`unexpected ${command}`)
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
    if (args[0] === 'api' && (args.at(-1) ?? '').includes('/pulls?')) {
      return ok('[[]]')
    }
    if (args[0] === 'release' && args[1] === 'view') {
      if (input.release === undefined) return failed(input.releaseError ?? 'release not found')
      return ok(
        JSON.stringify({
          tagName: 'v1.2.4',
          url: input.release.url ?? 'https://github.com/owner/repo/releases/tag/v1.2.4',
          isDraft: input.release.draft === true,
        }),
      )
    }
    if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) {
      const endpoint = args.at(-1) ?? ''
      const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
      const page = Number(query.get('page') ?? '1')
      const perPage = Number(query.get('per_page') ?? '100')
      const all = input.statuses ?? []
      return ok(JSON.stringify(all.slice((page - 1) * perPage, page * perPage)))
    }
    if (args[0] === 'api' && (args[1] ?? '').includes('/actions/workflows/release.yml/runs?')) {
      const endpoint = args[1] ?? ''
      const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1))
      const page = Number(query.get('page') ?? '1')
      const perPage = Number(query.get('per_page') ?? '100')
      if (input.recoveryPageError?.page === page) return input.recoveryPageError.result
      if (input.recoveryPageBody !== undefined) return ok(input.recoveryPageBody)
      const all =
        input.recoveryRuns ??
        (input.runs ?? []).filter((entry) => entry.event === 'workflow_dispatch')
      return ok(
        JSON.stringify({
          total_count: input.recoveryTotalCount ?? all.length,
          workflow_runs: all.slice((page - 1) * perPage, page * perPage),
        }),
      )
    }
    if (args[0] === 'run' && args[1] === 'list') {
      const event = args.includes('--event') ? args[args.indexOf('--event') + 1] : undefined
      const commit = args.includes('--commit') ? args[args.indexOf('--commit') + 1] : undefined
      if (input.runListError !== undefined) return failed(input.runListError)
      if (input.runs !== undefined) {
        return ok(
          JSON.stringify(
            input.runs.filter(
              (entry) =>
                (commit === undefined || entry.headSha === commit) &&
                (event === undefined || entry.event === event),
            ),
          ),
        )
      }
      if (commit === undefined) return ok(JSON.stringify(input.recoveryRuns ?? []))
      if (input.run === undefined) return ok('[]')
      if (input.run === null) return failed('api outage')
      if (event !== undefined && input.run.event !== event) return ok('[]')
      return ok(JSON.stringify([input.run]))
    }
    if (args[0] === 'run' && args[1] === 'view') {
      const runId = args[2] ?? ''
      const attemptAt = args.indexOf('--attempt')
      const attempt = attemptAt === -1 ? '1' : (args[attemptAt + 1] ?? '1')
      const key = `${runId}:${attempt}`
      const jobError = input.jobErrors?.[key]
      if (jobError !== undefined) return jobError
      const jobs = input.jobs?.[key]
      if (jobs === undefined) return failed('run jobs not found')
      return ok(JSON.stringify({ jobs }))
    }
    if (args[0] === 'issue' && args[1] === 'view') {
      const number = Number(args[2])
      if (created !== undefined && created.issue === number) {
        return ok(JSON.stringify({ number, body: created.body, url: created.url }))
      }
      const issue = input.issues?.[number]
      return issue === undefined ? failed('issue not found') : ok(JSON.stringify(issue))
    }
    if (args[0] === 'issue' && args[1] === 'list') {
      if (input.listError !== undefined) return failed(input.listError)
      const list = [
        ...(input.incidentIssues ?? []),
        ...(created === undefined
          ? []
          : [{ number: created.issue, body: created.body, url: created.url }]),
      ]
      return ok(JSON.stringify(list))
    }
    if (args[0] === 'issue' && args[1] === 'create') {
      createCalls += 1
      if (input.createError !== undefined) return failed(input.createError)
      const body = args[args.indexOf('--body') + 1] ?? ''
      created = { issue: 99, body, url: 'https://github.com/owner/repo/issues/99' }
      return ok(`${created.url}\n`)
    }
    if (args[0] === 'issue' && args[1] === 'edit') {
      editCalls += 1
      const body = args[args.indexOf('--body') + 1] ?? ''
      if (created !== undefined) created = { ...created, body }
      return ok()
    }
    return failed(`unexpected gh ${args.join(' ')}`)
  })
  return {
    git,
    gh,
    counts: () => ({ createCalls, editCalls }),
    setRemote: (value: string) => {
      remoteMainNow = value
    },
  }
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
      head_sha: OTHER,
      created_at: new Date(NOW + sequence * 1000).toISOString(),
    }
  })
}

function otherContextStatuses(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    context: `ci/other-${String(index)}`,
    state: 'success',
    created_at: new Date(NOW + index * 1000).toISOString(),
  }))
}

function stateFixture(overrides: Partial<ReturnType<typeof initialReleaseState>> = {}) {
  return {
    ...initialReleaseState({
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-1',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: HEAD,
      version: '1.2.4',
      expectedIssues: [7],
      phase: 'ci_pending',
      now: NOW - 60 * 60 * 1000,
    }),
    preparedCommit: COMMIT,
    preparedTree: TREE,
    ...overrides,
  }
}

describe('release reconciliation', () => {
  it('blocks and flags a tag pointing at another commit without moving it', async () => {
    const root = await tempRoot()
    const stub = fixture({ tag: OTHER, release: undefined })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture(),
      now: NOW,
    })
    expect(observation.phase).toBe('blocked')
    expect(observation.incident).toBe('tag-conflict')
    expect(observation.tag).toMatchObject({ exists: true, target: OTHER, conflict: true })
    expect(observation.reason).toContain('never moved')
    expect(
      stub.git.calls.some((call) => call.args[0] === 'tag' && call.args[1] !== '--merged'),
    ).toBe(false)
    expect(stub.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] !== 'view')).toBe(
      false,
    )
  })

  it('recovers a lost push response from remote history as ci_pending without another push', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'push_pending' }))
    const stub = fixture({ remoteMain: COMMIT, presentOnMain: true })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('ci_pending')
    expect(result.observation.recoveryStage).toBe('publish')
    expect((await readReleaseState(root))?.phase).toBe('ci_pending')
    expect(stub.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('reconstructs missing local state from a verified release commit on origin/main', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\n`
    const stub = fixture({
      remoteMain: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      release: undefined,
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('ci_pending')
    const state = await readReleaseState(root)
    expect(state).toMatchObject({
      occurrence: 'recovered',
      runId: 'recovered',
      head: HEAD,
      version: '1.2.4',
      preparedCommit: COMMIT,
      preparedTree: TREE,
      phase: 'ci_pending',
      baseline: { tag: 'v1.2.3', version: '1.2.3' },
    })
    expect(stub.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('reconstructs the canonical expected issues when local state is missing during closeout', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('closing_issues')
    expect(result.observation.issues).toMatchObject({ total: 1, open: [7], closed: 0 })
    expect((await readReleaseState(root))?.expectedIssues).toEqual([7])
  })

  it('reconstructs canonical expected issues around Markdown examples and inline-code markers', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const proposalText = [
      '# Proposal',
      '',
      '<!--',
      'Fixes #8',
      '-->',
      '',
      '```text',
      'Fixes #9',
      '```',
      '',
      'Preserve the literal `<!--` marker.',
      '',
      'Fixes #7',
    ].join('\n')
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: proposalText },
      release: {},
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('closing_issues')
    expect(result.observation.issues).toMatchObject({ total: 1, open: [7], closed: 0 })
    expect((await readReleaseState(root))?.expectedIssues).toEqual([7])
  })

  it('excludes pinned completed issues when reconstructing missing local state', async () => {
    const root = await tempRoot()
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nRelease-Excluded-Issues: 8\n`
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\nFixes #8\n' },
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect((await readReleaseState(root))?.expectedIssues).toEqual([7])
  })

  it('moves to closing_issues while eligible issues remain and completed when all are closed or excluded', async () => {
    const root = await tempRoot()
    const open = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: { url: 'https://example.test/release' },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const closing = await observeRelease({
      root,
      git: open.git,
      gh: open.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture({ phase: 'published' }),
      now: NOW,
    })
    expect(closing.phase).toBe('closing_issues')
    expect(closing.issues).toMatchObject({ total: 1, open: [7], closed: 0, excluded: [] })
    const confirmed = {
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
    }
    const closed = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      ...confirmed,
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    expect(
      (
        await observeRelease({
          root,
          git: closed.git,
          gh: closed.gh,
          token: 'token',
          repository: 'owner/repo',
          state: stateFixture({ phase: 'published' }),
          now: NOW,
        })
      ).phase,
    ).toBe('completed')
    const excluded = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      ...confirmed,
      issues: { 7: { number: 7, state: 'OPEN', labels: [{ name: 'wontfix' }] } },
    })
    const skipped = await observeRelease({
      root,
      git: excluded.git,
      gh: excluded.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture({ phase: 'published' }),
      now: NOW,
    })
    expect(skipped.phase).toBe('completed')
    expect(skipped.issues).toMatchObject({ open: [], excluded: [7] })
    expect(
      excluded.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'close'),
    ).toBe(false)
  })

  it('flags the release stage for recovery when the verified tag exists without a GitHub Release', async () => {
    const root = await tempRoot()
    const stub = fixture({ remoteMain: COMMIT, tag: COMMIT, release: undefined })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture(),
      now: NOW,
    })
    expect(observation.phase).toBe('ci_pending')
    expect(observation.recoveryStage).toBe('release')
    expect(observation.tag).toMatchObject({ exists: true, target: COMMIT })
  })

  it('blocks on a failed workflow run and reports its stage', async () => {
    const root = await tempRoot()
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: undefined,
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture(),
      now: NOW,
    })
    expect(observation.phase).toBe('failed')
    expect(observation.incident).toBe('ci-failed')
    expect(observation.reason).toContain('failure')
    expect(observation.workflowRun?.url).toContain('/actions/runs/5')
  })

  it('creates one escalation for a failed release and reuses it on repeated checks without duplicates', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: undefined,
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.decision?.decision).toBe('escalate')
    expect(first.incident?.status).toBe('created')
    expect(stub.counts()).toEqual({ createCalls: 1, editCalls: 0 })
    expect((await readReleaseState(root))?.escalation).toMatchObject({
      issue: 99,
      pending: false,
    })
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60 * 60 * 1000,
    })
    expect(second.incident?.status).toBe('unchanged')
    expect(stub.counts()).toEqual({ createCalls: 1, editCalls: 0 })
  })

  it('does not advance to completed when an issue state is unreadable', async () => {
    const root = await tempRoot()
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      issues: {},
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture({ phase: 'published' }),
      now: NOW,
    })
    expect(observation.phase).toBe('closing_issues')
    expect(observation.issues?.uncertain).toEqual([7])
  })

  it('keeps push_pending when remote main still excludes the release commit', async () => {
    const root = await tempRoot()
    const stub = fixture({ remoteMain: HEAD, presentOnMain: false })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture({ phase: 'push_pending' }),
      now: NOW,
    })
    expect(observation.phase).toBe('push_pending')
    const phases: ReleasePhase[] = ['push_pending']
    expect(phases).toContain(observation.phase as ReleasePhase)
  })

  it('reconstructs the occurrence trailer from a verified release commit', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(await readReleaseState(root)).toMatchObject({
      occurrence: '2026-12-14',
      preparedCommit: COMMIT,
      version: '1.2.4',
    })
  })

  it('retries reconciliation instead of overwriting a concurrent publish with stale state', async () => {
    const root = await tempRoot()
    await writeTaskBinding(root, { checkout: root, jobs: { release: 'task-1' } })
    await updateReleaseState(root, () => stateFixture({ phase: 'prepared' }))
    const stub = fixture({ remoteMain: HEAD, presentOnMain: false })
    const baseGh = stub.gh
    let published: Awaited<ReturnType<typeof publishPreparedRelease>> | undefined
    let triggered = false
    const gh: CommandRunner = {
      async run(command, args) {
        if (command === 'gh' && args[0] === 'release' && args[1] === 'view' && !triggered) {
          triggered = true
          stub.setRemote(COMMIT)
          let remote = HEAD
          const publishGit = new Stub((gitCommand, gitArgs) => {
            if (gitCommand !== 'git') return failed(`unexpected ${gitCommand}`)
            if (gitArgs[0] === 'rev-parse' && gitArgs[1] === '--abbrev-ref') return ok('HEAD\n')
            if (gitArgs[0] === 'rev-parse' && gitArgs[1] === '--verify') return ok(`${COMMIT}\n`)
            if (gitArgs[0] === 'rev-list') return ok(`${COMMIT} ${HEAD}\n`)
            if (gitArgs[0] === 'rev-parse' && gitArgs[1] === `${COMMIT}^{tree}`) {
              return ok(`${TREE}\n`)
            }
            if (gitArgs[0] === 'remote' && gitArgs[1] === 'get-url') {
              return ok('https://github.com/owner/repo.git\n')
            }
            if (gitArgs[0] === 'ls-remote') {
              const ref = gitArgs[2] ?? ''
              if (ref === 'refs/heads/main') {
                return ok(remote === '' ? '' : `${remote}\t${ref}\n`)
              }
              return ok('')
            }
            if (gitArgs[0] === '-c' && gitArgs[2] === 'push') {
              remote = COMMIT
              return ok()
            }
            if (gitArgs[0] === 'merge-base') {
              return { exitCode: remote === COMMIT ? 0 : 1, stdout: '', stderr: '' }
            }
            return failed(`unexpected git ${gitArgs.join(' ')}`)
          })
          published = await publishPreparedRelease({
            root,
            git: publishGit,
            gh: baseGh,
            token: 'token',
            config: parseBacklogConfig(
              JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
              root,
            ),
            jobId: 'release',
            runId: 'run-1',
            now: NOW + 1000,
          })
        }
        return baseGh.run(command, args)
      },
    }
    const result = await statusRelease({
      root,
      git: stub.git,
      gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 2000,
    })
    expect(published).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(result.phase).toBe('ci_pending')
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('ci_pending')
    expect(state?.timestamps.pushedAt).toBe(
      published?.state?.timestamps.pushedAt ?? 'missing pushedAt',
    )
  })

  it('escalates an explicit CI failure even when the GitHub Release is published', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'ci_pending',
        timestamps: {
          createdAt: new Date(NOW - 60_000).toISOString(),
          updatedAt: new Date(NOW - 60_000).toISOString(),
          phaseChangedAt: new Date(NOW - 60_000).toISOString(),
          pushedAt: new Date(NOW - 60_000).toISOString(),
        },
      }),
    )
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 1,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/1',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(result.incident?.status).toBe('created')
    expect(stub.counts().createCalls).toBe(1)
  })

  it.each([
    ['without a GitHub Release', undefined],
    ['with a GitHub Release', {}],
  ])('blocks and escalates a matching tag outside main %s', async (_label, release) => {
    const root = await tempRoot()
    const stub = fixture({
      remoteMain: HEAD,
      tag: COMMIT,
      presentOnMain: false,
      ...(release === undefined ? {} : { release }),
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      state: stateFixture(),
      now: NOW,
    })
    expect(observation.phase).toBe('blocked')
    expect(observation.incident).toBe('inconsistent')
    expect(observation.reason).toContain('not on origin/main')
  })

  it('recovers a release commit far beyond the last fifty commits and does not cap the history read', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const filler = Array.from(
      { length: 60 },
      (_, index) =>
        `${String(index).padStart(40, '0')}\u001fchore: filler ${String(index)}\u001e\n`,
    ).join('')
    const log = `${filler}${COMMIT}\u001f${message}\u001e\n`
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log,
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    const logCall = stub.git.calls.find(
      (call) => call.args[0] === 'log' && call.args.includes('origin/main'),
    )
    expect(logCall?.args).not.toContain('-n')
    expect((await readReleaseState(root))?.preparedCommit).toBe(COMMIT)
  })

  it('keeps the prepare report when status runs with the same runId', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    await writeReleaseReport(root, 'run-1', {
      action: 'prepare',
      phase: 'prepared',
      gate: { ok: true, stages: [{ name: 'pnpm build', ok: true }] },
    })
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      runId: 'run-1',
      now: NOW,
    })
    const prepare = JSON.parse(await readFile(releaseReportFile(root, 'run-1'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(prepare).toMatchObject({ action: 'prepare', gate: { ok: true } })
    const status = JSON.parse(
      await readFile(releaseReportFile(root, 'run-1-status'), 'utf8'),
    ) as Record<string, unknown>
    expect(status.action).toBe('status')
  })

  it.each([
    ['no_changes', undefined, undefined, 'none'],
    ['deferred', 'competing-release-pr', 'a competing release pull request is open', 'none'],
    ['blocked', 'plan', 'a removed capability needs owner review', 'escalate'],
    ['failed', 'prepare', 'pnpm build failed', 'escalate'],
  ] as const)(
    'preserves the pre-commit %s outcome and its reason',
    async (phase, stage, error, decision) => {
      const root = await tempRoot()
      await updateReleaseState(root, () => {
        const base = stateFixture({
          phase,
          ...(stage === undefined ? {} : { lastErrorStage: stage }),
          ...(error === undefined ? {} : { lastError: error }),
        })
        const { preparedCommit: _commit, preparedTree: _tree, ...rest } = base
        return rest
      })
      const stub = fixture({
        remoteMain: COMMIT,
        tag: COMMIT,
        release: {},
        issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.phase).toBe(phase)
      if (error !== undefined) expect(result.reason).toContain(error)
      expect(result.decision?.decision).toBe(decision)
      expect(await readReleaseState(root)).toMatchObject({
        phase,
        ...(stage === undefined ? {} : { lastErrorStage: stage }),
        ...(error === undefined ? {} : { lastError: error }),
      })
      expect((await readReleaseState(root))?.preparedCommit).toBeUndefined()
      if (decision === 'none') expect(stub.counts().createCalls).toBe(0)
    },
  )

  it('keeps the last confirmed phase when GitHub release or workflow evidence is uncertain', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'completed' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      releaseError: 'api outage',
      run: null,
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.uncertain).toEqual(expect.arrayContaining(['release', 'workflow']))
    expect(result.reason).toContain('could not be confirmed')
    expect((await readReleaseState(root))?.phase).toBe('completed')
  })

  it('anchors a recovered release deadline at first observation across phase changes', async () => {
    const root = await tempRoot()
    const firstAt = Date.parse('2026-12-14T06:15:00.000Z')
    const secondAt = Date.parse('2026-12-14T08:15:00.000Z')
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\n`
    const reconstructed = fixture({
      remoteMain: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: undefined,
    })
    const first = await statusRelease({
      root,
      git: reconstructed.git,
      gh: reconstructed.gh,
      token: 'token',
      repository: 'owner/repo',
      now: firstAt,
    })
    expect(first.phase).toBe('ci_pending')
    expect(first.state?.timestamps.pushedAt).toBe(new Date(firstAt).toISOString())
    expect(first.decision?.decision).toBe('observe')
    const published = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      release: {},
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const second = await statusRelease({
      root,
      git: published.git,
      gh: published.gh,
      token: 'token',
      repository: 'owner/repo',
      now: secondAt,
    })
    expect(second.phase).toBe('closing_issues')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'closing_issues',
      timestamps: {
        pushedAt: new Date(firstAt).toISOString(),
        phaseChangedAt: new Date(secondAt).toISOString(),
      },
    })
  })

  it('clears an original CI failure after a confirmed later recovery dispatch on advanced main', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      workflowRun: { id: 8, conclusion: 'success' },
    })
    expect(stub.counts().createCalls).toBe(0)
    expect(
      stub.gh.calls.some(
        (call) => call.args[0] === 'issue' && call.args[1] === 'view' && call.args[2] === '7',
      ),
    ).toBe(true)
  })

  it('keeps escalating an unconfirmed CI failure when a recovery run does not match the release', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${OTHER} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(result.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'failed', lastErrorStage: 'ci' })
  })

  it('keeps an original failed push run when a newer same-SHA validation-only dispatch succeeds', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const runs: Array<Record<string, unknown>> = [
      {
        databaseId: 10,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/10',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
    ]
    const validationOnlySuccess = {
      databaseId: 11,
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/owner/repo/actions/runs/11',
      name: 'release',
      headSha: COMMIT,
      event: 'workflow_dispatch',
      displayTitle: 'release',
    }
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs,
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.decision?.decision).toBe('escalate')
    expect(first.incident?.status).toBe('created')
    expect(stub.counts().createCalls).toBe(1)
    runs.unshift(validationOnlySuccess)
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60 * 60 * 1000,
    })
    expect(second.phase).toBe('failed')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('unchanged')
    expect(second.observation.workflowRun).toMatchObject({ id: 10, conclusion: 'failure' })
    expect(second.observation.recoveryStage).toBe('close-issues')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 10, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
    expect(stub.counts().createCalls).toBe(1)
    expect(
      stub.gh.calls.some(
        (call) => call.args[0] === 'issue' && call.args[1] === 'view' && call.args[2] === '7',
      ),
    ).toBe(false)
    const originalQuery = stub.gh.calls.find(
      (call) => call.args[0] === 'run' && call.args.includes('--commit'),
    )
    expect(originalQuery?.args).toEqual(
      expect.arrayContaining(['--workflow', 'release.yml', '--event', 'push']),
    )
  })

  it('ignores a confirmed recovery run ordered before the original failure', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 10,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/10',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(result.incident?.status).toBe('created')
    expect(result.observation.workflowRun).toMatchObject({ id: 10, conclusion: 'failure' })
  })

  it('keeps an already completed release completed when a later original push run failed', async () => {
    const root = await tempRoot()
    const completedAt = NOW - 60 * 60 * 1000
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'completed',
        workflowRun: {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
        },
        timestamps: {
          createdAt: new Date(completedAt).toISOString(),
          updatedAt: new Date(completedAt).toISOString(),
          phaseChangedAt: new Date(completedAt).toISOString(),
          pushedAt: new Date(completedAt).toISOString(),
        },
      }),
    )
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 10,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/10',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(stub.counts().createCalls).toBe(0)
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('keeps a completed release completed when a released issue is reopened later', async () => {
    const root = await tempRoot()
    const completedAt = NOW - 60 * 60 * 1000
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'completed',
        timestamps: {
          createdAt: new Date(completedAt).toISOString(),
          updatedAt: new Date(completedAt).toISOString(),
          phaseChangedAt: new Date(completedAt).toISOString(),
          preparedAt: new Date(completedAt).toISOString(),
          pushedAt: new Date(completedAt).toISOString(),
        },
      }),
    )
    const stub = fixture({
      remoteMain: OTHER,
      tag: COMMIT,
      release: {},
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7] })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      timestamps: { phaseChangedAt: new Date(completedAt).toISOString() },
    })
  })

  it('keeps a completed release completed when local state is missing and a released issue is reopened', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ total: 1, open: [7], closed: 0 })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      timestamps: {
        pushedAt: new Date(NOW).toISOString(),
        phaseChangedAt: new Date(NOW).toISOString(),
      },
    })
  })

  it('keeps a completed release completed after a confirmed close-issues recovery when local state is missing', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('keeps closeout unconfirmed when the latest recovery skipped closeout after an older successful recovery', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      runs: [],
      recoveryRuns: [
        {
          databaseId: 11,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('closing_issues')
    expect(result.decision?.decision).not.toBe('none')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(result.observation.workflowRun).toMatchObject({ id: 11, conclusion: 'success' })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'closing_issues' })
  })
  it('keeps a completed release completed when a later recovery skipped closeout after a confirmed recovery past the failed push boundary', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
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
      }),
    )
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs: [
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
      ],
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
      jobs: {
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('completed')
    expect(first.decision?.decision).toBe('none')
    expect(first.incident).toBeUndefined()
    expect(first.observation.recoveryStage).toBeUndefined()
    expect(first.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(first.observation.workflowRun).toMatchObject({ id: 12, conclusion: 'success' })
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('completed')
    expect(second.decision?.decision).toBe('none')
    const saved = await readReleaseState(root)
    expect(saved).toMatchObject({
      phase: 'completed',
      workflowRun: { id: 12, conclusion: 'success' },
    })
    expect(releaseMonitorDecision(saved as NonNullable<typeof saved>, NOW + 60_000).decision).toBe(
      'none',
    )
  })

  it('keeps closeout confirmed past a saved failure boundary when the failed push run vanished and a newer recovery skipped closeout', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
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
      }),
    )
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs: [],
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
      jobs: {
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('keeps a completed release completed without local state when a failed push is visible and an earlier recovery confirmed closeout past a newer skipped one', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: COMMIT + '\u001f' + message + '\u001e\n',
      diffLog: proposal + '\n',
      files: { [HEAD + ':' + proposal]: '# Proposal\n\nFixes #7\n' },
      release: {},
      runs: [
        {
          databaseId: 10,
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/owner/repo/actions/runs/10',
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
      ],
      recoveryRuns: [
        {
          databaseId: 12,
          status: 'completed',
          conclusion: 'success',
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
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('confirms closeout past the failed push boundary even when a newer recovery job is unreadable', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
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
      }),
    )
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs: [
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
      ],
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
      jobs: {
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      jobErrors: {
        '12:1': { exitCode: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('keeps closeout unconfirmed when a newer recovery after the failed push boundary skipped closeout and an older one is unreadable', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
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
      }),
    )
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs: [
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
      ],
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
      jobs: {
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      jobErrors: {
        '11:1': { exitCode: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.observation.uncertain).toContain('workflow')
    expect(result.reason).toContain('could not be confirmed')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'failed' })
  })

  it('keeps an unfinished closeout in closing_issues when local state is missing and the workflow is still running', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      run: {
        databaseId: 5,
        status: 'in_progress',
        conclusion: null,
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'queued', conclusion: null }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('closing_issues')
    expect(result.decision?.decision).toBe('observe')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'closing_issues' })
  })

  it('blocks completed closeout when the Release exists without its tag on the release commit', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'completed' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: undefined,
      presentOnMain: true,
      release: {},
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('blocked')
    expect(result.observation.incident).toBe('inconsistent')
    expect(result.decision?.decision).toBe('escalate')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'blocked',
      lastErrorStage: 'inconsistent',
    })
    expect(stub.gh.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'close')).toBe(
      false,
    )
  })

  it('keeps a published release unfinished until its workflow concludes and escalates a later failure', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending', expectedIssues: [] }))
    const running = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'in_progress',
        conclusion: null,
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'release', status: 'in_progress', conclusion: null }],
      },
    })
    const first = await statusRelease({
      root,
      git: running.git,
      gh: running.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('published')
    expect(first.decision?.decision).toBe('observe')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
    const failing = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      },
    })
    const second = await statusRelease({
      root,
      git: failing.git,
      gh: failing.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('failed')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'failed', lastErrorStage: 'ci' })
  })

  it('retires an unconfirmed push when remote main advanced without the prepared release commit', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'push_pending' }))
    const stub = fixture({ remoteMain: OTHER, presentOnMain: false, release: undefined })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'push',
      preparedCommit: COMMIT,
    })
    const repeated = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(repeated.phase).toBe('failed')
    expect(repeated.reason).toBe(result.reason)
    expect(repeated.observation.incident).toBeUndefined()
    expect(repeated.observation.recoveryStage).toBeUndefined()
    expect(stub.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('keeps a rejected stale attempt terminal across status checks and preserves its diagnostics', async () => {
    const root = await tempRoot()
    const failedReason = `remote main is at ${OTHER}, not the planned head ${HEAD}; the stale release commit is not published and a new plan is required`
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
        lastErrorStage: 'preflight',
        lastError: failedReason,
      }),
    )
    const stub = fixture({ remoteMain: OTHER, presentOnMain: false, release: undefined })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.reason).toBe(failedReason)
    expect(first.observation.incident).toBeUndefined()
    expect(first.observation.recoveryStage).toBeUndefined()
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('failed')
    expect(second.reason).toBe(failedReason)
    expect(second.observation.incident).toBeUndefined()
    expect(second.observation.recoveryStage).toBeUndefined()
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'preflight',
      lastError: failedReason,
      preparedCommit: COMMIT,
    })
  })

  it('keeps a failed stale attempt blocked when CI evidence exists for its commit', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
        lastErrorStage: 'preflight',
        lastError: 'the stale release commit was not published',
      }),
    )
    const stub = fixture({
      remoteMain: OTHER,
      presentOnMain: false,
      release: undefined,
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(observation.phase).toBe('failed')
    expect(observation.incident).toBe('inconsistent')
  })

  it('serializes concurrent status observations across a slow GitHub search without duplicate escalation', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: undefined,
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
    })
    let delayed = false
    const gh: CommandRunner = {
      async run(command, args) {
        if (command === 'gh' && !delayed && args[0] === 'api') {
          delayed = true
          await new Promise((resolve) => setTimeout(resolve, 11_000))
        }
        return stub.gh.run(command, args)
      },
    }
    const [first, second] = await Promise.all([
      statusRelease({
        root,
        git: stub.git,
        gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      }),
      statusRelease({
        root,
        git: stub.git,
        gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      }),
    ])
    expect(first.phase).toBe('failed')
    expect(second.phase).toBe('failed')
    expect(first.incident?.issue).toBe(99)
    expect(second.incident?.issue).toBe(99)
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      escalation: { issue: 99, pending: false },
    })
  })

  it('preserves the failed original push attempt when a rerun skips closeout after local state is lost', async () => {
    const root = await tempRoot()
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      runs: [
        {
          databaseId: 5,
          attempt: 2,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/5',
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(result.incident?.status).toBe('created')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(result.observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
    // Inspect newest attempts first so a skipped rerun cannot hide an earlier close-issues failure.
    expect(
      stub.gh.calls
        .filter((call) => call.args[0] === 'run' && call.args[1] === 'view')
        .map((call) => call.args[call.args.indexOf('--attempt') + 1]),
    ).toEqual(['2', '1'])
  })

  it('preserves a confirmed original CI failure when a successful rerun skips closeout', async () => {
    const root = await tempRoot()
    const failedRun = {
      id: 5,
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/owner/repo/actions/runs/5',
      name: 'release',
    }
    const reason = `the release workflow concluded failure (${failedRun.url})`
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
        workflowRun: failedRun,
        lastErrorStage: 'ci',
        lastError: reason,
      }),
    )
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs: [
        {
          databaseId: 5,
          attempt: 2,
          status: 'completed',
          conclusion: 'success',
          url: failedRun.url,
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(observation.phase).toBe('failed')
    expect(observation.reason).toBe(reason)
    expect(observation.recoveryStage).toBe('close-issues')
    expect(observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
    expect(observation.state).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'ci',
      workflowRun: { id: 5, conclusion: 'failure' },
    })
    const observedState = observation.state
    if (observedState === undefined) throw new Error('expected an observed release state')
    expect(releaseMonitorDecision(observedState, NOW)).toMatchObject({ decision: 'escalate' })
    const reconciled = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(reconciled.phase).toBe('failed')
    expect(reconciled.decision?.decision).toBe('escalate')
    expect(reconciled.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
      lastError: reason,
    })
  })

  it('clears a confirmed original CI failure after a successful close-issues recovery dispatch', async () => {
    const root = await tempRoot()
    const url = 'https://github.com/owner/repo/actions/runs/5'
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'failed',
        workflowRun: { id: 5, status: 'completed', conclusion: 'failure', url, name: 'release' },
        lastErrorStage: 'ci',
        lastError: `the release workflow concluded failure (${url})`,
      }),
    )
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs: [
        {
          databaseId: 5,
          attempt: 2,
          status: 'completed',
          conclusion: 'success',
          url,
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
      ],
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: COMMIT,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ total: 1, closed: 1, open: [] })
    const saved = await readReleaseState(root)
    expect(saved).toMatchObject({
      phase: 'completed',
      workflowRun: { id: 8, conclusion: 'success' },
    })
    expect(saved?.lastError).toBeUndefined()
    expect(saved?.lastErrorStage).toBeUndefined()
  })

  it('preserves a confirmed CI failure when a later observation returns no runs', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const runs: Array<Record<string, unknown>> = [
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
    ]
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs,
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.decision?.decision).toBe('escalate')
    expect(first.incident?.status).toBe('created')
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
    runs.length = 0
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('failed')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('unchanged')
    expect(second.observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
    expect(second.observation.recoveryStage).toBe('close-issues')
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
  })

  it('keeps a saved confirmed push failure when a stale recovery run is the only remaining evidence', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    const recoveredAt = new Date(NOW - 3 * 60_000).toISOString()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const runs: Array<Record<string, unknown>> = [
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
    ]
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs,
      recoveryRuns: [
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          createdAt: recoveredAt,
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.decision?.decision).toBe('escalate')
    expect(first.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
      lastErrorStage: 'ci',
    })
    runs.length = 0
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('failed')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('unchanged')
    expect(second.observation.workflowRun).toMatchObject({
      id: 10,
      conclusion: 'failure',
      createdAt: failedAt,
    })
    expect(second.observation.recoveryStage).toBe('close-issues')
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
      lastErrorStage: 'ci',
    })
  })

  it('keeps a confirmed push failure boundary across a vanished push run and skipped close-issues recovery', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const failedAt = new Date(NOW - 2 * 60_000).toISOString()
    const recoveredAt = new Date(NOW - 3 * 60_000).toISOString()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const runs: Array<Record<string, unknown>> = [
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
    ]
    const recoveryRuns: Array<Record<string, unknown>> = [
      {
        databaseId: 8,
        status: 'completed',
        conclusion: 'success',
        createdAt: recoveredAt,
        url: 'https://github.com/owner/repo/actions/runs/8',
        name: 'release',
        headSha: advanced,
        displayTitle: `release recovery ${COMMIT} close-issues`,
        event: 'workflow_dispatch',
      },
    ]
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      runs,
      recoveryRuns,
      jobs: {
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
        '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
    })
    // The failed push run disappears from the list; a later recovery's close-issues job is skipped.
    runs.length = 0
    recoveryRuns.unshift({
      databaseId: 11,
      status: 'completed',
      conclusion: 'success',
      createdAt: new Date(NOW).toISOString(),
      url: 'https://github.com/owner/repo/actions/runs/11',
      name: 'release',
      headSha: advanced,
      displayTitle: `release recovery ${COMMIT} close-issues`,
      event: 'workflow_dispatch',
    })
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('closing_issues')
    expect(second.decision?.decision).not.toBe('none')
    expect(second.observation.issues).toMatchObject({ open: [7] })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'closing_issues',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
    })
    const third = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 120_000,
    })
    expect(third.phase).toBe('closing_issues')
    expect(third.decision?.decision).not.toBe('none')
    expect(third.observation.issues).toMatchObject({ open: [7] })
    const saved = await readReleaseState(root)
    expect(saved).toMatchObject({
      phase: 'closing_issues',
      workflowRun: { id: 10, conclusion: 'failure', createdAt: failedAt },
    })
    expect(
      releaseMonitorDecision(saved as NonNullable<typeof saved>, NOW + 120_000).decision,
    ).not.toBe('none')
  })
  it('records and escalates a confirmed CI failure when recovery history is unavailable before the tag', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: COMMIT,
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'publish', status: 'completed', conclusion: 'failure' }],
      },
      recoveryPageError: {
        page: 1,
        result: { exitCode: 1, stdout: '', stderr: 'HTTP 503: recovery history unavailable' },
      },
    })
    const observation = await observeRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(observation.phase).toBe('failed')
    expect(observation.recoveryStage).toBe('publish')
    expect(observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
    expect(observation.uncertain).toContain('workflow')
    expect(observation.state).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
    if (observation.state === undefined) throw new Error('expected an observed release state')
    expect(releaseMonitorDecision(observation.state, NOW)).toMatchObject({ decision: 'escalate' })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBe('publish')
    expect(result.decision?.decision).toBe('escalate')
    expect(result.incident?.status).toBe('created')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
  })

  it('persists and escalates a confirmed CI failure while the Release view is uncertain', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'ci_pending',
        timestamps: {
          createdAt: new Date(NOW - 60_000).toISOString(),
          updatedAt: new Date(NOW - 60_000).toISOString(),
          phaseChangedAt: new Date(NOW - 60_000).toISOString(),
          pushedAt: new Date(NOW - 60_000).toISOString(),
        },
      }),
    )
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      releaseError: 'HTTP 503',
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
    })
    const first = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(first.phase).toBe('failed')
    expect(first.decision?.decision).toBe('escalate')
    expect(first.incident?.status).toBe('created')
    expect(first.observation.uncertain).toContain('release')
    expect(first.observation.recoveryStage).toBeUndefined()
    expect(first.observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
    const second = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW + 60_000,
    })
    expect(second.phase).toBe('failed')
    expect(second.decision?.decision).toBe('escalate')
    expect(second.incident?.status).toBe('unchanged')
    expect(second.observation.uncertain).toContain('release')
    expect(second.observation.recoveryStage).toBeUndefined()
    expect(stub.counts().createCalls).toBe(1)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 5, conclusion: 'failure' },
      lastErrorStage: 'ci',
    })
  })

  it.each(['publish', 'release'] as const)(
    'confirms closeout from a later %s recovery dispatch with a successful close-issues job for closed and reopened issues',
    async (stage) => {
      for (const issueState of ['CLOSED', 'OPEN'] as const) {
        const root = await tempRoot()
        await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
        const advanced = 'f6'.repeat(20)
        const stub = fixture({
          remoteMain: advanced,
          tag: COMMIT,
          release: {},
          run: {
            databaseId: 5,
            status: 'completed',
            conclusion: 'failure',
            url: 'https://github.com/owner/repo/actions/runs/5',
            name: 'release',
            headSha: COMMIT,
            event: 'push',
            displayTitle: 'release',
          },
          recoveryRuns: [
            {
              databaseId: 8,
              status: 'completed',
              conclusion: 'success',
              url: 'https://github.com/owner/repo/actions/runs/8',
              name: 'release',
              headSha: advanced,
              displayTitle: `release recovery ${COMMIT} ${stage}`,
              event: 'workflow_dispatch',
            },
          ],
          jobs: {
            '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
            '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          },
          issues: { 7: { number: 7, state: issueState, labels: [] } },
        })
        const result = await statusRelease({
          root,
          git: stub.git,
          gh: stub.gh,
          token: 'token',
          repository: 'owner/repo',
          now: NOW,
        })
        expect(result.phase).toBe('completed')
        expect(result.decision?.decision).toBe('none')
        expect(result.incident).toBeUndefined()
        expect(result.observation.recoveryStage).toBeUndefined()
        expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
        expect(result.observation.issues).toMatchObject(
          issueState === 'OPEN' ? { open: [7], closed: 0 } : { open: [], closed: 1 },
        )
        expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
      }
    },
  )

  it.each([
    ['publish', 'skipped'],
    ['publish', 'failure'],
    ['release', 'skipped'],
    ['release', 'failure'],
  ] as const)(
    'keeps a closed issue unfinished when a later %s recovery dispatch close-issues job was %s',
    async (stage, conclusion) => {
      const root = await tempRoot()
      const old = NOW - 3 * 60 * 60 * 1000
      const iso = new Date(old).toISOString()
      await updateReleaseState(root, () =>
        stateFixture({
          phase: 'ci_pending',
          timestamps: { createdAt: iso, updatedAt: iso, phaseChangedAt: iso, pushedAt: iso },
        }),
      )
      const advanced = 'f6'.repeat(20)
      const stub = fixture({
        remoteMain: advanced,
        tag: COMMIT,
        release: {},
        run: {
          databaseId: 5,
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/owner/repo/actions/runs/5',
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
        recoveryRuns: [
          {
            databaseId: 8,
            status: 'completed',
            conclusion: 'success',
            url: 'https://github.com/owner/repo/actions/runs/8',
            name: 'release',
            headSha: advanced,
            displayTitle: `release recovery ${COMMIT} ${stage}`,
            event: 'workflow_dispatch',
          },
        ],
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          '8:1': [{ name: 'close-issues', status: 'completed', conclusion }],
        },
        issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.phase).toBe('closing_issues')
      expect(result.observation.recoveryStage).toBe('close-issues')
      expect(result.observation.issues).toMatchObject({ closed: 1, open: [] })
      expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
      expect(result.reason).toContain('close-issues job is not confirmed successful')
      expect(result.decision?.decision).toBe('escalate')
      expect(result.incident?.status).toBe('created')
      expect(await readReleaseState(root)).toMatchObject({ phase: 'closing_issues' })
    },
  )

  it('keeps the last confirmed phase when the latest attempt skipped closeout and the earlier job history is unreadable', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        attempt: 2,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:2': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      jobErrors: {
        '5:1': { exitCode: 1, stdout: '', stderr: 'HTTP 503: job list unavailable' },
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('published')
    expect(result.observation.uncertain).toContain('workflow')
    expect(result.reason).toContain('could not be confirmed')
    expect(result.decision?.decision).toBe('observe')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
    expect(
      stub.gh.calls
        .filter((call) => call.args[0] === 'run' && call.args[1] === 'view')
        .map((call) => call.args[call.args.indexOf('--attempt') + 1]),
    ).toEqual(['2', '1'])
  })

  it('keeps the last confirmed phase when closeout job evidence times out', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobErrors: {
        '5:1': { exitCode: 1, timedOut: true, stdout: '', stderr: 'gh run view timed out' },
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('published')
    expect(result.observation.uncertain).toContain('workflow')
    expect(result.reason).toContain('could not be confirmed')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
  })

  it('keeps confirmed closeout across fifty-plus later workflow runs spanning pages', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      recoveryRuns: [
        ...unrelatedRecoveryRuns(105),
        {
          id: 8,
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          head_sha: advanced,
          display_title: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
          run_attempt: 1,
        },
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.decision?.decision).toBe('none')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.workflowRun).toMatchObject({ id: 8, conclusion: 'success' })
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
    const recoveryCalls = stub.gh.calls.filter(
      (call) =>
        call.args[0] === 'api' &&
        (call.args[1] ?? '').includes('/actions/workflows/release.yml/runs?'),
    )
    expect(recoveryCalls).toHaveLength(2)
    for (const call of recoveryCalls) {
      const jqAt = call.args.indexOf('--jq')
      expect(jqAt).toBeGreaterThan(1)
      const expression = call.args[jqAt + 1] ?? ''
      expect(expression).toContain('.total_count')
      expect(expression).toContain('.workflow_runs[]')
      for (const field of [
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
      ]) {
        expect(expression).toContain(field)
      }
    }
  })

  it.each([
    ['truncated', { recoveryTotalCount: 250 }],
    [
      'unavailable',
      {
        recoveryTotalCount: 250,
        recoveryPageError: {
          page: 2,
          result: { exitCode: 1, stdout: '', stderr: 'HTTP 503: recovery history unavailable' },
        },
      },
    ],
  ] as const)(
    'records a confirmed CI failure and its closeout recovery stage when recovery history is %s before proof',
    async (_label, recovery) => {
      const root = await tempRoot()
      await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
      const stub = fixture({
        remoteMain: COMMIT,
        tag: COMMIT,
        release: {},
        run: {
          databaseId: 5,
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/owner/repo/actions/runs/5',
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
        recoveryRuns: unrelatedRecoveryRuns(100),
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
        },
        issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
        ...recovery,
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.phase).toBe('failed')
      expect(result.observation.recoveryStage).toBe('close-issues')
      expect(result.observation.workflowRun).toMatchObject({ id: 5, conclusion: 'failure' })
      expect(result.observation.uncertain).toContain('workflow')
      expect(result.reason).toContain('concluded failure')
      expect(result.decision?.decision).toBe('escalate')
      expect(result.incident?.status).toBe('created')
      expect(await readReleaseState(root)).toMatchObject({
        phase: 'failed',
        workflowRun: { id: 5, conclusion: 'failure' },
        lastErrorStage: 'ci',
      })
    },
  )

  it('keeps the last confirmed phase and no closeout recovery stage when recovery history is unavailable before closeout proof', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
      recoveryPageError: {
        page: 1,
        result: { exitCode: 1, stdout: '', stderr: 'HTTP 503: recovery history unavailable' },
      },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('published')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.uncertain).toContain('workflow')
    expect(result.reason).toContain('could not be confirmed')
    expect(result.decision?.decision).toBe('observe')
    expect(result.incident).toBeUndefined()
    expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
  })

  it.each([
    ['unreadable JSON', '{'],
    ['no run list', JSON.stringify({ total_count: 0 })],
    ['malformed run entry', JSON.stringify({ total_count: 1, workflow_runs: [42] })],
    ['invalid total count', JSON.stringify({ total_count: '1', workflow_runs: [] })],
  ] as const)(
    'keeps the last confirmed phase when the projected recovery page is %s before closeout proof',
    async (_label, recoveryPageBody) => {
      const root = await tempRoot()
      await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
      const stub = fixture({
        remoteMain: COMMIT,
        tag: COMMIT,
        release: {},
        run: {
          databaseId: 5,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/owner/repo/actions/runs/5',
          name: 'release',
          headSha: COMMIT,
          event: 'push',
          displayTitle: 'release',
        },
        jobs: {
          '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        },
        issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
        recoveryPageBody,
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.phase).toBe('published')
      expect(result.observation.recoveryStage).toBeUndefined()
      expect(result.observation.uncertain).toContain('workflow')
      expect(result.reason).toContain('could not be confirmed')
      expect(result.decision?.decision).toBe('observe')
      expect(result.incident).toBeUndefined()
      expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
    },
  )

  it('stops recovery history paging at the original release run', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const olderDispatch = {
      id: 4,
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/owner/repo/actions/runs/4',
      name: 'release',
      display_title: 'validation before the release',
      event: 'workflow_dispatch',
      head_sha: OTHER,
    }
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      run: {
        databaseId: 5,
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/owner/repo/actions/runs/5',
        name: 'release',
        headSha: COMMIT,
        event: 'push',
        displayTitle: 'release',
      },
      recoveryRuns: [...unrelatedRecoveryRuns(105), olderDispatch],
      recoveryTotalCount: 500,
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(
      stub.gh.calls.filter(
        (call) =>
          call.args[0] === 'api' &&
          (call.args[1] ?? '').includes('/actions/workflows/release.yml/runs?'),
      ),
    ).toHaveLength(2)
  })

  it('does not report completed from closed issues when the workflow run history is missing', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs: [],
      issues: { 7: { number: 7, state: 'CLOSED', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('published')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.observation.workflowRun).toBeUndefined()
    expect(result.reason).toContain('workflow is not confirmed successful')
    expect(result.decision?.decision).toBe('observe')
    expect(await readReleaseState(root)).toMatchObject({ phase: 'published' })
  })

  it.each(['visible', 'vanished'] as const)(
    'confirms closeout past a persisted status failure boundary without local state when the original push is %s and a later recovery skipped after an earlier success',
    async (pushMode) => {
      const root = await tempRoot()
      const advanced = 'f6'.repeat(20)
      const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
      const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
      const failedAt = new Date(NOW - 3 * 60_000).toISOString()
      const boundaryAt = new Date(NOW - 2 * 60_000).toISOString()
      const recoveredAt = new Date(NOW - 60_000).toISOString()
      const stub = fixture({
        remoteMain: advanced,
        tag: COMMIT,
        presentOnMain: true,
        log: `${COMMIT}\u001f${message}\u001e\n`,
        diffLog: `${proposal}\n`,
        files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
        release: {},
        statuses: [{ context: 'dsh-studio/closeout', state: 'failure', created_at: boundaryAt }],
        runs:
          pushMode === 'visible'
            ? [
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
              ]
            : [],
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
            createdAt: recoveredAt,
            url: 'https://github.com/owner/repo/actions/runs/11',
            name: 'release',
            headSha: advanced,
            displayTitle: `release recovery ${COMMIT} close-issues`,
            event: 'workflow_dispatch',
          },
        ],
        jobs: {
          '10:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
          '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        },
        issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.found).toBe(true)
      expect(result.phase).toBe('completed')
      expect(result.observation.phase).toBe('completed')
      expect(result.decision?.decision).toBe('none')
      expect(result.incident).toBeUndefined()
      expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
      expect(
        stub.gh.calls.some(
          (call) =>
            call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
        ),
      ).toBe(false)
      expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
    },
  )

  it('does not accept a stale recovery before a persisted status failure boundary when a later recovery skipped closeout', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const boundaryAt = new Date(NOW - 2 * 60_000).toISOString()
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      statuses: [{ context: 'dsh-studio/closeout', state: 'failure', created_at: boundaryAt }],
      runs: [],
      recoveryRuns: [
        {
          databaseId: 11,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
        {
          databaseId: 8,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW - 3 * 60_000).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/8',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
        '8:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('failed')
    expect(result.observation.phase).toBe('failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(result.observation.incident).toBe('ci-failed')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(await readReleaseState(root)).toMatchObject({ phase: 'failed' })
  })

  it('keeps a persisted success status on page 2 completed with missing local state, vanished push, and a skipped latest recovery', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      statuses: [
        ...otherContextStatuses(100),
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: new Date(NOW - 2 * 60_000).toISOString(),
        },
      ],
      runs: [],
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
      jobs: {
        '12:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('completed')
    expect(result.observation.phase).toBe('completed')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(
      stub.gh.calls.filter(
        (call) => call.args[0] === 'api' && (call.args[1] ?? '').includes('/statuses?'),
      ),
    ).toHaveLength(2)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      expectedIssues: [7],
    })
  })

  it('uses a persisted failure status on page 2 behind 100 newer other-context statuses as the recovery boundary', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const boundaryAt = new Date(NOW - 2 * 60_000).toISOString()
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      statuses: [
        ...otherContextStatuses(100),
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: boundaryAt,
        },
      ],
      runs: [],
      recoveryRuns: [
        {
          databaseId: 11,
          status: 'completed',
          conclusion: 'success',
          createdAt: new Date(NOW).toISOString(),
          url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          headSha: advanced,
          displayTitle: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
        },
      ],
      jobs: {
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'skipped' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('failed')
    expect(result.observation.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(result.observation.incident).toBe('ci-failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(
      stub.gh.calls.filter(
        (call) => call.args[0] === 'api' && (call.args[1] ?? '').includes('/statuses?'),
      ),
    ).toHaveLength(2)
  })

  it('keeps the newest failure status on page 1 as the boundary when an older failure is on page 2 and a recovery falls between them', async () => {
    const root = await tempRoot()
    const advanced = 'f6'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const newerAt = new Date(NOW - 2 * 60_000).toISOString()
    const recoveryAt = new Date(NOW - 4 * 60_000).toISOString()
    const olderAt = new Date(NOW - 6 * 60_000).toISOString()
    const stub = fixture({
      remoteMain: advanced,
      tag: COMMIT,
      presentOnMain: true,
      log: `${COMMIT}\u001f${message}\u001e\n`,
      diffLog: `${proposal}\n`,
      files: { [`${HEAD}:${proposal}`]: '# Proposal\n\nFixes #7\n' },
      release: {},
      statuses: [
        { context: 'dsh-studio/closeout', state: 'failure', created_at: newerAt },
        ...Array.from({ length: 99 }, (_, index) => ({
          context: `ci/other-${String(index)}`,
          state: 'success',
          created_at: new Date(Date.parse(newerAt) - (index + 1) * 1000).toISOString(),
        })),
        { context: 'dsh-studio/closeout', state: 'failure', created_at: olderAt },
      ],
      runs: [],
      recoveryRuns: [
        {
          id: 11,
          status: 'completed',
          conclusion: 'success',
          created_at: recoveryAt,
          html_url: 'https://github.com/owner/repo/actions/runs/11',
          name: 'release',
          head_sha: advanced,
          display_title: `release recovery ${COMMIT} close-issues`,
          event: 'workflow_dispatch',
          run_attempt: 1,
        },
      ],
      jobs: {
        '11:1': [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
      },
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.found).toBe(true)
    expect(result.phase).toBe('failed')
    expect(result.observation.phase).toBe('failed')
    expect(result.observation.recoveryStage).toBe('close-issues')
    expect(result.observation.incident).toBe('ci-failed')
    expect(result.decision?.decision).toBe('escalate')
    expect(
      stub.gh.calls.filter(
        (call) => call.args[0] === 'api' && (call.args[1] ?? '').includes('/statuses?'),
      ),
    ).toHaveLength(2)
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(
      stub.gh.calls.some(
        (call) => call.args[0] === 'run' && call.args[1] === 'view' && call.args[2] === '11',
      ),
    ).toBe(false)
    expect(await readReleaseState(root)).toMatchObject({ phase: 'failed' })
  })

  it('keeps closeout completed when a persisted success is followed by a newer failure status and reopened issue', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      runs: [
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
      ],
      jobs: {
        '5:1': [{ name: 'close-issues', status: 'completed', conclusion: 'failure' }],
      },
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: new Date(NOW).toISOString(),
        },
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: new Date(NOW - 10 * 60_000).toISOString(),
        },
        {
          context: 'dsh-studio/closeout',
          state: 'failure',
          created_at: new Date(NOW - 20 * 60_000).toISOString(),
        },
      ],
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.observation.phase).toBe('completed')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('keeps persisted closeout success completed when the push run list returns HTTP 503', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
    const stub = fixture({
      remoteMain: COMMIT,
      tag: COMMIT,
      release: {},
      statuses: [
        {
          context: 'dsh-studio/closeout',
          state: 'success',
          created_at: new Date(NOW - 60_000).toISOString(),
        },
      ],
      runListError: 'HTTP 503: Service Unavailable',
      issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
    })
    const result = await statusRelease({
      root,
      git: stub.git,
      gh: stub.gh,
      token: 'token',
      repository: 'owner/repo',
      now: NOW,
    })
    expect(result.phase).toBe('completed')
    expect(result.observation.phase).toBe('completed')
    expect(result.observation.recoveryStage).toBeUndefined()
    expect(result.decision?.decision).toBe('none')
    expect(result.incident).toBeUndefined()
    expect(result.observation.issues).toMatchObject({ open: [7], closed: 0 })
    expect(stub.gh.calls.some((call) => call.args[0] === 'run' && call.args[1] === 'list')).toBe(
      true,
    )
    expect(
      stub.gh.calls.some(
        (call) =>
          call.args[0] === 'issue' && ['comment', 'close', 'edit'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('still enforces tag, Release, and ancestry consistency with persisted success when the push run list is unavailable', async () => {
    const scenarios: readonly {
      readonly scenario: Scenario
      readonly incident: string
    }[] = [
      {
        scenario: { remoteMain: COMMIT, tag: OTHER, release: {} },
        incident: 'tag-conflict',
      },
      {
        scenario: { remoteMain: COMMIT, tag: undefined, release: {} },
        incident: 'inconsistent',
      },
      {
        scenario: { remoteMain: OTHER, tag: COMMIT, presentOnMain: false, release: {} },
        incident: 'inconsistent',
      },
    ]
    for (const entry of scenarios) {
      const root = await tempRoot()
      await updateReleaseState(root, () => stateFixture({ phase: 'published' }))
      const stub = fixture({
        ...entry.scenario,
        statuses: [
          {
            context: 'dsh-studio/closeout',
            state: 'success',
            created_at: new Date(NOW - 60_000).toISOString(),
          },
        ],
        runListError: 'HTTP 503: Service Unavailable',
        issues: { 7: { number: 7, state: 'OPEN', labels: [] } },
      })
      const result = await statusRelease({
        root,
        git: stub.git,
        gh: stub.gh,
        token: 'token',
        repository: 'owner/repo',
        now: NOW,
      })
      expect(result.phase).toBe('blocked')
      expect(result.observation.incident).toBe(entry.incident)
      expect(await readReleaseState(root)).toMatchObject({ phase: 'blocked' })
    }
  })
})
