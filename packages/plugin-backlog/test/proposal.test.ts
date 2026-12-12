import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  openProposal,
  prepareChange,
  proposalBranch,
  pushEnvironment,
  type ReviewStatusApi,
  selectProposalCandidates,
} from '../src/host/proposal.ts'
import { acquireCheckoutLock, writeIdentity } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-proposal-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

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

/** One recorded command runner; the handler never spawns anything. */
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

  find(command: string, first: string): RecordedCall | undefined {
    return this.calls.find((call) => call.command === command && call.args[0] === first)
  }

  findCreate(): RecordedCall | undefined {
    return this.calls.find(
      (call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create',
    )
  }
}

function configAt(directory: string): ReturnType<typeof parseBacklogConfig> {
  return parseBacklogConfig(undefined, directory)
}

function issue(number: number, title: string, labels: string[]): unknown {
  return { number, title, labels: labels.map((name) => ({ name })), author: { login: 'owner' } }
}

function selectionRunner(): Stub {
  const paths = [
    'openspec/changes/active-one/proposal.md',
    'openspec/changes/archive/2026-01-01-archived-one/proposal.md',
  ]
  return new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          issue(1, 'Fix one', ['approved for work']),
          issue(2, 'Waiting', []),
          issue(3, 'Already proposed', ['approved for work']),
          issue(4, 'Active owner', ['approved for work']),
          issue(5, 'Archived owner', ['approved for work']),
          issue(6, 'Beyond the cap', ['approved for work']),
        ]),
      )
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          { number: 40, headRefName: 'automation/change/live', body: 'Refs #3\n' },
          { number: 41, headRefName: 'feature/foreign', body: 'Refs #1\n' },
        ]),
      )
    }
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\n'))
    if (command === 'git' && args[0] === 'show') {
      const ref = args[1] ?? ''
      return ok(ref.endsWith('/active-one/proposal.md') ? 'Fixes #4\n' : 'Fixes #5\n')
    }
    return failed(`unsupported ${command} ${args.join(' ')}`)
  })
}

describe('proposal selection', () => {
  it('selects approved issues and reports every exclusion with its reason', async () => {
    const directory = await tempRoot()
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: selectionRunner(),
      git: selectionRunner(),
      token: 'token',
    })
    expect(selection.targetBranch).toBe('main')
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1])
    expect(selection.skipped).toEqual([
      { issue: 2, title: 'Waiting', reason: 'approval' },
      { issue: 3, title: 'Already proposed', reason: 'live proposal', detail: '#40' },
      { issue: 4, title: 'Active owner', reason: 'active change', detail: 'active-one' },
      {
        issue: 5,
        title: 'Archived owner',
        reason: 'archived unreleased',
        detail: 'archived-one',
      },
      { issue: 6, title: 'Beyond the cap', reason: 'cap' },
    ])
  })

  it('caps candidates at the registry cap and reads the target from the remote', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue') {
        return ok(JSON.stringify([issue(8, 'Second profile', ['approved for work'])]))
      }
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return failed()
    })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 2 }] }),
      directory,
    )
    const selection = await selectProposalCandidates({
      root: directory,
      config,
      gh: stub,
      git: stub,
      token: 'token',
    })
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([8])
    expect(stub.find('git', 'fetch')?.args).toEqual(['fetch', '--quiet', 'origin', 'main'])
    expect(stub.find('git', 'ls-tree')?.args).toContain('origin/main')
  })
})

