import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { type CommandResult, type CommandRunner, commandInvocation } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  buildProposalTool,
  githubHttpsUrl,
  openProposal,
  prepareChange,
  proposalBranch,
  pushEnvironment,
  type ReviewStatusApi,
  selectProposalCandidates,
} from '../src/host/proposal.ts'
import {
  acquireCheckoutLock,
  readSelection,
  writeIdentity,
  writeSelection,
} from '../src/host/state.ts'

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

  /** The call that ran this command through its platform invocation. */
  findInvocation(command: string, args: readonly string[]): RecordedCall | undefined {
    const expected = commandInvocation(command, [...args])
    return this.calls.find(
      (call) =>
        call.command === expected.command &&
        call.args.join('\u0000') === expected.args.join('\u0000'),
    )
  }

  findCreate(): RecordedCall | undefined {
    return this.calls.find(
      (call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create',
    )
  }

  findPush(): RecordedCall | undefined {
    return this.calls.find((call) => call.command === 'git' && call.args[0] === 'push')
  }
}

function configAt(directory: string): ReturnType<typeof parseBacklogConfig> {
  return parseBacklogConfig(undefined, directory)
}

const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

/** The public tool over one stub, so every fix runs through the shipped surface. */
function proposalTool(
  root: string,
  stub: Stub,
  options: { readonly reviews?: ReviewStatusApi | undefined } = {},
): ReturnType<typeof buildProposalTool> {
  return buildProposalTool({
    resolveRoot: () => root,
    gh: stub,
    git: stub,
    openspec: stub,
    token: () => Promise.resolve('installation-token'),
    reviews: () => options.reviews,
    readConfig: () => configAt(root),
    now: () => NOW,
  })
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
      runId: 'run-1',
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
    // The selected set is recorded for this run, so `open` can answer to it.
    expect(await readSelection(directory)).toEqual({
      runId: 'run-1',
      candidates: [1],
    })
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
      runId: 'run-1',
    })
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([8])
    expect(stub.find('git', 'fetch')?.args).toEqual(['fetch', '--quiet', 'origin', 'main'])
    expect(stub.find('git', 'ls-tree')?.args).toContain('origin/main')
  })

  it('bounds only the proposal paths, not every file in the change tree', async () => {
    const directory = await tempRoot()
    const tree = (paths: readonly string[]): Stub =>
      new Stub((command, args) => {
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
          return ok(JSON.stringify([issue(1, 'Fix one', ['approved for work'])]))
        }
        if (command === 'gh' && args[0] === 'pr') return ok('[]')
        if (command === 'git' && args[0] === 'fetch') return ok()
        if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\n'))
        if (command === 'git' && args[0] === 'show') return ok('Fixes #99\n')
        return failed()
      })
    // A repository with 2741 change files and a few proposals selects normally.
    const wide = Array.from(
      { length: 700 },
      (_, index) => `openspec/changes/wide-${String(index)}/design.md`,
    )
    const realTree = tree([
      ...wide,
      'openspec/changes/active-one/proposal.md',
      'openspec/changes/archive/2026-01-01-archived-one/proposal.md',
    ])
    const selection = (await proposalTool(directory, realTree).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: Array<{ issue: number }> }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1])
    expect(realTree.calls.filter((call) => call.args[0] === 'show')).toHaveLength(2)
    // More than the bound of proposals still stops the selection.
    const oversized = tree(
      Array.from({ length: 601 }, (_, index) => `openspec/changes/c${String(index)}/proposal.md`),
    )
    await expect(
      proposalTool(directory, oversized).execute({ action: 'select', runId: 'run-1' }, exec),
    ).rejects.toThrow(/more than 600 change proposals/u)
    expect(oversized.calls.filter((call) => call.args[0] === 'show')).toHaveLength(0)
  })

  it('selects a reopened issue whose archived change was already released', async () => {
    const directory = await tempRoot()
    const archived = 'openspec/changes/archive/2026-09-01-old'
    const closeout = [
      'Shipped in v6.1.0.',
      '',
      '- Release: https://github.com/owner/name/releases/tag/v6.1.0',
      `- Change: \`${archived}\``,
      '',
      'If this is still present, please reopen this issue.',
      '',
      '<!-- dsh-studio:closed-by=v6.1.0 -->',
    ].join('\n')
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(1, 'Reopened', ['approved for work'])]))
      }
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(`${archived}/proposal.md`)
      }
      if (command === 'git' && args[0] === 'show') return ok('Fixes #1\n')
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify({ number: 1, state: 'OPEN', comments: [{ body: closeout }] }))
      }
      return failed()
    })
    const selection = (await proposalTool(directory, stub).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: Array<{ issue: number }>; skipped: unknown[] }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1])
    expect(selection.skipped).toEqual([])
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
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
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
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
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

  it('refuses to prepare a change outside a recorded selection', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      return failed()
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
    const tool = proposalTool(directory, stub)
    await expect(
      tool.execute({ action: 'prepare', name: 'add-thing', runId: 'run-1' }, exec),
    ).rejects.toThrow(/run the select step for run "run-1"/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
    // A selection of another run does not authorize this run's change either.
    await writeSelection(directory, {
      runId: 'run-2',
      candidates: [7],
    })
    await expect(
      tool.execute({ action: 'prepare', name: 'add-thing', runId: 'run-1' }, exec),
    ).rejects.toThrow(/run the select step for run "run-1"/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('refuses a name that already exists on the target branch before switching', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'cat-file') return ok()
      return failed()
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
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
    })
    await expect(
      proposalTool(directory, stub).execute(
        { action: 'prepare', name: 'add-thing', runId: 'run-1' },
        exec,
      ),
    ).rejects.toThrow(/already exists on main/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('never overwrites an existing plan metadata in the working copy', async () => {
    const directory = await tempRoot()
    const change = join(directory, 'openspec', 'changes', 'add-thing')
    await mkdir(change, { recursive: true })
    const metadata = 'schema: spec-driven\ncreated: 2026-01-01\nowner: keep-me\n'
    await writeFile(join(change, '.openspec.yaml'), metadata, 'utf8')
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'cat-file') return failed()
      return failed()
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
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
    })
    await expect(
      proposalTool(directory, stub).execute(
        { action: 'prepare', name: 'add-thing', runId: 'run-1' },
        exec,
      ),
    ).rejects.toThrow(/already exists in this working copy/u)
    expect(await readFile(join(change, '.openspec.yaml'), 'utf8')).toBe(metadata)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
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
  readonly remote?: string
  readonly issues?: unknown
  readonly changeTree?: string
}): Stub {
  const validation = commandInvocation('openspec', ['validate', 'add-thing', '--strict'])
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return ok('automation/change/add-thing\n')
    if (command === 'git' && args[0] === 'status') return ok(overrides.status ?? '')
    if (command === 'git' && args[0] === 'diff') {
      return ok(
        overrides.branchPaths ??
          [
            'openspec/changes/add-thing/.openspec.yaml',
            'openspec/changes/add-thing/proposal.md',
            'openspec/changes/add-thing/specs/backlog-automation/spec.md',
            '',
          ].join('\n'),
      )
    }
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok(overrides.remote ?? 'git@github.com:owner/name.git\n')
    }
    if (command === 'git' && args[0] === 'push') return ok()
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'ls-tree') return ok(overrides.changeTree ?? '')
    if (command === validation.command && args.join('\u0000') === validation.args.join('\u0000')) {
      return overrides.validate ?? ok()
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      return ok(JSON.stringify(overrides.issues ?? []))
    }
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

