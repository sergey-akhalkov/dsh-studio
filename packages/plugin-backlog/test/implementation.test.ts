import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  type AutomationReceiptApi,
  advanceLanes,
  commitArchive,
  composeBatches,
  dispatchLanes,
  type ImplementationCandidate,
  laneReviewStarts,
  laneReviewsFromSummary,
  openImplementationPullRequest,
  planRelease,
  prepareArchive,
  pushEnvironment,
  selectEligibleChanges,
  unarchiveChange,
} from '../src/host/implementation.ts'
import {
  acquireCheckoutLock,
  clearClaimRecord,
  readMonitorRecord,
  writeApproval,
  writeClaimRecord,
  writeIdentity,
  writePresentation,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const SHA = 'a1'.repeat(20)
const H1 = 'b2'.repeat(20)
const H2 = 'c3'.repeat(20)
const H3 = 'd4'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-implementation-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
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

function configAt(directory: string): ReturnType<typeof parseBacklogConfig> {
  return parseBacklogConfig(undefined, directory)
}

function receiptApi(overrides: Partial<AutomationReceiptApi> = {}): AutomationReceiptApi {
  return {
    verify: () => Promise.resolve({ ok: true, digest: 'a'.repeat(64), kind: 'adoption' }),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: () => Promise.resolve({ ok: false, reason: 'not used' }),
    ...overrides,
  }
}

async function acquireRunLock(root: string, runId: string): Promise<void> {
  const git = new Stub((command, args) =>
    command === 'git' && args[0] === 'rev-parse' ? ok('main\n') : ok(),
  )
  const lock = await acquireCheckoutLock({
    root,
    job: 'implementation',
    runId,
    git,
    ttlMs: 600_000,
    waitMs: 0,
    now: () => NOW,
  })
  expect(lock.acquired).toBe(true)
}

async function writePlan(
  root: string,
  change: string,
  options: {
    readonly created?: string
    readonly files?: Readonly<Record<string, string>>
  } = {},
): Promise<void> {
  const files = options.files ?? {
    'proposal.md': `Fixes #${String(change.length)}\n`,
    'design.md': '# Design\n',
    'tasks.md': '- [ ] 1.1 Task\n',
    '.openspec.yaml': `schema: spec-driven\ncreated: ${options.created ?? '2026-01-01'}\n`,
    'specs/core/spec.md': '# Spec\n',
  }
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, 'openspec', 'changes', change, name)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, text, 'utf8')
  }
}

// ---------------------------------------------------------------------------
// 8.1 Eligible-change selection
// ---------------------------------------------------------------------------

