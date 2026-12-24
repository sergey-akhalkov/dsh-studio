import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { type CommandResult, type CommandRunner, commandInvocation } from '../src/host/command.ts'
import { type BacklogConfig, parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import type { IssueSessionApi } from '../src/host/issue-delivery.ts'
import {
  buildProposalTool,
  githubHttpsUrl,
  openProposal,
  prepareChange,
  proposalBranch,
  pushEnvironment,
  type ReviewStatusApi,
  readIssueDiscussion,
  repairProposalBacklink,
  selectProposalCandidates,
} from '../src/host/proposal.ts'
import type { ScheduleApi } from '../src/host/schedule.ts'
import {
  checkoutLockFile,
  readIssueBinding,
  readProposalRun,
  readSelection,
  reserveIssueBinding,
  updateIssueBinding,
  writeIdentity,
  writeJsonFile,
  writeSelection,
  writeTaskBinding,
} from '../src/host/state.ts'
import { buildLockTool, type HostSeams } from '../src/host/tools.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

/** A working directory with no backlog state, like the owner's main checkout. */
async function bareRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-proposal-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

/** A working directory as bootstrap leaves the dedicated automation checkout. */
async function tempRoot(): Promise<string> {
  const directory = await bareRoot()
  await writeTaskBinding(directory, { checkout: directory, jobs: {} })
  return directory
}

/** A live proposal lock record, written the way the lock tool leaves it. */
async function holdLock(root: string, runId = 'run-1', now = NOW): Promise<void> {
  await writeJsonFile(checkoutLockFile(root), {
    job: 'proposal',
    runId,
    checkout: root,
    acquiredAt: now,
    expiresAt: now + 60_000,
    pid: 1,
  })
}

/** The issue view a still-approved open issue returns. */
function approvedView(): CommandResult {
  return ok(JSON.stringify({ state: 'OPEN', labels: [{ name: 'approved for work' }] }))
}

/** A release timeline: the closeout comment, its close, and a later reopen. */
function releaseTimeline(
  comment: string,
  options: {
    readonly closed?: boolean
    readonly reopened?: boolean
    readonly reason?: string
  } = {},
): CommandResult {
  const events: unknown[] = [
    { event: 'commented', body: comment, created_at: '2026-09-01T10:00:00Z' },
  ]
  if (options.closed !== false) {
    events.push({
      event: 'closed',
      state_reason: options.reason ?? 'completed',
      created_at: '2026-09-01T10:01:00Z',
    })
  }
  if (options.reopened !== false) {
    events.push({ event: 'reopened', created_at: '2026-10-01T10:00:00Z' })
  }
  // `gh api --paginate --slurp` prints one array per page.
  return ok(JSON.stringify([events]))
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
  options: {
    readonly reviews?: ReviewStatusApi | undefined
    readonly config?: BacklogConfig
  } = {},
): ReturnType<typeof buildProposalTool> {
  return buildProposalTool({
    resolveRoot: () => root,
    gh: stub,
    git: stub,
    openspec: stub,
    token: () => Promise.resolve('installation-token'),
    reviews: () => options.reviews,
    readConfig: () => options.config ?? configAt(root),
    now: () => NOW,
  })
}

/** The public lock tool over the same checkout, so a run takes its lock as shipped. */
function lockTool(
  root: string,
  stub: Stub,
  now: () => number = () => NOW,
): ReturnType<typeof buildLockTool> {
  const api: GithubApi = {
    request<T>() {
      return Promise.resolve({ status: 500, data: {} as T })
    },
  }
  return buildLockTool({
    resolveRoot: () => root,
    gh: stub,
    git: stub,
    openspec: stub,
    api,
    credentials: { readRecord: () => Promise.resolve(undefined) },
    schedule: () => undefined,
    tools: undefined,
    readConfig: () => configAt(root),
    now,
  } satisfies HostSeams)
}

function issue(number: number, title: string, labels: string[]): unknown {
  return { number, title, labels: labels.map((name) => ({ name })), author: { login: 'owner' } }
}

function selectionRunner(options: { readonly onShow?: () => void } = {}): Stub {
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
    if (command === 'git' && args[0] === 'rev-parse') return ok('main\n')
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\n'))
    if (command === 'git' && args[0] === 'show') {
      options.onShow?.()
      const ref = args[1] ?? ''
      return ok(ref.endsWith('/active-one/proposal.md') ? 'Fixes #4\n' : 'Fixes #5\n')
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
    return failed(`unsupported ${command} ${args.join(' ')}`)
  })
}