describe('proposal change creation', () => {
  it('creates the proposal branch and the plan created date under the checkout lock', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'switch') return ok()
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    await acquireCheckoutLock({
      root: directory,
      job: 'proposal',
      runId: 'run-1',
      git: stub,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => NOW,
    })
    const prepared = await prepareChange({
      root: directory,
      name: 'add-thing',
      git: stub,
      runId: 'run-1',
      now: NOW,
    })
    expect(prepared).toEqual({
      change: 'add-thing',
      branch: 'automation/change/add-thing',
      created: '2026-12-12',
    })
    expect(stub.find('git', 'switch')?.args).toEqual([
      'switch',
      '-c',
      'automation/change/add-thing',
      'origin/main',
    ])
    expect(
      await readFile(join(directory, 'openspec', 'changes', 'add-thing', '.openspec.yaml'), 'utf8'),
    ).toBe('schema: spec-driven\ncreated: 2026-12-12\n')
  })

  it('refuses without the run checkout lock and refuses a reused branch', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'switch') return ok()
      return failed()
    })
    await expect(
      prepareChange({ root: directory, name: 'add-thing', git: stub, runId: 'run-1', now: NOW }),
    ).rejects.toThrow(/acquire the checkout lock/u)
    await acquireCheckoutLock({
      root: directory,
      job: 'proposal',
      runId: 'run-1',
      git: stub,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => NOW,
    })
    const reuse = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok('deadbeef\n')
      return failed()
    })
    await expect(
      prepareChange({ root: directory, name: 'add-thing', git: reuse, runId: 'run-1', now: NOW }),
    ).rejects.toThrow(/never reused/u)
  })
})

async function planFixture(): Promise<string> {
  const directory = await tempRoot()
  const change = join(directory, 'openspec', 'changes', 'add-thing')
  await mkdir(join(change, 'specs', 'backlog-automation'), { recursive: true })
  await writeFile(join(change, 'proposal.md'), '## Why\n\nFixes #7\n', 'utf8')
  await writeFile(join(change, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(change, 'tasks.md'), '## 1. Work\n', 'utf8')
  await writeFile(
    join(change, '.openspec.yaml'),
    'schema: spec-driven\ncreated: 2026-12-12\n',
    'utf8',
  )
  await writeFile(
    join(change, 'specs', 'backlog-automation', 'spec.md'),
    '## Requirements\n',
    'utf8',
  )
  await writeIdentity(directory, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
  })
  return directory
}

function passReviews(): ReviewStatusApi {
  return {
    summaries: () =>
      Promise.resolve({ 'add-thing': { spec: { verdict: 'PASS', current: true, findings: 0 } } }),
  }
}

function openRunner(overrides: {
  readonly validate?: CommandResult
  readonly openPullRequests?: unknown
  readonly status?: string
  readonly branchPaths?: string
  readonly postedBody?: string
  readonly author?: string
}): Stub {
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return ok('automation/change/add-thing\n')
    if (command === 'git' && args[0] === 'status') return ok(overrides.status ?? '')
    if (command === 'git' && args[0] === 'diff') {
      return ok(
        overrides.branchPaths ??
          'openspec/changes/add-thing/.openspec.yaml\nopenspec/changes/add-thing/proposal.md\n',
      )
    }
    if (command === 'git' && args[0] === 'push') return ok()
    if (command === 'openspec' && args[0] === 'validate') return overrides.validate ?? ok()
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(JSON.stringify(overrides.openPullRequests ?? []))
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return ok('https://github.com/owner/repo/pull/12\n')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      return ok(
        JSON.stringify({
          number: 12,
          headRefName: 'automation/change/add-thing',
          baseRefName: 'main',
          body: overrides.postedBody ?? 'Plan summary\n\nRefs #7\n',
          labels: [{ name: 'automation' }],
          author: { login: overrides.author ?? 'app/dsh-agent' },
          state: 'OPEN',
        }),
      )
    }
    return failed(`unsupported ${command} ${args.join(' ')}`)
  })
}

async function openFixture(
  stub: Stub,
  options: { readonly reviews?: ReviewStatusApi | undefined; readonly body?: string } = {},
): Promise<unknown> {
  const directory = await planFixture()
  const config = configAt(directory)
  return openProposal({
    root: directory,
    config,
    name: 'add-thing',
    issues: [7],
    title: 'Proposal: add thing',
    ...(options.body === undefined ? {} : { body: options.body }),
    gh: stub,
    git: stub,
    openspec: stub,
    token: 'installation-token',
    ...(options.reviews === undefined ? {} : { reviews: options.reviews }),
  })
}