describe('eligible-change selection', () => {
  const changes: Record<string, Readonly<Record<string, string>>> = {
    good: {
      'proposal.md': 'Fixes #1\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-01\n',
      'specs/core/spec.md': '# Spec\n',
    },
    mismatch: {
      'proposal.md': 'Fixes #2\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-02\n',
      'specs/core/spec.md': '# Spec\n',
    },
    claimed: {
      'proposal.md': 'Fixes #3\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-03\n',
      'specs/core/spec.md': '# Spec\n',
    },
    'open-pr': {
      'proposal.md': 'Fixes #4\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-04\n',
      'specs/core/spec.md': '# Spec\n',
    },
    'bad-validate': {
      'proposal.md': 'Fixes #5\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-05\n',
      'specs/core/spec.md': '# Spec\n',
    },
    complete: {
      'proposal.md': 'Fixes #6\n',
      'design.md': '# Design\n',
      'tasks.md': '- [x] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-06\n',
      'specs/core/spec.md': '# Spec\n',
    },
    incomplete: {
      'proposal.md': 'Fixes #7\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-07\n',
      'specs/core/spec.md': '# Spec\n',
    },
    expired: {
      'proposal.md': 'Fixes #8\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-08\n',
      'specs/core/spec.md': '# Spec\n',
    },
  }

  function selectionStub(): Stub {
    return new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(JSON.stringify([{ number: 90, headRefName: 'automation/impl/open-pr' }]))
      }
      if (command === 'openspec') {
        return args[1] === 'bad-validate' ? failed('invalid spec') : ok()
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(
          Object.entries(changes)
            .flatMap(([change, files]) =>
              Object.keys(files).map((name) => `openspec/changes/${change}/${name}`),
            )
            .join('\0'),
        )
      }
      if (command === 'git' && args[0] === 'show') {
        const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
        const change = match?.[1]
        const name = match?.[2]
        if (change === undefined || name === undefined) return failed('unknown path')
        return ok(changes[change]?.[name] ?? '')
      }
      return ok()
    })
  }

  it('selects from the fetched remote tree and reports every skip', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const past = NOW - 60_000
    await writeClaimRecord(root, {
      change: 'claimed',
      ref: 'refs/heads/automation/claim/claimed',
      sha: SHA,
      runId: 'other-run',
      acquiredAt: past,
      expiresAt: NOW + 600_000,
      refSha: SHA,
    })
    await writeClaimRecord(root, {
      change: 'expired',
      ref: 'refs/heads/automation/claim/expired',
      sha: SHA,
      runId: 'crashed-run',
      acquiredAt: past - 600_000,
      expiresAt: past,
      refSha: SHA,
    })
    const git = selectionStub()
    const selection = await selectEligibleChanges({
      root,
      config: configAt(root),
      git,
      gh: git,
      openspec: git,
      token: 'token',
      receipts: receiptApi({
        verify: (input) =>
          Promise.resolve(
            input.change === 'mismatch'
              ? {
                  ok: false as const,
                  reason:
                    'the signed receipt digest differs from the current whole-spec PASS digest',
                }
              : { ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' },
          ),
      }),
      runId: 'run-1',
      now: NOW,
    })
    expect(selection.targetBranch).toBe('main')
    expect(selection.sha).toBe(SHA)
    expect(selection.candidates.map((candidate) => candidate.change)).toEqual(['good', 'expired'])
    expect(git.calls.some((call) => call.args[0] === 'switch' && call.args.includes(SHA))).toBe(
      true,
    )
    const reasons = new Map(selection.skipped.map((entry) => [entry.change, entry.reason]))
    expect(reasons.get('incomplete')).toBe('incomplete plan')
    expect(reasons.get('complete')).toBe('no unchecked tasks')
    expect(reasons.get('open-pr')).toBe('open implementation pull request')
    expect(reasons.get('claimed')).toBe('live claim')
    expect(reasons.get('bad-validate')).toBe('strict validation')
    expect(reasons.get('mismatch')).toBe('receipt')
    expect(selection.skipped.find((entry) => entry.change === 'open-pr')?.detail).toBe('#90')
  })

  it('refuses selection without the run checkout lock', async () => {
    const root = await tempRoot()
    const git = selectionStub()
    await expect(
      selectEligibleChanges({
        root,
        config: configAt(root),
        git,
        gh: git,
        openspec: git,
        token: 'token',
        receipts: receiptApi(),
        runId: 'run-1',
        now: NOW,
      }),
    ).rejects.toThrow('acquire the checkout lock')
    expect(git.calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 8.2 Batch composition
// ---------------------------------------------------------------------------

function candidate(
  change: string,
  created: string,
  packages: string[] = [],
  capabilities: string[] = [],
  lanes: string[] = ['one'],
): ImplementationCandidate {
  return { change, created, digest: 'a'.repeat(64), packages, capabilities, lanes }
}

describe('batch composition', () => {
  it('splits shared packages and capabilities and lets the oldest win a capped slot', () => {
    const plan = composeBatches(
      [
        candidate('a', '2025-12-01', ['alpha'], ['core'], ['one', 'two']),
        candidate('b', '2025-12-02', ['alpha'], [], ['one']),
        candidate('c', '2025-12-03', ['beta'], [], ['one']),
        candidate('d', '2025-12-04', ['gamma'], [], ['one']),
      ],
      { changeCap: 2, laneCap: 4 },
    )
    expect(plan.batch.map((entry) => entry.change)).toEqual(['a', 'c'])
    expect(plan.waiting.map((entry) => entry.change)).toEqual(['b', 'd'])
    // b shares a package with a, so it never joins the same batch.
    expect(plan.batch.some((entry) => entry.change === 'b')).toBe(false)
  })

  it('holds a candidate whose lanes exceed the lane cap', () => {
    const plan = composeBatches(
      [
        candidate('wide', '2025-12-01', [], [], ['1', '2', '3', '4']),
        candidate('next', '2025-12-02'),
      ],
      { changeCap: 2, laneCap: 4 },
    )
    expect(plan.batch.map((entry) => entry.change)).toEqual(['wide'])
    expect(plan.waiting.map((entry) => entry.change)).toEqual(['next'])
  })
})

// ---------------------------------------------------------------------------
// 8.3 Lane dispatch and review waits
// ---------------------------------------------------------------------------

describe('lane dispatch and review waits', () => {
  it('creates one worktree per lane with one tagged worker and one review start each', async () => {
    const root = await tempRoot()
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    const lanes = await dispatchLanes({
      root,
      change: 'auth',
      git,
      lanes: ['Runtime', 'Tests'],
    })
    expect(lanes).toHaveLength(2)
    expect(lanes.map((lane) => lane.tag)).toEqual(['auth#1', 'auth#2'])
    expect(new Set(lanes.map((lane) => lane.worktree)).size).toBe(2)
    expect(
      git.calls.filter((call) => call.args[0] === 'worktree' && call.args[1] === 'add'),
    ).toHaveLength(2)
    expect(lanes[0]?.branch).toBe('automation/impl/auth-lane-1')
    expect(laneReviewStarts('auth', ['Runtime', 'Tests'])).toEqual([
      { change: 'auth', definition: 'task-review', section: 'Runtime' },
      { change: 'auth', definition: 'task-review', section: 'Tests' },
    ])
  })

  it('waits on pending lanes, passes on coverage, and stops on FINDINGS', () => {
    expect(
      advanceLanes([
        { change: 'auth', unit: 'Runtime', verdict: 'PASS' },
        { change: 'auth', unit: 'Tests', verdict: 'PENDING' },
      ]),
    ).toMatchObject({ done: false, pending: [{ unit: 'Tests' }] })
    expect(
      advanceLanes([
        { change: 'auth', unit: 'Runtime', verdict: 'PASS' },
        { change: 'auth', unit: 'Tests', verdict: 'FINDINGS' },
      ]),
    ).toMatchObject({ done: false, stop: { unit: 'Tests', verdict: 'FINDINGS' } })
    expect(advanceLanes([{ change: 'auth', unit: 'Runtime', verdict: 'PASS' }]).done).toBe(true)
    expect(
      laneReviewsFromSummary('auth', ['Runtime'], {
        tasks: { checked: 1, passed: 1, missing: [] },
      }),
    ).toEqual([{ change: 'auth', unit: 'Runtime', verdict: 'PASS' }])
  })
})

// ---------------------------------------------------------------------------
// 8.4 Implementation pull request
// ---------------------------------------------------------------------------

async function implementationWorkspace(): Promise<string> {
  const root = await tempRoot()
  await writePlan(root, 'auth', {
    created: '2026-01-01',
    files: {
      'proposal.md': 'Fixes #7\n',
      'design.md': '# Design\n',
      'tasks.md': '- [x] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
      'specs/core/spec.md': '# Spec\n',
      'reviews/1.json': '{"verdict":"PASS"}\n',
    },
  })
  await writeFile(join(root, 'package.json'), '{"version":"6.1.0"}\n', 'utf8')
  return root
}

function pullRequestStub(overrides: { readonly body?: string } = {}): Stub {
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
      return ok('automation/impl/auth\n')
    }
    if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
    if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}')
    if (command === 'git' && args[0] === 'status') return ok()
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return ok('https://github.com/owner/repo/pull/77\n')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      return ok(
        JSON.stringify({
          number: 77,
          headRefName: 'automation/impl/auth',
          baseRefName: 'main',
          body: overrides.body ?? 'Refs #7',
          state: 'OPEN',
        }),
      )
    }
    return ok()
  })
}