/** A plan fixture whose checkout lock and selection belong to one run. */
async function lockedPlan(
  stub: Stub,
  options: {
    readonly runId?: string
    readonly candidates?: readonly number[]
    readonly proposal?: string
  } = {},
): Promise<string> {
  const directory = await planFixture()
  if (options.proposal !== undefined) {
    await writeFile(
      join(directory, 'openspec', 'changes', 'add-thing', 'proposal.md'),
      options.proposal,
      'utf8',
    )
  }
  const runId = options.runId ?? 'run-1'
  await acquireCheckoutLock({
    root: directory,
    job: 'proposal',
    runId,
    git: stub,
    ttlMs: 60_000,
    waitMs: 0,
    now: () => NOW,
  })
  await writeSelection(directory, {
    runId,
    candidates: options.candidates ?? [7],
  })
  return directory
}

async function openFixture(
  stub: Stub,
  options: {
    readonly reviews?: ReviewStatusApi | undefined
    readonly body?: string
    readonly issues?: readonly number[]
    readonly candidates?: readonly number[]
    readonly proposal?: string
    readonly runId?: string
  } = {},
): Promise<unknown> {
  const directory = await lockedPlan(stub, {
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.candidates === undefined ? {} : { candidates: options.candidates }),
    ...(options.proposal === undefined ? {} : { proposal: options.proposal }),
  })
  const issues = options.issues ?? [7]
  return openProposal({
    root: directory,
    config: configAt(directory),
    name: 'add-thing',
    issues,
    title: 'Proposal: add thing',
    ...(options.body === undefined ? {} : { body: options.body }),
    gh: stub,
    git: stub,
    openspec: stub,
    token: 'installation-token',
    runId: options.runId ?? 'run-1',
    now: NOW,
    ...(options.reviews === undefined ? {} : { reviews: options.reviews }),
  })
}