describe('proposal selection', () => {
  it('stops an unsupported tracker before minting a token or calling GitHub', async () => {
    const directory = await tempRoot()
    let minted = 0
    let called = 0
    const stub = new Stub(() => {
      called += 1
      return ok('[]')
    })
    const tool = buildProposalTool({
      resolveRoot: () => directory,
      gh: stub,
      git: stub,
      openspec: stub,
      token: () => {
        minted += 1
        return Promise.resolve('installation-token')
      },
      reviews: () => undefined,
      readConfig: () => parseBacklogConfig(JSON.stringify({ tracker: 'onedev' }), directory),
      now: () => NOW,
    })
    await expect(tool.execute({ action: 'select', runId: 'run-1' }, exec)).rejects.toThrow(
      /tracker "github".*onedev/u,
    )
    expect(minted).toBe(0)
    expect(called).toBe(0)
  })

  it('keeps a label-driven issue waiting after completed exploration out of the nightly selection and prepare', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    await reserveIssueBinding({
      root: directory,
      repository: 'owner/name',
      issue: 7,
      checkout: directory,
      now: () => NOW,
    })
    await updateIssueBinding(directory, 7, (binding) => ({
      ...binding,
      participation: 'label-driven',
      stage: 'explore',
      stageHistory: [
        {
          stage: 'explore',
          event: 'owner-explore-event',
          status: 'completed',
          at: '2026-12-11T10:00:00Z',
        },
      ],
    }))
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            issue(7, 'Explored issue', ['approved for work', 'openspec-explore-done']),
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'api' && args[1] === '--paginate') return ok('[[]]')
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      if (command === 'git' && args[0] === 'switch') return ok()
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: stub,
      git: stub,
      token: 'installation-token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.candidates).toEqual([])
    expect(selection.skipped).toContainEqual(
      expect.objectContaining({ issue: 7, reason: 'label-driven wait' }),
    )
    // A selection recorded before the saved wait is rechecked before the branch switch.
    await writeSelection(directory, { runId: 'run-1', candidates: [7] })
    await expect(
      prepareChange({
        root: directory,
        name: 'add-thing',
        git: stub,
        gh: stub,
        token: 'installation-token',
        approval: 'approved for work',
        runId: 'run-1',
        now: () => NOW,
      }),
    ).rejects.toThrow(/owner's explicit OpenSpec stage request/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('lets an explicit authenticated propose request proceed even for a label-driven issue', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    await writeIdentity(directory, {
      appLogin: 'app',
      ownerLogin: 'owner',
      monitorLogin: 'app',
    })
    await reserveIssueBinding({
      root: directory,
      repository: 'owner/name',
      issue: 7,
      checkout: directory,
      now: () => NOW,
    })
    await updateIssueBinding(directory, 7, (binding) => ({
      ...binding,
      participation: 'label-driven',
      stage: 'explore',
      stageHistory: [
        {
          stage: 'explore',
          event: 'owner-explore-event',
          status: 'completed',
          at: '2026-12-11T10:00:00Z',
        },
      ],
    }))
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(7, 'Explicit issue', ['openspec-propose'])]))
      }
      if (command === 'gh' && args[0] === 'api' && args[1] === '--paginate') {
        return ok(
          JSON.stringify([
            [
              {
                event: 'labeled',
                id: 11,
                label: { name: 'openspec-propose' },
                actor: { login: 'owner' },
              },
            ],
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      if (command === 'git' && args[0] === 'switch') return ok()
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: stub,
      git: stub,
      token: 'installation-token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.candidates).toEqual([
      { issue: 7, title: 'Explicit issue', request: 'propose', requestEventId: '11' },
    ])
    const prepared = await prepareChange({
      root: directory,
      name: 'add-thing',
      git: stub,
      gh: stub,
      token: 'installation-token',
      approval: 'approved for work',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(prepared.branch).toBe('automation/change/add-thing')
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(true)
  })

  it('selects approved issues and reports every exclusion with its reason', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: selectionRunner(),
      git: selectionRunner(),
      token: 'token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.targetBranch).toBe('main')
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1, 6])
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
    ])
    // The selected set is recorded for this run, so `open` can answer to it.
    expect(await readSelection(directory)).toEqual({
      runId: 'run-1',
      candidates: [1, 6],
    })
  })

  it('ignores the legacy registry cap and reads the target from the remote', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(8, 'Second profile', ['approved for work'])]))
      }
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify({ state: 'OPEN', labels: [{ name: 'approved for work' }] }))
      }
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
      now: () => NOW,
    })
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([8])
    expect(stub.find('git', 'fetch')?.args).toEqual(['fetch', '--quiet', 'origin', 'main'])
    expect(stub.find('git', 'ls-tree')?.args).toContain('origin/main')
  })

  it('keeps proposing every eligible change beyond the legacy cap', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            issue(11, 'Eleven', ['approved for work']),
            issue(12, 'Twelve', ['approved for work']),
            issue(13, 'Thirteen', ['approved for work']),
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify({ state: 'OPEN', labels: [{ name: 'approved for work' }] }))
      }
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return failed()
    })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 1 }] }),
      directory,
    )
    const selection = await selectProposalCandidates({
      root: directory,
      config,
      gh: stub,
      git: stub,
      token: 'token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([11, 12, 13])
    expect(selection.skipped).toEqual([])
  })

  it('selects an owner openspec-propose request without exploration or approval', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const event = {
      id: 101,
      event: 'labeled',
      label: { name: 'openspec-propose' },
      actor: { login: 'owner' },
      created_at: '2026-12-12T00:00:00Z',
    }
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(7, 'Seven', ['openspec-propose'])]))
      }
      if (command === 'gh' && args[0] === 'api') return ok(JSON.stringify([[event]]))
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify({ state: 'OPEN', labels: [{ name: 'openspec-propose' }] }))
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return failed()
    })
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: stub,
      git: stub,
      token: 'token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.candidates).toEqual([
      { issue: 7, title: 'Seven', request: 'propose', requestEventId: '101' },
    ])
    expect(selection.skipped).toEqual([])
  })

  it('prefers the most advanced applicable request and ignores foreign label events', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const timeline = [
      [
        {
          id: 1,
          event: 'labeled',
          label: { name: 'openspec-explore' },
          actor: { login: 'owner' },
          created_at: '2026-12-12T00:00:00Z',
        },
        {
          id: 2,
          event: 'labeled',
          label: { name: 'openspec-propose' },
          actor: { login: 'owner' },
          created_at: '2026-12-12T00:01:00Z',
        },
      ],
      [
        {
          id: 3,
          event: 'labeled',
          label: { name: 'openspec-apply' },
          actor: { login: 'stranger' },
          created_at: '2026-12-12T00:02:00Z',
        },
      ],
    ]
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            issue(7, 'Seven', ['openspec-explore', 'openspec-propose', 'openspec-apply']),
            issue(8, 'Eight', ['openspec-apply']),
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'api') {
        const path = args.join(' ')
        return path.includes('/issues/7/') ? ok(JSON.stringify(timeline)) : ok(JSON.stringify([]))
      }
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            state: 'OPEN',
            labels:
              args[2] === '7'
                ? [{ name: 'openspec-explore' }, { name: 'openspec-propose' }]
                : [{ name: 'openspec-apply' }],
          }),
        )
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return failed()
    })
    const selection = await selectProposalCandidates({
      root: directory,
      config: configAt(directory),
      gh: stub,
      git: stub,
      token: 'token',
      runId: 'run-1',
      now: () => NOW,
    })
    expect(selection.candidates).toEqual([
      { issue: 7, title: 'Seven', request: 'propose', requestEventId: '2' },
    ])
    expect(selection.skipped).toEqual([
      {
        issue: 8,
        title: 'Eight',
        reason: 'owner authorization',
        detail: 'no authenticated owner label event requests a stage for this issue',
      },
    ])
  })

  it('ignores open proposals authored by a foreign account and keeps app-authored ones as live owners', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const stubWith = (author: string) =>
      new Stub((command, args) => {
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
          return ok(JSON.stringify([issue(7, 'Seven', ['approved for work'])]))
        }
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
          return ok(
            JSON.stringify([
              {
                number: 40,
                headRefName: 'automation/change/other',
                body: 'Refs #7\n',
                author: { login: author },
              },
            ]),
          )
        }
        if (command === 'git' && args[0] === 'fetch') return ok()
        if (command === 'git' && args[0] === 'ls-tree') return ok('')
        return failed()
      })
    const select = async (author: string) => {
      const stub = stubWith(author)
      return selectProposalCandidates({
        root: directory,
        config: configAt(directory),
        gh: stub,
        git: stub,
        token: 'token',
        runId: 'run-1',
        now: () => NOW,
      })
    }
    const foreign = await select('stranger')
    expect(foreign.candidates.map((candidate) => candidate.issue)).toEqual([7])
    expect(foreign.skipped).toEqual([])
    const own = await select('app/dsh-agent')
    expect(own.candidates).toEqual([])
    expect(own.skipped).toContainEqual({
      issue: 7,
      title: 'Seven',
      reason: 'live proposal',
      detail: '#40',
    })
  })

  it('bounds only the proposal paths, not every file in the change tree', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const tree = (paths: readonly string[]): Stub =>
      new Stub((command, args) => {
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
          return ok(JSON.stringify([issue(1, 'Fix one', ['approved for work'])]))
        }
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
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
    // One read for the selection and one for the owner gate before it is saved;
    // only the two proposal files are shown, never the 700 other change files.
    expect(realTree.calls.filter((call) => call.args[0] === 'show')).toHaveLength(4)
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
    await holdLock(directory)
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
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      if (command === 'gh' && args[0] === 'api') return releaseTimeline(closeout)
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(`${archived}/proposal.md`)
      }
      if (command === 'git' && args[0] === 'show') return ok('Fixes #1\n')
      return failed()
    })
    const selection = (await proposalTool(directory, stub).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: Array<{ issue: number }>; skipped: unknown[] }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1])
    expect(selection.skipped).toEqual([])
  })

  it('does not treat a release comment as proof that the issue was closed', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const archived = 'openspec/changes/archive/2026-09-01-old'
    const closeout = [
      'Shipped in v6.1.0.',
      `- Change: \`${archived}\``,
      '<!-- dsh-studio:closed-by=v6.1.0 -->',
    ].join('\n')
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(1, 'Close failed', ['approved for work'])]))
      }
      // The former check read this comment alone; it must no longer count.
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return args.includes('state,comments')
          ? ok(JSON.stringify({ state: 'OPEN', comments: [{ body: closeout }] }))
          : approvedView()
      }
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      // The comment was published but the follow-up `gh issue close` failed, so
      // the issue stayed open and no close event follows the comment.
      if (command === 'gh' && args[0] === 'api') {
        return releaseTimeline(closeout, { closed: false, reopened: false })
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(`${archived}/proposal.md`)
      }
      if (command === 'git' && args[0] === 'show') return ok('Fixes #1\n')
      return failed()
    })
    const selection = (await proposalTool(directory, stub).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: unknown[]; skipped: unknown[] }
    expect(selection.candidates).toEqual([])
    expect(selection.skipped).toEqual([
      { issue: 1, title: 'Close failed', reason: 'archived unreleased', detail: 'old' },
    ])
  })

  it('does not treat a manual not-planned close as the release close', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const archived = 'openspec/changes/archive/2026-09-01-old'
    const closeout = [
      'Shipped in v6.1.0.',
      `- Change: \`${archived}\``,
      '<!-- dsh-studio:closed-by=v6.1.0 -->',
    ].join('\n')
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(1, 'Manual close', ['approved for work'])]))
      }
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'gh' && args[0] === 'pr') return ok('[]')
      // The release close failed; the owner closed the issue as not_planned and
      // reopened it, which is no proof that the release shipped it.
      if (command === 'gh' && args[0] === 'api') {
        return releaseTimeline(closeout, { reason: 'not_planned' })
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(`${archived}/proposal.md`)
      }
      if (command === 'git' && args[0] === 'show') return ok('Fixes #1\n')
      return failed()
    })
    const selection = (await proposalTool(directory, stub).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: unknown[]; skipped: unknown[] }
    expect(selection.candidates).toEqual([])
    expect(selection.skipped).toEqual([
      { issue: 1, title: 'Manual close', reason: 'archived unreleased', detail: 'old' },
    ])
  })

  it('stops when the open pull-request list reaches its bound', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const listed = (count: number, lastBody: string): Stub =>
      new Stub((command, args) => {
        if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
          return ok(JSON.stringify([issue(7, 'Seven', ['approved for work'])]))
        }
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
          const entries = Array.from({ length: count }, (_, index) => ({
            number: index + 1,
            headRefName: 'automation/change/old',
            body: `Refs #${String(index + 1000)}\n`,
          }))
          const last = entries[count - 1]
          if (last !== undefined) last.body = lastBody
          return ok(JSON.stringify(entries))
        }
        if (command === 'git' && args[0] === 'fetch') return ok()
        if (command === 'git' && args[0] === 'ls-tree') return ok('')
        return failed()
      })
    // The reviewer's list cut the pull request that names #7 at position 501: a
    // full page proves nothing, so the selection stops instead of choosing #7.
    await expect(
      proposalTool(directory, listed(500, 'Refs #9999\n')).execute(
        { action: 'select', runId: 'run-1' },
        exec,
      ),
    ).rejects.toThrow(/open pull-request list reached its 500-pull-request bound/u)
    // The same pull request at position 499 is inside the page and excludes #7.
    const selection = (await proposalTool(directory, listed(499, 'Refs #7\n')).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: unknown[]; skipped: unknown[] }
    expect(selection.candidates).toEqual([])
    expect(selection.skipped).toEqual([
      { issue: 7, title: 'Seven', reason: 'live proposal', detail: '#499' },
    ])
  })
})