describe('implementation pull request', () => {
  it('opens one app-authored Refs-only pull request without an archive or version change', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub()
    const opened = await openImplementationPullRequest({
      root,
      config: configAt(root),
      change: 'auth',
      git: gh,
      gh,
      token: 'token',
      title: 'Implement auth',
      body: 'The implementation.',
    })
    expect(opened.number).toBe(77)
    expect(opened.issues).toEqual([7])
    const create = gh.calls.find((call) => call.args[1] === 'create' && call.args[0] === 'pr')
    expect(create?.args.join('\n')).toContain('Refs #7')
    expect(create?.args.join(' ')).not.toContain('Fixes')
    expect(create?.env?.GH_TOKEN).toBe('token')
    const push = gh.calls.find((call) => call.args[0] === 'push')
    expect(push?.env?.GIT_CONFIG_VALUE_0).toContain('AUTHORIZATION: basic')
  })

  it('refuses unchecked tasks, an archive, a Fixes body, and a version change', async () => {
    const root = await implementationWorkspace()
    await writeFile(
      join(root, 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [ ] 1.1 Task\n',
      'utf8',
    )
    const unchecked = pullRequestStub()
    await expect(
      openImplementationPullRequest({
        root,
        config: configAt(root),
        change: 'auth',
        git: unchecked,
        gh: unchecked,
        token: 'token',
        title: 'Implement auth',
      }),
    ).rejects.toThrow('unchecked tasks')

    const archived = await implementationWorkspace()
    await mkdir(join(archived, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    const archivedStub = pullRequestStub()
    await expect(
      openImplementationPullRequest({
        root: archived,
        config: configAt(archived),
        change: 'auth',
        git: archivedStub,
        gh: archivedStub,
        token: 'token',
        title: 'Implement auth',
      }),
    ).rejects.toThrow('archive')

    const fixy = await implementationWorkspace()
    const fixyStub = pullRequestStub()
    await expect(
      openImplementationPullRequest({
        root: fixy,
        config: configAt(fixy),
        change: 'auth',
        git: fixyStub,
        gh: fixyStub,
        token: 'token',
        title: 'Implement auth',
        body: 'Fixes #7',
      }),
    ).rejects.toThrow('Fixes')

    const versioned = await implementationWorkspace()
    await writeFile(join(versioned, 'package.json'), '{"version":"6.2.0"}\n', 'utf8')
    const versionStub = pullRequestStub()
    await expect(
      openImplementationPullRequest({
        root: versioned,
        config: configAt(versioned),
        change: 'auth',
        git: versionStub,
        gh: versionStub,
        token: 'token',
        title: 'Implement auth',
      }),
    ).rejects.toThrow('version')
  })
})

// ---------------------------------------------------------------------------
// 8.5 Archive, H2, merge wait, and unarchive
// ---------------------------------------------------------------------------

describe('archive path', () => {
  async function archivedWorkspace(): Promise<{
    root: string
    git: Stub
    receipts: AutomationReceiptApi
    state: { phase: string }
  }> {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    await writePresentation(root, 5, { headSha: H1, presentedAt: '2026-01-01T00:00:00.000Z' })
    await writeApproval(root, 5, {
      reviewId: 3,
      commitSha: H1,
      approvedAt: '2026-01-01T01:00:00.000Z',
    })
    const state = { phase: 'prepare' }
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        return ok(
          state.phase === 'prepare' ? `${H1}\n` : state.phase === 'commit' ? `${H2}\n` : `${H3}\n`,
        )
      }
      if (command === 'git' && args[0] === 'status') {
        return ok(
          ' D openspec/changes/auth/proposal.md\n?? openspec/changes/archive/2026-01-01-auth/proposal.md\n',
        )
      }
      if (command === 'git' && args[0] === 'push') return ok()
      return ok()
    })
    state.phase = 'prepare'
    return { root, git, receipts: receiptApi(), state }
  }

  it('waits for its own H2 approval and keeps the archive commit as one push', async () => {
    const { root, git, receipts, state } = await archivedWorkspace()
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
    })
    expect(prepared).toMatchObject({
      ok: true,
      h1: H1,
      command: 'openspec archive auth --yes',
    })
    // The archive command moved the change and synced the specs.
    await mkdir(join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
    })
    expect(committed.ok).toBe(true)
    expect(committed.h2).toBe(H2)
    const record = await readMonitorRecord(root, 5)
    expect(record?.archive).toMatchObject({ h1: H1, h2: H2, change: 'auth' })
    const push = git.calls.find((call) => call.args[0] === 'push')
    expect(push?.args.join(' ')).not.toContain('--force')
  })

  it('refuses the archive when the receipt no longer matches the re-planned branch', async () => {
    const { root, git } = await archivedWorkspace()
    const refused = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      receipts: receiptApi({
        verify: () =>
          Promise.resolve({
            ok: false as const,
            reason: 'the signed receipt digest differs from the current whole-spec PASS digest',
          }),
      }),
      runId: 'run-1',
      token: 'token',
      now: NOW,
    })
    expect(refused.ok).toBe(false)
    if (refused.ok === false) expect(refused.reason).toContain('archive-time receipt check refused')
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('restores the change on a late remark and records the new head', async () => {
    const { root, git, receipts, state } = await archivedWorkspace()
    state.phase = 'unarchive'
    const monitor = await readMonitorRecord(root, 5)
    expect(monitor).toBeUndefined()
    await mkdir(join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    // Seed the archive record the commit path would have written.
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const restored = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
    })
    expect(restored).toMatchObject({ ok: true, head: H3 })
    expect(git.calls.some((call) => call.args[0] === 'mv')).toBe(true)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 8.6 Release planning
// ---------------------------------------------------------------------------

function releaseStub(input: {
  readonly merged: readonly unknown[]
  readonly open: readonly unknown[]
  readonly proposal: string
}): Stub {
  return new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(JSON.stringify(args.includes('merged') ? input.merged : input.open))
    }
    if (command === 'git' && args[0] === 'show' && args[1]?.endsWith('package.json') === true) {
      return ok('{"version":"1.2.3"}')
    }
    if (command === 'git' && args[0] === 'show') return ok(input.proposal)
    if (command === 'git' && args[0] === 'grep') return failed()
    return ok()
  })
}