describe('proposal pull request', () => {
  it('validates through the platform invocation, gates on the PASS, and pushes over the app HTTPS URL', async () => {
    const stub = openRunner({})
    const opened = (await openFixture(stub, { reviews: passReviews() })) as {
      number: number
      branch: string
    }
    expect(opened.number).toBe(12)
    expect(opened.branch).toBe(proposalBranch('add-thing'))
    // The strict validation runs through the same invocation the preflight uses;
    // a raw `openspec` spawn is the Windows exit-1 path this fix removes.
    expect(stub.findInvocation('openspec', ['validate', 'add-thing', '--strict'])).toBeDefined()
    if (process.platform === 'win32') {
      expect(stub.find('openspec', 'validate')).toBeUndefined()
    }
    const create = stub.findCreate()
    expect(create?.args).toContain('--label')
    expect(create?.args).toContain('automation')
    const body = create?.args[create.args.indexOf('--body') + 1] ?? ''
    expect(body).toContain('Refs #7')
    expect(body).not.toMatch(/Fixes|Closes|Resolves/u)
    // The SSH origin is pushed as the verified HTTPS URL with the app token.
    const push = stub.findPush()
    expect(push?.args[1]).toBe('https://github.com/owner/name.git')
    expect(push?.args[2]).toBe(
      'refs/heads/automation/change/add-thing:refs/heads/automation/change/add-thing',
    )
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
      expect(stub.findPush()).toBeUndefined()
      expect(stub.findCreate()).toBeUndefined()
    }
  })

  it('opens nothing when openspec validate fails', async () => {
    const stub = openRunner({ validate: failed('unknown change') })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /openspec validate add-thing --strict failed/u,
    )
    expect(stub.findPush()).toBeUndefined()
  })

  it('refuses every GitHub closing keyword in the extra body', async () => {
    for (const body of ['This fixes #7.', 'Closes #7', 'Resolves #7']) {
      const stub = openRunner({})
      await expect(openFixture(stub, { reviews: passReviews(), body })).rejects.toThrow(
        /GitHub issue-closing keyword/u,
      )
      expect(stub.findPush()).toBeUndefined()
      expect(stub.findCreate()).toBeUndefined()
    }
  })

  it('refuses a source file inside the change directory', async () => {
    const stub = openRunner({
      branchPaths: [
        'openspec/changes/add-thing/.openspec.yaml',
        'openspec/changes/add-thing/proposal.md',
        'openspec/changes/add-thing/implementation.ts',
        '',
      ].join('\n'),
    })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /not a plan artifact of openspec\/changes\/add-thing/u,
    )
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('refuses an uncommitted plan, a foreign path, an archive, and a second pull request', async () => {
    const dirty = openRunner({ status: ' M openspec/changes/add-thing/tasks.md\n' })
    await expect(openFixture(dirty, { reviews: passReviews() })).rejects.toThrow(/uncommitted/u)

    const foreign = openRunner({ branchPaths: 'packages/plugin-x/src/host/x.ts\n' })
    await expect(openFixture(foreign, { reviews: passReviews() })).rejects.toThrow(
      /not a plan artifact/u,
    )

    const archived = openRunner({
      branchPaths:
        'openspec/changes/add-thing/proposal.md\nopenspec/changes/archive/x/proposal.md\n',
    })
    await expect(openFixture(archived, { reviews: passReviews() })).rejects.toThrow(
      /not a plan artifact/u,
    )

    const existing = openRunner({ openPullRequests: [{ number: 9 }] })
    await expect(openFixture(existing, { reviews: passReviews() })).rejects.toThrow(
      /already exists/u,
    )
  })

  it('refuses a proposal whose Fixes lines do not match the resolved issues', async () => {
    const stub = openRunner({})
    await expect(
      openFixture(stub, {
        reviews: passReviews(),
        proposal: 'Fixes #8\n',
      }),
    ).rejects.toThrow(/exactly one "Fixes #<n>" line per resolved issue/u)
  })

  it('refuses duplicate Fixes lines that would hide a missing issue', async () => {
    const stub = openRunner({})
    await expect(
      openFixture(stub, {
        reviews: passReviews(),
        issues: [7, 8],
        candidates: [7, 8],
        proposal: 'Fixes #7\nFixes #7\n',
      }),
    ).rejects.toThrow(/exactly one "Fixes #<n>" line per resolved issue/u)
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('binds open to the issue selection the run recorded', async () => {
    const stub = openRunner({
      issues: [issue(7, 'Excluded by approval', []), issue(8, 'Selected', ['approved for work'])],
    })
    const directory = await planFixture()
    await acquireCheckoutLock({
      root: directory,
      job: 'proposal',
      runId: 'run-1',
      git: stub,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => NOW,
    })
    const tool = proposalTool(directory, stub, { reviews: passReviews() })
    // The reviewer's sequence: select excludes the unapproved #7 and reports it.
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: Array<{ issue: number }>
      skipped: Array<{ issue: number; reason: string }>
    }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([8])
    expect(selection.skipped).toContainEqual({
      issue: 7,
      title: 'Excluded by approval',
      reason: 'approval',
    })
    // Passing the excluded issue to open now refuses before any push or create.
    await expect(
      tool.execute(
        {
          action: 'open',
          name: 'add-thing',
          runId: 'run-1',
          title: 'Proposal: add thing',
          issues: [7],
        },
        exec,
      ),
    ).rejects.toThrow(/issue #7 was not selected by run "run-1"/u)
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('verifies the proposal lock before touching HEAD and before publishing', async () => {
    // Another run holds the lock: open refuses before any git HEAD or index read.
    const held = openRunner({})
    const heldRoot = await planFixture()
    await writeSelection(heldRoot, {
      runId: 'run-1',
      candidates: [7],
    })
    await acquireCheckoutLock({
      root: heldRoot,
      job: 'proposal',
      runId: 'other-run',
      git: held,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => NOW,
    })
    const before = held.calls.length
    await expect(
      proposalTool(heldRoot, held, { reviews: passReviews() }).execute(
        {
          action: 'open',
          name: 'add-thing',
          runId: 'run-1',
          title: 'Proposal: add thing',
          issues: [7],
        },
        exec,
      ),
    ).rejects.toThrow(/no live proposal lock of this run/u)
    expect(held.calls).toHaveLength(before)

    // An expired lock of this run is refused the same way.
    const expired = openRunner({})
    const expiredRoot = await planFixture()
    await writeSelection(expiredRoot, {
      runId: 'run-1',
      candidates: [7],
    })
    await acquireCheckoutLock({
      root: expiredRoot,
      job: 'proposal',
      runId: 'run-1',
      git: expired,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => NOW - 120_000,
    })
    const expiredBefore = expired.calls.length
    await expect(
      proposalTool(expiredRoot, expired, { reviews: passReviews() }).execute(
        {
          action: 'open',
          name: 'add-thing',
          runId: 'run-1',
          title: 'Proposal: add thing',
          issues: [7],
        },
        exec,
      ),
    ).rejects.toThrow(/no live proposal lock of this run/u)
    expect(expired.calls).toHaveLength(expiredBefore)
  })

  it('verifies the proposal lock again before publishing', async () => {
    const directory = await planFixture()
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
    })
    const stub = openRunner({})
    // While the plan validates, another run takes the lock: the second check
    // must stop the push and the pull request.
    const replacement = {
      job: 'proposal',
      runId: 'other-run',
      checkout: directory,
      acquiredAt: NOW,
      expiresAt: NOW + 60_000,
      pid: 1,
    }
    const swapping = new Stub((command, args) => {
      const invocation = commandInvocation('openspec', ['validate', 'add-thing', '--strict'])
      if (
        command === invocation.command &&
        args.join('\u0000') === invocation.args.join('\u0000')
      ) {
        writeFileSync(
          join(directory, '.dsh', 'backlog', 'checkout.lock'),
          `${JSON.stringify(replacement)}\n`,
          'utf8',
        )
        return ok()
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok('automation/change/add-thing\n')
      if (command === 'git' && args[0] === 'status') return ok('')
      if (command === 'git' && args[0] === 'diff') {
        return ok('openspec/changes/add-thing/proposal.md\n')
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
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
    await expect(
      proposalTool(directory, swapping, { reviews: passReviews() }).execute(
        {
          action: 'open',
          name: 'add-thing',
          runId: 'run-1',
          title: 'Proposal: add thing',
          issues: [7],
        },
        exec,
      ),
    ).rejects.toThrow(/no live proposal lock of this run/u)
    expect(swapping.findPush()).toBeUndefined()
    expect(swapping.findCreate()).toBeUndefined()
  })

  it('refuses an origin it cannot push with the app token', async () => {
    const stub = openRunner({ remote: 'https://gitlab.com/owner/name.git\n' })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /not a GitHub HTTPS or SSH URL/u,
    )
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('normalizes every supported GitHub origin to the app HTTPS URL', () => {
    expect(githubHttpsUrl('git@github.com:owner/name.git')).toBe(
      'https://github.com/owner/name.git',
    )
    expect(githubHttpsUrl('ssh://git@github.com/owner/name.git')).toBe(
      'https://github.com/owner/name.git',
    )
    expect(githubHttpsUrl('https://github.com/owner/name.git')).toBe(
      'https://github.com/owner/name.git',
    )
    expect(githubHttpsUrl('https://github.com/owner/name')).toBe(
      'https://github.com/owner/name.git',
    )
    expect(githubHttpsUrl('git://github.com/owner/name.git')).toBe(
      'https://github.com/owner/name.git',
    )
    expect(githubHttpsUrl('https://gitlab.com/owner/name.git')).toBeUndefined()
    expect(githubHttpsUrl('git@gitlab.com:owner/name.git')).toBeUndefined()
  })

  it('sends no token in a git argument and builds the app push header', () => {
    const environment = pushEnvironment('secret-token-value', { PATH: 'x' })
    expect(environment.PATH).toBe('x')
    expect(environment.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader')
    expect(environment.GIT_CONFIG_VALUE_0).not.toContain('secret-token-value')
    expect(environment.GIT_CONFIG_VALUE_0?.startsWith('AUTHORIZATION: basic ')).toBe(true)
  })
})