describe('proposal discussion and backlinks', () => {
  it('reads every discussion page including the exploration report', async () => {
    const pages = [
      [
        {
          id: 1,
          user: { login: 'owner' },
          body: 'Initial request details.',
          created_at: '2026-12-12T00:00:00Z',
        },
      ],
      [
        {
          id: 2,
          user: { login: 'app/dsh-agent' },
          body: 'Exploration findings on the second page.\n\n<!-- dsh-studio:backlog-report issue=7 stage=explore event=abcdef -->',
          created_at: '2026-12-12T01:00:00Z',
        },
      ],
    ]
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/issues/7/comments')) {
        return ok(JSON.stringify(pages))
      }
      return failed()
    })
    const comments = await readIssueDiscussion({
      root: '/checkout',
      gh: stub,
      token: 'token',
      issue: 7,
    })
    expect(comments).toHaveLength(2)
    expect(comments[1]?.body).toContain('Exploration findings on the second page.')
    expect(comments[1]?.body).toContain('backlog-report')
    expect(comments[0]?.author).toBe('owner')
    const unreadable = new Stub(() => failed('page failed'))
    await expect(
      readIssueDiscussion({ root: '/checkout', gh: unreadable, token: 'token', issue: 7 }),
    ).rejects.toThrow(/discussion of issue #7 could not be read/u)
  })

  it('repairs a missing issue backlink before recording propose-done', async () => {
    let body = 'Plan summary\n'
    let edits = 0
    const stub = new Stub((command, args) => {
      if (command !== 'gh' || args[0] !== 'pr') return failed()
      if (args[1] === 'view') return ok(JSON.stringify({ number: 12, body }))
      if (args[1] === 'edit') {
        edits += 1
        body = args[args.indexOf('--body') + 1] ?? ''
        return ok()
      }
      return failed()
    })
    const repaired = await repairProposalBacklink({
      root: '/checkout',
      gh: stub,
      token: 'token',
      number: 12,
      issues: [7],
    })
    expect(repaired.action).toBe('repaired')
    expect(edits).toBe(1)
    expect(body.split('\n').map((line) => line.trim())).toContain('Refs #7')
    const unchanged = await repairProposalBacklink({
      root: '/checkout',
      gh: stub,
      token: 'token',
      number: 12,
      issues: [7],
    })
    expect(unchanged.action).toBe('unchanged')
    expect(edits).toBe(1)
    // Wrong-prefix Refs #72 is not the Refs #7 backlink: it is repaired too.
    body = 'Plan summary\n\nRefs #72\n'
    const wrong = await repairProposalBacklink({
      root: '/checkout',
      gh: stub,
      token: 'token',
      number: 12,
      issues: [7],
    })
    expect(wrong.action).toBe('repaired')
    expect(body.split('\n').map((line) => line.trim())).toContain('Refs #7')
    body = 'Plan summary\n\nCloses #7\n'
    await expect(
      repairProposalBacklink({
        root: '/checkout',
        gh: stub,
        token: 'token',
        number: 12,
        issues: [7],
      }),
    ).rejects.toThrow(/issue-closing keyword/u)
  })
})