describe('proposal pull request', () => {
  it('validates, gates on the whole-spec PASS, pushes, and opens one Refs-only PR', async () => {
    const stub = openRunner({})
    const opened = (await openFixture(stub, { reviews: passReviews() })) as {
      number: number
      branch: string
    }
    expect(opened.number).toBe(12)
    expect(opened.branch).toBe(proposalBranch('add-thing'))
    expect(stub.find('openspec', 'validate')?.args).toEqual(['validate', 'add-thing', '--strict'])
    const create = stub.findCreate()
    expect(create?.args).toContain('--label')
    expect(create?.args).toContain('automation')
    const body = create?.args[create.args.indexOf('--body') + 1] ?? ''
    expect(body).toContain('Refs #7')
    expect(body).not.toContain('Fixes')
    const push = stub.calls.find((call) => call.command === 'git' && call.args[0] === 'push')
    expect(push?.args).not.toContain('installation-token')
    expect(push?.env?.GIT_CONFIG_VALUE_0).toContain('AUTHORIZATION: basic ')
    expect(push?.env?.GIT_CONFIG_VALUE_0).not.toContain('installation-token')
  })

  it('opens nothing when the whole-spec review is missing, stale, or not a PASS', async () => {
    for (const reviews of [
      undefined,
      {
        summaries: () =>
          Promise.resolve({ 'add-thing': { spec: { verdict: 'FINDINGS', current: true } } }),
      } satisfies ReviewStatusApi,
      {
        summaries: () =>
          Promise.resolve({ 'add-thing': { spec: { verdict: 'PASS', current: false } } }),
      } satisfies ReviewStatusApi,
    ]) {
      const stub = openRunner({})
      const attempt =
        reviews === undefined
          ? openFixture(stub, { reviews: undefined })
          : openFixture(stub, { reviews })
      await expect(attempt).rejects.toThrow(
        /review status service|settled FINDINGS|stale for the current/u,
      )
      expect(stub.calls.some((call) => call.args[0] === 'push')).toBe(false)
      expect(stub.calls.some((call) => call.args[1] === 'create')).toBe(false)
    }
  })

  it('opens nothing when openspec validate fails', async () => {
    const stub = openRunner({ validate: failed('unknown change') })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /openspec validate add-thing --strict failed/u,
    )
    expect(stub.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses a Fixes keyword, an uncommitted plan, and a second pull request', async () => {
    const fixes = openRunner({})
    await expect(
      openFixture(fixes, { reviews: passReviews(), body: 'This fixes #7.' }),
    ).rejects.toThrow(/"Fixes" keyword/u)
    expect(fixes.calls).toEqual([])

    const dirty = openRunner({ status: ' M openspec/changes/add-thing/tasks.md\n' })
    await expect(openFixture(dirty, { reviews: passReviews() })).rejects.toThrow(/uncommitted/u)

    const foreign = openRunner({ branchPaths: 'packages/plugin-x/src/host/x.ts\n' })
    await expect(openFixture(foreign, { reviews: passReviews() })).rejects.toThrow(
      /carries only plan artifacts/u,
    )

    const archived = openRunner({
      branchPaths:
        'openspec/changes/add-thing/proposal.md\nopenspec/changes/archive/x/proposal.md\n',
    })
    await expect(openFixture(archived, { reviews: passReviews() })).rejects.toThrow(
      /carries only plan artifacts/u,
    )

    const existing = openRunner({ openPullRequests: [{ number: 9 }] })
    await expect(openFixture(existing, { reviews: passReviews() })).rejects.toThrow(
      /already exists/u,
    )
  })

  it('refuses a proposal whose Fixes lines do not match the resolved issues', async () => {
    const stub = openRunner({})
    const directory = await planFixture()
    await writeFile(
      join(directory, 'openspec', 'changes', 'add-thing', 'proposal.md'),
      'Fixes #8\n',
    )
    await expect(
      openProposal({
        root: directory,
        config: configAt(directory),
        name: 'add-thing',
        issues: [7],
        title: 'Proposal',
        gh: stub,
        git: stub,
        openspec: stub,
        token: 'token',
        reviews: passReviews(),
      }),
    ).rejects.toThrow(/exactly one "Fixes #<n>" line per resolved issue/u)
  })

  it('sends no token in a git argument and builds the app push header', () => {
    const environment = pushEnvironment('secret-token-value', { PATH: 'x' })
    expect(environment.PATH).toBe('x')
    expect(environment.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader')
    expect(environment.GIT_CONFIG_VALUE_0).not.toContain('secret-token-value')
    expect(environment.GIT_CONFIG_VALUE_0?.startsWith('AUTHORIZATION: basic ')).toBe(true)
  })
})