const RELEASE_MERGED = [
  {
    number: 40,
    headRefName: 'automation/release/1.2.3',
    mergedAt: '2026-01-10T00:00:00.000Z',
    title: 'Release v1.2.3',
  },
  {
    number: 41,
    headRefName: 'automation/impl/alpha',
    mergedAt: '2026-01-11T00:00:00.000Z',
    title: 'Implement alpha',
  },
]

describe('release planning', () => {
  it('opens nothing when no implementation merge follows the last release', async () => {
    const root = await tempRoot()
    const gh = releaseStub({ merged: [RELEASE_MERGED[0]], open: [], proposal: '' })
    const plan = await planRelease({ root, git: gh, gh, token: 'token', now: NOW })
    expect(plan).toMatchObject({ action: 'none' })
  })

  it('opens one patch release and recomputes an open one to minor for a new capability', async () => {
    const root = await tempRoot()
    const patch = releaseStub({
      merged: RELEASE_MERGED,
      open: [],
      proposal: '### New Capabilities\n\n',
    })
    expect(
      await planRelease({ root, git: patch, gh: patch, token: 'token', now: NOW }),
    ).toMatchObject({
      action: 'open',
      bump: 'patch',
      version: '1.2.4',
    })
    const minor = releaseStub({
      merged: RELEASE_MERGED,
      open: [{ number: 45, headRefName: 'automation/release/1.2.4' }],
      proposal: '### New Capabilities\n\n- a new one\n',
    })
    expect(
      await planRelease({ root, git: minor, gh: minor, token: 'token', now: NOW }),
    ).toMatchObject({
      action: 'update',
      bump: 'minor',
      version: '1.3.0',
    })
  })

  it('stops for the owner when the merged set removes a capability', async () => {
    const root = await tempRoot()
    const gh = releaseStub({
      merged: RELEASE_MERGED,
      open: [],
      proposal: '### Removed Capabilities\n\n- the old one\n',
    })
    const plan = await planRelease({ root, git: gh, gh, token: 'token', now: NOW })
    expect(plan.action).toBe('stop')
    expect(plan.major).toContain('alpha')
  })
})