describe('proposal change creation', () => {
  it('creates the proposal branch and the plan created date under the checkout lock', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      if (command === 'git' && args[0] === 'switch') return ok()
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    await holdLock(directory)
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7],
    })
    const prepared = await prepareChange({
      root: directory,
      name: 'add-thing',
      git: stub,
      gh: stub,
      token: 'installation-token',
      approval: 'approved for work',
      runId: 'run-1',
      now: () => NOW,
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
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'switch') return ok()
      return failed()
    })
    const attempt = {
      root: directory,
      name: 'add-thing',
      git: stub,
      gh: stub,
      token: 'installation-token',
      approval: 'approved for work',
      runId: 'run-1',
      now: () => NOW,
    }
    await expect(prepareChange(attempt)).rejects.toThrow(/acquire the checkout lock/u)
    await holdLock(directory)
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
    await expect(prepareChange({ ...attempt, git: reuse, gh: reuse })).rejects.toThrow(
      /never reused/u,
    )
  })

  it('refuses to prepare a change outside a recorded selection', async () => {
    const directory = await tempRoot()
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      return failed()
    })
    await holdLock(directory)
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
    await holdLock(directory)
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
    await holdLock(directory)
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
  readonly livePullRequests?: unknown
  readonly status?: string
  readonly branchPaths?: string
  readonly diff?: (args: readonly string[]) => string
  readonly postedBody?: string
  readonly author?: string
  readonly remote?: string
  readonly issues?: unknown
  readonly target?: readonly { readonly path: string; readonly body: string }[]
  readonly approval?: () => boolean
  readonly issueLabels?: string[]
}): Stub {
  const validation = commandInvocation('openspec', ['validate', 'add-thing', '--strict'])
  let currentBody = overrides.postedBody ?? 'Plan summary\n\nRefs #7\n'
  let currentLabels = overrides.issueLabels ?? []
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return ok('automation/change/add-thing\n')
    if (command === 'git' && args[0] === 'status') return ok(overrides.status ?? '')
    if (command === 'git' && args[0] === 'diff') {
      if (overrides.diff !== undefined) return ok(overrides.diff(args))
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
    if (command === 'git' && args[0] === 'ls-tree') {
      return ok((overrides.target ?? []).map((entry) => entry.path).join('\n'))
    }
    if (command === 'git' && args[0] === 'show') {
      const body = (overrides.target ?? []).find((entry) => args[1]?.endsWith(entry.path))?.body
      return ok(body ?? '')
    }
    if (command === validation.command && args.join('\u0000') === validation.args.join('\u0000')) {
      return overrides.validate ?? ok()
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      return ok(JSON.stringify(overrides.issues ?? []))
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
      if (overrides.issueLabels !== undefined) {
        return ok(
          JSON.stringify({
            number: Number(args[2]),
            state: 'OPEN',
            labels: currentLabels.map((name) => ({ name })),
          }),
        )
      }
      return overrides.approval?.() === false
        ? ok(JSON.stringify({ state: 'OPEN', labels: [] }))
        : approvedView()
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'edit') {
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--add-label') currentLabels.push(args[index + 1] ?? '')
        if (args[index] === '--remove-label') {
          currentLabels = currentLabels.filter((label) => label !== args[index + 1])
        }
      }
      return ok()
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      // The branch check scopes to `--head`; the live-proposal read lists them all.
      const listed = args.includes('--head')
        ? (overrides.openPullRequests ?? [])
        : (overrides.livePullRequests ?? overrides.openPullRequests ?? [])
      return ok(JSON.stringify(listed))
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return ok('https://github.com/owner/repo/pull/12\n')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      return ok(
        JSON.stringify({
          number: 12,
          url: 'https://github.com/owner/repo/pull/12\n',
          headRefName: 'automation/change/add-thing',
          baseRefName: 'main',
          body: currentBody,
          labels: [{ name: 'automation' }, { name: 'openspec-change-proposal' }],
          author: { login: overrides.author ?? 'app/dsh-agent' },
          headRepository: { nameWithOwner: 'owner/name' },
          headRepositoryOwner: { login: 'owner' },
          state: 'OPEN',
        }),
      )
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'edit') {
      currentBody = args[args.indexOf('--body') + 1] ?? currentBody
      return ok()
    }
    return failed(`unsupported ${command} ${args.join(' ')}`)
  })
}

/** A plan fixture whose checkout lock and selection belong to one run. */
async function lockedPlan(
  options: {
    readonly runId?: string
    readonly candidates?: readonly number[]
    readonly proposal?: string
    readonly pausedIssue?: number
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
  await holdLock(directory, runId)
  await writeSelection(directory, {
    runId,
    candidates: options.candidates ?? [7],
  })
  if (options.pausedIssue !== undefined) {
    await reserveIssueBinding({
      root: directory,
      repository: 'owner/name',
      issue: options.pausedIssue,
      checkout: directory,
      now: () => NOW,
    })
    await updateIssueBinding(directory, options.pausedIssue, (binding) => ({
      ...binding,
      participation: 'label-driven',
      stage: 'explore',
      stageHistory: [
        {
          stage: 'explore',
          event: 'owner-explore-event',
          status: 'completed',
          at: '2026-12-11T10:00:00Z',
        },
      ],
    }))
  }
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
    readonly pausedIssue?: number
  } = {},
): Promise<unknown> {
  const directory = await lockedPlan({
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.candidates === undefined ? {} : { candidates: options.candidates }),
    ...(options.proposal === undefined ? {} : { proposal: options.proposal }),
    ...(options.pausedIssue === undefined ? {} : { pausedIssue: options.pausedIssue }),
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
    now: () => NOW,
    ...(options.reviews === undefined ? {} : { reviews: options.reviews }),
  })
}

describe('proposal pull request', () => {
  it('rechecks a saved label-driven wait before pushing or opening the pull request', async () => {
    const stub = openRunner({})
    await expect(openFixture(stub, { reviews: passReviews(), pausedIssue: 7 })).rejects.toThrow(
      /owner's explicit OpenSpec stage request/u,
    )
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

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
    // The create answers with the app installation token, never the owner login.
    expect(create?.env?.GH_TOKEN).toBe('installation-token')
    expect(create?.env?.GITHUB_TOKEN).toBe('installation-token')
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

  it('Refs #72 does not satisfy the Refs #7 read-back', async () => {
    const stub = openRunner({ postedBody: 'Plan summary\n\nRefs #72\n' })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /read back without "Refs #7"/u,
    )
  })

  it('repairs a wholly missing issue backlink inside the open flow before completion', async () => {
    const stub = openRunner({ postedBody: 'Plan summary\n' })
    const opened = (await openFixture(stub, { reviews: passReviews(), issues: [7] })) as {
      number: number
    }
    expect(opened.number).toBe(12)
    expect(stub.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'edit')).toBe(true)
  })

  it('replaces openspec-propose with openspec-propose-done after the proposal pull request is confirmed', async () => {
    const stub = openRunner({
      issueLabels: ['approved for work', 'openspec-propose', 'unrelated'],
    })
    await openFixture(stub, { reviews: passReviews(), issues: [7] })
    const edits = stub.calls.filter((call) => call.args[0] === 'issue' && call.args[1] === 'edit')
    expect(edits.length).toBeGreaterThanOrEqual(2)
    const added = stub.calls.some(
      (call) => call.args[0] === 'issue' && call.args.includes('openspec-propose-done'),
    )
    const removed = stub.calls.some(
      (call) =>
        call.args[0] === 'issue' &&
        call.args.includes('--remove-label') &&
        call.args.includes('openspec-propose'),
    )
    expect(added).toBe(true)
    expect(removed).toBe(true)
    const labelsEdit = stub.calls.filter(
      (call) => call.args[0] === 'issue' && call.args[1] === 'edit',
    )
    expect(labelsEdit.some((call) => call.args.includes('unrelated'))).toBe(false)
  })

  it('records the shared change and one coordinating issue session for a multi-issue proposal', async () => {
    const stub = openRunner({
      issueLabels: ['approved for work', 'openspec-propose'],
      postedBody: 'Plan summary\n\nRefs #7\nRefs #8\n',
    })
    const directory = await planFixture()
    await writeFile(
      join(directory, 'openspec', 'changes', 'add-thing', 'proposal.md'),
      'Fixes #7\nFixes #8\n',
      'utf8',
    )
    await holdLock(directory, 'run-1')
    await writeSelection(directory, {
      runId: 'run-1',
      candidates: [7, 8],
      requests: { '7': 'propose', '8': 'propose' },
    })
    for (const issue of [7, 8]) {
      await reserveIssueBinding({
        root: directory,
        repository: 'owner/name',
        issue,
        checkout: directory,
        now: () => NOW,
      })
      await updateIssueBinding(directory, issue, (binding) => ({
        ...binding,
        sessionId: `session-${String(issue)}`,
        participation: 'label-driven',
      }))
    }
    await openProposal({
      root: directory,
      config: configAt(directory),
      name: 'add-thing',
      issues: [7, 8],
      title: 'Proposal: add thing',
      gh: stub,
      git: stub,
      openspec: stub,
      token: 'installation-token',
      runId: 'run-1',
      now: () => NOW,
      reviews: passReviews(),
    })
    for (const issue of [7, 8]) {
      expect(await readIssueBinding(directory, issue)).toMatchObject({
        change: 'add-thing',
        coordinator: 'session-7',
      })
    }
  })

  it('delivers an approved shared proposal to new persistent issue sessions and records their coordinator', async () => {
    const directory = await lockedPlan({ candidates: [7, 8] })
    await writeFile(
      join(directory, 'openspec', 'changes', 'add-thing', 'proposal.md'),
      'Fixes #7\nFixes #8\n',
      'utf8',
    )
    const stub = openRunner({
      issueLabels: ['approved for work'],
      postedBody: 'Plan summary\n\nRefs #7\nRefs #8\n',
    })
    const tasks: Array<{
      readonly id: string
      readonly title: string
      readonly prompt: string
      readonly status: string
    }> = []
    const schedule: ScheduleApi = {
      create: (request) => {
        const task = {
          id: `task-${String(tasks.length + 1)}`,
          title: request.title,
          prompt: request.prompt,
          status: 'active',
        }
        tasks.push(task)
        return Promise.resolve(task)
      },
      list: () => Promise.resolve({ items: tasks, total: tasks.length }),
      edit: () => Promise.resolve(undefined),
    }
    const prompts: Array<{ sessionId: string; text: string }> = []
    const created: Array<{ issue: number; text: string }> = []
    const tool = buildProposalTool({
      resolveRoot: () => directory,
      gh: stub,
      git: stub,
      openspec: stub,
      token: () => Promise.resolve('installation-token'),
      reviews: () => passReviews(),
      readConfig: () => configAt(directory),
      now: () => NOW,
      schedule: () => schedule,
      sessions: () => ({
        prompt: (request) => {
          prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
          return Promise.resolve({ accepted: true })
        },
        create: (request) => {
          const issue = Number(request.requestId.split('/')[0])
          created.push({ issue, text: request.content[0]?.text ?? '' })
          return Promise.resolve({ sessionId: `session-${String(issue)}` })
        },
      }),
    })
    const opened = (await tool.execute(
      {
        action: 'open',
        name: 'add-thing',
        runId: 'run-1',
        title: 'Proposal: add thing',
        issues: [7, 8],
      },
      exec,
    )) as { number: number; deliveries?: Array<{ issue: number; status: string }> }
    expect(opened.number).toBe(12)
    expect(opened.deliveries).toMatchObject([
      { issue: 7, status: 'confirmed' },
      { issue: 8, status: 'confirmed' },
    ])
    expect(tasks.map((task) => task.title)).toEqual(['Backlog issue #7', 'Backlog issue #8'])
    expect(prompts).toEqual([])
    expect(created.map((entry) => entry.issue)).toEqual([7, 8])
    expect(created[0]?.text).toContain('pull request #12')
    expect(created[1]?.text).toContain('pull request #12')
    for (const issue of [7, 8]) {
      const binding = await readIssueBinding(directory, issue)
      expect(binding).toMatchObject({
        sessionId: `session-${String(issue)}`,
        change: 'add-thing',
        coordinator: 'session-7',
        participation: 'nightly',
      })
      expect(binding?.stageHistory).toContainEqual(
        expect.objectContaining({
          stage: 'propose',
          status: 'completed',
          change: 'add-thing',
          pullRequest: 12,
        }),
      )
    }
  })

  it('reports an unavailable session service or repository and recovers the same published proposal pull request', async () => {
    const directory = await lockedPlan({ candidates: [7] })
    await reserveIssueBinding({
      root: directory,
      repository: 'owner/name',
      issue: 7,
      checkout: directory,
      now: () => NOW,
    })
    await updateIssueBinding(directory, 7, (binding) => ({
      ...binding,
      taskId: 'task-7',
      sessionId: 'session-7',
      participation: 'nightly',
    }))
    const state: CapState = { branch: 'automation/change/add-thing', created: [] }
    const base = capRunner(state)
    let failRemote = false
    const runner: CommandRunner = {
      run: async (command, args, options) => {
        if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url' && failRemote) {
          return failed('origin remote unavailable')
        }
        const result = await base.run(command, args, options)
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'create' && result.exitCode === 0) {
          failRemote = true
        }
        return result
      },
    }
    const prompts: Array<{ sessionId: string; text: string }> = []
    let session: IssueSessionApi | undefined = {
      prompt: (request) => {
        prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
        return Promise.resolve({ accepted: true })
      },
    }
    const tool = buildProposalTool({
      resolveRoot: () => directory,
      gh: runner,
      git: runner,
      openspec: runner,
      token: () => Promise.resolve('installation-token'),
      reviews: () => passReviews(),
      readConfig: () => configAt(directory),
      now: () => NOW,
      sessions: () => session,
    })
    const args = {
      action: 'open',
      name: 'add-thing',
      runId: 'run-1',
      title: 'Proposal: add thing',
      issues: [7],
    }
    const missingRepository = (await tool.execute(args, exec)) as {
      number: number
      deliveryError?: string
    }
    expect(missingRepository.number).toBe(20)
    expect(missingRepository.deliveryError).toMatch(
      /repository identity of this checkout could not be verified/u,
    )
    expect(state.created).toHaveLength(1)
    expect(prompts).toHaveLength(0)
    expect((await readProposalRun(directory, 'run-1'))?.pending).toBeDefined()

    failRemote = false
    session = undefined
    const missingSession = (await tool.execute(args, exec)) as {
      number: number
      deliveryError?: string
    }
    expect(missingSession.number).toBe(20)
    expect(missingSession.deliveryError).toMatch(/session controller service is unavailable/u)
    expect(state.created).toHaveLength(1)
    expect(prompts).toHaveLength(0)

    session = {
      prompt: (request) => {
        prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
        return Promise.resolve({ accepted: true })
      },
    }
    const recovered = (await tool.execute(args, exec)) as {
      number: number
      deliveryError?: string
      deliveries?: Array<{ issue: number; status: string; repeated: boolean }>
    }
    expect(recovered.number).toBe(20)
    expect(recovered.deliveryError).toBeUndefined()
    expect(recovered.deliveries).toEqual([{ issue: 7, status: 'confirmed', repeated: false }])
    expect(state.created).toHaveLength(1)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-7')
    expect(prompts[0]?.text).toContain('pull request #20')
    const binding = await readIssueBinding(directory, 7)
    expect(binding?.deliveries).toHaveLength(1)
    expect(binding?.stageHistory.filter((entry) => entry.event === 'pull-request:20')).toHaveLength(
      1,
    )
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
    await holdLock(directory)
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
    await holdLock(heldRoot, 'other-run')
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
    await holdLock(expiredRoot, 'run-1', NOW - 120_000)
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
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'git' && args[0] === 'rev-parse') return ok('automation/change/add-thing\n')
      if (command === 'git' && args[0] === 'status') return ok('')
      if (command === 'git' && args[0] === 'diff') {
        return ok('openspec/changes/add-thing/proposal.md\n')
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    await holdLock(directory)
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

/** A whole-spec PASS for whichever change the review status asks about. */
function passEveryReview(): ReviewStatusApi {
  return {
    summaries: (_workspace, changes) =>
      Promise.resolve(
        Object.fromEntries(
          changes.map((change) => [
            change,
            { spec: { verdict: 'PASS', current: true, findings: 0 } },
          ]),
        ),
      ),
  }
}

/** Write one committed plan under the working root. */
async function writePlan(directory: string, name: string, body: string): Promise<void> {
  const change = join(directory, 'openspec', 'changes', name)
  await mkdir(join(change, 'specs', 'backlog-automation'), { recursive: true })
  await writeFile(join(change, 'proposal.md'), body, 'utf8')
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
}

interface CapState {
  branch: string
  readonly created: Array<{ readonly number: number; readonly head: string; readonly body: string }>
}

/** Failure switches for the cap journal retry sequence. */
interface CapOptions {
  /** The next `gh pr view` reports a failure while this returns true. */
  readonly viewFails?: () => boolean
  /** The next `gh pr create` reports a failure while this returns true. */
  readonly createFails?: () => boolean
  /** Hide the created pull requests from `gh pr list` (the owner closed them). */
  readonly hideCreated?: () => boolean
  /** Override the read-back facts to model a foreign or edited pull request. */
  readonly viewOverride?: () => {
    readonly author?: string
    readonly authorId?: number
    readonly body?: string
    readonly headRepository?: string
  }
}

/** A checkout and tracker stub that remembers the branches and pull requests of one run. */
function capRunner(state: CapState, options: CapOptions = {}): Stub {
  return new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          issue(7, 'Seven', ['approved for work']),
          issue(8, 'Eight', ['approved for work']),
        ]),
      )
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      if (options.hideCreated?.() === true) return ok('[]')
      // `gh pr list --head <branch>` filters by head, as the real CLI does; the
      // unfiltered form lists every open proposal for the live-owner gate.
      const headIndex = args.indexOf('--head')
      const head = headIndex >= 0 ? args[headIndex + 1] : undefined
      const listed =
        head === undefined ? state.created : state.created.filter((made) => made.head === head)
      return ok(
        JSON.stringify(
          listed.map((made) => ({
            number: made.number,
            headRefName: made.head,
            body: made.body,
          })),
        ),
      )
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      if (options.createFails?.() === true) return failed('create failed')
      const head = args[args.indexOf('--head') + 1] ?? ''
      const body = args[args.indexOf('--body') + 1] ?? ''
      const number = 20 + state.created.length
      state.created.push({ number, head, body })
      return ok(`https://github.com/owner/repo/pull/${String(number)}\n`)
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      if (options.viewFails?.() === true) return failed('view failed')
      const number = Number(args[2])
      const made = state.created.find((entry) => entry.number === number)
      const override = options.viewOverride?.()
      return ok(
        JSON.stringify({
          number,
          url: `https://github.com/owner/repo/pull/${String(number)}\n`,
          headRefName: made?.head,
          baseRefName: 'main',
          body: override?.body ?? made?.body,
          labels: [{ name: 'automation' }, { name: 'openspec-change-proposal' }],
          author: {
            login: override?.author ?? 'app/dsh-agent',
            ...(override?.authorId === undefined ? {} : { id: override.authorId }),
          },
          headRepository: { nameWithOwner: override?.headRepository ?? 'owner/name' },
          headRepositoryOwner: { login: 'owner' },
          state: 'OPEN',
        }),
      )
    }
    if (command.toLowerCase().endsWith('cmd.exe')) return ok()
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
      return ok(`${state.branch}\n`)
    }
    if (command === 'git' && args[0] === 'rev-parse') return failed()
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'ls-tree') return ok('')
    if (command === 'git' && args[0] === 'cat-file') return failed()
    if (command === 'git' && args[0] === 'switch') {
      state.branch = args[2] ?? ''
      return ok()
    }
    if (command === 'git' && args[0] === 'status') return ok('')
    if (command === 'git' && args[0] === 'diff') {
      const name = state.branch.replace(/^automation\/change\//u, '')
      return ok(
        [
          `openspec/changes/${name}/.openspec.yaml`,
          `openspec/changes/${name}/proposal.md`,
          `openspec/changes/${name}/design.md`,
          `openspec/changes/${name}/tasks.md`,
          `openspec/changes/${name}/specs/backlog-automation/spec.md`,
          '',
        ].join('\n'),
      )
    }
    if (command === 'git' && args[0] === 'push') return ok()
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok('git@github.com:owner/name.git\n')
    }
    return failed(`unsupported ${command} ${args.join(' ')}`)
  })
}