// ---------------------------------------------------------------------------
// 8.7 Skill and registry entry
// ---------------------------------------------------------------------------

describe('implementation skill and registry entry', () => {
  it('names the batch, lane, owner-review, archive, release, and unarchive boundaries', async () => {
    const skill = await readFile(
      join(
        process.cwd(),
        'packages',
        'plugin-backlog',
        'assets',
        'backlog-implementation',
        'SKILL.md',
      ),
      'utf8',
    )
    for (const boundary of [
      'lane-tag:',
      'workflows` `action: "start"',
      'H1',
      'H2',
      'openspec archive',
      'Refs #<n>',
      'release',
      'unarchive',
      'monitor',
    ]) {
      expect(skill).toContain(boundary)
    }
  })

  it('ships the implementation and monitor registry entries', () => {
    const config = parseBacklogConfig(undefined, '/workspace')
    const implementation = config.jobs.find((job) => job.id === 'implementation')
    expect(implementation).toMatchObject({
      kind: 'implementation',
      skill: 'backlog-implementation',
    })
    const monitor = config.jobs.find((job) => job.kind === 'monitor')
    expect(monitor).toMatchObject({ id: 'monitor', skill: 'backlog-monitor' })
  })
})

it('carries the app token in the push environment only, never an argument', () => {
  const env = pushEnvironment('secret-token', { PATH: '/bin' })
  expect(env.GIT_CONFIG_VALUE_0).toContain('AUTHORIZATION: basic')
  expect(JSON.stringify(env)).not.toContain('secret-token')
})

it('clears a claim record between runs', async () => {
  const root = await tempRoot()
  await writeClaimRecord(root, {
    change: 'auth',
    ref: 'refs/heads/automation/claim/auth',
    sha: SHA,
    runId: 'run',
    acquiredAt: NOW,
    expiresAt: NOW + 1,
    refSha: SHA,
  })
  await clearClaimRecord(root, 'auth')
  await expect(
    readFile(join(root, '.dsh', 'backlog', 'claims', 'auth.json'), 'utf8'),
  ).rejects.toMatchObject({
    code: 'ENOENT',
  })
})