describe('proposal run authority', () => {
  it('refuses select without the live proposal lock and keeps the owner record', async () => {
    const directory = await tempRoot()
    const stub = selectionRunner()
    const locks = lockTool(directory, stub)
    const acquired = (await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(acquired).toMatchObject({ acquired: true })
    const tool = proposalTool(directory, stub)
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: Array<{ issue: number }>
    }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([1, 6])
    // A second run is refused the lock, and its select writes no selection.
    const second = (await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-2', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(second).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })
    const before = stub.calls.length
    await expect(tool.execute({ action: 'select', runId: 'run-2' }, exec)).rejects.toThrow(
      /no live proposal lock of this run/u,
    )
    expect(stub.calls).toHaveLength(before)
    expect(await readSelection(directory)).toEqual({ runId: 'run-1', candidates: [1, 6] })
    await locks.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)
  })

  it('saves no selection when the lock is replaced while select reads', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    const foreign = {
      job: 'proposal',
      runId: 'run-2',
      checkout: directory,
      acquiredAt: NOW,
      expiresAt: NOW + 60_000,
      pid: 2,
    }
    const stub = selectionRunner({
      onShow: () => {
        writeFileSync(checkoutLockFile(directory), `${JSON.stringify(foreign)}\n`, 'utf8')
      },
    })
    await expect(
      proposalTool(directory, stub).execute({ action: 'select', runId: 'run-1' }, exec),
    ).rejects.toThrow(/no live proposal lock of this run/u)
    expect(await readSelection(directory)).toBeUndefined()
  })

  it('refuses prepare when the selected issue lost its approval after select', async () => {
    const directory = await tempRoot()
    let revoked = false
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        return ok(JSON.stringify([issue(7, 'Seven', ['approved for work'])]))
      }
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return revoked ? ok(JSON.stringify({ state: 'OPEN', labels: [] })) : approvedView()
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return failed()
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    const locks = lockTool(directory, stub)
    await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', waitSeconds: 0 },
      exec,
    )
    const tool = proposalTool(directory, stub)
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: Array<{ issue: number }>
    }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([7])
    revoked = true
    await expect(
      tool.execute({ action: 'prepare', name: 'add-thing', runId: 'run-1' }, exec),
    ).rejects.toThrow(/no longer carries the "approved for work" approval label/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
    await locks.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)
  })

  it('refuses open when the approval was revoked after the plan was written', async () => {
    const directory = await planFixture()
    await holdLock(directory)
    await writeSelection(directory, { runId: 'run-1', candidates: [7] })
    const stub = openRunner({ approval: () => false })
    await expect(
      proposalTool(directory, stub, { reviews: passReviews() }).execute(
        {
          action: 'open',
          name: 'add-thing',
          runId: 'run-1',
          title: 'Proposal: add thing',
          issues: [7],
        },
        exec,
      ),
    ).rejects.toThrow(/no longer carries the "approved for work" approval label/u)
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('refuses a plan-only branch whose diff hides an archive deletion in a rename', async () => {
    const stub = openRunner({
      diff: (args) =>
        args.includes('--no-renames')
          ? [
              'openspec/changes/archive/2026-09-01-old/proposal.md',
              'openspec/changes/add-thing/proposal.md',
              '',
            ].join('\n')
          : 'openspec/changes/add-thing/proposal.md\n',
    })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /not a plan artifact/u,
    )
    expect(stub.find('git', 'diff')?.args).toContain('--no-renames')
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('publishes multiple independent changes of one run despite a legacy cap', async () => {
    const directory = await tempRoot()
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const state: CapState = { branch: 'main', created: [] }
    const hideCreated = false
    const stub = capRunner(state, { hideCreated: () => hideCreated })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 1 }] }),
      directory,
    )
    const locks = lockTool(directory, stub)
    await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', waitSeconds: 0 },
      exec,
    )
    const tool = proposalTool(directory, stub, { config, reviews: passEveryReview() })
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: Array<{ issue: number }>
      skipped: unknown[]
    }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([7, 8])
    expect(selection.skipped).toEqual([])

    await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-a', 'Fixes #7\n')
    await tool.execute(
      { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
      exec,
    )
    expect(state.created).toHaveLength(1)
    expect(await readProposalRun(directory, 'run-1')).toEqual({
      runId: 'run-1',
      used: [7],
      published: 1,
    })

    // The first change owns issue #7; the second owns only the remaining #8.
    await tool.execute({ action: 'prepare', name: 'add-b', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-b', 'Fixes #8\n')
    await tool.execute(
      { action: 'open', name: 'add-b', runId: 'run-1', title: 'B', issues: [8] },
      exec,
    )
    expect(state.created).toHaveLength(2)
    expect(await readProposalRun(directory, 'run-1')).toEqual({
      runId: 'run-1',
      used: [7, 8],
      published: 2,
    })
    // A repeated select sees both live proposals and offers no duplicate.
    const again = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: unknown[]
      skipped: unknown[]
    }
    expect(again.candidates).toEqual([])
    expect(again.skipped).toContainEqual({
      issue: 7,
      title: 'Seven',
      reason: 'live proposal',
      detail: '#20',
    })
    expect(again.skipped).toContainEqual({
      issue: 8,
      title: 'Eight',
      reason: 'live proposal',
      detail: '#21',
    })
    await locks.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)
  })

  it('prepares and opens a second independent change of the same run', async () => {
    const directory = await tempRoot()
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const state: CapState = { branch: 'main', created: [] }
    const stub = capRunner(state)
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 2 }] }),
      directory,
    )
    const locks = lockTool(directory, stub)
    await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', waitSeconds: 0 },
      exec,
    )
    const tool = proposalTool(directory, stub, { config, reviews: passEveryReview() })
    await tool.execute({ action: 'select', runId: 'run-1' }, exec)
    await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-a', 'Fixes #7\n')
    await tool.execute(
      { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
      exec,
    )
    // The first change owns issue #7; the second owns only the remaining #8.
    await tool.execute({ action: 'prepare', name: 'add-b', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-b', 'Fixes #8\n')
    await tool.execute(
      { action: 'open', name: 'add-b', runId: 'run-1', title: 'B', issues: [8] },
      exec,
    )
    expect(state.created).toHaveLength(2)
    expect(await readProposalRun(directory, 'run-1')).toMatchObject({ used: [7, 8], published: 2 })
  })

  it('refuses a proposal run from the main checkout', async () => {
    const main = await bareRoot()
    await mkdir(join(main, '.dsh'), { recursive: true })
    await writeFile(
      join(main, '.dsh', 'backlog.json'),
      JSON.stringify({ checkout: '../sample-automation' }),
      'utf8',
    )
    await writeSelection(main, { runId: 'run-1', candidates: [7] })
    // The reviewer's start: the lock acquisition itself succeeds in the main
    // checkout, so the selection gate must keep the branch work out of it.
    const stub = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('main\n')
      }
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    const locks = lockTool(main, stub)
    const acquired = (await locks.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(acquired).toMatchObject({ acquired: true })
    const tool = proposalTool(main, stub)
    await expect(tool.execute({ action: 'select', runId: 'run-1' }, exec)).rejects.toThrow(
      /automation checkout/u,
    )
    await expect(
      tool.execute({ action: 'prepare', name: 'add-thing', runId: 'run-1' }, exec),
    ).rejects.toThrow(/automation checkout/u)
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
    ).rejects.toThrow(/automation checkout/u)
    expect(stub.calls.some((call) => call.args[0] === 'switch')).toBe(false)
    expect(stub.calls.some((call) => call.args[0] === 'push')).toBe(false)
    await locks.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)
  })

  it('refuses extra body text that ties an unselected issue to the pull request', async () => {
    const refused = openRunner({})
    await expect(
      openFixture(refused, { reviews: passReviews(), body: 'Related work: Refs #8' }),
    ).rejects.toThrow(/references issue #8/u)
    expect(refused.findPush()).toBeUndefined()
    expect(refused.findCreate()).toBeUndefined()
    // A Refs to an issue the change resolves stays allowed.
    const allowed = openRunner({})
    const opened = (await openFixture(allowed, {
      reviews: passReviews(),
      body: 'Related work: Refs #7',
    })) as { number: number }
    expect(opened.number).toBe(12)
  })

  it('refuses to prepare when an active change appeared on the target branch after select', async () => {
    const directory = await tempRoot()
    await holdLock(directory)
    // The reviewer's start: #7 is selected from a target tree with no owner.
    const selecting = openRunner({ issues: [issue(7, 'Seven', ['approved for work'])] })
    const selection = (await proposalTool(directory, selecting).execute(
      { action: 'select', runId: 'run-1' },
      exec,
    )) as { candidates: Array<{ issue: number }> }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([7])
    // Another plan that fixes #7 appears on the fetched target branch.
    const preparing = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') return approvedView()
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok('openspec/changes/add-other/proposal.md')
      }
      if (command === 'git' && args[0] === 'show') return ok('Fixes #7\n')
      return failed(`unsupported ${command} ${args.join(' ')}`)
    })
    await expect(
      proposalTool(directory, preparing).execute(
        { action: 'prepare', name: 'add-a', runId: 'run-1' },
        exec,
      ),
    ).rejects.toThrow(/is named by the active change "add-other" on main/u)
    expect(preparing.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('refuses to publish when an active change appeared on the target branch after select', async () => {
    const stub = openRunner({
      target: [{ path: 'openspec/changes/add-other/proposal.md', body: 'Fixes #7\n' }],
    })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /is named by the active change "add-other" on main/u,
    )
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('refuses to publish when another branch already has an open proposal for the issue', async () => {
    const stub = openRunner({
      livePullRequests: [{ number: 40, headRefName: 'automation/change/other', body: 'Refs #7\n' }],
    })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /already named by the open proposal pull request #40/u,
    )
    expect(stub.findPush()).toBeUndefined()
    expect(stub.findCreate()).toBeUndefined()
  })

  it('refuses a created pull request that the app did not author', async () => {
    const stub = openRunner({ author: 'owner' })
    await expect(openFixture(stub, { reviews: passReviews() })).rejects.toThrow(
      /not authored by the app dsh-agent\[bot\]/u,
    )
    expect(stub.findCreate()).toBeDefined()
  })

  it('journals the publication intent before the read-back and recovers the pull request on retry', async () => {
    const directory = await tempRoot()
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const state: CapState = { branch: 'main', created: [] }
    let viewFails = true
    const stub = capRunner(state, { viewFails: () => viewFails })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 1 }] }),
      directory,
    )
    await holdLock(directory)
    const tool = proposalTool(directory, stub, { config, reviews: passEveryReview() })
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: Array<{ issue: number }>
    }
    expect(selection.candidates.map((candidate) => candidate.issue)).toEqual([7, 8])
    await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-a', 'Fixes #7\n')
    // The reviewer's sequence: the pull request is created, then `gh pr view` fails.
    await expect(
      tool.execute(
        { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
        exec,
      ),
    ).rejects.toThrow(/could not be read back/u)
    expect(state.created).toHaveLength(1)
    // The pending intent and the issue are journaled before the failed check.
    expect(await readProposalRun(directory, 'run-1')).toEqual({
      runId: 'run-1',
      used: [7],
      published: 1,
      pending: {
        change: 'add-a',
        branch: 'automation/change/add-a',
        issues: [7],
        usedBefore: [],
        publishedBefore: 0,
        startedAt: NOW,
      },
    })
    const again = (await tool.execute({ action: 'select', runId: 'run-1' }, exec)) as {
      candidates: unknown[]
      skipped: unknown[]
    }
    expect(again.candidates.map((candidate) => (candidate as { issue: number }).issue)).toEqual([8])
    expect(again.skipped).toContainEqual({
      issue: 7,
      title: 'Seven',
      reason: 'live proposal',
      detail: '#20',
    })
    expect(again.skipped).toEqual([
      {
        issue: 7,
        title: 'Seven',
        reason: 'live proposal',
        detail: '#20',
      },
    ])
    // The retry confirms the pull request the run already created, never a second.
    viewFails = false
    const recovered = (await tool.execute(
      { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
      exec,
    )) as { number: number; branch: string }
    expect(recovered).toMatchObject({ number: 20, branch: 'automation/change/add-a' })
    expect(state.created).toHaveLength(1)
    expect(await readProposalRun(directory, 'run-1')).toEqual({
      runId: 'run-1',
      used: [7],
      published: 1,
    })
  })

  it('refuses recovery of a foreign pull request before repairing its missing Refs body', async () => {
    const directory = await tempRoot()
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const state: CapState = { branch: 'main', created: [] }
    let viewFails = true
    let foreign = false
    const stub = capRunner(state, {
      viewFails: () => viewFails,
      viewOverride: () =>
        foreign ? { author: 'owner', body: 'Plan summary without backlinks\n' } : {},
    })
    await holdLock(directory)
    const tool = proposalTool(directory, stub, { reviews: passEveryReview() })
    await tool.execute({ action: 'select', runId: 'run-1' }, exec)
    await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-a', 'Fixes #7\n')
    await expect(
      tool.execute(
        { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
        exec,
      ),
    ).rejects.toThrow(/could not be read back/u)
    viewFails = false
    foreign = true
    await expect(
      tool.execute(
        { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
        exec,
      ),
    ).rejects.toThrow(/not authored by the app dsh-agent\[bot\]/u)
    expect(stub.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'edit')).toBe(false)
  })

  it('refuses pending recovery when the app login matches but the account id or repository differs', async () => {
    const scenario = async (override: {
      readonly authorId?: number
      readonly headRepository?: string
    }) => {
      const directory = await tempRoot()
      await writeIdentity(directory, {
        appLogin: 'dsh-agent[bot]',
        appAccountId: 17,
        ownerLogin: 'owner',
        monitorLogin: 'dsh-agent[bot]',
      })
      const state: CapState = { branch: 'main', created: [] }
      let viewFails = true
      const stub = capRunner(state, {
        viewFails: () => viewFails,
        viewOverride: () => ({
          author: 'app/dsh-agent',
          body: 'Plan summary without backlinks\n',
          ...(override.authorId === undefined ? {} : { authorId: override.authorId }),
          ...(override.headRepository === undefined
            ? {}
            : { headRepository: override.headRepository }),
        }),
      })
      await holdLock(directory)
      const tool = proposalTool(directory, stub, { reviews: passEveryReview() })
      await tool.execute({ action: 'select', runId: 'run-1' }, exec)
      await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
      await writePlan(directory, 'add-a', 'Fixes #7\n')
      await expect(
        tool.execute(
          { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
          exec,
        ),
      ).rejects.toThrow(/could not be read back/u)
      viewFails = false
      await expect(
        tool.execute(
          { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
          exec,
        ),
      ).rejects.toThrow(/not authored by the app|repository pair/u)
      expect(stub.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'edit')).toBe(
        false,
      )
      expect((await readProposalRun(directory, 'run-1'))?.pending).toBeDefined()
      expect((await readProposalRun(directory, 'run-1'))?.published).toBe(1)
    }
    await scenario({ authorId: 19 })
    await scenario({ authorId: 17, headRepository: 'someone-else/name' })
  })

  it('spends nothing when the create itself reports a failure', async () => {
    const directory = await tempRoot()
    await writeIdentity(directory, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const state: CapState = { branch: 'main', created: [] }
    let createFails = true
    const stub = capRunner(state, { createFails: () => createFails })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'proposal', cap: 1 }] }),
      directory,
    )
    await holdLock(directory)
    const tool = proposalTool(directory, stub, { config, reviews: passEveryReview() })
    await tool.execute({ action: 'select', runId: 'run-1' }, exec)
    await tool.execute({ action: 'prepare', name: 'add-a', runId: 'run-1' }, exec)
    await writePlan(directory, 'add-a', 'Fixes #7\n')
    await expect(
      tool.execute(
        { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
        exec,
      ),
    ).rejects.toThrow(/pull request could not be created: create failed/u)
    expect(state.created).toHaveLength(0)
    // A non-zero create result may still follow a real create, so the intent is
    // kept and nothing is spent until the retry resolves it.
    expect(await readProposalRun(directory, 'run-1')).toMatchObject({
      runId: 'run-1',
      used: [],
      published: 0,
      pending: { change: 'add-a', branch: 'automation/change/add-a', issues: [7] },
    })
    // The retry proves no pull request exists, clears the intent, and opens one.
    createFails = false
    await tool.execute(
      { action: 'open', name: 'add-a', runId: 'run-1', title: 'A', issues: [7] },
      exec,
    )
    expect(state.created).toHaveLength(1)
    expect(await readProposalRun(directory, 'run-1')).toMatchObject({ used: [7], published: 1 })
    expect((await readProposalRun(directory, 'run-1'))?.pending).toBeUndefined()
  })
})
